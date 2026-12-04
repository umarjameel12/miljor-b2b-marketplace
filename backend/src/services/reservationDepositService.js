// =============================================================================
// src/services/reservationDepositService.js
// Phase 1: Regular Pool 20% Commitment Deposit & Cancellation Freeze Service
// Reuses safepayAdapter (Safepay V3 sandbox only), reservationDemandPolicy,
// and reservationEventService. Never trusts client-supplied PAID states.
// =============================================================================

const db = require('../config/db');
const safepayAdapter = require('./safepayAdapter');
const reservationEventService = require('./reservationEventService');
const { SQL_ELIGIBLE_DEMAND_CONDITION } = require('./reservationDemandPolicy');

const REGULAR_DEPOSIT_PERCENT = 20.0;
const CANCELLATION_FREEZE_HOURS = 2;

function computeDepositSummary(estimatedSubtotal, poolExpiresAt = null) {
  const subtotal = Number(estimatedSubtotal || 0);
  const depositAmount = Number(((subtotal * REGULAR_DEPOSIT_PERCENT) / 100).toFixed(2));
  let freezeAt = null;
  if (poolExpiresAt) {
    const expMs = new Date(poolExpiresAt).getTime();
    if (Number.isFinite(expMs)) {
      freezeAt = new Date(expMs - CANCELLATION_FREEZE_HOURS * 60 * 60 * 1000);
    }
  }
  return {
    depositPercent: REGULAR_DEPOSIT_PERCENT,
    depositAmount,
    freezeAt
  };
}

function isInsideCancellationFreezeWindow(reservation, now = new Date()) {
  if (!reservation?.freeze_at) return false;
  const freezeMs = new Date(reservation.freeze_at).getTime();
  if (!Number.isFinite(freezeMs)) return false;
  return now.getTime() >= freezeMs;
}

class ReservationDepositService {
  async initiateDepositCheckout({
    reservationId,
    actor,
    idempotencyKey,
    redirectUrl = null,
    cancelUrl = null,
    mockClient = null
  }) {
    if (!reservationId || isNaN(Number(reservationId))) {
      const err = new Error('Valid numeric reservation ID is required');
      err.code = 'INVALID_ID';
      err.statusCode = 400;
      throw err;
    }
    if (!actor || actor.role !== 'BUYER') {
      const err = new Error('Deposit checkout is strictly restricted to BUYER role');
      err.code = 'UNAUTHORIZED_ROLE';
      err.statusCode = 403;
      throw err;
    }
    if (!idempotencyKey || !String(idempotencyKey).trim()) {
      const err = new Error('X-Idempotency-Key is mandatory for deposit checkout');
      err.code = 'MISSING_IDEMPOTENCY_KEY';
      err.statusCode = 400;
      throw err;
    }

    const [rows] = await db.query(
      `SELECT r.*, p.status AS pool_status, p.expires_at AS pool_expires_at, p.pool_code
       FROM reservations r
       JOIN pools p ON r.pool_id = p.id
       WHERE r.id = ?`,
      [Number(reservationId)]
    );

    if (!rows.length) {
      const err = new Error('Reservation not found');
      err.code = 'RESERVATION_NOT_FOUND';
      err.statusCode = 404;
      throw err;
    }
    const resRow = rows[0];

    if (Number(resRow.buyer_id) !== Number(actor.id)) {
      const err = new Error('You do not have permission to pay deposit for this reservation');
      err.code = 'FORBIDDEN';
      err.statusCode = 403;
      throw err;
    }
    if (resRow.deposit_status === 'PAID' || resRow.status === 'RESERVED' || resRow.status === 'CONFIRMED' || resRow.status === 'PAID') {
      const err = new Error('Commitment deposit has already been paid for this reservation');
      err.code = 'DEPOSIT_ALREADY_PAID';
      err.statusCode = 409;
      throw err;
    }
    if (resRow.status !== 'PENDING_DEPOSIT') {
      const err = new Error(`Reservation in '${resRow.status}' status cannot initiate deposit checkout`);
      err.code = 'INVALID_RESERVATION_STATUS';
      err.statusCode = 422;
      throw err;
    }
    if (resRow.pool_status !== 'ACTIVE' || (resRow.pool_expires_at && new Date(resRow.pool_expires_at).getTime() <= Date.now())) {
      const err = new Error('Pool is no longer open for deposit checkout');
      err.code = 'POOL_NOT_OPEN';
      err.statusCode = 422;
      throw err;
    }

    const depositAmount = Number(resRow.deposit_amount || 0);
    if (depositAmount <= 0) {
      const err = new Error('Invalid commitment deposit amount');
      err.code = 'INVALID_DEPOSIT_AMOUNT';
      err.statusCode = 422;
      throw err;
    }

    if (resRow.deposit_tracker_token && resRow.deposit_checkout_url) {
      return {
        is_existing_active: true,
        reservation_id: resRow.id,
        reservation_code: resRow.reservation_code,
        deposit_percent: Number(resRow.deposit_percent),
        deposit_amount: depositAmount,
        tracker_token: resRow.deposit_tracker_token,
        checkout_url: resRow.deposit_checkout_url
      };
    }

    const depOrderCode = `DEP-${resRow.reservation_code}`;
    const tracker = await safepayAdapter.createV3Session({
      amount: depositAmount,
      currency: 'PKR',
      orderCode: depOrderCode,
      mockClient
    });
    const trackerToken = tracker.trackerToken;

    let tbtToken = null;
    try {
      tbtToken = await safepayAdapter.createPassportToken({ mockClient });
    } catch (_) {
      // Non-fatal in mock/sandbox environments without passport endpoint
    }

    const frontendBase = process.env.FRONTEND_URL || 'http://localhost:5173';
    const effectiveRedirectUrl = redirectUrl || `${frontendBase}/pools?deposit_reservation_id=${resRow.id}&beacon=${trackerToken}`;
    const effectiveCancelUrl = cancelUrl || `${frontendBase}/pools?deposit_cancelled=${resRow.id}`;

    const checkoutUrl = safepayAdapter.constructV3CheckoutUrl({
      trackerToken,
      orderCode: depOrderCode,
      tbtToken,
      redirectUrl: effectiveRedirectUrl,
      cancelUrl: effectiveCancelUrl
    });

    await db.query(
      `UPDATE reservations SET deposit_tracker_token = ?, deposit_checkout_url = ?, updated_at = NOW() WHERE id = ? AND status = 'PENDING_DEPOSIT'`,
      [trackerToken, checkoutUrl, resRow.id]
    );

    return {
      is_existing_active: false,
      reservation_id: resRow.id,
      reservation_code: resRow.reservation_code,
      deposit_percent: Number(resRow.deposit_percent),
      deposit_amount: depositAmount,
      tracker_token: trackerToken,
      checkout_url: checkoutUrl
    };
  }

