'use strict';
// Phase 4B: Migration 047 Grouped Delivery Runtime
// Manages procurement_delivery_runs & procurement_delivery_stops linked to
// individual PAID orders, preserving buyer privacy and existing fulfillment/settlement accrual.

const crypto = require('node:crypto');
const db = require('../config/db');
const exact = require('./exactDecimal');
const fulfillmentService = require('./fulfillmentService');
const collectiveNotify = require('./collectiveNotificationHelper');
const timingPolicy = require('./procurementTimingPolicy');

const fail = (code, message, statusCode = 400) => Object.assign(new Error(message), { code, statusCode });
const posInt = (v, label = 'ID') => {
  if (v == null || typeof v === 'boolean' || !/^[1-9]\d*$/.test(String(v)) || !Number.isSafeInteger(Number(v))) {
    throw fail('INVALID_ID', `Positive numeric ${label} required.`);
  }
  return Number(v);
};
const idemKey = (v) => {
  if (typeof v !== 'string' || !/^[a-zA-Z0-9:_-]{12,120}$/.test(v)) {
    throw fail('INVALID_IDEMPOTENCY_KEY', 'Provide X-Idempotency-Key of 12–120 safe chars.');
  }
  return v;
};
const decode = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

const RUN_TRANSITIONS = {
  PROPOSED: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['DISPATCHED', 'CANCELLED'],
  DISPATCHED: ['DELIVERED', 'EXCEPTION'],
  DELIVERED: [],
  EXCEPTION: [],
  CANCELLED: []
};

const STOP_TRANSITIONS = {
  ASSIGNED: ['DISPATCHED', 'EXCEPTION'],
  DISPATCHED: ['SUPPLIER_DELIVERED', 'EXCEPTION'],
  SUPPLIER_DELIVERED: ['BUYER_CONFIRMED', 'EXCEPTION'],
  BUYER_CONFIRMED: [],
  EXCEPTION: []
};

class ProcurementDeliveryRunService {
  constructor(database = db) {
    this.database = database;
  }

