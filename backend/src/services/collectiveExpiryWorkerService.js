'use strict';

/**
 * Phase 4E: Automated Collective Payment Expiry Worker Service.
 *
 * Safety invariants:
 * 1. Disabled by default; starts in scheduler ONLY when BOTH
 *    COLLECTIVE_EXPIRY_WORKER_ENABLED=true AND
 *    COLLECTIVE_EXPIRY_RUNTIME_APPROVED=true are explicitly set.
 * 2. Uses atomic claims in procurement_collective_expiry_claims with server-side
 *    UTC lease expiration (claim_expires_at) so multiple worker instances never
 *    double-process the same order and abandoned claims after worker crashes are
 *    safely recovered.
 * 3. Revalidates live orders.payment_status inside handleFailedOrExpiredOrder()
 *    before releasing any stock hold; never expires a PAID order and never
 *    releases another buyer's stock.
 * 4. Processes bounded batches with per-order failure tracking and safe retries.
 */
const crypto = require('node:crypto');
const db = require('../config/db');
const collectiveOrderService = require('./procurementCollectiveOrderService');
const awardService = require('./procurementAwardService');

const PAYMENT_GRACE_MINUTES = 30;
const DEFAULT_BATCH_SIZE = 20;
const MAX_BATCH_SIZE = 100;
const DEFAULT_LEASE_SECONDS = 60;
const MAX_ATTEMPTS = 5;

class CollectiveExpiryWorkerService {
  constructor(database = db, orderService = collectiveOrderService, singleBusinessService = awardService) {
    this.database = database;
    this.orderService = orderService;
    this.singleBusinessService = singleBusinessService;
    this._localRunning = false;
  }

  static isEnabled(env = process.env) {
    return env.COLLECTIVE_EXPIRY_WORKER_ENABLED === 'true' &&
           env.COLLECTIVE_EXPIRY_RUNTIME_APPROVED === 'true';
  }

  /**
   * Atomically claims up to `limit` due unpaid collective orders (including
   * abandoned claims whose lease expired or retryable FAILED claims under MAX_ATTEMPTS).
   */
  async claimDueOrders({ workerId, limit = DEFAULT_BATCH_SIZE, leaseSeconds = DEFAULT_LEASE_SECONDS, groupId = null, nowUtc = null } = {}) {
    const safeLimit = Math.min(MAX_BATCH_SIZE, Math.max(1, Number(limit) || DEFAULT_BATCH_SIZE));
    const safeLease = Math.min(600, Math.max(5, Number(leaseSeconds) || DEFAULT_LEASE_SECONDS));
    const wid = String(workerId || `worker-${process.pid}-${crypto.randomBytes(3).toString('hex')}`).slice(0, 80);
    const token = `clm-${crypto.randomBytes(8).toString('hex')}`;

    const params = [PAYMENT_GRACE_MINUTES];
    let candidateSql = `
      SELECT co.order_id, co.group_id
      FROM procurement_collective_orders co
      JOIN orders o ON o.id = co.order_id
      LEFT JOIN procurement_collective_expiry_claims c ON c.order_id = co.order_id
      WHERE co.status = 'AWAITING_PAYMENT'
        AND o.payment_status <> 'PAID'
        AND COALESCE(co.grace_expires_at, DATE_ADD(co.payment_deadline, INTERVAL ? MINUTE)) < ${nowUtc ? '?' : 'UTC_TIMESTAMP()'}
        AND (
          c.order_id IS NULL
          OR (c.status = 'CLAIMED' AND c.claim_expires_at <= UTC_TIMESTAMP())
          OR (c.status = 'FAILED' AND c.attempts < ${MAX_ATTEMPTS} AND c.claim_expires_at <= UTC_TIMESTAMP())
        )`;
    if (nowUtc) params.push(nowUtc);
    if (groupId != null) {
      candidateSql += ' AND co.group_id = ?';
      params.push(Number(groupId));
    }
    candidateSql += ' ORDER BY co.payment_deadline ASC, co.id ASC LIMIT ?';
    params.push(safeLimit);

    const [candidates] = await this.database.query(candidateSql, params);
    const claimed = [];

    for (const row of candidates) {
      try {
        // 1. Atomic deadlock-free initial claim via INSERT IGNORE on PRIMARY KEY (order_id)
        const [ins] = await this.database.query(
          `INSERT IGNORE INTO procurement_collective_expiry_claims
           (order_id, group_id, worker_id, claim_token, status, attempts, claimed_at, claim_expires_at)
           VALUES (?, ?, ?, ?, 'CLAIMED', 1, UTC_TIMESTAMP(), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND))`,
          [row.order_id, row.group_id, wid, token, safeLease]
        );
        if (ins.affectedRows === 1) {
          claimed.push({ order_id: row.order_id, group_id: row.group_id, claim_token: token, recovered: false });
          continue;
        }
        // 2. Otherwise atomically recover only if lease expired or retryable FAILED under MAX_ATTEMPTS
        const [upd] = await this.database.query(
          `UPDATE procurement_collective_expiry_claims
           SET worker_id = ?, claim_token = ?, status = 'CLAIMED', attempts = attempts + 1,
               claimed_at = UTC_TIMESTAMP(), claim_expires_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND)
           WHERE order_id = ?
             AND claim_expires_at <= UTC_TIMESTAMP()
             AND (status = 'CLAIMED' OR (status = 'FAILED' AND attempts < ?))`,
          [wid, token, safeLease, row.order_id, MAX_ATTEMPTS]
        );
        if (upd.affectedRows === 1) {
          claimed.push({ order_id: row.order_id, group_id: row.group_id, claim_token: token, recovered: true });
        }
      } catch (err) {
        if (!['ER_DUP_ENTRY', 'ER_LOCK_DEADLOCK'].includes(err.code)) throw err;
      }
    }

    return { worker_id: wid, claim_token: token, claimed };
  }

