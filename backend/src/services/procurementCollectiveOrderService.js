'use strict';
// Phase 4B: Collective Group Qualification -> Individual Buyer Orders,
// Payment Deadline / Failed Buyer Handling, Stock Release & MOQ Revalidation.

const crypto = require('node:crypto');
const db = require('../config/db');
const exact = require('./exactDecimal');
const feeService = require('./feeService');
const collectiveNotify = require('./collectiveNotificationHelper');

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

const timingPolicy = require('./procurementTimingPolicy');
const PAYMENT_GRACE_MINUTES = timingPolicy.PAYMENT_GRACE_MINUTES;
const DEFAULT_PAYMENT_DEADLINE_MINUTES = timingPolicy.PAYMENT_DEADLINE_MINUTES;

class ProcurementCollectiveOrderService {
  constructor(database = db) {
    this.database = database;
  }

  /**
   * Converts a QUALIFIED collective group into one individual order per eligible
   * locked participant, reserving per-order stock in supplier_inventory_allocations
   * and setting an explicit per-buyer payment_deadline.
   * Idempotent and concurrency-safe via FOR UPDATE on procurement_collective_groups.
   */
  async convertQualifiedGroupToOrders(actorId, groupId, payload = {}, rawKey) {
    const actor = posInt(actorId, 'Actor');
    const gid = posInt(groupId, 'Group');
    const key = idemKey(rawKey);
    const deadlineMinutes = Math.min(2880, Math.max(15, Number(payload?.payment_deadline_minutes) || DEFAULT_PAYMENT_DEADLINE_MINUTES));
    const deliveryAddresses = (payload && typeof payload.delivery_addresses === 'object' && payload.delivery_addresses) || {};
    const hash = crypto.createHash('sha256').update(JSON.stringify({ gid, deadlineMinutes })).digest('hex');

    const conn = await this.database.getConnection();
    try {
      await conn.beginTransaction();
      const [groups] = await conn.query(
        `SELECT g.id, g.request_id, g.organizer_buyer_id, g.status, g.minimum_buyers,
                g.qualification_snapshot, r.delivery_area
         FROM procurement_collective_groups g
         JOIN procurement_requests r ON r.id = g.request_id
         WHERE g.id = ? FOR UPDATE`,
        [gid]
      );
      const group = groups[0];
      if (!group) throw fail('GROUP_NOT_FOUND', 'Collective group not found.', 404);
      if (group.status !== 'QUALIFIED') {
        throw fail('GROUP_NOT_QUALIFIED', 'Only QUALIFIED collective groups can be converted into orders.', 409);
      }

      // Check actor is organizer or a locked participant
      const [members] = await conn.query(
        `SELECT p.id, p.buyer_id, p.status, u.is_verified, u.verification_status, u.buyer_trust_status
         FROM procurement_collective_participants p
         JOIN users u ON u.id = p.buyer_id
         WHERE p.group_id = ? AND p.status = 'LOCKED'
         ORDER BY p.id ASC FOR UPDATE`,
        [gid]
      );
      const isAuthorized = Number(group.organizer_buyer_id) === actor || members.some((m) => Number(m.buyer_id) === actor);
      if (!isAuthorized) {
        throw fail('COLLECTIVE_FORBIDDEN', 'Only the organizer or a locked participant may convert this group.', 403);
      }

      // Idempotency / replay: if collective orders already exist for this group, return them without duplicates
      const [existingOrders] = await conn.query(
        `SELECT co.id AS collective_order_id, co.group_id, co.participant_id, co.buyer_id,
                co.bid_version_id, co.order_id, o.order_code, co.supplier_id,
                co.item_subtotal, co.delivery_fee, co.buyer_platform_fee,
                co.total_amount, co.status, co.payment_deadline
         FROM procurement_collective_orders co
         JOIN orders o ON o.id = co.order_id
         WHERE co.group_id = ?
         ORDER BY co.id ASC`,
        [gid]
      );
      if (existingOrders.length > 0) {
        await conn.commit();
        return {
          group_id: gid,
          bid_version_id: existingOrders[0].bid_version_id,
          orders: existingOrders.filter((o) => Number(group.organizer_buyer_id) === actor || Number(o.buyer_id) === actor),
          total_group_orders: existingOrders.length,
          orders_created: true,
          payment_authorized: false,
          stock_reserved: true,
          is_replay: true
        };
      }

      const qualSnap = decode(group.qualification_snapshot);
      const bidVersionId = posInt(qualSnap?.bid_version_id, 'Bid version');
      const [bidRows] = await conn.query(
        `SELECT b.id AS bid_id, b.supplier_id, b.status AS bid_status, b.current_version,
                v.id AS version_id, v.version_number, v.valid_until, v.min_group_buyers,
                v.delivery_fee_per_buyer, v.full_snapshot
         FROM procurement_collective_bid_versions v
         JOIN procurement_collective_bids b ON b.id = v.bid_id
         WHERE v.id = ? AND b.group_id = ? FOR UPDATE`,
        [bidVersionId, gid]
      );
      const bid = bidRows[0];
      if (!bid || bid.bid_status !== 'ACTIVE' || Number(bid.current_version) !== Number(bid.version_number)) {
        throw fail('BID_NOT_CURRENT', 'Accepted collective bid is no longer active/current.', 409);
      }
      const [[validClock]] = await conn.query('SELECT (? > UTC_TIMESTAMP()) AS live', [bid.valid_until]);
      if (Number(validClock?.live) !== 1) {
        throw fail('BID_EXPIRED', 'Accepted collective bid has expired.', 409);
      }

      if (members.length < Math.max(Number(group.minimum_buyers), Number(bid.min_group_buyers || 2))) {
        throw fail('GROUP_MINIMUM_UNMET', 'Not enough eligible locked participants.', 409);
      }
      for (const m of members) {
        if (Number(m.is_verified) !== 1 || !['VERIFIED', 'EMAIL_VERIFIED'].includes(m.verification_status) || m.buyer_trust_status === 'SUSPENDED') {
          throw fail('BUYER_NOT_ELIGIBLE', `Participant buyer #${m.buyer_id} is no longer verified/active.`, 409);
        }
      }

      const [approvals] = await conn.query(
        `SELECT id, participant_id, buyer_id, item_subtotal, delivery_fee, buyer_fee_preview,
                total_preview, consent_snapshot
         FROM procurement_collective_buyer_approvals
         WHERE group_id = ? AND bid_version_id = ? AND status = 'CONSENTED_NOT_PAYABLE'
         ORDER BY participant_id ASC FOR UPDATE`,
        [gid, bidVersionId]
      );
      const approvalByParticipant = new Map(approvals.map((a) => [Number(a.participant_id), a]));
      if (approvals.length !== members.length || members.some((m) => !approvalByParticipant.has(Number(m.id)))) {
        throw fail('GROUP_BUYER_CONSENT_INCOMPLETE', 'Every locked participant must have active consent for this bid version.', 409);
      }

      const [bidLines] = await conn.query(
        `SELECT request_item_id, supplier_listing_id, supplier_sku_id, product_spec_id,
                aggregate_quantity, min_aggregate_quantity, purchasing_unit, unit_price
         FROM procurement_collective_bid_lines
         WHERE bid_version_id = ?
         ORDER BY supplier_listing_id ASC`,
        [bidVersionId]
      );
      if (!bidLines.length) throw fail('BID_LINES_MISSING', 'Collective bid lines missing.', 409);

      // Revalidate live stock & MOQ under FOR UPDATE locks (ascending listing id)
      const byListing = new Map();
      for (const line of bidLines) {
        if (!exact.exactDecimalGte(line.aggregate_quantity, line.min_aggregate_quantity, 4)) {
          throw fail('COLLECTIVE_MOQ_UNMET', 'Aggregate quantity is below supplier MOQ.', 409);
        }
        const lid = Number(line.supplier_listing_id);
        const cur = byListing.get(lid);
        byListing.set(lid, {
          qty: exact.exactDecimalSum([cur?.qty || '0.0000', line.aggregate_quantity], 4),
          unit: String(line.purchasing_unit).toLowerCase(),
          sku_id: Number(line.supplier_sku_id),
          spec_id: Number(line.product_spec_id)
        });
      }
      for (const [listingId, req] of [...byListing.entries()].sort((a, b) => a[0] - b[0])) {
        const [lRows] = await conn.query(
          `SELECT id, supplier_id, status, currency, available_stock, buyer_min_qty, supplier_sku_id, product_spec_id
           FROM supplier_listings WHERE id = ? FOR UPDATE`,
          [listingId]
        );
        const listing = lRows[0];
        if (!listing || listing.status !== 'ACTIVE' || listing.currency !== 'PKR' ||
            Number(listing.supplier_sku_id) !== req.sku_id || Number(listing.product_spec_id) !== req.spec_id) {
          throw fail('GROUP_LISTING_CHANGED', 'Supplier listing or SKU changed before order conversion.', 409);
        }
        if (!exact.exactDecimalGte(req.qty, listing.buyer_min_qty, 4)) {
          throw fail('BELOW_SUPPLIER_MOQ', 'Aggregate quantity below supplier listing minimum.', 409);
        }
        const [allocs] = await conn.query(
          `SELECT allocated_qty AS qty
           FROM supplier_inventory_allocations
           WHERE supplier_listing_id = ? AND status IN ('PENDING', 'COMMITTED') FOR UPDATE`,
          [listingId]
        );
        const totalDemand = exact.exactDecimalSum(
          allocs.map((a) => a.qty).concat([req.qty]),
          4
        );
        if (!exact.exactDecimalGte(listing.available_stock, totalDemand, 4)) {
          throw fail('SHARED_INVENTORY_EXHAUSTED', 'Insufficient available supplier stock for group orders.', 409);
        }
      }

      const [[deadlineRow]] = await conn.query(
        `SELECT DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE) AS deadline,
                DATE_ADD(DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE), INTERVAL ? MINUTE) AS grace_expires_at`,
        [deadlineMinutes, deadlineMinutes, PAYMENT_GRACE_MINUTES]
      );
      const paymentDeadline = deadlineRow.deadline;
      const graceExpiresAt = deadlineRow.grace_expires_at;

      const createdSummary = [];
      for (const member of members) {
        const appr = approvalByParticipant.get(Number(member.id));
        const consentSnap = decode(appr.consent_snapshot);
        const buyerItems = Array.isArray(consentSnap?.items) ? consentSnap.items : [];
        if (!buyerItems.length) throw fail('PARTICIPANT_LINES_REQUIRED', 'Participant consent snapshot missing items.', 409);

        const supplierFee = await feeService.calculateSupplierFeeExact(
          bid.supplier_id,
          appr.item_subtotal,
          conn
        );
        const supplierNetPayout = exact.exactDecimalSum(
          [supplierFee.supplier_net_payout, appr.delivery_fee],
          2
        );
        const commissionPct = supplierFee.fee_percent;
        const orderCode = 'MJC-' + crypto.randomBytes(6).toString('hex');
        const buyerAddr = String(deliveryAddresses[member.buyer_id] || group.delivery_area || 'Lahore, Pakistan').slice(0, 250);

        const [orderIns] = await conn.query(
          `INSERT INTO orders
           (order_code, buyer_id, supplier_id, total_qty, unit_price,
            subtotal_amount, delivery_fee, buyer_platform_fee, total_amount,
            supplier_commission_percent, currency, delivery_type, delivery_address,
            payment_status, order_status, notes)
           VALUES (?, ?, ?, 1.0000, ?, ?, ?, ?, ?, ?, 'PKR', 'DOORSTEP', ?,
                   'AWAITING_PAYMENT', 'AWAITING_PAYMENT', 'COLLECTIVE_PROCUREMENT_ORDER')`,
          [
            orderCode, member.buyer_id, bid.supplier_id,
            appr.item_subtotal, appr.item_subtotal, appr.delivery_fee,
            appr.buyer_fee_preview, appr.total_preview,
            commissionPct, buyerAddr
          ]
        );
        const orderId = orderIns.insertId;

        const [collOrdIns] = await conn.query(
          `INSERT INTO procurement_collective_orders
           (group_id, participant_id, buyer_id, bid_version_id, order_id, supplier_id,
            item_subtotal, delivery_fee, buyer_platform_fee, supplier_transaction_fee,
            supplier_net_payout, total_amount, status, payment_deadline, grace_expires_at, idempotency_key, payload_hash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AWAITING_PAYMENT', ?, ?, ?, ?)`,
          [
            gid, member.id, member.buyer_id, bidVersionId, orderId, bid.supplier_id,
            appr.item_subtotal, appr.delivery_fee, appr.buyer_fee_preview,
            supplierFee.supplier_fee, supplierNetPayout, appr.total_preview,
            paymentDeadline, graceExpiresAt, `${key}-p${member.id}`, hash
          ]
        );

        // Per-order PENDING stock allocation
        const byOrderListing = new Map();
        for (const item of buyerItems) {
          const lid = Number(item.supplier_listing_id);
          const cur = byOrderListing.get(lid);
          byOrderListing.set(lid, {
            qty: exact.exactDecimalSum([cur?.qty || '0.0000', item.quantity], 4),
            unit: String(item.purchasing_unit || 'bag').toLowerCase()
          });
        }
        for (const [listingId, alloc] of byOrderListing) {
          await conn.query(
            `INSERT INTO supplier_inventory_allocations
             (supplier_listing_id, allocation_type, reference_id, allocated_qty, unit, status)
             VALUES (?, 'ORDER_DIRECT', ?, ?, ?, 'PENDING')`,
            [listingId, orderId, alloc.qty, alloc.unit]
          );
        }

        createdSummary.push({
          collective_order_id: collOrdIns.insertId,
          group_id: gid,
          participant_id: member.id,
          buyer_id: member.buyer_id,
          bid_version_id: bidVersionId,
          order_id: orderId,
          order_code: orderCode,
          supplier_id: bid.supplier_id,
          item_subtotal: appr.item_subtotal,
          delivery_fee: appr.delivery_fee,
          buyer_platform_fee: appr.buyer_platform_fee,
          total_amount: appr.total_preview,
          status: 'AWAITING_PAYMENT',
          payment_deadline: paymentDeadline,
          grace_expires_at: graceExpiresAt
        });
      }

      const updatedSnap = {
        ...qualSnap,
        orders_created: true,
        stock_reserved: true,
        payment_authorized: false,
        payment_deadline: paymentDeadline,
        converted_order_count: createdSummary.length
      };
      await conn.query(
        'UPDATE procurement_collective_groups SET qualification_snapshot = ? WHERE id = ?',
        [JSON.stringify(updatedSnap), gid]
      );

      await conn.commit();
      await collectiveNotify.notifyOrdersCreated({
        groupId: gid,
        orders: createdSummary,
        supplierId: bid.supplier_id
      });
      return {
        group_id: gid,
        bid_version_id: bidVersionId,
        orders: createdSummary.filter((o) => Number(group.organizer_buyer_id) === actor || Number(o.buyer_id) === actor),
        total_group_orders: createdSummary.length,
        orders_created: true,
        payment_authorized: false,
        stock_reserved: true,
        is_replay: false
      };
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  }

  /**
   * Called inside safepayCheckoutService PAID transaction.
   * Marks ONLY the paid buyer's collective order PAID and commits their PENDING allocation.
   */
  async reconcilePaidOrder(conn, orderId, { nowUtc = null } = {}) {
    const oid = Number(orderId);
    if (!Number.isInteger(oid) || oid <= 0) return { collective_order: false };
    const [rows] = await conn.query(
      'SELECT id, group_id, status, payment_deadline, grace_expires_at FROM procurement_collective_orders WHERE order_id = ? FOR UPDATE',
      [oid]
    );
    if (!rows.length) return { collective_order: false };
    const row = rows[0];
    if (row.status === 'PAID') return { collective_order: true, is_replay: true };
    if (['EXPIRED', 'CANCELLED', 'PAYMENT_FAILED'].includes(row.status)) {
      throw fail('COLLECTIVE_ORDER_ALREADY_EXPIRED', 'Cannot mark an already expired, failed, or cancelled collective order paid.', 409);
    }
    if (row.grace_expires_at || row.payment_deadline) {
      const [[clock]] = nowUtc
        ? await conn.query(
            'SELECT (? <= COALESCE(?, DATE_ADD(?, INTERVAL ? MINUTE))) AS within_grace',
            [nowUtc, row.grace_expires_at, row.payment_deadline, PAYMENT_GRACE_MINUTES]
          )
        : await conn.query(
            'SELECT (UTC_TIMESTAMP() <= COALESCE(?, DATE_ADD(?, INTERVAL ? MINUTE))) AS within_grace',
            [row.grace_expires_at, row.payment_deadline, PAYMENT_GRACE_MINUTES]
          );
      if (Number(clock?.within_grace) !== 1) {
        throw fail('COLLECTIVE_ORDER_ALREADY_EXPIRED', 'Payment grace period has expired; cannot reconcile payment.', 409);
      }
    }
    await conn.query(
      `UPDATE supplier_inventory_allocations
       SET status = 'COMMITTED'
       WHERE allocation_type = 'ORDER_DIRECT' AND reference_id = ? AND status = 'PENDING'`,
      [oid]
    );
    await conn.query(
      `UPDATE procurement_collective_orders
       SET status = 'PAID', paid_at = UTC_TIMESTAMP()
       WHERE id = ?`,
      [row.id]
    );
    return { collective_order: true, collective_order_id: row.id, group_id: row.group_id, status: 'PAID' };
  }

  /**
   * Handles a failed or expired buyer payment on ONE collective order.
   * Releases ONLY that buyer's PENDING stock hold, leaves paid buyers untouched,
   * and revalidates remaining group MOQ & minimum buyers.
   */
  async handleFailedOrExpiredOrder(orderId, { reason = 'EXPIRED', force = false, nowUtc = null } = {}) {
    const oid = posInt(orderId, 'Order');
    const targetStatus = reason === 'PAYMENT_FAILED' ? 'PAYMENT_FAILED' : 'EXPIRED';
    const conn = await this.database.getConnection();
    try {
      await conn.beginTransaction();
      const [coRows] = await conn.query(
        `SELECT co.*, o.payment_status AS order_payment_status
         FROM procurement_collective_orders co
         JOIN orders o ON o.id = co.order_id
         WHERE co.order_id = ? FOR UPDATE`,
        [oid]
      );
      if (!coRows.length) throw fail('COLLECTIVE_ORDER_NOT_FOUND', 'Collective order not found.', 404);
      const co = coRows[0];

      // Lock parent group for consistent MOQ revalidation
      const [gRows] = await conn.query(
        'SELECT id, minimum_buyers, status, qualification_snapshot FROM procurement_collective_groups WHERE id = ? FOR UPDATE',
        [co.group_id]
      );
      const group = gRows[0];

      if (co.status === 'PAID' || co.order_payment_status === 'PAID') {
        await conn.commit();
        return { order_id: oid, status: 'PAID', skipped: true, reason: 'ALREADY_PAID' };
      }
      if (['EXPIRED', 'PAYMENT_FAILED', 'CANCELLED'].includes(co.status)) {
        await conn.commit();
        return { order_id: oid, status: co.status, is_replay: true };
      }

      if (targetStatus === 'EXPIRED' && !force) {
        const [[clock]] = nowUtc
          ? await conn.query(
              `SELECT (? <= ?) AS before_deadline,
                      (? <= COALESCE(?, DATE_ADD(?, INTERVAL ? MINUTE))) AS within_grace`,
              [nowUtc, co.payment_deadline, nowUtc, co.grace_expires_at, co.payment_deadline, PAYMENT_GRACE_MINUTES]
            )
          : await conn.query(
              `SELECT (UTC_TIMESTAMP() <= ?) AS before_deadline,
                      (UTC_TIMESTAMP() <= COALESCE(?, DATE_ADD(?, INTERVAL ? MINUTE))) AS within_grace`,
              [co.payment_deadline, co.grace_expires_at, co.payment_deadline, PAYMENT_GRACE_MINUTES]
            );
        if (Number(clock?.before_deadline) === 1) {
          throw fail('PAYMENT_DEADLINE_NOT_REACHED', 'Buyer payment deadline has not yet elapsed.', 409);
        }
        if (Number(clock?.within_grace) === 1) {
          throw fail('PAYMENT_GRACE_ACTIVE', 'Order is within the 30-minute payment grace window; stock remains reserved.', 409);
        }
      }

      // Transition ONLY this buyer's order & release ONLY this buyer's PENDING stock hold
      await conn.query(
        `UPDATE procurement_collective_orders
         SET status = ?, expired_at = CASE WHEN ? = 'EXPIRED' THEN UTC_TIMESTAMP() ELSE expired_at END
         WHERE id = ?`,
        [targetStatus, targetStatus, co.id]
      );
      await conn.query(
        `UPDATE orders
         SET payment_status = 'PAYMENT_FAILED', order_status = 'CANCELLED'
         WHERE id = ? AND payment_status <> 'PAID'`,
        [oid]
      );
      await conn.query(
        `UPDATE procurement_collective_participants
         SET status = 'EXPIRED'
         WHERE id = ? AND group_id = ?`,
        [co.participant_id, co.group_id]
      );
      const [relRes] = await conn.query(
        `UPDATE supplier_inventory_allocations
         SET status = 'RELEASED'
         WHERE allocation_type = 'ORDER_DIRECT' AND reference_id = ? AND status = 'PENDING'`,
        [oid]
      );

      // Post-dropout Supplier MOQ & minimum-buyer revalidation
      const [remainingOrders] = await conn.query(
        `SELECT co.id, co.participant_id, co.buyer_id, co.order_id, co.status,
                a.consent_snapshot
         FROM procurement_collective_orders co
         JOIN procurement_collective_buyer_approvals a
           ON a.group_id = co.group_id AND a.participant_id = co.participant_id
          AND a.bid_version_id = co.bid_version_id AND a.status = 'CONSENTED_NOT_PAYABLE'
         WHERE co.group_id = ? AND co.status IN ('PAID', 'AWAITING_PAYMENT', 'MOQ_REVIEW_REQUIRED')
         FOR UPDATE`,
        [co.group_id]
      );
      const [bidLines] = await conn.query(
        `SELECT l.request_item_id, l.supplier_listing_id, l.min_aggregate_quantity,
                v.min_group_buyers, sl.buyer_min_qty
         FROM procurement_collective_bid_lines l
         JOIN procurement_collective_bid_versions v ON v.id = l.bid_version_id
         JOIN supplier_listings sl ON sl.id = l.supplier_listing_id
         WHERE l.bid_version_id = ?`,
        [co.bid_version_id]
      );

      const remainingQtyByItem = new Map();
      for (const rem of remainingOrders) {
        const snap = decode(rem.consent_snapshot);
        for (const item of (snap?.items || [])) {
          const itemId = Number(item.request_item_id);
          remainingQtyByItem.set(
            itemId,
            exact.exactDecimalSum([remainingQtyByItem.get(itemId) || '0.0000', item.quantity], 4)
          );
        }
      }

      const minBuyersRequired = Math.max(
        Number(group.minimum_buyers || 2),
        Number(bidLines[0]?.min_group_buyers || 2)
      );
      const buyerCountShortfall = remainingOrders.length < minBuyersRequired;
      const lineShortfalls = [];
      for (const bl of bidLines) {
        const remQty = remainingQtyByItem.get(Number(bl.request_item_id)) || '0.0000';
        const minReq = exact.exactDecimalGte(bl.min_aggregate_quantity, bl.buyer_min_qty, 4)
          ? bl.min_aggregate_quantity
          : bl.buyer_min_qty;
        if (!exact.exactDecimalGte(remQty, minReq, 4)) {
          lineShortfalls.push({
            request_item_id: Number(bl.request_item_id),
            remaining_quantity: remQty,
            required_moq: String(minReq)
          });
        }
      }

      const moqMet = !buyerCountShortfall && lineShortfalls.length === 0;
      if (!moqMet && remainingOrders.length > 0) {
        const reviewSnapshot = {
          moq_shortfall: true,
          buyer_count_shortfall: buyerCountShortfall,
          remaining_buyers: remainingOrders.length,
          required_buyers: minBuyersRequired,
          line_shortfalls: lineShortfalls,
          silent_repricing_allowed: false,
          requires_explicit_buyer_reconfirmation: true,
          triggered_by_order_id: oid,
          recorded_at: new Date().toISOString()
        };
        for (const rem of remainingOrders) {
          // Never mutate paid buyers' orders.total_amount; mark collective_order for explicit review
          await conn.query(
            `UPDATE procurement_collective_orders
             SET status = 'MOQ_REVIEW_REQUIRED', reconfirmation_snapshot = ?
             WHERE id = ?`,
            [JSON.stringify(reviewSnapshot), rem.id]
          );
        }
      }

      await conn.commit();
      await collectiveNotify.notifyPaymentFailedOrExpired({
        groupId: co.group_id,
        orderId: oid,
        buyerId: co.buyer_id,
        status: targetStatus
      });
      if (!moqMet && remainingOrders.length > 0) {
        await collectiveNotify.notifyMoqReviewRequired({
          groupId: co.group_id,
          affectedOrders: remainingOrders
        });
      }
      return {
        order_id: oid,
        group_id: co.group_id,
        status: targetStatus,
        released_allocations: relRes.affectedRows,
        remaining_active_orders: remainingOrders.length,
        moq_status: moqMet ? 'MET' : 'MOQ_REVIEW_REQUIRED',
        line_shortfalls: lineShortfalls,
        silent_repricing_applied: false,
        is_replay: false
      };
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  }

  /**
   * Batch processor for expired collective buyer orders.
   */
  async processExpiredCollectiveOrders({ groupId = null, limit = 25, nowUtc = null } = {}) {
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 25));
    const params = [PAYMENT_GRACE_MINUTES];
    let sql = `SELECT order_id FROM procurement_collective_orders
               WHERE status = 'AWAITING_PAYMENT'
                 AND COALESCE(grace_expires_at, DATE_ADD(payment_deadline, INTERVAL ? MINUTE)) < ${nowUtc ? '?' : 'UTC_TIMESTAMP()'}`;
    if (nowUtc) params.push(nowUtc);
    if (groupId != null) {
      sql += ' AND group_id = ?';
      params.push(posInt(groupId, 'Group'));
    }
    sql += ' ORDER BY id ASC LIMIT ?';
    params.push(safeLimit);
    const [rows] = await this.database.query(sql, params);
    const results = [];
    for (const r of rows) {
      results.push(await this.handleFailedOrExpiredOrder(r.order_id, { reason: 'EXPIRED', nowUtc }));
    }
    return { processed: results.length, results };
  }