  /**
   * Creates an ordered grouped delivery run for eligible PAID orders belonging to supplierId.
   * Rejects unpaid, cancelled, or expired orders. Uses existing locked orders.delivery_fee.
   */
  async createDeliveryRun(supplierId, payload, rawKey, { nowUtc = null } = {}) {
    const supplier = posInt(supplierId, 'Supplier');
    const key = idemKey(rawKey);
    const clusterId = posInt(payload?.cluster_id, 'Cluster');

    // Capture a single authoritative UTC instant for exact rolling 24-72h SLA validation
    const [[clockRow]] = nowUtc
      ? await this.database.query('SELECT UNIX_TIMESTAMP(?) AS now_epoch', [nowUtc])
      : await this.database.query('SELECT UNIX_TIMESTAMP(UTC_TIMESTAMP()) AS now_epoch');
    const nowEpochSec = Number(clockRow?.now_epoch);

    const rawWindow = payload?.delivery_window === undefined ? '09:00-17:00' : payload.delivery_window;
    // Default PKT delivery_day when omitted: +36h in PKT so default slot is safely inside [24h, 72h]
    const defaultPktDay = new Date((nowEpochSec + 36 * 3600 + 5 * 3600) * 1000).toISOString().slice(0, 10);
    const deliveryDay = String(payload?.delivery_day || defaultPktDay).slice(0, 10);
    const parsedSlot = timingPolicy.parseScheduledSlotStartUtc(deliveryDay, rawWindow);
    const deliveryWindow = parsedSlot.normalizedWindow;
    const scheduledSlotStartUtc = parsedSlot.startUtcMysql;
    const elapsedSeconds = Math.floor(parsedSlot.startUtcMs / 1000) - nowEpochSec;

    if (!Number.isFinite(elapsedSeconds) ||
        elapsedSeconds < timingPolicy.DELIVERY_MIN_SECONDS ||
        elapsedSeconds > timingPolicy.DELIVERY_MAX_SECONDS) {
      throw fail(
        'DELIVERY_SLA_OUT_OF_RANGE',
        `Scheduled delivery slot (${deliveryDay} ${deliveryWindow} PKT) must be between ${timingPolicy.DELIVERY_MIN_HOURS} and ${timingPolicy.DELIVERY_MAX_HOURS} elapsed hours from now.`,
        400
      );
    }
    const mode = payload?.mode === 'EXPRESS' ? 'EXPRESS' : 'STANDARD_CLUSTERED';
    const handlingClass = String(payload?.handling_class || 'AMBIENT').trim().slice(0, 32);
    const groupId = payload?.group_id != null ? posInt(payload.group_id, 'Group') : null;

    const rawStops = Array.isArray(payload?.stops) ? payload.stops : [];
    if (!rawStops.length || rawStops.length > 50) {
      throw fail('INVALID_STOPS', 'Provide 1–50 ordered stops.');
    }
    const seenOrders = new Set();
    const stopsInput = rawStops.map((s, idx) => {
      const oid = posInt(s.order_id, 'Order');
      if (seenOrders.has(oid)) throw fail('DUPLICATE_STOP_ORDER', `Order #${oid} listed twice in delivery run.`);
      seenOrders.add(oid);
      return {
        order_id: oid,
        address_id: posInt(s.address_id, 'Address'),
        stop_sequence: Number(s.stop_sequence) || (idx + 1)
      };
    }).sort((a, b) => a.stop_sequence - b.stop_sequence);

    const hash = crypto.createHash('sha256').update(JSON.stringify({
      supplier, clusterId, deliveryDay, deliveryWindow, mode, handlingClass, groupId, stopsInput
    })).digest('hex');

    const conn = await this.database.getConnection();
    try {
      await conn.beginTransaction();
      const [existing] = await conn.query(
        'SELECT * FROM procurement_delivery_runs WHERE supplier_id = ? AND idempotency_key = ? FOR UPDATE',
        [supplier, key]
      );
      if (existing.length) {
        if (existing[0].request_hash !== hash) {
          throw fail('IDEMPOTENCY_CONFLICT', 'Delivery run key already used with different payload.', 409);
        }
        const [stops] = await conn.query(
          'SELECT * FROM procurement_delivery_stops WHERE run_id = ? ORDER BY id ASC',
          [existing[0].id]
        );
        await conn.commit();
        return { run: existing[0], stops, is_replay: true };
      }

      const [orderRows] = await conn.query(
        `SELECT id, order_code, buyer_id, supplier_id, delivery_fee, payment_status, order_status, fulfillment_status
         FROM orders WHERE id IN (?) FOR UPDATE`,
        [[...seenOrders]]
      );
      const orderMap = new Map(orderRows.map((o) => [Number(o.id), o]));
      const feeParts = [];

      for (const s of stopsInput) {
        const ord = orderMap.get(s.order_id);
        if (!ord || Number(ord.supplier_id) !== supplier) {
          throw fail('ORDER_NOT_FOUND', `Order #${s.order_id} not found for this supplier.`, 404);
        }
        if (ord.payment_status !== 'PAID' || ['CANCELLED', 'EXPIRED', 'REFUNDED'].includes(ord.order_status)) {
          throw fail('ORDER_NOT_ELIGIBLE_FOR_DELIVERY', `Order #${s.order_id} must be PAID and active before entering a delivery run.`, 409);
        }
        const [addrRows] = await conn.query(
          'SELECT id, user_id, full_address FROM buyer_delivery_addresses WHERE id = ? AND user_id = ?',
          [s.address_id, ord.buyer_id]
        );
        if (!addrRows.length) {
          throw fail('ADDRESS_OWNERSHIP_MISMATCH', `Address #${s.address_id} does not belong to buyer of order #${s.order_id}.`, 400);
        }
        s.buyer_id = ord.buyer_id;
        s.order_code = ord.order_code;
        s.locked_delivery_fee = exact.toCanonical(ord.delivery_fee || '0.00', 2);
        feeParts.push(s.locked_delivery_fee);
      }

      const totalFee = exact.exactDecimalSum(feeParts, 2);
      const runSnap = {
        group_id: groupId,
        cluster_id: clusterId,
        delivery_day: deliveryDay,
        delivery_window: deliveryWindow,
        mode,
        handling_class: handlingClass,
        order_ids: stopsInput.map((s) => s.order_id)
      };

      const [runIns] = await conn.query(
        `INSERT INTO procurement_delivery_runs
         (supplier_id, cluster_id, delivery_day, delivery_window, mode, handling_class,
          status, locked_delivery_fee_total, planned_stops, idempotency_key, request_hash, snapshot)
         VALUES (?, ?, ?, ?, ?, ?, 'PROPOSED', ?, ?, ?, ?, ?)`,
        [supplier, clusterId, deliveryDay, deliveryWindow, mode, handlingClass,
          totalFee, stopsInput.length, key, hash, JSON.stringify(runSnap)]
      );
      const runId = runIns.insertId;

      const createdStops = [];
      for (const s of stopsInput) {
        const stopSnap = {
          stop_sequence: s.stop_sequence,
          order_code: s.order_code,
          group_id: groupId
        };
        const [stopIns] = await conn.query(
          `INSERT INTO procurement_delivery_stops
           (run_id, order_id, buyer_id, address_id, locked_delivery_fee, status, snapshot)
           VALUES (?, ?, ?, ?, ?, 'ASSIGNED', ?)`,
          [runId, s.order_id, s.buyer_id, s.address_id, s.locked_delivery_fee, JSON.stringify(stopSnap)]
        );
        createdStops.push({
          id: stopIns.insertId,
          run_id: runId,
          order_id: s.order_id,
          buyer_id: s.buyer_id,
          address_id: s.address_id,
          stop_sequence: s.stop_sequence,
          locked_delivery_fee: s.locked_delivery_fee,
          status: 'ASSIGNED'
        });
      }

      const [[savedRun]] = await conn.query('SELECT * FROM procurement_delivery_runs WHERE id = ?', [runId]);
      await conn.commit();
      return { run: savedRun, stops: createdStops, is_replay: false };
    } catch (e) {
      await conn.rollback();
      if (e.code === 'ER_DUP_ENTRY') {
        throw fail('ORDER_ALREADY_IN_DELIVERY_RUN', 'One or more orders are already assigned to an active delivery run.', 409);
      }
      throw e;
    } finally {
      conn.release();
    }
  }