  async reconcileDepositPayment({ reservationId, actor, mockClient = null }) {
    if (!reservationId || isNaN(Number(reservationId))) {
      const err = new Error('Valid numeric reservation ID is required');
      err.code = 'INVALID_ID';
      err.statusCode = 400;
      throw err;
    }
    if (!actor || actor.role !== 'BUYER') {
      const err = new Error('Deposit reconciliation is restricted to BUYER role');
      err.code = 'UNAUTHORIZED_ROLE';
      err.statusCode = 403;
      throw err;
    }

    const [rows] = await db.query(
      `SELECT r.*, p.status AS pool_status, p.expires_at AS pool_expires_at, p.target_qty, p.max_capacity
       FROM reservations r
       JOIN pools p ON r.pool_id = p.id
       WHERE r.id = ?`,
      [Number(reservationId)]
    );

    if (!rows.length) {
      const err = new Error('Reservation not found');
      err.code = 'RESERVATION_NOT_FOUND';
      err.statusCode = 404;
      throw err;
    }
    const resRow = rows[0];

    if (Number(resRow.buyer_id) !== Number(actor.id)) {
      const err = new Error('Forbidden');
      err.code = 'FORBIDDEN';
      err.statusCode = 403;
      throw err;
    }

    if (resRow.deposit_status === 'PAID' && ['RESERVED', 'CONFIRMED', 'PAID'].includes(resRow.status)) {
      return {
        verified: true,
        already_verified: true,
        reservation_id: resRow.id,
        status: resRow.status,
        deposit_status: resRow.deposit_status,
        deposit_amount: Number(resRow.deposit_amount)
      };
    }

    if (!resRow.deposit_tracker_token) {
      const err = new Error('No Safepay deposit session exists for this reservation');
      err.code = 'NO_DEPOSIT_SESSION';
      err.statusCode = 422;
      throw err;
    }

    const trackerResult = await safepayAdapter.fetchTracker(resRow.deposit_tracker_token, {
      apiVersion: 'V3',
      mockClient
    });
    const d = trackerResult?.data || {};
    const state = String(d.state || '').toUpperCase();
    const tx = d.transaction && typeof d.transaction === 'object' ? d.transaction : null;
    const isPaid = state === 'PAID' || (state === 'TRACKER_ENDED' && Boolean(tx));
    const paidAmount = Number(tx?.amount ?? d.amount ?? 0);
    const expectedDeposit = Number(resRow.deposit_amount || 0);

    if (!isPaid || paidAmount + 0.01 < expectedDeposit) {
      return {
        verified: false,
        status: resRow.status,
        deposit_status: resRow.deposit_status,
        provider_state: state || 'PENDING',
        message: 'Safepay has not confirmed the 20% commitment deposit yet.'
      };
    }

    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();

      const [lockedResRows] = await connection.query(
        'SELECT * FROM reservations WHERE id = ? FOR UPDATE',
        [resRow.id]
      );
      const lockedRes = lockedResRows[0];
      if (!lockedRes) {
        const err = new Error('Reservation not found');
        err.statusCode = 404;
        throw err;
      }
      if (lockedRes.deposit_status === 'PAID' && ['RESERVED', 'CONFIRMED', 'PAID'].includes(lockedRes.status)) {
        await connection.commit();
        return {
          verified: true,
          already_verified: true,
          reservation_id: lockedRes.id,
          status: lockedRes.status,
          deposit_status: lockedRes.deposit_status,
          deposit_amount: Number(lockedRes.deposit_amount)
        };
      }

      const [lockedPools] = await connection.query(
        'SELECT id, status, expires_at, target_qty, max_capacity FROM pools WHERE id = ? FOR UPDATE',
        [lockedRes.pool_id]
      );
      const lockedPool = lockedPools[0];
      if (!lockedPool || lockedPool.status !== 'ACTIVE') {
        const err = new Error('Pool is no longer ACTIVE; deposit cannot activate reservation.');
        err.code = 'POOL_NOT_ACTIVE';
        err.statusCode = 409;
        throw err;
      }

      const [aggRows] = await connection.query(
        `SELECT COALESCE(SUM(quantity), 0) AS aggregate_qty FROM reservations WHERE pool_id = ? AND ${SQL_ELIGIBLE_DEMAND_CONDITION}`,
        [lockedRes.pool_id]
      );
      const currentAgg = Number(aggRows[0].aggregate_qty || 0);
      const effectiveCap = lockedPool.max_capacity !== null ? Number(lockedPool.max_capacity) : Number(lockedPool.target_qty);
      if (currentAgg + Number(lockedRes.quantity) > effectiveCap + 0.0001) {
        const err = new Error('Pool capacity was filled while deposit was pending.');
        err.code = 'CAPACITY_EXCEEDED';
        err.statusCode = 409;
        throw err;
      }

      const paymentCode = `PAY-DEP-${lockedRes.reservation_code}-${Date.now().toString().slice(-4)}`;
      const [payInsert] = await connection.query(
        `INSERT INTO payments (
          payment_code, order_id, reservation_id, buyer_id, amount, buyer_fee,
          payment_method, status, escrow_status, transaction_ref, provider_response, paid_at
        ) VALUES (?, NULL, ?, ?, ?, 0.00, 'CARD', 'PAID', 'HELD_IN_ESCROW', ?, ?, NOW())`,
        [
          paymentCode,
          lockedRes.id,
          lockedRes.buyer_id,
          expectedDeposit,
          lockedRes.deposit_tracker_token,
          JSON.stringify(d)
        ]
      );

      await connection.query(
        `UPDATE reservations
         SET status = 'RESERVED', deposit_status = 'PAID', deposit_paid_at = NOW(), deposit_payment_id = ?, updated_at = NOW()
         WHERE id = ?`,
        [payInsert.insertId, lockedRes.id]
      );

      const newAgg = Number((currentAgg + Number(lockedRes.quantity)).toFixed(4));
      await connection.query(
        'UPDATE pools SET current_qty = ?, updated_at = NOW() WHERE id = ?',
        [newAgg, lockedRes.pool_id]
      );

      await reservationEventService.recordEvent({
        event_id: `EVT-DEP-${lockedRes.id}-${Date.now()}`,
        event_type: 'RESERVATION_CREATED',
        pool_id: lockedRes.pool_id,
        reservation_id: lockedRes.id,
        actor_id: actor.id,
        actor_role: 'BUYER',
        idempotency_key: lockedRes.deposit_tracker_token,
        previous_quantity: 0,
        new_quantity: Number(lockedRes.quantity),
        previous_aggregate_demand: currentAgg,
        new_aggregate_demand: newAgg,
        previous_unit_price: Number(lockedRes.unit_price),
        new_unit_price: Number(lockedRes.unit_price),
        event_payload: {
          deposit_percent: Number(lockedRes.deposit_percent),
          deposit_amount: expectedDeposit,
          payment_id: payInsert.insertId,
          tracker_token: lockedRes.deposit_tracker_token,
          milestone: 'DEPOSIT_20_PAID'
        }
      }, connection);

      await connection.commit();
      return {
        verified: true,
        already_verified: false,
        reservation_id: lockedRes.id,
        status: 'RESERVED',
        deposit_status: 'PAID',
        deposit_amount: expectedDeposit,
        payment_id: payInsert.insertId
      };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
}

module.exports = {
  ReservationDepositService: new ReservationDepositService(),
  REGULAR_DEPOSIT_PERCENT,
  CANCELLATION_FREEZE_HOURS,
  computeDepositSummary,
  isInsideCancellationFreezeWindow
};