  /**
   * Sends deduplicated payment reminder notifications for unpaid collective orders
   * approaching their payment_deadline.
   */
  async sendPaymentReminders({ withinMinutes = 60, groupId = null, limit = 50, windowTag = 'DUE_SOON' } = {}) {
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
    const safeWithin = Math.min(1440, Math.max(1, Number(withinMinutes) || 60));
    const params = [safeWithin];
    let sql = `SELECT co.group_id, co.order_id, co.buyer_id, o.order_code
               FROM procurement_collective_orders co
               JOIN orders o ON o.id = co.order_id
               WHERE co.status = 'AWAITING_PAYMENT'
                 AND o.payment_status <> 'PAID'
                 AND co.payment_deadline > UTC_TIMESTAMP()
                 AND co.payment_deadline <= DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE)`;
    if (groupId != null) {
      sql += ' AND co.group_id = ?';
      params.push(posInt(groupId, 'Group'));
    }
    sql += ' ORDER BY co.payment_deadline ASC LIMIT ?';
    params.push(safeLimit);
    const [rows] = await this.database.query(sql, params);
    let sent = 0;
    let duplicates = 0;
    for (const r of rows) {
      const res = await collectiveNotify.notifyPaymentReminder({
        groupId: r.group_id,
        orderId: r.order_id,
        orderCode: r.order_code,
        buyerId: r.buyer_id,
        windowTag
      });
      if (res?.created) sent++;
      else if (res?.duplicate) duplicates++;
    }
    return { checked: rows.length, sent, duplicates };
  }