  /**
   * Executes one bounded batch with atomic claims, overlap protection (optional per-instance),
   * payment status revalidation, and crash/error tracking.
   */
  async runBatch({
    workerId = null,
    limit = DEFAULT_BATCH_SIZE,
    leaseSeconds = DEFAULT_LEASE_SECONDS,
    groupId = null,
    nowUtc = null,
    allowConcurrentInstances = false,
    simulateCrashAfterClaim = false
  } = {}) {
    if (!allowConcurrentInstances && this._localRunning) {
      return { skipped_overlap: true, claimed: 0, processed: 0, skipped_paid: 0, failed: 0, recovered: 0, results: [] };
    }
    this._localRunning = true;
    try {
      const { worker_id, claimed } = await this.claimDueOrders({ workerId, limit, leaseSeconds, groupId, nowUtc });
      if (simulateCrashAfterClaim) {
        return {
          worker_id,
          simulated_crash: true,
          claimed: claimed.length,
          processed: 0,
          skipped_paid: 0,
          failed: 0,
          recovered: claimed.filter((c) => c.recovered).length,
          results: []
        };
      }

      const results = [];
      let processed = 0;
      let skippedPaid = 0;
      let failed = 0;

      for (const item of claimed) {
        try {
          const outcome = await this.orderService.handleFailedOrExpiredOrder(item.order_id, { reason: 'EXPIRED', nowUtc });
          await this.database.query(
            `UPDATE procurement_collective_expiry_claims
             SET status = 'COMPLETED', completed_at = UTC_TIMESTAMP(), last_error = NULL
             WHERE order_id = ? AND claim_token = ?`,
            [item.order_id, item.claim_token]
          );
          if (outcome.skipped && outcome.reason === 'ALREADY_PAID') skippedPaid++;
          else processed++;
          results.push({ ...outcome, recovered: item.recovered });
        } catch (err) {
          failed++;
          const safeErr = String(err?.code || err?.message || 'UNKNOWN_ERROR').slice(0, 480);
          await this.database.query(
            `UPDATE procurement_collective_expiry_claims
             SET status = 'FAILED', last_error = ?, claim_expires_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 30 SECOND)
             WHERE order_id = ? AND claim_token = ?`,
            [safeErr, item.order_id, item.claim_token]
          );
          results.push({ order_id: item.order_id, status: 'FAILED', error: safeErr, recovered: item.recovered });
        }
      }

      return {
        worker_id,
        claimed: claimed.length,
        processed,
        skipped_paid: skippedPaid,
        failed,
        recovered: claimed.filter((c) => c.recovered).length,
        results
      };
    } finally {
      this._localRunning = false;
    }
  }