  async updateRunStatus(actor, runId, nextStatus) {
    const rid = posInt(runId, 'Delivery run');
    const target = String(nextStatus || '').toUpperCase().trim();
    if (!['CONFIRMED', 'DISPATCHED', 'DELIVERED', 'EXCEPTION', 'CANCELLED'].includes(target)) {
      throw fail('INVALID_RUN_STATUS', 'Unsupported delivery run status.');
    }
    const conn = await this.database.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.query('SELECT * FROM procurement_delivery_runs WHERE id = ? FOR UPDATE', [rid]);
      if (!rows.length) throw fail('DELIVERY_RUN_NOT_FOUND', 'Delivery run not found.', 404);
      const run = rows[0];
      const isAdmin = ['ADMIN', 'SUPER_ADMIN', 'OPERATIONS_ADMIN'].includes(actor.role);
      if (!isAdmin && Number(run.supplier_id) !== Number(actor.id)) {
        throw fail('DELIVERY_RUN_FORBIDDEN', 'Only the owning supplier or admin can update this run.', 403);
      }
      if (run.status === target) {
        await conn.commit();
        return { run_id: rid, status: target, is_replay: true };
      }
      if (!(RUN_TRANSITIONS[run.status] || []).includes(target)) {
        throw fail('INVALID_RUN_TRANSITION', `Cannot transition run from ${run.status} to ${target}.`, 409);
      }
      await conn.query('UPDATE procurement_delivery_runs SET status = ? WHERE id = ?', [target, rid]);
      let runStops = [];
      if (target === 'DISPATCHED') {
        const [stRows] = await conn.query('SELECT id, order_id, buyer_id FROM procurement_delivery_stops WHERE run_id = ?', [rid]);
        runStops = stRows;
      }
      await conn.commit();
      if (target === 'DISPATCHED' && runStops.length) {
        await collectiveNotify.notifyDeliveryRunDispatched({ runId: rid, stops: runStops });
      }
      return { run_id: rid, previous_status: run.status, status: target, is_replay: false };
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  }