  /**
   * Explicit buyer decision when group falls into MOQ_REVIEW_REQUIRED.
   * No silent repricing; buyer chooses CONFIRM or CANCEL.
   */
  async resolveMoqReview(buyerId, collectiveOrderId, { decision }) {
    const buyer = posInt(buyerId, 'Buyer');
    const coid = posInt(collectiveOrderId, 'Collective order');
    const norm = String(decision || '').toUpperCase().trim();
    if (!['CONFIRM', 'CANCEL'].includes(norm)) {
      throw fail('INVALID_DECISION', 'Decision must be CONFIRM or CANCEL.');
    }
    const conn = await this.database.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.query(
        `SELECT co.*, o.payment_status
         FROM procurement_collective_orders co
         JOIN orders o ON o.id = co.order_id
         WHERE co.id = ? AND co.buyer_id = ? FOR UPDATE`,
        [coid, buyer]
      );
      if (!rows.length) throw fail('COLLECTIVE_ORDER_NOT_FOUND', 'Collective order not found.', 404);
      const co = rows[0];
      if (co.status !== 'MOQ_REVIEW_REQUIRED') {
        throw fail('NOT_IN_MOQ_REVIEW', 'Order is not awaiting MOQ review.', 409);
      }
      if (norm === 'CANCEL') {
        await conn.query(
          `UPDATE procurement_collective_orders
           SET status = 'CANCELLED', cancelled_at = UTC_TIMESTAMP()
           WHERE id = ?`,
          [coid]
        );
        await conn.query(
          `UPDATE orders SET order_status = 'CANCELLED' WHERE id = ?`,
          [co.order_id]
        );
        await conn.query(
          `UPDATE supplier_inventory_allocations
           SET status = 'RELEASED'
           WHERE allocation_type = 'ORDER_DIRECT' AND reference_id = ? AND status IN ('PENDING', 'COMMITTED')`,
          [co.order_id]
        );
        await conn.commit();
        return { collective_order_id: coid, order_id: co.order_id, status: 'CANCELLED', stock_released: true };
      }
      const restoredStatus = co.payment_status === 'PAID' ? 'PAID' : 'AWAITING_PAYMENT';
      await conn.query(
        `UPDATE procurement_collective_orders SET status = ? WHERE id = ?`,
        [restoredStatus, coid]
      );
      await conn.commit();
      return { collective_order_id: coid, order_id: co.order_id, status: restoredStatus, explicit_reconfirmation: true };
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  }