  /**
   * Atomically claims and expires due Single Business procurement orders
   * strictly past grace_expires_at (= original payment_deadline + 30 min).
   */
  async claimDueSingleBusinessOrders({ workerId, limit = DEFAULT_BATCH_SIZE, leaseSeconds = DEFAULT_LEASE_SECONDS, awardId = null, nowUtc = null } = {}) {
    const safeLimit = Math.min(MAX_BATCH_SIZE, Math.max(1, Number(limit) || DEFAULT_BATCH_SIZE));
    const safeLease = Math.min(600, Math.max(5, Number(leaseSeconds) || DEFAULT_LEASE_SECONDS));
    const wid = String(workerId || `sb-worker-${process.pid}-${crypto.randomBytes(3).toString('hex')}`).slice(0, 80);
    const token = `sbclm-${crypto.randomBytes(8).toString('hex')}`;

    const params = [PAYMENT_GRACE_MINUTES];
    let sql = `
      SELECT ao.order_id, ao.award_id
      FROM procurement_award_orders ao
      JOIN orders o ON o.id = ao.order_id
      LEFT JOIN procurement_award_expiry_claims c ON c.order_id = ao.order_id
      WHERE ao.status = 'AWAITING_PAYMENT'
        AND o.payment_status <> 'PAID'
        AND COALESCE(ao.grace_expires_at, DATE_ADD(ao.payment_deadline, INTERVAL ? MINUTE)) < ${nowUtc ? '?' : 'UTC_TIMESTAMP()'}
        AND (
          c.order_id IS NULL
          OR (c.status = 'CLAIMED' AND c.claim_expires_at <= UTC_TIMESTAMP())
          OR (c.status = 'FAILED' AND c.attempts < ${MAX_ATTEMPTS} AND c.claim_expires_at <= UTC_TIMESTAMP())
        )`;
    if (nowUtc) params.push(nowUtc);
    if (awardId != null) {
      sql += ' AND ao.award_id = ?';
      params.push(Number(awardId));
    }
    sql += ' ORDER BY ao.payment_deadline ASC, ao.id ASC LIMIT ?';
    params.push(safeLimit);

    const [candidates] = await this.database.query(sql, params);
    const claimed = [];

    for (const row of candidates) {
      try {
        const [ins] = await this.database.query(
          `INSERT IGNORE INTO procurement_award_expiry_claims
           (order_id, award_id, worker_id, claim_token, status, attempts, claimed_at, claim_expires_at)
           VALUES (?, ?, ?, ?, 'CLAIMED', 1, UTC_TIMESTAMP(), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND))`,
          [row.order_id, row.award_id, wid, token, safeLease]
        );
        if (ins.affectedRows === 1) {
          claimed.push({ order_id: row.order_id, award_id: row.award_id, claim_token: token, recovered: false });
          continue;
        }
        const [upd] = await this.database.query(
          `UPDATE procurement_award_expiry_claims
           SET worker_id = ?, claim_token = ?, status = 'CLAIMED', attempts = attempts + 1,
               claimed_at = UTC_TIMESTAMP(), claim_expires_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND)
           WHERE order_id = ?
             AND claim_expires_at <= UTC_TIMESTAMP()
             AND (status = 'CLAIMED' OR (status = 'FAILED' AND attempts < ?))`,
          [wid, token, safeLease, row.order_id, MAX_ATTEMPTS]
        );
        if (upd.affectedRows === 1) {
          claimed.push({ order_id: row.order_id, award_id: row.award_id, claim_token: token, recovered: true });
        }
      } catch (err) {
        if (!['ER_DUP_ENTRY', 'ER_LOCK_DEADLOCK'].includes(err.code)) throw err;
      }
    }
    return { worker_id: wid, claim_token: token, claimed };
  }

  async runSingleBusinessBatch({
    workerId = null,
    limit = DEFAULT_BATCH_SIZE,
    leaseSeconds = DEFAULT_LEASE_SECONDS,
    awardId = null,
    nowUtc = null,
    simulateCrashAfterClaim = false
  } = {}) {
    const { worker_id, claimed } = await this.claimDueSingleBusinessOrders({ workerId, limit, leaseSeconds, awardId, nowUtc });
    if (simulateCrashAfterClaim) {
      return {
        worker_id,
        simulated_crash: true,
        claimed: claimed.length,
        processed: 0,
        skipped_paid: 0,
        failed: 0,
        recovered: claimed.filter((c) => c.recovered).length,
        results: []
      };
    }
    const results = [];
    let processed = 0;
    let skippedPaid = 0;
    let failed = 0;
    for (const item of claimed) {
      try {
        const outcome = await this.singleBusinessService.expireSingleBusinessOrder(item.order_id, { nowUtc });
        await this.database.query(
          `UPDATE procurement_award_expiry_claims
           SET status = 'COMPLETED', completed_at = UTC_TIMESTAMP(), last_error = NULL
           WHERE order_id = ? AND claim_token = ?`,
          [item.order_id, item.claim_token]
        );
        if (outcome.skipped && outcome.reason === 'ALREADY_PAID') skippedPaid++;
        else processed++;
        results.push({ ...outcome, recovered: item.recovered });
      } catch (err) {
        failed++;
        const safeErr = String(err?.code || err?.message || 'UNKNOWN_ERROR').slice(0, 480);
        await this.database.query(
          `UPDATE procurement_award_expiry_claims
           SET status = 'FAILED', last_error = ?, claim_expires_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 30 SECOND)
           WHERE order_id = ? AND claim_token = ?`,
          [safeErr, item.order_id, item.claim_token]
        );
        results.push({ order_id: item.order_id, status: 'FAILED', error: safeErr, recovered: item.recovered });
      }
    }
    return {
      worker_id,
      claimed: claimed.length,
      processed,
      skipped_paid: skippedPaid,
      failed,
      recovered: claimed.filter((c) => c.recovered).length,
      results
    };
  }
}

module.exports = new CollectiveExpiryWorkerService();
module.exports.CollectiveExpiryWorkerService = CollectiveExpiryWorkerService;
