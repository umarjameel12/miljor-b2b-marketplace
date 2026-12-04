// =============================================================================
// src/services/financialSettlementService.js
// MilJor Part 4E.6: Financial Settlement, Refund, Supplier Payout & Reconciliation Foundation
//
// Governs supplier payable accrual, financial holds, refund obligations,
// disbursement preparation, and provider settlement reconciliation.
//
// Core Financial Invariants Enforced:
// 1. Zero Automated Money Movement: External refund and payout execution are strictly DISABLED.
// 2. Exact Decimal Arithmetic: Zero JavaScript floating-point drift (exactDecimal.js).
// 3. Strict Source of Truth: Supplier entitlement and refund claims are derived exclusively
//    from server-locked order snapshots; client monetary values are ignored.
// 4. Financial Conservation: Sum of allocations (payable + commission + refunds + holds)
//    must always balance with the captured payment amount.
// 5. Fail-Closed Concurrency: Row-level pessimistic locking (FOR UPDATE) and idempotency guards.
// =============================================================================

const crypto = require('crypto');
const db = require('../config/db');
const exactDecimal = require('./exactDecimal');
const feeService = require('./feeService');
const reservationEventService = require('./reservationEventService');

function exactSub(a, b, scale = 2) {
  const bStr = exactDecimal.toCanonical(b, scale);
  const negB = bStr.startsWith('-') ? bStr.slice(1) : `-${bStr}`;
  return exactDecimal.exactDecimalSum([a, negB], scale);
}

function isAdminRole(role) {
  return ['ADMIN', 'SUPER_ADMIN', 'FINANCE_ADMIN', 'OPERATIONS_ADMIN', 'VERIFICATION_ADMIN', 'SUPPORT_ADMIN'].includes(role);
}

function isFinancialAdminRole(role) {
  return ['ADMIN','SUPER_ADMIN','FINANCE_ADMIN'].includes(role);
}

class FinancialSettlementService {

  /**
   * Generates a deterministic unique audit event code.
   * Format: FIN-EVT-<TYPE>-<TIMESTAMP>-<HEX>
   */
  _generateEventCode(entityType) {
    const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
    return `FIN-EVT-${entityType}-${Date.now().toString().slice(-6)}-${rand}`;
  }