  /**
   * Updates an individual stop status:
   * - SUPPLIER/ADMIN: ASSIGNED -> DISPATCHED -> SUPPLIER_DELIVERED (syncs orders.fulfillment_status).
   * - BUYER (owner of stop.buyer_id ONLY): SUPPLIER_DELIVERED -> BUYER_CONFIRMED
   *   (delegates to fulfillmentService.confirmBuyerReceipt which triggers supplier payable accrual).
   */
  async updateStopStatus(actor, runId, stopId, nextStatus, rawKey = null) {
    const rid = posInt(runId, 'Delivery run');
    const sid = posInt(stopId, 'Delivery stop');
    const target = String(nextStatus || '').toUpperCase().trim();
    if (!['DISPATCHED', 'SUPPLIER_DELIVERED', 'BUYER_CONFIRMED', 'EXCEPTION'].includes(target)) {
      throw fail('INVALID_STOP_STATUS', 'Unsupported stop status.');
    }

    const [stopRows] = await this.database.query(
      `SELECT s.*, r.supplier_id
       FROM procurement_delivery_stops s
       JOIN procurement_delivery_runs r ON r.id = s.run_id
       WHERE s.id = ? AND s.run_id = ?`,
      [sid, rid]
    );
    if (!stopRows.length) throw fail('DELIVERY_STOP_NOT_FOUND', 'Delivery stop not found.', 404);
    const stop = stopRows[0];

    if (target === 'BUYER_CONFIRMED') {
      if (actor.role !== 'BUYER' || Number(stop.buyer_id) !== Number(actor.id)) {
        throw fail('STOP_CONFIRM_FORBIDDEN', 'Only the recipient buyer can confirm delivery of their stop.', 403);
      }
      if (stop.status === 'BUYER_CONFIRMED') {
        return { stop_id: sid, order_id: stop.order_id, status: 'BUYER_CONFIRMED', is_replay: true };
      }
      if (stop.status !== 'SUPPLIER_DELIVERED') {
        throw fail('INVALID_STOP_TRANSITION', `Stop must be SUPPLIER_DELIVERED before buyer confirmation (current: ${stop.status}).`, 409);
      }
      const confirmKey = rawKey || `stop-confirm-${rid}-${sid}`;
      const receipt = await fulfillmentService.confirmBuyerReceipt({
        orderId: stop.order_id,
        actor: { id: actor.id, role: 'BUYER' },
        idempotencyKey: confirmKey
      });
      await this.database.query(
        "UPDATE procurement_delivery_stops SET status = 'BUYER_CONFIRMED' WHERE id = ? AND run_id = ?",
        [sid, rid]
      );
      const [[payRow]] = await this.database.query(
        'SELECT net_payable_amount FROM supplier_payables WHERE order_id = ? ORDER BY id DESC LIMIT 1',
        [stop.order_id]
      );
      await collectiveNotify.notifyReceiptConfirmedAndPayableAccrued({
        runId: rid,
        stopId: sid,
        orderId: stop.order_id,
        buyerId: stop.buyer_id,
        supplierId: stop.supplier_id,
        netPayableAmount: payRow?.net_payable_amount || null
      });
      return {
        stop_id: sid,
        run_id: rid,
        order_id: stop.order_id,
        status: 'BUYER_CONFIRMED',
        fulfillment_status: receipt.fulfillment_status,
        is_replay: Boolean(receipt.is_replay)
      };
    }

    // Supplier / Admin transitions
    const isAdmin = ['ADMIN', 'SUPER_ADMIN', 'OPERATIONS_ADMIN'].includes(actor.role);
    if (!isAdmin && (actor.role !== 'SUPPLIER' || Number(stop.supplier_id) !== Number(actor.id))) {
      throw fail('STOP_UPDATE_FORBIDDEN', 'Only the owning supplier or admin can update stop delivery status.', 403);
    }

    const conn = await this.database.getConnection();
    try {
      await conn.beginTransaction();
      const [locked] = await conn.query(
        'SELECT * FROM procurement_delivery_stops WHERE id = ? AND run_id = ? FOR UPDATE',
        [sid, rid]
      );
      const cur = locked[0];
      if (cur.status === target) {
        await conn.commit();
        return { stop_id: sid, run_id: rid, order_id: cur.order_id, status: target, is_replay: true };
      }
      if (!(STOP_TRANSITIONS[cur.status] || []).includes(target)) {
        throw fail('INVALID_STOP_TRANSITION', `Cannot transition stop from ${cur.status} to ${target}.`, 409);
      }
      await conn.query('UPDATE procurement_delivery_stops SET status = ? WHERE id = ?', [target, sid]);
      if (target === 'DISPATCHED' || target === 'SUPPLIER_DELIVERED') {
        await conn.query(
          `UPDATE orders
           SET fulfillment_status = ?,
               order_status = CASE WHEN ? = 'SUPPLIER_DELIVERED' THEN 'DELIVERED' ELSE order_status END
           WHERE id = ? AND payment_status = 'PAID'`,
          [target, target, cur.order_id]
        );
      }
      await conn.commit();
      if (target === 'SUPPLIER_DELIVERED') {
        await collectiveNotify.notifyStopSupplierDelivered({
          runId: rid,
          stopId: sid,
          orderId: cur.order_id,
          buyerId: cur.buyer_id
        });
      }
      return { stop_id: sid, run_id: rid, order_id: cur.order_id, previous_status: cur.status, status: target, is_replay: false };
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  }

  async listSupplierRuns(supplierId) {
    const supplier = posInt(supplierId, 'Supplier');
    const [runs] = await this.database.query(
      'SELECT * FROM procurement_delivery_runs WHERE supplier_id = ? ORDER BY id DESC LIMIT 50',
      [supplier]
    );
    if (!runs.length) return [];
    const runIds = runs.map((r) => r.id);
    const [stops] = await this.database.query(
      `SELECT s.id, s.run_id, s.order_id, o.order_code, s.buyer_id, s.address_id,
              s.locked_delivery_fee, s.status, s.snapshot, a.full_address
       FROM procurement_delivery_stops s
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN buyer_delivery_addresses a ON a.id = s.address_id
       WHERE s.run_id IN (?)
       ORDER BY s.id ASC`,
      [runIds]
    );
    const byRun = new Map();
    for (const st of stops) {
      if (!byRun.has(st.run_id)) byRun.set(st.run_id, []);
      byRun.get(st.run_id).push({ ...st, snapshot: decode(st.snapshot) });
    }
    return runs.map((r) => ({ ...r, snapshot: decode(r.snapshot), stops: byRun.get(r.id) || [] }));
  }

  /**
   * Privacy-strict buyer delivery view: returns ONLY the calling buyer's stop for orderId.
   * Never exposes other buyers' stops, IDs, or addresses.
   */
  async getBuyerOrderDelivery(buyerId, orderId) {
    const buyer = posInt(buyerId, 'Buyer');
    const oid = posInt(orderId, 'Order');
    const [rows] = await this.database.query(
      `SELECT s.id AS stop_id, s.run_id, s.order_id, o.order_code, s.status AS stop_status,
              s.locked_delivery_fee, r.delivery_day, r.delivery_window, r.mode,
              r.status AS run_status, o.fulfillment_status
       FROM procurement_delivery_stops s
       JOIN procurement_delivery_runs r ON r.id = s.run_id
       JOIN orders o ON o.id = s.order_id
       WHERE s.order_id = ? AND s.buyer_id = ?`,
      [oid, buyer]
    );
    if (!rows.length) throw fail('DELIVERY_STOP_NOT_FOUND', 'Delivery information not found for your order.', 404);
    return rows[0];
  }

  /**
   * Lists PAID, active, unassigned orders for the supplier along with verified buyer
   * delivery address & cluster metadata for grouped delivery run creation.
   */
  async listEligibleOrdersForSupplier(supplierId) {
    const supplier = posInt(supplierId, 'Supplier');
    const [rows] = await this.database.query(
      `SELECT o.id AS order_id, o.order_code, o.total_amount, o.delivery_fee,
              o.payment_status, o.order_status, o.fulfillment_status, o.delivery_address,
              co.group_id, COALESCE(NULLIF(TRIM(bu.business_name), ''), CONCAT('Verified Buyer #', bu.id)) AS buyer_business,
              a.id AS address_id, a.cluster_id, a.society_area, a.full_address
       FROM orders o
       JOIN users bu ON bu.id = o.buyer_id
       LEFT JOIN procurement_collective_orders co ON co.order_id = o.id
       LEFT JOIN buyer_delivery_addresses a
         ON a.id = (
           SELECT a2.id FROM buyer_delivery_addresses a2
           WHERE a2.user_id = o.buyer_id
           ORDER BY a2.is_default DESC, a2.id DESC LIMIT 1
         )
       WHERE o.supplier_id = ?
         AND o.payment_status = 'PAID'
         AND o.order_status NOT IN ('CANCELLED', 'EXPIRED', 'REFUNDED')
         AND o.id NOT IN (SELECT order_id FROM procurement_delivery_stops)
       ORDER BY o.id DESC
       LIMIT 100`,
      [supplier]
    );
    return rows;
  }

  /**
   * Lightweight read-only Admin overview of grouped delivery runs and stops.
   */
  async listAdminRuns() {
    const [runs] = await this.database.query(
      `SELECT r.*, u.business_name AS supplier_name
       FROM procurement_delivery_runs r
       JOIN users u ON u.id = r.supplier_id
       ORDER BY r.id DESC
       LIMIT 50`
    );
    if (!runs.length) return [];
    const runIds = runs.map((r) => r.id);
    const [stops] = await this.database.query(
      `SELECT s.id, s.run_id, s.order_id, o.order_code, s.locked_delivery_fee,
              s.status, s.snapshot, COALESCE(NULLIF(TRIM(bu.business_name), ''), CONCAT('Verified Buyer #', bu.id)) AS buyer_business
       FROM procurement_delivery_stops s
       JOIN orders o ON o.id = s.order_id
       JOIN users bu ON bu.id = s.buyer_id
       WHERE s.run_id IN (?)
       ORDER BY s.id ASC`,
      [runIds]
    );
    const byRun = new Map();
    for (const st of stops) {
      if (!byRun.has(st.run_id)) byRun.set(st.run_id, []);
      byRun.get(st.run_id).push({ ...st, snapshot: decode(st.snapshot) });
    }
    return runs.map((r) => ({ ...r, snapshot: decode(r.snapshot), stops: byRun.get(r.id) || [] }));
  }
}

module.exports = new ProcurementDeliveryRunService();
module.exports.ProcurementDeliveryRunService = ProcurementDeliveryRunService;