  /**
   * Privacy-scoped collective orders list:
   * - BUYER: sees ONLY their own order(s) in the group.
   * - SUPPLIER: sees orders for their own qualified group without private buyer notes/emails.
   * - ADMIN: sees full group overview.
   */
  async listGroupOrders(actorId, role, groupId) {
    const actor = posInt(actorId, 'Actor');
    const gid = posInt(groupId, 'Group');
    if (role === 'BUYER') {
      const [rows] = await this.database.query(
        `SELECT co.id AS collective_order_id, co.group_id, co.participant_id, co.buyer_id,
                co.bid_version_id, co.order_id, o.order_code, co.supplier_id,
                co.item_subtotal, co.delivery_fee, co.buyer_platform_fee, co.total_amount,
                co.status, co.payment_deadline, co.paid_at, co.expired_at, co.reconfirmation_snapshot,
                o.payment_status, o.order_status, o.fulfillment_status
         FROM procurement_collective_orders co
         JOIN orders o ON o.id = co.order_id
         WHERE co.group_id = ? AND co.buyer_id = ?
         ORDER BY co.id ASC`,
        [gid, actor]
      );
      return rows;
    }
    if (role === 'SUPPLIER') {
      const [rows] = await this.database.query(
        `SELECT co.id AS collective_order_id, co.group_id, co.bid_version_id, co.order_id,
                o.order_code, co.supplier_id, co.item_subtotal, co.delivery_fee,
                co.supplier_net_payout, co.total_amount, co.status, co.payment_deadline,
                co.paid_at, o.payment_status, o.order_status, o.fulfillment_status
         FROM procurement_collective_orders co
         JOIN orders o ON o.id = co.order_id
         WHERE co.group_id = ? AND co.supplier_id = ?
         ORDER BY co.id ASC`,
        [gid, actor]
      );
      return rows;
    }
    const [rows] = await this.database.query(
      `SELECT co.*, o.order_code, o.payment_status, o.order_status, o.fulfillment_status
       FROM procurement_collective_orders co
       JOIN orders o ON o.id = co.order_id
       WHERE co.group_id = ? ORDER BY co.id ASC`,
      [gid]
    );
    return rows;
  }
}

module.exports = new ProcurementCollectiveOrderService();
module.exports.ProcurementCollectiveOrderService = ProcurementCollectiveOrderService;