  /**
   * Helper: Logs an immutable financial audit event.
   */
  async _logAuditEvent(connection, {
    orderId = null,
    paymentId = null,
    entityType,
    entityId,
    eventType,
    actorRole,
    actorId,
    fromStatus = null,
    toStatus,
    amountDelta = null,
    currency = 'PKR',
    notes = null,
    metadata = null
  }) {
    const eventCode = this._generateEventCode(entityType);
    let normalizedRole = actorRole || 'SYSTEM';
    if (['ADMIN', 'SUPER_ADMIN', 'FINANCE_ADMIN', 'OPERATIONS_ADMIN', 'VERIFICATION_ADMIN', 'SUPPORT_ADMIN'].includes(normalizedRole)) {
      normalizedRole = 'ADMIN';
    } else if (!['BUYER', 'SUPPLIER', 'SYSTEM'].includes(normalizedRole)) {
      normalizedRole = 'SYSTEM';
    }

    await connection.query(
      `INSERT INTO financial_audit_events (
        event_code, order_id, payment_id, entity_type, entity_id,
        event_type, actor_role, actor_id, from_status, to_status,
        amount_delta, currency, notes, metadata, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        eventCode,
        orderId,
        paymentId,
        entityType,
        entityId,
        eventType,
        normalizedRole,
        actorId,
        fromStatus,
        toStatus,
        amountDelta ? Number(amountDelta).toFixed(2) : null,
        currency,
        notes,
        metadata ? JSON.stringify(metadata) : null
      ]
    );
    return eventCode;
  }

  // ===========================================================================
  // 1. SUPPLIER PAYABLE ACCRUAL
  // ===========================================================================

  /**
   * Accrues supplier payable for an order once it is genuinely PAID.
   * Can be triggered post-payment confirmation or during financial initialization.
   */
  async accrueSupplierPayable({ orderId, actor, idempotencyKey = null, clientConnection = null }) {
    const isExternalTx = !!clientConnection;
    const connection = clientConnection || await db.getConnection();

    if (!isExternalTx) {
      await connection.beginTransaction();
    }

    try {
      // 1. Lock and fetch order
      const [orders] = await connection.query(
        `SELECT o.*, u.is_verified AS supplier_user_verified, sp.verification_status AS supplier_profile_status
         FROM orders o
         JOIN users u ON o.supplier_id = u.id
         LEFT JOIN supplier_profiles sp ON sp.supplier_id = o.supplier_id
         WHERE o.id = ? FOR UPDATE`,
        [orderId]
      );

      if (orders.length === 0) {
        const err = new Error('Order not found');
        err.code = 'ORDER_NOT_FOUND';
        err.statusCode = 404;
        throw err;
      }

      const order = orders[0];

      // Order must be PAID
      if (order.payment_status !== 'PAID') {
        const err = new Error(`Cannot accrue payable for non-paid order. Current payment status: ${order.payment_status}`);
        err.code = 'UNPAID_ORDER_NOT_PAYABLE';
        err.statusCode = 422;
        throw err;
      }

      // Check payment record
      const [payments] = await connection.query(
        `SELECT * FROM payments WHERE order_id = ? AND status = 'PAID' ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [orderId]
      );

      if (payments.length === 0) {
        const err = new Error('No confirmed payment record found for paid order');
        err.code = 'PAYMENT_RECORD_MISSING';
        err.statusCode = 422;
        throw err;
      }

      const payment = payments[0];

      // Check if payable already exists (Idempotent Accrual)
      const [existing] = await connection.query(
        `SELECT * FROM supplier_payables WHERE order_id = ? FOR UPDATE`,
        [orderId]
      );

      if (existing.length > 0) {
        if (!isExternalTx) await connection.commit();
        return {
          success: true,
          message: 'Supplier payable already accrued for this order',
          data: { payable: existing[0] }
        };
      }

      // Calculate supplier commission and net entitlement
      const grossAmount = order.subtotal_amount;
      const deliveryFeeAmount = order.delivery_fee || 0.00;

      // Settlement must only use the immutable order-time contract.
      // Never infer historical rates from a mutable supplier profile or 2.50% fallback.
      const commissionPercent = order.supplier_commission_percent;
      if (commissionPercent === null || commissionPercent === undefined ||
          !/^[0-9]{1,3}(?:[.][0-9]{1,2})?$/.test(String(commissionPercent)) ||
          Number(commissionPercent) < 0 || Number(commissionPercent) > 100) {
        const err = new Error('Immutable order-time supplier commission is missing; historical order requires documented financial reconciliation');
        err.code = 'COMMISSION_SNAPSHOT_REQUIRED';
        err.statusCode = 409;
        throw err;
      }
      const policyStatus = 'APPROVED';
      const policyNotes = null;

      // Exact Decimal Calculations
      // commission_amount = exactMultiplyRound(grossAmount, commissionPercent / 100, 2)
      const commissionRateDecimal = (Number(commissionPercent) / 100).toFixed(4);
      const commissionAmount = exactDecimal.exactMultiplyRound(grossAmount.toString(), commissionRateDecimal, 2);

      // net_payable_amount = gross + deliveryFee - commission
      const grossAndDelivery = exactDecimal.exactDecimalSum([grossAmount.toString(), deliveryFeeAmount.toString()], 2);
      const netPayable = exactSub(grossAndDelivery, commissionAmount.toString(), 2);

      const payableCode = `SPAY-${order.order_code.slice(-8)}-${Date.now().toString().slice(-4)}`;

      // Initial status: ACCRUED (or ON_HOLD if active exceptions exist)
      let initialStatus = 'ACCRUED';
      let heldAmount = '0.00';
      let availableAmount = netPayable;

      if (order.fulfillment_status === 'EXCEPTION' || order.order_status === 'DISPUTED') {
        initialStatus = 'ON_HOLD';
        heldAmount = netPayable;
        availableAmount = '0.00';
      }

      const [payableInsert] = await connection.query(
        `INSERT INTO supplier_payables (
          payable_code, order_id, supplier_id, payment_id,
          gross_amount, delivery_fee_amount, commission_rate_percent, commission_amount,
          net_payable_amount, refund_deduction_amount, held_amount, available_amount,
          disbursed_amount, currency, status, policy_status, policy_notes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0.00, ?, ?, 0.00, 'PKR', ?, ?, ?, NOW())`,
        [
          payableCode,
          order.id,
          order.supplier_id,
          payment.id,
          grossAmount,
          deliveryFeeAmount,
          commissionPercent,
          commissionAmount,
          netPayable,
          heldAmount,
          availableAmount,
          initialStatus,
          policyStatus,
          policyNotes
        ]
      );

      const payableId = payableInsert.insertId;

      // Log Audit Event
      await this._logAuditEvent(connection, {
        orderId: order.id,
        paymentId: payment.id,
        entityType: 'SUPPLIER_PAYABLE',
        entityId: payableId,
        eventType: 'PAYABLE_ACCRUED',
        actorRole: actor.role || 'SYSTEM',
        actorId: actor.id || 1,
        fromStatus: null,
        toStatus: initialStatus,
        amountDelta: netPayable,
        notes: `Accrued net payable: PKR ${netPayable} (Gross: ${grossAmount}, Delivery: ${deliveryFeeAmount}, Commission: ${commissionAmount})`
      });

      const [createdRows] = await connection.query('SELECT * FROM supplier_payables WHERE id = ?', [payableId]);

      if (!isExternalTx) {
        await connection.commit();
      }

      return {
        success: true,
        message: 'Supplier payable successfully accrued',
        data: { payable: createdRows[0] }
      };

    } catch (err) {
      if (!isExternalTx) {
        await connection.rollback();
      }
      throw err;
    } finally {
      if (!isExternalTx) {
        connection.release();
      }
    }
  }

  // ===========================================================================
  // 2. FINANCIAL HOLDS MANAGEMENT
  // ===========================================================================

  /**
   * Places a financial hold against a supplier payable.
   */
  async placeFinancialHold({
    orderId,
    disputeId = null,
    amount,
    reason,
    notes = null,
    actor
  }) {
    if (!amount || Number(amount) <= 0) {
      const err = new Error('Hold amount must be a positive number');
      err.code = 'INVALID_HOLD_AMOUNT';
      err.statusCode = 400;
      throw err;
    }

    const connection = await db.getConnection();
    await connection.beginTransaction();

    try {
      // 1. Lock and fetch supplier payable
      const [payables] = await connection.query(
        `SELECT * FROM supplier_payables WHERE order_id = ? FOR UPDATE`,
        [orderId]
      );

      if (payables.length === 0) {
        const err = new Error('No supplier payable found for order');
        err.code = 'PAYABLE_NOT_FOUND';
        err.statusCode = 404;
        throw err;
      }

      const payable = payables[0];
      const holdAmountStr = exactDecimal.toCanonical(amount, 2);

      // Validate hold amount does not exceed net payable
      const maxPossibleHold = exactSub(
        payable.net_payable_amount.toString(),
        payable.refund_deduction_amount.toString(),
        2
      );

      const currentHeld = payable.held_amount.toString();
      const newTotalHeld = exactDecimal.exactDecimalSum([currentHeld, holdAmountStr], 2);

      if (Number(newTotalHeld) > Number(maxPossibleHold)) {
        const err = new Error(`Requested hold exceeds maximum available payable entitlement. Current held: ${currentHeld}, Requested: ${holdAmountStr}, Max: ${maxPossibleHold}`);
        err.code = 'HOLD_EXCEEDS_PAYABLE_LIMIT';
        err.statusCode = 422;
        throw err;
      }

      const newAvailable = exactSub(maxPossibleHold, newTotalHeld, 2);
      const newStatus = Number(newAvailable) === 0 ? 'ON_HOLD' : 'PARTIALLY_HELD';

      const holdCode = `HOLD-${orderId}-${Date.now().toString().slice(-6)}`;
      let placedRole = actor.role || 'SYSTEM';
      if (['ADMIN', 'SUPER_ADMIN', 'FINANCE_ADMIN', 'OPERATIONS_ADMIN', 'VERIFICATION_ADMIN', 'SUPPORT_ADMIN'].includes(placedRole)) {
        placedRole = 'ADMIN';
      } else if (placedRole !== 'SYSTEM') {
        placedRole = 'ADMIN';
      }

      const [holdInsert] = await connection.query(
        `INSERT INTO financial_holds (
          hold_code, order_id, supplier_payable_id, dispute_id,
          hold_amount, currency, reason, status, placed_by_role,
          placed_by_id, notes, created_at
        ) VALUES (?, ?, ?, ?, ?, 'PKR', ?, 'ACTIVE', ?, ?, ?, NOW())`,
        [
          holdCode,
          orderId,
          payable.id,
          disputeId,
          holdAmountStr,
          reason,
          placedRole,
          actor.id,
          notes
        ]
      );

      const holdId = holdInsert.insertId;

      // Update payable balances
      await connection.query(
        `UPDATE supplier_payables
         SET held_amount = ?, available_amount = ?, status = ?, updated_at = NOW()
         WHERE id = ?`,
        [newTotalHeld, newAvailable, newStatus, payable.id]
      );

      // Audit
      await this._logAuditEvent(connection, {
        orderId,
        paymentId: payable.payment_id,
        entityType: 'FINANCIAL_HOLD',
        entityId: holdId,
        eventType: 'FINANCIAL_HOLD_PLACED',
        actorRole: actor.role,
        actorId: actor.id,
        fromStatus: null,
        toStatus: 'ACTIVE',
        amountDelta: holdAmountStr,
        notes: `Placed financial hold of PKR ${holdAmountStr} for reason: ${reason}`
      });

      await connection.commit();

      const [createdHold] = await connection.query('SELECT * FROM financial_holds WHERE id = ?', [holdId]);

      return {
        success: true,
        message: 'Financial hold placed successfully',
        data: {
          hold: createdHold[0],
          payable_held_amount: newTotalHeld,
          payable_available_amount: newAvailable
        }
      };

    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }
  }

  /**
   * Releases an active financial hold (Admin only).
   */
  async releaseFinancialHold({ holdId, notes = null, actor }) {
    if (!isAdminRole(actor.role)) {
      const err = new Error('Financial holds can only be released by administrators');
      err.code = 'UNAUTHORIZED_ROLE';
      err.statusCode = 403;
      throw err;
    }

    const connection = await db.getConnection();
    await connection.beginTransaction();

    try {
      const [holds] = await connection.query(
        `SELECT * FROM financial_holds WHERE id = ? FOR UPDATE`,
        [holdId]
      );

      if (holds.length === 0) {
        const err = new Error('Financial hold record not found');
        err.code = 'HOLD_NOT_FOUND';
        err.statusCode = 404;
        throw err;
      }

      const hold = holds[0];

      if (hold.status !== 'ACTIVE') {
        const err = new Error(`Cannot release non-active financial hold. Current status: ${hold.status}`);
        err.code = 'HOLD_NOT_ACTIVE';
        err.statusCode = 422;
        throw err;
      }

      // Lock supplier payable
      const [payables] = await connection.query(
        `SELECT sp.*, o.fulfillment_status
         FROM supplier_payables sp
         JOIN orders o ON sp.order_id = o.id
         WHERE sp.id = ? FOR UPDATE`,
        [hold.supplier_payable_id]
      );

      if (payables.length === 0) {
        const err = new Error('Associated supplier payable not found');
        err.code = 'PAYABLE_NOT_FOUND';
        err.statusCode = 404;
        throw err;
      }

      const payable = payables[0];

      // Update Hold
      await connection.query(
        `UPDATE financial_holds
         SET status = 'RELEASED', released_by_id = ?, released_at = NOW(), notes = CONCAT_WS(' | ', notes, ?), updated_at = NOW()
         WHERE id = ?`,
        [actor.id, notes, holdId]
      );

      // Re-calculate payable balances
      const holdAmountStr = hold.hold_amount.toString();
      const currentHeld = payable.held_amount.toString();
      const newHeld = exactSub(currentHeld, holdAmountStr, 2);

      const maxEntitlement = exactSub(
        payable.net_payable_amount.toString(),
        payable.refund_deduction_amount.toString(),
        2
      );
      const newAvailable = exactSub(maxEntitlement, newHeld, 2);

      // Check new status
      let newPayableStatus = payable.status;
      if (Number(newHeld) === 0) {
        if (payable.fulfillment_status === 'BUYER_CONFIRMED' || payable.fulfillment_status === 'COMPLETED') {
          newPayableStatus = 'ELIGIBLE_FOR_DISBURSEMENT';
        } else {
          newPayableStatus = 'ACCRUED';
        }
      } else {
        newPayableStatus = 'PARTIALLY_HELD';
      }

      await connection.query(
        `UPDATE supplier_payables
         SET held_amount = ?, available_amount = ?, status = ?, updated_at = NOW()
         WHERE id = ?`,
        [newHeld, newAvailable, newPayableStatus, payable.id]
      );

      // Audit
      await this._logAuditEvent(connection, {
        orderId: hold.order_id,
        paymentId: payable.payment_id,
        entityType: 'FINANCIAL_HOLD',
        entityId: holdId,
        eventType: 'FINANCIAL_HOLD_RELEASED',
        actorRole: actor.role,
        actorId: actor.id,
        fromStatus: 'ACTIVE',
        toStatus: 'RELEASED',
        amountDelta: holdAmountStr,
        notes: `Released financial hold of PKR ${holdAmountStr}. Reason: ${notes || 'Admin approved release'}`
      });

      await connection.commit();

      return {
        success: true,
        message: 'Financial hold released successfully',
        data: {
          hold_id: holdId,
          status: 'RELEASED',
          payable_held_amount: newHeld,
          payable_available_amount: newAvailable,
          payable_status: newPayableStatus
        }
      };

    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }
  }

  // ===========================================================================
  // 3. REFUND ASSESSMENT & APPROVAL
  // ===========================================================================

  /**
   * Assesses and records a refund obligation.
   * Derives claim amounts strictly from server locked unit prices.
   */
  async assessRefundObligation({
    orderId,
    disputeId = null,
    disputedQuantity = null,
    refundType = 'PARTIAL',
    reason,
    actor,
    idempotencyKey = null
  }) {
    const connection = await db.getConnection();
    await connection.beginTransaction();

    try {
      // 1. Lock and fetch order and payment
      const [orders] = await connection.query(
        `SELECT o.*, p.id AS payment_row_id, p.amount AS captured_amount, p.status AS payment_row_status
         FROM orders o
         JOIN payments p ON p.order_id = o.id
         WHERE o.id = ? AND p.status = 'PAID'
         ORDER BY p.id DESC LIMIT 1 FOR UPDATE`,
        [orderId]
      );

      if (orders.length === 0) {
        const err = new Error('No confirmed paid order found for refund assessment');
        err.code = 'PAID_ORDER_NOT_FOUND';
        err.statusCode = 404;
        throw err;
      }

      const order = orders[0];

      // Authorization: Buyer can only assess for own order; Supplier cannot assess refunds
      if (actor.role === 'BUYER' && order.buyer_id !== actor.id) {
        const err = new Error('Access denied: You do not own this order');
        err.code = 'FORBIDDEN';
        err.statusCode = 403;
        throw err;
      }

      if (actor.role === 'SUPPLIER') {
        const err = new Error('Suppliers are strictly prohibited from assessing or approving refunds');
        err.code = 'UNAUTHORIZED_ROLE';
        err.statusCode = 403;
        throw err;
      }

      // Idempotency lookup comes before duplicate-dispute rejection, so an
      // identical network retry returns the original obligation instead of 409.
      if (idempotencyKey) {
        const [previous] = await connection.query(
          'SELECT * FROM refund_obligations WHERE idempotency_key=? FOR UPDATE',
          [idempotencyKey]
        );
        if (previous.length) {
          if (Number(previous[0].order_id)!==Number(orderId) ||
              Number(previous[0].buyer_id)!==Number(order.buyer_id) ||
              (previous[0].dispute_id == null ? null : Number(previous[0].dispute_id)) !==
                (disputeId == null ? null : Number(disputeId)) ||
              previous[0].refund_type !== refundType ||
              ((previous[0].disputed_quantity == null || disputedQuantity == null)
                ? previous[0].disputed_quantity != disputedQuantity
                : !exactDecimal.exactDecimalEquals(
                    String(previous[0].disputed_quantity), String(disputedQuantity), 2
                  ))) {
            const err = new Error('Idempotency key was already used for a different refund request');
            err.code = 'REFUND_IDEMPOTENCY_CONFLICT';
            err.statusCode = 409;
            throw err;
          }
          await connection.commit();
          return {success:true,message:'Idempotent replay: Refund assessment already recorded',
            data:{refund:previous[0]}};
        }
      }

      // A buyer must not invent a partial monetary refund independent of a
      // real owned delivery dispute. The discrepancy service records evidence;
      // refund entitlement is separately assessed and remains non-executable.
      if (refundType === 'PARTIAL' && actor.role === 'BUYER') {
        if (!Number.isSafeInteger(Number(disputeId)) || Number(disputeId) <= 0) {
          const err = new Error('A linked dispute is mandatory for buyer partial refunds');
          err.code = 'PARTIAL_REFUND_DISPUTE_REQUIRED';
          err.statusCode = 409;
          throw err;
        }
      }
      if (refundType === 'PARTIAL' && disputeId !== null && disputeId !== undefined) {
        const [linkedDisputes] = await connection.query(
          `SELECT id, order_id, buyer_id, disputed_quantity, status
           FROM order_disputes WHERE id=? AND order_id=? FOR UPDATE`,
          [disputeId, orderId]
        );
        if (linkedDisputes.length !== 1 ||
            Number(linkedDisputes[0].buyer_id) !== Number(order.buyer_id)) {
          const err = new Error('Refund references an invalid or unrelated buyer dispute');
          err.code = 'REFUND_DISPUTE_MISMATCH';
          err.statusCode = 403;
          throw err;
        }
        const linked = linkedDisputes[0];
        if (['RESOLVED_REJECTED', 'CLOSED'].includes(linked.status)) {
          const err = new Error('Refund is not allowed for a closed/rejected dispute');
          err.code = 'REFUND_DISPUTE_NOT_ELIGIBLE';
          err.statusCode = 409;
          throw err;
        }
        if (disputedQuantity === null || disputedQuantity === undefined ||
            !exactDecimal.exactDecimalGte(
              String(linked.disputed_quantity), String(disputedQuantity), 2
            ) || !exactDecimal.exactDecimalGte(String(disputedQuantity), '0.01', 2)) {
          const err = new Error('Refund quantity must be positive and no more than linked disputed quantity');
          err.code = 'REFUND_QUANTITY_EXCEEDS_DISPUTE';
          err.statusCode = 422;
          throw err;
        }
        const [pendingSameDispute] = await connection.query(
          `SELECT id FROM refund_obligations
           WHERE order_id=? AND dispute_id=?
             AND status IN ('REQUESTED','UNDER_REVIEW','APPROVED',
               'AWAITING_EXTERNAL_EXECUTION','EXTERNAL_PROCESSING','CONFIRMED')
           LIMIT 1 FOR UPDATE`,
          [orderId, disputeId]
        );
        if (pendingSameDispute.length) {
          const err = new Error('A refund obligation already exists for this dispute; reconcile it before further assessments');
          err.code = 'REFUND_ALREADY_ASSESSED_FOR_DISPUTE';
          err.statusCode = 409;
          throw err;
        }
      }

      // Check existing approved/confirmed refunds to prevent over-refunding
      const [existingRefunds] = await connection.query(
        `SELECT SUM(total_refund_amount) AS total_refunded
         FROM refund_obligations
         WHERE order_id = ? AND status IN ('APPROVED', 'CONFIRMED', 'AWAITING_EXTERNAL_EXECUTION', 'EXTERNAL_PROCESSING')`,
        [orderId]
      );

      const alreadyRefunded = existingRefunds[0]?.total_refunded || '0.00';
      const remainingRefundable = exactSub(
        order.captured_amount.toString(),
        alreadyRefunded.toString(),
        2
      );

      if (Number(remainingRefundable) <= 0) {
        const err = new Error('Order is already fully refunded; no refundable balance remains');
        err.code = 'ORDER_ALREADY_FULLY_REFUNDED';
        err.statusCode = 422;
        throw err;
      }

      // Determine assessed refund amount
      let assessedItemAmount = '0.00';
      let feeRefundAmount = '0.00';

      if (refundType === 'FULL') {
        assessedItemAmount = order.subtotal_amount.toString();
        feeRefundAmount = exactDecimal.exactDecimalSum([
          (order.delivery_fee || 0.00).toString(),
          (order.buyer_platform_fee || 0.00).toString()
        ], 2);
      } else {
        // Procurement awards can contain multiple SKU lines with different
        // prices/units. An aggregate order.unit_price is NOT a defensible
        // basis for a partial refund on any B6 award. Fail closed until a
        // separately approved per-award-line refund allocation exists.
        const [awardLineCounts] = await connection.query(
          `SELECT COUNT(*) AS line_count
           FROM procurement_award_lines al
           JOIN procurement_award_orders ao ON ao.id=al.award_order_id
           WHERE ao.order_id=?`,
          [orderId]
        );
        if (Number(awardLineCounts[0]?.line_count || 0) > 0) {
          const err = new Error('Partial refunds for awarded procurement orders require line-item quantities, verified receipts and itemized contractual prices');
          err.code = 'LINE_ITEM_REFUND_ALLOCATION_REQUIRED';
          err.statusCode = 409;
          throw err;
        }
        // PARTIAL: based on disputed quantity and locked order.unit_price
        if (!disputedQuantity || Number(disputedQuantity) <= 0) {
          const err = new Error('Valid disputed quantity is required for partial refund assessment');
          err.code = 'DISPUTED_QUANTITY_REQUIRED';
          err.statusCode = 400;
          throw err;
        }

        if (Number(disputedQuantity) > Number(order.total_qty)) {
          const err = new Error(`Disputed quantity (${disputedQuantity}) cannot exceed total order quantity (${order.total_qty})`);
          err.code = 'QUANTITY_EXCEEDS_ORDER';
          err.statusCode = 422;
          throw err;
        }

        // Server-calculated: exactMultiplyRound(qty, unit_price, 2)
        assessedItemAmount = exactDecimal.exactMultiplyRound(
          disputedQuantity.toString(),
          order.unit_price.toString(),
          2
        );
      }

      const totalRefundAmount = exactDecimal.exactDecimalSum([assessedItemAmount, feeRefundAmount], 2);

      // Verify not exceeding remaining refundable balance
      if (Number(totalRefundAmount) > Number(remainingRefundable)) {
        const err = new Error(`Assessed refund amount (PKR ${totalRefundAmount}) exceeds remaining refundable balance (PKR ${remainingRefundable})`);
        err.code = 'REFUND_EXCEEDS_CAPTURED_AMOUNT';
        err.statusCode = 422;
        throw err;
      }

      const refundCode = `RFND-${order.order_code.slice(-8)}-${Date.now().toString().slice(-4)}`;
      const initialStatus = isAdminRole(actor.role) ? 'UNDER_REVIEW' : 'REQUESTED';

      const [refundInsert] = await connection.query(
        `INSERT INTO refund_obligations (
          refund_code, order_id, payment_id, buyer_id, dispute_id,
          disputed_quantity, assessed_refund_amount, fee_refund_amount,
          total_refund_amount, currency, refund_type, status,
          external_execution_status, idempotency_key, audit_notes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PKR', ?, ?, 'DISABLED', ?, ?, NOW())`,
        [
          refundCode,
          order.id,
          order.payment_row_id,
          order.buyer_id,
          disputeId,
          disputedQuantity,
          assessedItemAmount,
          feeRefundAmount,
          totalRefundAmount,
          refundType,
          initialStatus,
          idempotencyKey,
          reason
        ]
      );

      const refundId = refundInsert.insertId;

      // Automatically place a financial hold for the refund amount on supplier payable
      const [payables] = await connection.query(
        `SELECT * FROM supplier_payables WHERE order_id = ? FOR UPDATE`,
        [orderId]
      );

      if (payables.length > 0) {
        const payable = payables[0];
        const holdCode = `HOLD-RFND-${refundId}-${Date.now().toString().slice(-4)}`;
        const currentHeld = payable.held_amount.toString();
        const newHeld = exactDecimal.exactDecimalSum([currentHeld, assessedItemAmount], 2);
        const maxEntitlement = exactSub(
          payable.net_payable_amount.toString(),
          payable.refund_deduction_amount.toString(),
          2
        );
        const newAvailable = Number(newHeld) >= Number(maxEntitlement) 
          ? '0.00' 
          : exactSub(maxEntitlement, newHeld, 2);

        await connection.query(
          `INSERT INTO financial_holds (
            hold_code, order_id, supplier_payable_id, dispute_id,
            hold_amount, currency, reason, status, placed_by_role,
            placed_by_id, notes, created_at
          ) VALUES (?, ?, ?, ?, ?, 'PKR', 'ACTIVE_DISPUTE', 'ACTIVE', 'SYSTEM', ?, ?, NOW())`,
          [
            holdCode,
            orderId,
            payable.id,
            disputeId,
            assessedItemAmount,
            actor.id,
            `Auto-hold for pending refund obligation ${refundCode}`
          ]
        );

        await connection.query(
          `UPDATE supplier_payables
           SET held_amount = ?, available_amount = ?, status = 'ON_HOLD', updated_at = NOW()
           WHERE id = ?`,
          [newHeld, newAvailable, payable.id]
        );
      }

      // Audit
      await this._logAuditEvent(connection, {
        orderId: order.id,
        paymentId: order.payment_row_id,
        entityType: 'REFUND_OBLIGATION',
        entityId: refundId,
        eventType: 'REFUND_REQUESTED',
        actorRole: actor.role,
        actorId: actor.id,
        fromStatus: null,
        toStatus: initialStatus,
        amountDelta: totalRefundAmount,
        notes: `Assessed refund obligation: PKR ${totalRefundAmount} (${refundType})`
      });

      await connection.commit();

      const [createdRefund] = await connection.query('SELECT * FROM refund_obligations WHERE id = ?', [refundId]);

      return {
        success: true,
        message: 'Refund obligation successfully assessed',
        data: { refund: createdRefund[0] }
      };

    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }
  }

  /**
   * Approves a refund obligation (Admin only).
   * Deducts from supplier payable and updates internal accounting.
   * External execution remains strictly DISABLED.
   */
  async approveRefundObligation({ refundId, notes = null, actor }) {
    if (!isAdminRole(actor.role)) {
      const err = new Error('Refund approval is strictly restricted to platform administrators');
      err.code = 'UNAUTHORIZED_ROLE';
      err.statusCode = 403;
      throw err;
    }

    const connection = await db.getConnection();
    await connection.beginTransaction();

    try {
      const [refunds] = await connection.query(
        `SELECT r.*, o.order_code
         FROM refund_obligations r
         JOIN orders o ON r.order_id = o.id
         WHERE r.id = ? FOR UPDATE`,
        [refundId]
      );

      if (refunds.length === 0) {
        const err = new Error('Refund obligation record not found');
        err.code = 'REFUND_NOT_FOUND';
        err.statusCode = 404;
        throw err;
      }

      const refund = refunds[0];

      if (!['REQUESTED', 'UNDER_REVIEW'].includes(refund.status)) {
        const err = new Error(`Cannot approve refund in status '${refund.status}'. Expected REQUESTED or UNDER_REVIEW.`);
        err.code = 'INVALID_REFUND_STATUS';
        err.statusCode = 422;
        throw err;
      }

      // Lock supplier payable
      const [payables] = await connection.query(
        `SELECT * FROM supplier_payables WHERE order_id = ? FOR UPDATE`,
        [refund.order_id]
      );

      if (payables.length > 0) {
        const payable = payables[0];

        // Deduct approved refund amount from supplier net payable
        const refundItemAmount = refund.assessed_refund_amount.toString();
        const currentDeductions = payable.refund_deduction_amount.toString();
        const newDeductions = exactDecimal.exactDecimalSum([currentDeductions, refundItemAmount], 2);

        // Forfeit the auto-hold
        const [holds] = await connection.query(
          `SELECT id FROM financial_holds 
           WHERE order_id = ? AND supplier_payable_id = ? AND status = 'ACTIVE' LIMIT 1 FOR UPDATE`,
          [refund.order_id, payable.id]
        );

        if (holds.length > 0) {
          await connection.query(
            `UPDATE financial_holds SET status = 'FORFEITED_TO_REFUND', updated_at = NOW() WHERE id = ?`,
            [holds[0].id]
          );
        }

        const currentHeld = payable.held_amount.toString();
        const newHeld = Number(currentHeld) >= Number(refundItemAmount)
          ? exactSub(currentHeld, refundItemAmount, 2)
          : '0.00';

        const maxEntitlement = exactSub(
          payable.net_payable_amount.toString(),
          newDeductions,
          2
        );
        const newAvailable = Number(newHeld) >= Number(maxEntitlement)
          ? '0.00'
          : exactSub(maxEntitlement, newHeld, 2);

        await connection.query(
          `UPDATE supplier_payables
           SET refund_deduction_amount = ?, held_amount = ?, available_amount = ?, updated_at = NOW()
           WHERE id = ?`,
          [newDeductions, newHeld, newAvailable, payable.id]
        );
      }

      // Update Refund Status: APPROVED (External execution remains DISABLED)
      await connection.query(
        `UPDATE refund_obligations
         SET status = 'APPROVED', approved_by = ?, approved_at = NOW(),
             audit_notes = CONCAT_WS(' | ', audit_notes, ?),
             updated_at = NOW()
         WHERE id = ?`,
        [actor.id, notes, refundId]
      );

      // Audit
      await this._logAuditEvent(connection, {
        orderId: refund.order_id,
        paymentId: refund.payment_id,
        entityType: 'REFUND_OBLIGATION',
        entityId: refundId,
        eventType: 'REFUND_APPROVED',
        actorRole: actor.role,
        actorId: actor.id,
        fromStatus: refund.status,
        toStatus: 'APPROVED',
        amountDelta: refund.total_refund_amount.toString(),
        notes: `Admin approved refund obligation of PKR ${refund.total_refund_amount}. External execution remains DISABLED.`
      });

      await connection.commit();

      const [updatedRefund] = await connection.query('SELECT * FROM refund_obligations WHERE id = ?', [refundId]);

      return {
        success: true,
        message: 'Refund obligation approved. Recorded internally; external execution disabled.',
        data: { refund: updatedRefund[0] }
      };

    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }
  }

  /**
   * Confirms a manually executed external refund (e.g. from Safepay dashboard).
   * Requires authoritative external reference and admin role.
   */
  async recordManualConfirmedRefund({ actor }) {
    if (!actor || !actor.id || !isFinancialAdminRole(actor.role)) {
      const err = new Error('Finance administrator required for refund verification');
      err.code = 'UNAUTHORIZED_ROLE';
      err.statusCode = 403;
      throw err;
    }
    // An administrator-provided reference is NOT cryptographic Safepay evidence.
    // Do not mark payment/refund confirmed without verified provider callback.
    const err = new Error('Safepay provider refund confirmation is required; manual references cannot confirm refunded money');
    err.code = 'PROVIDER_REFUND_VERIFICATION_REQUIRED';
    err.statusCode = 409;
    throw err;
  }

  // ===========================================================================
  // 4. SUPPLIER DISBURSEMENT PREPARATION & APPROVAL
  // ===========================================================================

  /**
   * Prepares a supplier disbursement instruction.
   * Validates supplier eligibility, buyer confirmed receipt, and hold-free balances.
   * External payout execution is strictly DISABLED.
   */
  async prepareSupplierDisbursement({
    payableId,
    beneficiaryTitle,
    beneficiaryIban,
    beneficiaryBankCode = null,
    actor,
    idempotencyKey = null
  }) {
    if (!beneficiaryTitle || String(beneficiaryTitle).trim().length < 3) {
      const err = new Error('Beneficiary title is required (minimum 3 characters)');
      err.code = 'INVALID_BENEFICIARY_TITLE';
      err.statusCode = 400;
      throw err;
    }

    const cleanIban = String(beneficiaryIban || '').replace(/\s+/g, '').toUpperCase();
    if (!cleanIban.startsWith('PK') || cleanIban.length !== 24) {
      const err = new Error('Valid 24-character Pakistani IBAN starting with PK is required');
      err.code = 'INVALID_IBAN';
      err.statusCode = 400;
      throw err;
    }

    const connection = await db.getConnection();
    await connection.beginTransaction();

    try {
      // 1. Lock and fetch supplier payable with order & supplier profile
      const [payables] = await connection.query(
        `SELECT sp.*, o.order_code, o.pool_id, o.fulfillment_status, o.order_status,
                u.is_verified AS supplier_user_verified,
                prof.verification_status AS supplier_profile_status
         FROM supplier_payables sp
         JOIN orders o ON sp.order_id = o.id
         JOIN users u ON sp.supplier_id = u.id
         LEFT JOIN supplier_profiles prof ON prof.supplier_id = sp.supplier_id
         WHERE sp.id = ? FOR UPDATE`,
        [payableId]
      );

      if (payables.length === 0) {
        const err = new Error('Supplier payable not found');
        err.code = 'PAYABLE_NOT_FOUND';
        err.statusCode = 404;
        throw err;
      }

      const payable = payables[0];

      // Supplier Affirmative Verification Invariant
      if (!payable.supplier_user_verified || payable.supplier_profile_status !== 'VERIFIED') {
        const err = new Error('Supplier must be affirmatively verified before preparing disbursement');
        err.code = 'SUPPLIER_NOT_VERIFIED';
        err.statusCode = 403;
        throw err;
      }

      // Fulfillment must be BUYER_CONFIRMED or COMPLETED
      if (!['BUYER_CONFIRMED', 'COMPLETED'].includes(payable.fulfillment_status)) {
        const err = new Error(`Order fulfillment is '${payable.fulfillment_status}'. Disbursement requires BUYER_CONFIRMED or COMPLETED.`);
        err.code = 'ORDER_NOT_BUYER_CONFIRMED';
        err.statusCode = 422;
        throw err;
      }

      // Cannot disburse if active holds exist
      if (Number(payable.held_amount) > 0) {
        const err = new Error(`Cannot prepare disbursement while active financial holds exist (Held: PKR ${payable.held_amount})`);
        err.code = 'PAYABLE_HAS_ACTIVE_HOLDS';
        err.statusCode = 422;
        throw err;
      }

      // Available amount check
      const availableAmount = payable.available_amount.toString();
      if (Number(availableAmount) <= 0) {
        const err = new Error('No available funds remaining for disbursement on this payable');
        err.code = 'ZERO_AVAILABLE_FUNDS';
        err.statusCode = 422;
        throw err;
      }

      // Phase 3 Cohort Escrow Hold Gate: If order belongs to a Pool, verify ALL cohort
      // payments are PAID and ALL non-refunded deliveries are BUYER_CONFIRMED/COMPLETED.
      if (payable.pool_id) {
        const [cohortOrders] = await connection.query(
          `SELECT id, order_code, payment_status, order_status, fulfillment_status
           FROM orders
           WHERE pool_id = ? AND order_status <> 'CANCELLED'`,
          [payable.pool_id]
        );
        const unpaidOrders = cohortOrders.filter(
          (o) => !['PAID', 'REFUNDED'].includes(o.payment_status)
        );
        if (unpaidOrders.length > 0) {
          const err = new Error(
            `Admin escrow hold active: ${unpaidOrders.length} cohort order(s) in this pool have not completed payment yet.`
          );
          err.code = 'COHORT_PAYMENTS_INCOMPLETE';
          err.statusCode = 422;
          throw err;
        }
        const [unconvertedRes] = await connection.query(
          `SELECT COUNT(*) AS cnt
           FROM reservations r
           LEFT JOIN orders o ON o.reservation_id = r.id AND o.order_status <> 'CANCELLED'
           WHERE r.pool_id = ? AND r.status = 'CONFIRMED' AND o.id IS NULL`,
          [payable.pool_id]
        );
        if (Number(unconvertedRes[0]?.cnt || 0) > 0) {
          const err = new Error(
            'Admin escrow hold active: one or more confirmed buyer commitments in this pool have not completed order payment yet.'
          );
          err.code = 'COHORT_PAYMENTS_INCOMPLETE';
          err.statusCode = 422;
          throw err;
        }
        const unconfirmedDeliveries = cohortOrders.filter(
          (o) => o.payment_status !== 'REFUNDED' && !['BUYER_CONFIRMED', 'COMPLETED'].includes(o.fulfillment_status)
        );
        if (unconfirmedDeliveries.length > 0) {
          const err = new Error(
            `Admin escrow hold active: ${unconfirmedDeliveries.length} order(s) in this pool are awaiting buyer delivery confirmation or failed-delivery refund resolution.`
          );
          err.code = 'COHORT_DELIVERIES_INCOMPLETE';
          err.statusCode = 422;
          throw err;
        }
      }

      // Check idempotency if key provided
      if (idempotencyKey) {
        const [existingIdem] = await connection.query(
          `SELECT * FROM supplier_disbursement_instructions WHERE idempotency_key = ?`,
          [idempotencyKey]
        );
        if (existingIdem.length > 0) {
          await connection.commit();
          return {
            success: true,
            message: 'Idempotent replay: Disbursement instruction already prepared',
            data: { disbursement: existingIdem[0] }
          };
        }
      }

      // Prevent duplicate active disbursements for the same payable
      const [existingDisb] = await connection.query(
        `SELECT id, disbursement_code, status FROM supplier_disbursement_instructions
         WHERE supplier_payable_id = ? AND status IN ('PREPARED', 'APPROVED', 'CONFIRMED')
         LIMIT 1`,
        [payableId]
      );
      if (existingDisb.length > 0) {
        const err = new Error(`Disbursement ${existingDisb[0].disbursement_code} (${existingDisb[0].status}) already exists for this payable.`);
        err.code = 'DISBURSEMENT_ALREADY_EXISTS';
        err.statusCode = 409;
        throw err;
      }

      const disbursementCode = `DISB-${payable.order_code.slice(-8)}-${Date.now().toString().slice(-4)}`;

      const [disbInsert] = await connection.query(
        `INSERT INTO supplier_disbursement_instructions (
          disbursement_code, supplier_id, supplier_payable_id, order_id,
          beneficiary_title, beneficiary_iban, beneficiary_bank_code,
          amount, currency, status, external_execution_status, idempotency_key,
          prepared_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PKR', 'PREPARED', 'DISABLED', ?, ?, NOW())`,
        [
          disbursementCode,
          payable.supplier_id,
          payable.id,
          payable.order_id,
          beneficiaryTitle.trim(),
          cleanIban,
          beneficiaryBankCode,
          availableAmount,
          idempotencyKey,
          actor.id
        ]
      );

      const disbId = disbInsert.insertId;

      // Update payable status to DISBURSEMENT_PREPARED
      await connection.query(
        `UPDATE supplier_payables
         SET status = 'DISBURSEMENT_PREPARED', updated_at = NOW()
         WHERE id = ?`,
        [payable.id]
      );

      // Audit
      await this._logAuditEvent(connection, {
        orderId: payable.order_id,
        paymentId: payable.payment_id,
        entityType: 'DISBURSEMENT',
        entityId: disbId,
        eventType: 'DISBURSEMENT_PREPARED',
        actorRole: actor.role,
        actorId: actor.id,
        fromStatus: null,
        toStatus: 'PREPARED',
        amountDelta: availableAmount,
        notes: `Prepared disbursement instruction of PKR ${availableAmount} to IBAN ${cleanIban.slice(0, 4)}...${cleanIban.slice(-4)}. External execution DISABLED.`
      });

      await connection.commit();

      const [createdDisb] = await connection.query('SELECT * FROM supplier_disbursement_instructions WHERE id = ?', [disbId]);

      return {
        success: true,
        message: 'Supplier disbursement instruction successfully prepared (External execution disabled)',
        data: { disbursement: createdDisb[0] }
      };

    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }
  }

  /**
   * Approves a prepared supplier disbursement (Admin only).
   * External execution remains strictly DISABLED.
   */
  async approveSupplierDisbursement({ disbursementId, notes = null, actor }) {
    if (!isAdminRole(actor.role)) {
      const err = new Error('Disbursement approval is strictly restricted to platform administrators');
      err.code = 'UNAUTHORIZED_ROLE';
      err.statusCode = 403;
      throw err;
    }

    const connection = await db.getConnection();
    await connection.beginTransaction();

    try {
      const [disbursements] = await connection.query(
        `SELECT d.*, sp.order_id, sp.payment_id
         FROM supplier_disbursement_instructions d
         JOIN supplier_payables sp ON d.supplier_payable_id = sp.id
         WHERE d.id = ? FOR UPDATE`,
        [disbursementId]
      );

      if (disbursements.length === 0) {
        const err = new Error('Disbursement instruction record not found');
        err.code = 'DISBURSEMENT_NOT_FOUND';
        err.statusCode = 404;
        throw err;
      }

      const disb = disbursements[0];

      if (disb.status !== 'PREPARED') {
        const err = new Error(`Cannot approve disbursement in status '${disb.status}'. Expected PREPARED.`);
        err.code = 'DISBURSEMENT_NOT_PREPARED';
        err.statusCode = 422;
        throw err;
      }

      await connection.query(
        `UPDATE supplier_disbursement_instructions
         SET status = 'APPROVED', approved_by = ?, approved_at = NOW(),
             audit_notes = CONCAT_WS(' | ', audit_notes, ?),
             updated_at = NOW()
         WHERE id = ?`,
        [actor.id, notes, disbursementId]
      );

      // Audit
      await this._logAuditEvent(connection, {
        orderId: disb.order_id,
        paymentId: disb.payment_id,
        entityType: 'DISBURSEMENT',
        entityId: disbursementId,
        eventType: 'DISBURSEMENT_APPROVED',
        actorRole: actor.role,
        actorId: actor.id,
        fromStatus: 'PREPARED',
        toStatus: 'APPROVED',
        amountDelta: disb.amount.toString(),
        notes: `Admin approved disbursement instruction of PKR ${disb.amount}. External execution remains DISABLED.`
      });

      await connection.commit();

      const [updatedDisb] = await connection.query('SELECT * FROM supplier_disbursement_instructions WHERE id = ?', [disbursementId]);

      return {
        success: true,
        message: 'Disbursement instruction approved. External execution remains disabled.',
        data: { disbursement: updatedDisb[0] }
      };

    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }
  }

  // ===========================================================================
  // 5. PROVIDER SETTLEMENT RECONCILIATION
  // ===========================================================================

  /**
   * Reconciles a Safepay provider settlement batch (e.g. from settlement CSV or API).
   */
  async reconcileProviderSettlementBatch({ actor }) {
    if (!actor || !actor.id || !isFinancialAdminRole(actor.role)) {
      const err = new Error('Only finance administrators may verify provider settlement');
      err.code = 'UNAUTHORIZED_ROLE';
      err.statusCode = 403;
      throw err;
    }
    // Matching an admin-supplied gross/fee/net arithmetic statement is NOT
    // proof of funds received from Safepay. Keep this disabled until there is
    // a merchant-authenticated provider settlement artifact to reconcile.
    const err = new Error('Authenticated provider settlement evidence is required');
    err.code = 'PROVIDER_SETTLEMENT_EVIDENCE_REQUIRED';
    err.statusCode = 409;
    throw err;
  }

  // ===========================================================================
  // 6. READ MODELS & QUERY METHODS
  // ===========================================================================

  /**
   * Retrieves buyer's refund obligations.
   */
  async getBuyerRefunds({ buyerId, orderId = null, page = 1, limit = 20 }) {
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    const offset = (pageNum - 1) * limitNum;

    let query = `SELECT r.*, o.order_code FROM refund_obligations r JOIN orders o ON r.order_id = o.id WHERE r.buyer_id = ?`;
    const params = [buyerId];

    if (orderId) {
      query += ` AND r.order_id = ?`;
      params.push(orderId);
    }

    query += ` ORDER BY r.id DESC LIMIT ? OFFSET ?`;
    params.push(limitNum, offset);

    const [rows] = await db.query(query, params);
    return { refunds: rows, page: pageNum, limit: limitNum };
  }

  /**
   * Retrieves supplier's payables.
   */
  async getSupplierPayables({ supplierId, status = null, page = 1, limit = 20 }) {
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    const offset = (pageNum - 1) * limitNum;

    let query = `SELECT sp.*, o.order_code, o.fulfillment_status, o.order_status,
                      sdi.disbursement_code, sdi.status AS disbursement_status,
                      sdi.amount AS disbursement_amount, sdi.approved_at AS disbursement_approved_at
               FROM supplier_payables sp
               JOIN orders o ON sp.order_id = o.id
               LEFT JOIN supplier_disbursement_instructions sdi
                 ON sdi.id = (SELECT MAX(id) FROM supplier_disbursement_instructions WHERE supplier_payable_id = sp.id)
               WHERE sp.supplier_id = ?`;
    const params = [supplierId];

    if (status) {
      query += ` AND sp.status = ?`;
      params.push(status);
    }

    query += ` ORDER BY sp.id DESC LIMIT ? OFFSET ?`;
    params.push(limitNum, offset);

    const [rows] = await db.query(query, params);
    const summary = rows.reduce((acc, r) => {
      const net = Number(r.net_payable_amount || 0);
      const held = Number(r.held_amount || 0);
      const avail = Number(r.available_amount || 0);
      const isReleased = ['APPROVED', 'DISBURSED', 'COMPLETED'].includes(r.disbursement_status) || r.status === 'FULLY_DISBURSED';
      acc.total_net_payable_pkr += net;
      acc.held_pkr += held;
      if (isReleased) acc.approved_payout_pkr += Number(r.disbursement_amount || net);
      else acc.available_pkr += avail;
      return acc;
    }, { total_net_payable_pkr: 0, approved_payout_pkr: 0, held_pkr: 0, available_pkr: 0 });
    return { payables: rows, summary, page: pageNum, limit: limitNum };
  }

  /**
   * Retrieves administrative overview of financial records.
   */
  async getAdminFinancialOverview({ orderId = null, page = 1, limit = 20 }) {
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    const offset = (pageNum - 1) * limitNum;

    let pQuery = `SELECT sp.*, o.order_code, u.full_name AS supplier_name FROM supplier_payables sp JOIN orders o ON sp.order_id = o.id JOIN users u ON sp.supplier_id = u.id`;
    const params = [];

    if (orderId) {
      pQuery += ` WHERE sp.order_id = ?`;
      params.push(orderId);
    }

    pQuery += ` ORDER BY sp.id DESC LIMIT ? OFFSET ?`;
    params.push(limitNum, offset);

    const [payables] = await db.query(pQuery, params);
    const [holds] = await db.query(`SELECT * FROM financial_holds ORDER BY id DESC LIMIT 20`);
    const [refunds] = await db.query(`SELECT r.*, o.order_code FROM refund_obligations r JOIN orders o ON r.order_id = o.id ORDER BY r.id DESC LIMIT 20`);
    const [disbursements] = await db.query(`SELECT * FROM supplier_disbursement_instructions ORDER BY id DESC LIMIT 20`);

    return {
      payables,
      holds,
      refunds,
      disbursements,
      page: pageNum,
      limit: limitNum
    };
  }

  /**
   * Retrieves financial audit trail for an entity or order.
   */
  async getFinancialAuditTrail({ entityType = null, entityId = null, orderId = null, page = 1, limit = 50 }) {
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));
    const offset = (pageNum - 1) * limitNum;

    let query = `SELECT * FROM financial_audit_events WHERE 1=1`;
    const params = [];

    if (entityType && entityId) {
      query += ` AND entity_type = ? AND entity_id = ?`;
      params.push(entityType, entityId);
    }
    if (orderId) {
      query += ` AND order_id = ?`;
      params.push(orderId);
    }

    query += ` ORDER BY id DESC LIMIT ? OFFSET ?`;
    params.push(limitNum, offset);

    const [events] = await db.query(query, params);
    return { events, page: pageNum, limit: limitNum };
  }

  async getAdminPoolEscrowOverview() {
    const [poolRows] = await db.query(
      `SELECT DISTINCT p.id, p.pool_code, p.status AS pool_status, p.supplier_id,
              u.business_name AS supplier_name, pr.title AS product_title,
              spf.bank_name, spf.bank_account_title, spf.bank_iban
       FROM pools p
       JOIN orders o ON o.pool_id = p.id
       JOIN users u ON u.id = p.supplier_id
       LEFT JOIN supplier_profiles spf ON spf.supplier_id = p.supplier_id
       LEFT JOIN products pr ON pr.id = p.product_id
       WHERE o.order_status <> 'CANCELLED'
       ORDER BY p.id DESC
       LIMIT 50`
    );

    const ordersByPool = new Map();
    if (poolRows.length > 0) {
    const poolIds = poolRows.map((p) => p.id);
    const [orderRows] = await db.query(
      `SELECT o.id AS order_id, o.order_code, o.pool_id, o.buyer_id, o.total_amount,
              o.payment_status, o.order_status, o.fulfillment_status, o.exception_reason,
              bu.business_name AS buyer_business, bu.full_name AS buyer_name,
              sp.id AS payable_id, sp.status AS payable_status, sp.available_amount, sp.held_amount, sp.disbursed_amount,
              sdi.id AS disbursement_id, sdi.disbursement_code, sdi.status AS disbursement_status
       FROM orders o
       JOIN users bu ON bu.id = o.buyer_id
       LEFT JOIN supplier_payables sp ON sp.order_id = o.id
       LEFT JOIN supplier_disbursement_instructions sdi
         ON sdi.id = (SELECT MAX(id) FROM supplier_disbursement_instructions WHERE supplier_payable_id = sp.id)
       WHERE o.pool_id IN (?) AND o.order_status <> 'CANCELLED'
       ORDER BY o.id ASC`,
      [poolIds]
    );

    for (const row of orderRows) {
      if (!ordersByPool.has(row.pool_id)) ordersByPool.set(row.pool_id, []);
      ordersByPool.get(row.pool_id).push({
        order_id: row.order_id,
        order_code: row.order_code,
        buyer_name: row.buyer_business || row.buyer_name || `Buyer #${row.buyer_id}`,
        total_amount: Number(row.total_amount || 0),
        payment_status: row.payment_status,
        order_status: row.order_status,
        fulfillment_status: row.fulfillment_status,
        exception_reason: row.exception_reason || null,
        payable_id: row.payable_id || null,
        payable_status: row.payable_status || null,
        available_amount: Number(row.available_amount || 0),
        held_amount: Number(row.held_amount || 0),
        disbursed_amount: Number(row.disbursed_amount || 0),
        disbursement_id: row.disbursement_id || null,
        disbursement_code: row.disbursement_code || null,
        disbursement_status: row.disbursement_status || null
      });
    }
    }

    const pools = poolRows.map((p) => {
      const orders = ordersByPool.get(p.id) || [];
      const paidOrders = orders.filter((o) => o.payment_status === 'PAID').length;
      const refundedOrders = orders.filter((o) => o.payment_status === 'REFUNDED').length;
      const confirmedDeliveries = orders.filter((o) => ['BUYER_CONFIRMED', 'COMPLETED'].includes(o.fulfillment_status)).length;
      const exceptionDeliveries = orders.filter((o) => o.fulfillment_status === 'EXCEPTION' || o.order_status === 'DISPUTED').length;
      const totalEscrowHeld = orders
        .filter((o) => o.payment_status === 'PAID')
        .reduce((sum, o) => sum + o.total_amount, 0);

      const allPaid = orders.length > 0 && paidOrders + refundedOrders === orders.length && paidOrders > 0;
      const allConfirmed = orders.length > 0 && orders.every(
        (o) => o.payment_status === 'REFUNDED' || ['BUYER_CONFIRMED', 'COMPLETED'].includes(o.fulfillment_status)
      );

      let blockingReason = null;
      if (!allPaid) blockingReason = 'Waiting for all cohort buyers to complete payment.';
      else if (exceptionDeliveries > 0) blockingReason = 'Failed delivery / dispute must be resolved & refunded first.';
      else if (!allConfirmed) blockingReason = 'Waiting for all buyers to confirm delivery.';

      let decryptedIban = p.bank_iban || null;
      if (decryptedIban) {
        try {
          const encryptionService = require('./encryptionService');
          if (encryptionService.isEncrypted(decryptedIban)) {
            decryptedIban = encryptionService.decrypt(decryptedIban);
          }
        } catch (_) {
          decryptedIban = null;
        }
      }

      return {
        ...p,
        bank_iban: decryptedIban,
        total_orders: orders.length,
        paid_orders: paidOrders,
        refunded_orders: refundedOrders,
        confirmed_deliveries: confirmedDeliveries,
        exception_deliveries: exceptionDeliveries,
        total_escrow_held_pkr: Number(totalEscrowHeld.toFixed(2)),
        can_release_payout: allPaid && allConfirmed && exceptionDeliveries === 0,
        blocking_reason: blockingReason,
        orders
      };
    });

    const [directRows] = await db.query(
      `SELECT o.id AS order_id, o.order_code, o.buyer_id, o.supplier_id, o.total_amount,
              o.payment_status, o.order_status, o.fulfillment_status, o.exception_reason,
              bu.business_name AS buyer_business, bu.full_name AS buyer_name,
              su.business_name AS supplier_name, su.full_name AS supplier_full_name,
              spf.bank_name, spf.bank_account_title, spf.bank_iban,
              sp.id AS payable_id, sp.status AS payable_status, sp.available_amount, sp.held_amount, sp.disbursed_amount,
              sdi.id AS disbursement_id, sdi.disbursement_code, sdi.status AS disbursement_status
       FROM orders o
       JOIN users bu ON bu.id = o.buyer_id
       JOIN users su ON su.id = o.supplier_id
       LEFT JOIN supplier_profiles spf ON spf.supplier_id = o.supplier_id
       LEFT JOIN supplier_payables sp ON sp.order_id = o.id
       LEFT JOIN supplier_disbursement_instructions sdi
         ON sdi.id = (SELECT MAX(id) FROM supplier_disbursement_instructions WHERE supplier_payable_id = sp.id)
       WHERE o.pool_id IS NULL AND o.order_status <> 'CANCELLED'
       ORDER BY o.id DESC
       LIMIT 50`
    );

    const directOrders = directRows.map((row) => {
      const isPaid = row.payment_status === 'PAID';
      const isConfirmed = ['BUYER_CONFIRMED', 'COMPLETED'].includes(row.fulfillment_status);
      const hasException = row.fulfillment_status === 'EXCEPTION' || row.order_status === 'DISPUTED';

      let blockingReason = null;
      if (!isPaid) blockingReason = 'Waiting for buyer to complete payment.';
      else if (hasException) blockingReason = 'Failed delivery / dispute must be resolved & refunded first.';
      else if (!isConfirmed) blockingReason = 'Waiting for buyer to confirm delivery.';

      let decryptedIban = row.bank_iban || null;
      if (decryptedIban) {
        try {
          const encryptionService = require('./encryptionService');
          if (encryptionService.isEncrypted(decryptedIban)) {
            decryptedIban = encryptionService.decrypt(decryptedIban);
          }
        } catch (_) {
          decryptedIban = null;
        }
      }

      return {
        order_id: row.order_id,
        order_code: row.order_code,
        order_source: (String(row.order_code || '').startsWith('MJQ-') || String(row.order_code || '').startsWith('MJC-')) ? 'SOURCING_HUB' : 'FLASH_POOL',
        buyer_name: row.buyer_business || row.buyer_name || `Buyer #${row.buyer_id}`,
        supplier_id: row.supplier_id,
        supplier_name: row.supplier_name || row.supplier_full_name || `Supplier #${row.supplier_id}`,
        bank_name: row.bank_name || null,
        bank_account_title: row.bank_account_title || null,
        bank_iban: decryptedIban,
        total_amount: Number(row.total_amount || 0),
        payment_status: row.payment_status,
        order_status: row.order_status,
        fulfillment_status: row.fulfillment_status,
        exception_reason: row.exception_reason || null,
        payable_id: row.payable_id || null,
        payable_status: row.payable_status || null,
        available_amount: Number(row.available_amount || 0),
        held_amount: Number(row.held_amount || 0),
        disbursed_amount: Number(row.disbursed_amount || 0),
        disbursement_id: row.disbursement_id || null,
        disbursement_code: row.disbursement_code || null,
        disbursement_status: row.disbursement_status || null,
        can_release_payout: isPaid && isConfirmed && !hasException,
        blocking_reason: blockingReason
      };
    });

    return { pools, direct_orders: directOrders };
  }
}

module.exports = new FinancialSettlementService();
