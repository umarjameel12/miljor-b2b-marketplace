'use strict';
// =============================================================================
// src/services/subscriptionBillingService.js
// MilJor Phase B11: Safepay Sandbox Subscription Billing & Verified Activation
// Strictly enforces server-side plan pricing, out-of-lock Safepay API calls,
// HMAC-SHA512 webhook verification, exact PKR amount validation, and idempotency.
// =============================================================================

const crypto = require('node:crypto');
const db = require('../config/db');
const safepayAdapter = require('./safepayAdapter');
const exactDecimal = require('./exactDecimal');
const subscriptionEntitlementService = require('./subscriptionEntitlementService');
const notificationService = require('./notificationService');

const PAID_STATES = new Set(['PAID', 'COMPLETED', 'SETTLED', 'SUCCEEDED', 'CAPTURED', 'TRACKER_ENDED']);
const FAILED_STATES = new Set(['FAILED', 'DECLINED', 'VOIDED', 'TRACKER_FAILED']);
const CANCELLED_STATES = new Set(['CANCELLED', 'CANCELED', 'TRACKER_CANCELLED']);
const EXPIRED_STATES = new Set(['EXPIRED', 'TRACKER_EXPIRED']);
const REFUND_CONFIRMED_STATES = new Set(['TRACKER_REFUNDED', 'REFUNDED', 'REFUND_COMPLETED', 'REFUND_SUCCEEDED']);
const REFUND_PROCESSING_STATES = new Set(['REFUND_PROCESSING', 'PROCESSING', 'PENDING', 'ACCEPTED', 'INITIATED', 'REFUND_INITIATED']);
const REFUND_FAILED_STATES = new Set(['REFUND_FAILED', 'FAILED', 'DECLINED', 'REJECTED']);

const issue = (code, message, statusCode = 400, details = undefined) => {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  if (details !== undefined) err.details = details;
  return err;
};

class SubscriptionBillingService {
  constructor() {
    this._checkoutLocks = new Map();
  }

  async _withCheckoutLock(key, fn) {
    const prev = this._checkoutLocks.get(key) || Promise.resolve();
    let release;
    const next = new Promise((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    this._checkoutLocks.set(key, chained);
    try {
      await prev;
      return await fn();
    } finally {
      release();
      if (this._checkoutLocks.get(key) === chained) {
        this._checkoutLocks.delete(key);
      }
    }
  }

  /**
   * Initiates a Safepay checkout session for GROWTH or BUSINESS monthly subscription.
   */
  async initiateCheckout({
    supplierId,
    planCode,
    billingCycle = 'MONTHLY',
    idempotencyKey,
    redirectUrl,
    cancelUrl,
    frontendOrigin = null,
    mockClient = null,
  }) {
    const normalizedPlan = String(planCode || '').toUpperCase().trim();
    if (!['GROWTH', 'BUSINESS'].includes(normalizedPlan)) {
      throw issue(
        'INVALID_PAID_PLAN',
        'Checkout is only required for GROWTH or BUSINESS plans. Use downgrade for STARTER.',
        400
      );
    }

    const normalizedCycle = String(billingCycle || 'MONTHLY').toUpperCase().trim();
    if (normalizedCycle !== 'MONTHLY') {
      throw issue(
        'INVALID_BILLING_CYCLE',
        'Only MONTHLY billing is enabled in the current release.',
        400
      );
    }

    if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9:_-]{8,120}$/.test(idempotencyKey.trim())) {
      throw issue('INVALID_IDEMPOTENCY_KEY', 'Provide a valid 8-120 character X-Idempotency-Key.', 400);
    }
    const idem = idempotencyKey.trim();

    return this._withCheckoutLock(`${supplierId}:${normalizedPlan}`, async () => {
      // 1. Validate supplier profile & fetch authoritative plan price from subscription_plans
      const [profiles] = await db.query(
        `SELECT sp.supplier_id, sp.subscription_plan, sp.verification_status
         FROM supplier_profiles sp
         WHERE sp.supplier_id = ?`,
        [supplierId]
      );
      if (!profiles.length) {
        throw issue('SUPPLIER_NOT_FOUND', 'Supplier profile not found.', 404);
      }

      const [planRows] = await db.query(
        `SELECT plan_code, name, monthly_price_pkr, max_active_families, max_active_listings, transaction_fee_pct
         FROM subscription_plans
         WHERE plan_code = ? AND is_active = 1`,
        [normalizedPlan]
      );
      if (!planRows.length) {
        throw issue('PLAN_NOT_FOUND', `Subscription plan ${normalizedPlan} is unavailable.`, 404);
      }
      const plan = planRows[0];
      const amountPkr = Number(plan.monthly_price_pkr);
      if (!Number.isFinite(amountPkr) || amountPkr <= 0) {
        throw issue('INVALID_PLAN_PRICE', 'Configured subscription price is invalid.', 500);
      }

      // 2. Idempotency check
      const [existingRows] = await db.query(
        `SELECT * FROM subscription_payments WHERE supplier_id = ? AND idempotency_key = ?`,
        [supplierId, idem]
      );
      if (existingRows.length) {
        const existing = existingRows[0];
        if (existing.plan_code !== normalizedPlan) {
          throw issue('IDEMPOTENCY_CONFLICT', 'Idempotency key already belongs to a different subscription plan.', 409);
        }
        return { payment: existing, checkout_url: existing.checkout_url, is_replay: true };
      }

      // 2b. Check any existing active PENDING/INITIATED payment for this supplier & plan before creating a new tracker
      const [activePendingRows] = await db.query(
        `SELECT * FROM subscription_payments
         WHERE supplier_id = ? AND plan_code = ? AND status IN ('PENDING','INITIATED')
         ORDER BY id DESC LIMIT 1`,
        [supplierId, normalizedPlan]
      );
      if (activePendingRows.length) {
        const activeAttempt = activePendingRows[0];
        const checked = await this.verifyAndActivatePayment({
          supplierId,
          paymentId: activeAttempt.id,
          mockClient,
        });
        if (checked.verified || checked.already_verified || checked.pending_admin_approval) {
          return {
            payment: checked.payment,
            checkout_url: null,
            is_replay: true,
            already_paid: true,
            action: 'ALREADY_PAID',
            entitlements: checked.entitlements,
          };
        }
        if (checked.status === 'PENDING') {
          return {
            payment: checked.payment,
            checkout_url: checked.payment.checkout_url,
            is_replay: true,
            reused_active: true,
            action: 'REUSE_ACTIVE',
          };
        }
        // Otherwise previous attempt was CANCELLED / EXPIRED / FAILED; fall through and create a fresh tracker!
      }

      // 3. Call Safepay V3 Session Setup outside any DB transaction lock
      const orderCode = `MJSUB-${supplierId}-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const trackerResult = await safepayAdapter.createV3Session({
        amount: amountPkr,
        currency: 'PKR',
        orderCode,
        mockClient,
      });
      const trackerToken = trackerResult.trackerToken;
      const apiVersion = trackerResult.apiVersion || 'V3';
      const providerEnv = trackerResult.environment || safepayAdapter.env || 'sandbox';

      let tbtToken = null;
      try {
        tbtToken = await safepayAdapter.createPassportToken({ mockClient });
      } catch {
        // Passport token is optional in unit test mocks
        tbtToken = null;
      }

      const safeOrigin = frontendOrigin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(String(frontendOrigin).trim())
        ? String(frontendOrigin).trim().replace(/\/+$/, '')
        : null;
      const defaultBase = safeOrigin || process.env.FRONTEND_URL || 'http://localhost:5173';
      const checkoutUrl = safepayAdapter.constructV3CheckoutUrl({
        trackerToken,
        orderCode,
        tbtToken,
        redirectUrl: redirectUrl || `${defaultBase}/supplier/subscription?payment_status=verify&tracker=${encodeURIComponent(trackerToken)}`,
        cancelUrl: cancelUrl || `${defaultBase}/supplier/subscription?payment_status=cancelled&order_code=${encodeURIComponent(orderCode)}`,
        webhooks: true,
      });

      // 4. Persist INITIATED/PENDING payment record with explicit API version & environment
      const [insertResult] = await db.query(
        `INSERT INTO subscription_payments
         (supplier_id, plan_code, billing_cycle, amount_pkr, currency, provider_api_version, provider_environment,
          order_code, idempotency_key, tracker_token, checkout_url, status)
         VALUES (?, ?, 'MONTHLY', ?, 'PKR', ?, ?, ?, ?, ?, ?, 'PENDING')`,
        [supplierId, normalizedPlan, amountPkr.toFixed(2), apiVersion, providerEnv, orderCode, idem, trackerToken, checkoutUrl]
      );

      const [createdRows] = await db.query(`SELECT * FROM subscription_payments WHERE id = ?`, [insertResult.insertId]);
      const payment = createdRows[0];

      try {
        await notificationService.createNotification({
          userId: supplierId,
          role: 'SUPPLIER',
          eventType: 'SUBSCRIPTION_CHECKOUT_INITIATED',
          eventKey: `sub_checkout_${payment.id}`,
          title: `${plan.name} checkout initiated`,
          message: `Complete your PKR ${amountPkr.toLocaleString()} Safepay payment to activate ${plan.name} (${plan.max_active_families} families, ${Number(plan.transaction_fee_pct)}% fee).`,
          payload: { payment_id: payment.id, plan_code: normalizedPlan, amount_pkr: amountPkr, order_code: orderCode }
        });
      } catch (err) {
        console.error('[SubscriptionBillingService] Notification error:', err.message);
      }

      return { payment, checkout_url: checkoutUrl, is_replay: false, action: 'CREATED_FRESH' };
    });
  }

  /**
   * Resumes an active Safepay checkout or creates a fresh tracker if the old one
   * was cancelled, expired, or failed — never reusing a terminal tracker.
   */
  async resumeOrRecreateCheckout({
    supplierId,
    paymentId = null,
    planCode = null,
    idempotencyKey = null,
    redirectUrl = null,
    cancelUrl = null,
    mockClient = null,
  }) {
    let target = null;
    if (paymentId) {
      const [rows] = await db.query(
        `SELECT * FROM subscription_payments WHERE id = ? AND supplier_id = ? LIMIT 1`,
        [Number(paymentId), Number(supplierId)]
      );
      if (!rows.length) {
        throw issue('SUBSCRIPTION_PAYMENT_NOT_FOUND', 'Subscription payment record not found.', 404);
      }
      target = rows[0];
    } else if (planCode) {
      const [rows] = await db.query(
        `SELECT * FROM subscription_payments WHERE supplier_id = ? AND plan_code = ? ORDER BY id DESC LIMIT 1`,
        [Number(supplierId), String(planCode).toUpperCase().trim()]
      );
      target = rows[0] || null;
    }

    const effectivePlan = target?.plan_code || (planCode ? String(planCode).toUpperCase().trim() : null);
    if (!effectivePlan || !['GROWTH', 'BUSINESS'].includes(effectivePlan)) {
      throw issue('INVALID_PAID_PLAN', 'A valid paid plan (GROWTH or BUSINESS) is required.', 400);
    }

    const freshIdem = idempotencyKey || `sub-resume-${effectivePlan}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

    if (!target) {
      return this.initiateCheckout({
        supplierId,
        planCode: effectivePlan,
        idempotencyKey: freshIdem,
        redirectUrl,
        cancelUrl,
        mockClient,
      });
    }

    if (target.status === 'VERIFIED') {
      const entitlements = await subscriptionEntitlementService.getSupplierEntitlements(supplierId);
      return {
        action: 'ALREADY_PAID',
        already_paid: true,
        already_verified: true,
        payment: target,
        checkout_url: null,
        entitlements,
      };
    }

    if (['PENDING', 'INITIATED'].includes(target.status)) {
      const verifyRes = await this.verifyAndActivatePayment({
        supplierId,
        paymentId: target.id,
        mockClient,
      });
      if (verifyRes.verified || verifyRes.already_verified || verifyRes.pending_admin_approval) {
        return {
          action: 'ALREADY_PAID',
          already_paid: true,
          ...verifyRes,
          checkout_url: null,
        };
      }
      if (verifyRes.status === 'PENDING') {
        let activeUrl = verifyRes.payment.checkout_url;
        if (verifyRes.payment.provider_api_version === 'V3' && (!activeUrl || activeUrl.includes('/checkout/pay') || activeUrl.includes('source=custom'))) {
          let freshTbt = null;
          try {
            freshTbt = await safepayAdapter.createPassportToken({ mockClient });
          } catch {}
          const safeOrigin = redirectUrl ? null : null;
          const defaultBase = process.env.FRONTEND_URL || 'http://localhost:3000';
          activeUrl = safepayAdapter.constructV3CheckoutUrl({
            trackerToken: verifyRes.payment.tracker_token,
            orderCode: verifyRes.payment.order_code,
            tbtToken: freshTbt,
            redirectUrl: redirectUrl || `${defaultBase}/supplier/subscription?payment_status=verify&tracker=${encodeURIComponent(verifyRes.payment.tracker_token)}`,
            cancelUrl: cancelUrl || `${defaultBase}/supplier/subscription?payment_status=cancelled&order_code=${encodeURIComponent(verifyRes.payment.order_code)}`,
            webhooks: true,
          });
          await db.query(`UPDATE subscription_payments SET checkout_url = ?, updated_at = NOW() WHERE id = ?`, [activeUrl, verifyRes.payment.id]);
        }
        return {
          action: 'REUSE_ACTIVE',
          reused_active: true,
          payment: { ...verifyRes.payment, checkout_url: activeUrl },
          checkout_url: activeUrl,
          entitlements: verifyRes.entitlements,
        };
      }
      // Confirmed unpaid & terminal (CANCELLED / EXPIRED / FAILED): create a fresh tracker!
      const fresh = await this.initiateCheckout({
        supplierId,
        planCode: effectivePlan,
        idempotencyKey: freshIdem,
        redirectUrl,
        cancelUrl,
        mockClient,
      });
      return {
        ...fresh,
        action: fresh.already_paid ? 'ALREADY_PAID' : 'CREATED_FRESH',
        replaced_payment_id: target.id,
        previous_status: verifyRes.status,
      };
    }

    // Target is already CANCELLED / EXPIRED / FAILED / REFUNDED -> create fresh tracker
    const fresh = await this.initiateCheckout({
      supplierId,
      planCode: effectivePlan,
      idempotencyKey: freshIdem,
      redirectUrl,
      cancelUrl,
      mockClient,
    });
    return {
      ...fresh,
      action: fresh.already_paid ? 'ALREADY_PAID' : 'CREATED_FRESH',
      replaced_payment_id: target.id,
      previous_status: target.status,
    };
  }

  /**
   * Server-side verification of a Safepay subscription payment.
   * Activates paid plan ONLY after confirming tracker state + PKR currency + exact amount.
   */
  async verifyAndActivatePayment({ supplierId = null, paymentId = null, trackerToken = null, mockClient = null }) {
    let lookupRows;
    if (paymentId) {
      [lookupRows] = await db.query(
        supplierId
          ? `SELECT * FROM subscription_payments WHERE id = ? AND supplier_id = ?`
          : `SELECT * FROM subscription_payments WHERE id = ?`,
        supplierId ? [Number(paymentId), Number(supplierId)] : [Number(paymentId)]
      );
    } else if (trackerToken) {
      const cleanTracker = String(trackerToken).match(/track_[A-Za-z0-9-]+/i)?.[0] || String(trackerToken).trim();
      [lookupRows] = await db.query(
        supplierId
          ? `SELECT * FROM subscription_payments WHERE tracker_token = ? AND supplier_id = ?`
          : `SELECT * FROM subscription_payments WHERE tracker_token = ?`,
        supplierId ? [cleanTracker, Number(supplierId)] : [cleanTracker]
      );
    } else {
      throw issue('MISSING_PAYMENT_IDENTIFIER', 'payment_id or tracker_token is required.', 400);
    }

    if (!lookupRows.length) {
      throw issue('SUBSCRIPTION_PAYMENT_NOT_FOUND', 'Subscription payment record not found.', 404);
    }

    const payment = lookupRows[0];
    if (payment.status === 'VERIFIED') {
      const entitlements = await subscriptionEntitlementService.getSupplierEntitlements(payment.supplier_id);
      const isPendingAdmin = entitlements?.subscription_status === 'PAID_PENDING';
      const isActivated = entitlements?.subscription_status === 'ACTIVE' && entitlements?.plan_code === payment.plan_code;
      return {
        payment,
        entitlements,
        already_verified: true,
        verified: true,
        pending_admin_approval: isPendingAdmin,
        activated: isActivated,
        status: isPendingAdmin ? 'PAID_PENDING' : (isActivated ? 'ACTIVE' : 'VERIFIED'),
      };
    }
    if (['CANCELLED', 'EXPIRED', 'FAILED', 'REFUNDED', 'REFUND_PENDING', 'REFUND_PROCESSING', 'REFUND_FAILED'].includes(payment.status)) {
      const entitlements = await subscriptionEntitlementService.getSupplierEntitlements(payment.supplier_id);
      return { payment, entitlements, activated: false, verified: false, status: payment.status };
    }

    if (!payment.tracker_token) {
      throw issue('MISSING_TRACKER_TOKEN', 'Payment does not have a Safepay tracker token.', 422);
    }

    // 1. Fetch authoritative tracker state from Safepay outside DB lock (version-aware V1 vs V3)
    const providerResponse = await safepayAdapter.fetchTracker(payment.tracker_token, {
      apiVersion: payment.provider_api_version || 'V1',
      mockClient
    });
    const trackerData = providerResponse?.data;
    if (!trackerData || typeof trackerData !== 'object') {
      throw issue('INVALID_PROVIDER_RESPONSE', 'Safepay returned empty tracker data.', 502);
    }

    const rawState = String(trackerData.state || trackerData.status || '').toUpperCase().trim();
    const tx = trackerData.transaction && typeof trackerData.transaction === 'object' ? trackerData.transaction : null;
    const providerCurrency = String(tx?.currency || trackerData.currency || 'PKR').toUpperCase().trim();
    const providerAmount = tx?.amount !== undefined ? tx.amount : (trackerData.amount !== undefined ? trackerData.amount : null);

    if (providerCurrency !== 'PKR') {
      throw issue('CURRENCY_MISMATCH', `Expected PKR, received ${providerCurrency}.`, 422);
    }

    // Handle non-paid terminal states safely without activating entitlements (only when no settled tx exists)
    const hasSettledTx = Boolean(tx && tx.token && tx.reference && (!tx.tracker || tx.tracker === payment.tracker_token));
    if (!hasSettledTx && (FAILED_STATES.has(rawState) || CANCELLED_STATES.has(rawState) || EXPIRED_STATES.has(rawState))) {
      const nextStatus = FAILED_STATES.has(rawState)
        ? 'FAILED'
        : CANCELLED_STATES.has(rawState)
          ? 'CANCELLED'
          : 'EXPIRED';

      await db.query(
        `UPDATE subscription_payments
         SET status = ?, provider_payload = ?, failure_reason = ?, updated_at = NOW()
         WHERE id = ? AND status IN ('INITIATED','PENDING')`,
        [nextStatus, JSON.stringify(trackerData), `Safepay state: ${rawState}`, payment.id]
      );

      try {
        await notificationService.createNotification({
          userId: payment.supplier_id,
          role: 'SUPPLIER',
          eventType: 'SUBSCRIPTION_PAYMENT_FAILED',
          eventKey: `sub_pay_fail_${payment.id}_${nextStatus}`,
          title: `Subscription payment ${nextStatus.toLowerCase()}`,
          message: `Your payment for ${payment.plan_code} (${payment.order_code}) was ${nextStatus.toLowerCase()}. No paid plan was activated.`,
          payload: { payment_id: payment.id, status: nextStatus, plan_code: payment.plan_code }
        });
      } catch (err) {
        console.error('[SubscriptionBillingService] Notification error:', err.message);
      }

      const [updatedRows] = await db.query(`SELECT * FROM subscription_payments WHERE id = ?`, [payment.id]);
      const entitlements = await subscriptionEntitlementService.getSupplierEntitlements(payment.supplier_id);
      return { payment: updatedRows[0], entitlements, activated: false, status: nextStatus };
    }

    // Pending / in-progress state (and guard TRACKER_ENDED: must carry a settled transaction object)
    const isTrackerEndedWithTx = rawState === 'TRACKER_ENDED' && Boolean(
      tx && tx.token && tx.reference && (!tx.tracker || tx.tracker === payment.tracker_token)
    );
    const isPaidState = rawState === 'TRACKER_ENDED' ? isTrackerEndedWithTx : PAID_STATES.has(rawState);
    if (!isPaidState) {
      const entitlements = await subscriptionEntitlementService.getSupplierEntitlements(payment.supplier_id);
      return { payment, entitlements, activated: false, status: 'PENDING' };
    }

    // Verify exact PKR amount before activation
    if (providerAmount === null || Number.isNaN(Number(providerAmount)) || Number(providerAmount) <= 0) {
      throw issue('INVALID_PROVIDER_AMOUNT', 'Safepay tracker missing valid positive amount.', 422);
    }
    const expectedStr = exactDecimal.toCanonicalString(payment.amount_pkr, 2);
    const receivedStr = exactDecimal.toCanonicalString(providerAmount, 2);
    if (!exactDecimal.exactDecimalEquals(expectedStr, receivedStr, 2)) {
      throw issue('AMOUNT_MISMATCH', `Amount mismatch: expected ${expectedStr}, received ${receivedStr}.`, 422);
    }

    // 2. Atomic DB activation inside transaction
    const conn = await db.getConnection();
    let activatedNow = false;
    try {
      await conn.beginTransaction();
      const [lockedRows] = await conn.query(
        `SELECT * FROM subscription_payments WHERE id = ? FOR UPDATE`,
        [payment.id]
      );
      const locked = lockedRows[0];
      if (locked.status === 'VERIFIED') {
        await conn.commit();
        const entitlements = await subscriptionEntitlementService.getSupplierEntitlements(payment.supplier_id);
        return { payment: locked, entitlements, already_verified: true };
      }

      const [profileRows] = await conn.query(
        `SELECT supplier_id, subscription_plan, subscription_status FROM supplier_profiles WHERE supplier_id = ? FOR UPDATE`,
        [payment.supplier_id]
      );
      if (!profileRows.length) {
        throw issue('SUPPLIER_NOT_FOUND', 'Supplier profile not found.', 404);
      }
      const previousPlan = profileRows[0].subscription_plan;

      const [planRows] = await conn.query(
        `SELECT * FROM subscription_plans WHERE plan_code = ?`,
        [locked.plan_code]
      );
      if (!planRows.length) {
        throw issue('PLAN_NOT_FOUND', `Subscription plan ${locked.plan_code} not found.`, 404);
      }
      const plan = planRows[0];
      const periodEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

      const [subInsert] = await conn.query(
        `INSERT INTO supplier_subscriptions
         (supplier_id, plan_code, status, current_period_start, current_period_end, billing_cycle, price_pkr)
         VALUES (?, ?, 'PAID_PENDING', NOW(), ?, 'MONTHLY', ?)`,
        [locked.supplier_id, locked.plan_code, periodEnd, locked.amount_pkr]
      );

      await conn.query(
        `UPDATE supplier_profiles
         SET subscription_status = 'PAID_PENDING',
             updated_at = NOW()
         WHERE supplier_id = ?`,
        [locked.supplier_id]
      );

      const providerRef = tx?.reference || tx?.token || trackerData.reference || trackerData.ref || trackerData.token || locked.tracker_token;
      await conn.query(
        `UPDATE subscription_payments
         SET status = 'VERIFIED',
             provider_reference = ?,
             provider_payload = ?,
             verified_at = NOW(),
             subscription_id = ?,
             updated_at = NOW()
         WHERE id = ?`,
        [providerRef, JSON.stringify(trackerData), subInsert.insertId, locked.id]
      );

      await conn.query(
        `INSERT INTO system_audit_logs (actor_id, actor_role, action, entity_name, entity_id, previous_value, new_value)
         VALUES (?, 'SUPPLIER', 'SUBSCRIPTION_PAYMENT_VERIFIED_PENDING_ADMIN', 'supplier_subscriptions', ?, ?, ?)`,
        [
          locked.supplier_id,
          subInsert.insertId,
          JSON.stringify({ plan: previousPlan }),
          JSON.stringify({
            plan: locked.plan_code,
            status: 'PAID_PENDING',
            amount_pkr: locked.amount_pkr,
            payment_id: locked.id,
            tracker_token: locked.tracker_token,
          })
        ]
      );

      await conn.commit();
      activatedNow = true;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    if (activatedNow) {
      try {
        await notificationService.createNotification({
          userId: payment.supplier_id,
          role: 'SUPPLIER',
          eventType: 'SUBSCRIPTION_PAYMENT_VERIFIED',
          eventKey: `sub_pay_verified_${payment.id}`,
          title: `Payment verified — ${payment.plan_code} awaiting admin approval`,
          message: `Your PKR ${Number(payment.amount_pkr).toLocaleString()} Safepay payment was verified. Your ${payment.plan_code} upgrade is pending admin approval.`,
          payload: { payment_id: payment.id, plan_code: payment.plan_code, status: 'PAID_PENDING' }
        });
      } catch (err) {
        console.error('[SubscriptionBillingService] Notification error:', err.message);
      }
    }

    const [finalPaymentRows] = await db.query(`SELECT * FROM subscription_payments WHERE id = ?`, [payment.id]);
    const entitlements = await subscriptionEntitlementService.getSupplierEntitlements(payment.supplier_id);
    return {
      payment: finalPaymentRows[0],
      entitlements,
      verified: true,
      pending_admin_approval: true,
      activated: false,
      status: 'PAID_PENDING',
    };
  }

  /**
   * Processes incoming Safepay webhooks for subscription tracker tokens.
   * Returns { handled: false } if tracker_token does not belong to subscription_payments.
   */
  async processSubscriptionWebhook({ rawBody, signature, eventId = null, eventType = null, mockClient = null }) {
    const isAuthentic = safepayAdapter.verifyWebhookSignature({ rawBody, signature });
    if (!isAuthentic) {
      throw issue('INVALID_WEBHOOK_SIGNATURE', 'Cryptographic signature verification failed', 401);
    }

    let parsed;
    try {
      const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '{}');
      parsed = JSON.parse(text);
    } catch {
      throw issue('INVALID_PAYLOAD', 'Webhook payload must be valid JSON.', 400);
    }

    const data = parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
    const trackerToken =
      data.tracker?.token ||
      (typeof data.tracker === 'string' ? data.tracker : null) ||
      data.token ||
      parsed.tracker ||
      null;

    if (!trackerToken) {
      return { handled: false };
    }

    const [subPayments] = await db.query(
      `SELECT id FROM subscription_payments WHERE tracker_token = ? LIMIT 1`,
      [trackerToken]
    );
    if (!subPayments.length) {
      return { handled: false };
    }

    const rawEventKey = eventId || `${eventType || parsed.type || 'webhook'}:${trackerToken}:${crypto.createHash('sha256').update(Buffer.isBuffer(rawBody) ? rawBody : String(rawBody)).digest('hex').slice(0, 24)}`;
    const [dupRows] = await db.query(
      `SELECT id FROM subscription_webhook_events WHERE event_key = ?`,
      [rawEventKey]
    );
    if (dupRows.length) {
      return { handled: true, duplicate: true, message: 'Duplicate subscription webhook ignored idempotently' };
    }

    const effectiveEvent = String(eventType || parsed.type || parsed.event || '').toLowerCase().trim();
    const isRefundEvent = ['payment.refunded', 'refund.succeeded', 'refund.completed', 'refund.failed', 'payment.refund_failed'].includes(effectiveEvent);

    // Verify amount if included in webhook payload as an early fail-closed check (skip for failure events)
    const v3MinorAmt = data.tracker?.purchase_totals?.quote_amount?.amount ?? data.purchase_totals?.quote_amount?.amount ?? null;
    const webhookAmount = v3MinorAmt !== null
      ? Number((Number(v3MinorAmt) / 100).toFixed(2))
      : (data.tracker?.amount ?? data.refund?.amount ?? data.amount ?? null);
    if (webhookAmount !== null && !isRefundEvent) {
      const [payRows] = await db.query(`SELECT amount_pkr FROM subscription_payments WHERE id = ?`, [subPayments[0].id]);
      const expectedStr = exactDecimal.toCanonicalString(payRows[0].amount_pkr, 2);
      const receivedStr = exactDecimal.toCanonicalString(webhookAmount, 2);
      if (!exactDecimal.exactDecimalEquals(expectedStr, receivedStr, 2)) {
        throw issue('AMOUNT_MISMATCH', `Amount mismatch: Expected ${expectedStr}, received ${receivedStr}`, 422);
      }
    }

    await db.query(
      `INSERT IGNORE INTO subscription_webhook_events (event_key, tracker_token, event_type, signature_valid, payload_json)
       VALUES (?, ?, ?, 1, ?)`,
      [rawEventKey, trackerToken, eventType || parsed.type || null, JSON.stringify(parsed)]
    );

    if (isRefundEvent) {
      const refundResult = await this.handleRefundWebhookEvent({
        paymentId: subPayments[0].id,
        eventType: effectiveEvent,
        payloadData: data,
        mockClient,
      });
      return { handled: true, duplicate: false, ...refundResult };
    }

    const verification = await this.verifyAndActivatePayment({
      paymentId: subPayments[0].id,
      mockClient,
    });
    return { handled: true, duplicate: false, ...verification };
  }

  async markPaymentCancelled({ supplierId, orderCode = null, paymentId = null }) {
    const where = paymentId ? 'id = ? AND supplier_id = ?' : 'order_code = ? AND supplier_id = ?';
    const param = paymentId ? Number(paymentId) : String(orderCode || '');
    const [rows] = await db.query(`SELECT * FROM subscription_payments WHERE ${where}`, [param, Number(supplierId)]);
    if (!rows.length) {
      throw issue('SUBSCRIPTION_PAYMENT_NOT_FOUND', 'Subscription payment not found.', 404);
    }
    const payment = rows[0];
    if (payment.status === 'VERIFIED') {
      return payment;
    }
    await db.query(
      `UPDATE subscription_payments SET status = 'CANCELLED', failure_reason = 'Cancelled by supplier at checkout', updated_at = NOW()
       WHERE id = ? AND status IN ('INITIATED','PENDING')`,
      [payment.id]
    );
    const [updated] = await db.query(`SELECT * FROM subscription_payments WHERE id = ?`, [payment.id]);
    return updated[0];
  }

  async listSupplierPayments(supplierId) {
    try {
      const [rows] = await db.query(
        `SELECT sp.id, sp.plan_code, sp.billing_cycle, sp.amount_pkr, sp.currency, sp.order_code, sp.tracker_token,
                sp.checkout_url, sp.status, sp.provider_reference, sp.failure_reason, sp.verified_at, sp.subscription_id, sp.created_at,
                sr.id AS refund_id, sr.status AS refund_status, sr.provider_refund_reference AS refund_reference,
                sr.failure_reason AS refund_failure_reason, sr.rejection_reason, sr.confirmed_at AS refunded_at
         FROM subscription_payments sp
         LEFT JOIN subscription_refunds sr ON sr.payment_id = sp.id
         WHERE sp.supplier_id = ?
         ORDER BY sp.id DESC LIMIT 25`,
        [Number(supplierId)]
      );
      return rows;
    } catch (err) {
      if (err.code === 'ER_NO_SUCH_TABLE') return [];
      throw err;
    }
  }

  async listPendingAdminApprovals() {
    const [rows] = await db.query(
      `SELECT ss.id, ss.supplier_id, ss.plan_code, ss.status, ss.price_pkr, ss.current_period_start, ss.current_period_end,
              sp.order_code, sp.tracker_token, sp.provider_reference, sp.amount_pkr, sp.currency, sp.status AS payment_status, sp.verified_at,
              u.full_name, u.email, u.business_name
       FROM supplier_subscriptions ss
       JOIN subscription_payments sp ON sp.subscription_id = ss.id AND sp.status = 'VERIFIED'
       JOIN users u ON u.id = ss.supplier_id
       WHERE ss.status = 'PAID_PENDING'
       ORDER BY ss.id DESC LIMIT 50`
    );
    return rows;
  }

  async listRejectedRefundSubscriptions() {
    try {
      const [rows] = await db.query(
        `SELECT sr.id AS refund_id, sr.subscription_id, sr.payment_id, sr.supplier_id,
                sr.amount_pkr, sr.currency, sr.tracker_token, sr.original_transaction_token,
                sr.original_provider_reference, sr.status AS refund_status, sr.provider_refund_reference,
                sr.rejection_reason, sr.failure_reason, sr.attempt_count, sr.last_attempted_at, sr.confirmed_at,
                ss.plan_code, ss.status AS subscription_status, ss.updated_at AS admin_reviewed_at,
                sp.order_code, sp.status AS payment_status,
                u.full_name, u.email, u.business_name
         FROM subscription_refunds sr
         JOIN supplier_subscriptions ss ON ss.id = sr.subscription_id
         JOIN subscription_payments sp ON sp.id = sr.payment_id
         JOIN users u ON u.id = sr.supplier_id
         ORDER BY sr.id DESC LIMIT 50`
      );
      return rows;
    } catch (err) {
      if (err.code === 'ER_NO_SUCH_TABLE') return [];
      throw err;
    }
  }

  async approvePaidSubscription({ adminUser, subscriptionId, notes = null }) {
    const conn = await db.getConnection();
    let supplierId = null;
    let planCode = null;
    try {
      await conn.beginTransaction();
      const [subRows] = await conn.query(
        `SELECT * FROM supplier_subscriptions WHERE id = ? FOR UPDATE`,
        [Number(subscriptionId)]
      );
      if (!subRows.length) throw issue('SUBSCRIPTION_NOT_FOUND', 'Subscription record not found.', 404);
      const sub = subRows[0];
      if (sub.status === 'ACTIVE') {
        await conn.commit();
        return { entitlements: await subscriptionEntitlementService.getSupplierEntitlements(sub.supplier_id), already_active: true };
      }
      if (sub.status !== 'PAID_PENDING') {
        throw issue('INVALID_SUBSCRIPTION_STATUS', `Subscription in status ${sub.status} cannot be approved.`, 409);
      }

      const [payRows] = await conn.query(
        `SELECT * FROM subscription_payments WHERE subscription_id = ? AND status = 'VERIFIED' FOR UPDATE`,
        [sub.id]
      );
      if (!payRows.length) {
        throw issue('PAYMENT_NOT_VERIFIED', 'Verified Safepay payment is required before admin approval.', 409);
      }

      const [planRows] = await conn.query(`SELECT * FROM subscription_plans WHERE plan_code = ?`, [sub.plan_code]);
      if (!planRows.length) throw issue('PLAN_NOT_FOUND', 'Plan not found.', 404);
      const plan = planRows[0];

      await conn.query(
        `UPDATE supplier_subscriptions SET status = 'ACTIVE', current_period_start = NOW(), current_period_end = DATE_ADD(NOW(), INTERVAL 30 DAY), updated_at = NOW() WHERE id = ?`,
        [sub.id]
      );
      await conn.query(
        `UPDATE supplier_profiles
         SET subscription_plan = ?, subscription_status = 'ACTIVE', max_active_listings = ?, transaction_fee_percent = ?, updated_at = NOW()
         WHERE supplier_id = ?`,
        [sub.plan_code, plan.max_active_listings, plan.transaction_fee_pct, sub.supplier_id]
      );
      await conn.query(
        `INSERT INTO system_audit_logs (actor_id, actor_role, action, entity_name, entity_id, previous_value, new_value)
         VALUES (?, ?, 'SUBSCRIPTION_ADMIN_APPROVED', 'supplier_subscriptions', ?, ?, ?)`,
        [adminUser.id, adminUser.role, sub.id, JSON.stringify({ status: 'PAID_PENDING' }), JSON.stringify({ status: 'ACTIVE', plan_code: sub.plan_code, notes })]
      );

      supplierId = sub.supplier_id;
      planCode = sub.plan_code;
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    try {
      await notificationService.createNotification({
        userId: supplierId,
        role: 'SUPPLIER',
        eventType: 'SUBSCRIPTION_ACTIVATED',
        eventKey: `sub_admin_approved_${subscriptionId}`,
        title: `${planCode} subscription approved and active`,
        message: `Admin approved your verified ${planCode} subscription. Your expanded family quota is now active.`,
        payload: { subscription_id: Number(subscriptionId), plan_code: planCode }
      });
    } catch {}

    return { entitlements: await subscriptionEntitlementService.getSupplierEntitlements(supplierId), approved: true };
  }

  _extractOriginalTxIdentifiers(payment) {
    let parsedPayload = null;
    if (payment?.provider_payload) {
      if (typeof payment.provider_payload === 'string') {
        try {
          parsedPayload = JSON.parse(payment.provider_payload);
        } catch {
          parsedPayload = null;
        }
      } else if (typeof payment.provider_payload === 'object') {
        parsedPayload = payment.provider_payload;
      }
    }
    const tx = parsedPayload?.transaction && typeof parsedPayload.transaction === 'object'
      ? parsedPayload.transaction
      : null;
    const transactionToken = tx?.token || null;
    const providerReference = payment?.provider_reference || tx?.reference || null;
    return { transactionToken, providerReference };
  }

  async _notifySupplierRefundStatus({ supplierId, subscriptionId, planCode, amountPkr, rejectionReason, refundStatus, refundReference = null, failureReason = null }) {
    const statusLabel =
      refundStatus === 'REFUNDED'
        ? 'REFUNDED (confirmed by Safepay)'
        : refundStatus === 'REFUND_PROCESSING'
          ? 'REFUND_PROCESSING (awaiting Safepay settlement confirmation)'
          : 'REFUND_FAILED (queued for admin retry)';
    try {
      await notificationService.createNotification({
        userId: supplierId,
        role: 'SUPPLIER',
        eventType: 'SUBSCRIPTION_REJECTED',
        eventKey: `sub_admin_rejected_${subscriptionId}_${refundStatus}`,
        title: `${planCode} subscription rejected — full refund ${refundStatus.toLowerCase()}`,
        message: `Admin did not approve your ${planCode} upgrade (${rejectionReason}). Full refund of PKR ${Number(amountPkr).toLocaleString()} status: ${statusLabel}${refundReference ? ` (Ref: ${refundReference})` : ''}${failureReason ? ` — ${failureReason}` : ''}.`,
        payload: {
          subscription_id: Number(subscriptionId),
          plan_code: planCode,
          reason: rejectionReason,
          refund_amount_pkr: Number(amountPkr),
          refund_status: refundStatus,
          refund_reference: refundReference,
          failure_reason: failureReason
        }
      });
    } catch (err) {
      console.error('[SubscriptionBillingService] Refund notification error:', err.message);
    }
  }

  async _applyConfirmedRefund({ refundId, providerRefundReference = null, providerPayload = null, actorUser = null, source = 'provider_verify' }) {
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.query(`SELECT * FROM subscription_refunds WHERE id = ? FOR UPDATE`, [Number(refundId)]);
      if (!rows.length) {
        await conn.commit();
        return null;
      }
      const refund = rows[0];
      if (refund.status === 'REFUNDED') {
        await conn.commit();
        return { refund, already_refunded: true };
      }

      await conn.query(
        `UPDATE subscription_refunds
         SET status = 'REFUNDED',
             provider_refund_reference = COALESCE(?, provider_refund_reference),
             provider_payload = COALESCE(?, provider_payload),
             failure_reason = NULL,
             confirmed_at = NOW(),
             updated_at = NOW()
         WHERE id = ?`,
        [providerRefundReference, providerPayload ? JSON.stringify(providerPayload) : null, refund.id]
      );
      await conn.query(
        `UPDATE subscription_payments
         SET status = 'REFUNDED',
             failure_reason = NULL,
             updated_at = NOW()
         WHERE id = ?`,
        [refund.payment_id]
      );
      await conn.query(
        `INSERT INTO system_audit_logs (actor_id, actor_role, action, entity_name, entity_id, previous_value, new_value)
         VALUES (?, ?, 'SUBSCRIPTION_REFUND_CONFIRMED', 'subscription_refunds', ?, ?, ?)`,
        [
          actorUser?.id || refund.initiated_by || refund.supplier_id,
          actorUser?.role || 'SYSTEM',
          refund.id,
          JSON.stringify({ status: refund.status }),
          JSON.stringify({
            status: 'REFUNDED',
            subscription_id: refund.subscription_id,
            payment_id: refund.payment_id,
            amount_pkr: refund.amount_pkr,
            provider_refund_reference: providerRefundReference || refund.provider_refund_reference,
            source
          })
        ]
      );
      await conn.commit();
      const [updated] = await db.query(`SELECT * FROM subscription_refunds WHERE id = ?`, [refund.id]);
      return { refund: updated[0], already_refunded: false };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async _executeRefundAttempt({ refundId, actorUser = null, mockClient = null }) {
    const [claimResult] = await db.query(
      `UPDATE subscription_refunds
       SET attempt_count = attempt_count + 1,
           last_attempted_at = NOW(),
           updated_at = NOW()
       WHERE id = ? AND status IN ('REFUND_PENDING', 'REFUND_FAILED')`,
      [Number(refundId)]
    );

    const [refundRows] = await db.query(
      `SELECT sr.*, ss.plan_code
       FROM subscription_refunds sr
       JOIN supplier_subscriptions ss ON ss.id = sr.subscription_id
       WHERE sr.id = ?`,
      [Number(refundId)]
    );
    if (!refundRows.length) {
      throw issue('REFUND_RECORD_NOT_FOUND', 'Refund record not found.', 404);
    }
    const refund = refundRows[0];

    if (claimResult.affectedRows === 0) {
      return { refund, skipped_duplicate: true };
    }

    let nextStatus = 'REFUND_FAILED';
    let providerRefundRef = refund.provider_refund_reference || null;
    let providerPayload = null;
    let failureReason = null;

    try {
      const apiVersion = refund.provider_api_version || 'V1';
      // Step 1: Authoritatively verify original transaction on Safepay before issuing refund
      const trackerResp = await safepayAdapter.fetchTracker(refund.tracker_token, { apiVersion, mockClient });
      const trackerData = trackerResp?.data;
      if (!trackerData || typeof trackerData !== 'object') {
        throw issue('INVALID_PROVIDER_RESPONSE', 'Safepay returned empty tracker data during refund pre-check.', 502);
      }

      const rawTrackerState = String(trackerData.state || trackerData.status || '').toUpperCase().trim();
      const txObj = trackerData.transaction && typeof trackerData.transaction === 'object' ? trackerData.transaction : null;
      const trackerCurrency = String(txObj?.currency || trackerData.currency || 'PKR').toUpperCase().trim();
      if (trackerCurrency !== 'PKR') {
        throw issue('CURRENCY_MISMATCH', `Original transaction currency mismatch: expected PKR, got ${trackerCurrency}.`, 422);
      }

      // If provider already shows full refund settled, confirm directly without duplicate refund call
      if (REFUND_CONFIRMED_STATES.has(rawTrackerState)) {
        const refundAmt = trackerData.refund?.amount ?? trackerData.refunded_amount ?? trackerData.amount;
        if (refundAmt !== undefined && refundAmt !== null) {
          const expStr = exactDecimal.toCanonicalString(refund.amount_pkr, 2);
          const gotStr = exactDecimal.toCanonicalString(refundAmt, 2);
          if (!exactDecimal.exactDecimalEquals(expStr, gotStr, 2)) {
            throw issue('REFUND_AMOUNT_MISMATCH', `Partial or mismatched refund amount on provider: expected ${expStr}, got ${gotStr}.`, 422);
          }
        }
        const confirmed = await this._applyConfirmedRefund({
          refundId: refund.id,
          providerRefundReference: trackerData.refund?.reference || trackerData.refund?.token || providerRefundRef,
          providerPayload: trackerResp,
          actorUser,
          source: 'tracker_already_refunded'
        });
        await this._notifySupplierRefundStatus({
          supplierId: refund.supplier_id,
          subscriptionId: refund.subscription_id,
          planCode: refund.plan_code,
          amountPkr: refund.amount_pkr,
          rejectionReason: refund.rejection_reason,
          refundStatus: 'REFUNDED',
          refundReference: confirmed.refund.provider_refund_reference
        });
        return { refund: confirmed.refund, skipped_duplicate: false };
      }

      const isTrackerEndedWithTx = rawTrackerState === 'TRACKER_ENDED' && Boolean(
        txObj && txObj.token && txObj.reference && (!txObj.tracker || txObj.tracker === refund.tracker_token)
      );
      const isOriginalRefundable = rawTrackerState === 'TRACKER_ENDED'
        ? isTrackerEndedWithTx
        : ['PAID', 'COMPLETED', 'SETTLED', 'SUCCEEDED', 'CAPTURED'].includes(rawTrackerState);

      if (!isOriginalRefundable) {
        throw issue('TRANSACTION_NOT_REFUNDABLE', `Original Safepay transaction is in non-refundable state: ${rawTrackerState || 'UNKNOWN'}.`, 409);
      }

      const txToken = refund.original_transaction_token || txObj?.token || null;
      const provRef = refund.original_provider_reference || txObj?.reference || null;

      // Step 2: Initiate full refund on Safepay outside any DB lock
      const initResult = await safepayAdapter.initiateRefund({
        trackerToken: refund.tracker_token,
        transactionToken: txToken,
        providerReference: provRef,
        amount: Number(refund.amount_pkr),
        currency: 'PKR',
        reason: refund.rejection_reason,
        idempotencyKey: refund.idempotency_key,
        apiVersion,
        mockClient
      });

      providerRefundRef = initResult?.refundReference || providerRefundRef;
      providerPayload = initResult?.rawResponse || initResult || null;
      const initState = String(initResult?.providerStatus || '').toUpperCase().trim();

      if (REFUND_FAILED_STATES.has(initState)) {
        nextStatus = 'REFUND_FAILED';
        failureReason = initResult?.message || `Safepay refund rejected with state ${initState}`;
      } else if (REFUND_CONFIRMED_STATES.has(initState)) {
        const initCurr = String(initResult?.currency || 'PKR').toUpperCase().trim();
        if (initCurr !== 'PKR') {
          throw issue('CURRENCY_MISMATCH', `Refund currency mismatch: expected PKR, got ${initCurr}.`, 422);
        }
        if (initResult?.refundedAmount !== undefined && initResult?.refundedAmount !== null) {
          const expStr = exactDecimal.toCanonicalString(refund.amount_pkr, 2);
          const gotStr = exactDecimal.toCanonicalString(initResult.refundedAmount, 2);
          if (!exactDecimal.exactDecimalEquals(expStr, gotStr, 2)) {
            throw issue('REFUND_AMOUNT_MISMATCH', `Expected full refund ${expStr}, provider returned ${gotStr}.`, 422);
          }
        }
        const confirmed = await this._applyConfirmedRefund({
          refundId: refund.id,
          providerRefundReference: providerRefundRef,
          providerPayload,
          actorUser,
          source: 'safepay_sdk_tracker_refunded'
        });
        await this._notifySupplierRefundStatus({
          supplierId: refund.supplier_id,
          subscriptionId: refund.subscription_id,
          planCode: refund.plan_code,
          amountPkr: refund.amount_pkr,
          rejectionReason: refund.rejection_reason,
          refundStatus: 'REFUNDED',
          refundReference: confirmed.refund.provider_refund_reference
        });
        return { refund: confirmed.refund, skipped_duplicate: false };
      } else {
        // Step 3: Never mark REFUNDED from HTTP 200 alone; query authoritative provider refund status
        const verified = await safepayAdapter.fetchRefundStatus({
          trackerToken: refund.tracker_token,
          refundReference: providerRefundRef,
          apiVersion,
          mockClient
        });
        const verifiedState = String(verified?.providerStatus || '').toUpperCase().trim();
        providerRefundRef = verified?.refundReference || providerRefundRef;
        providerPayload = verified?.rawResponse || providerPayload;

        if (REFUND_CONFIRMED_STATES.has(verifiedState)) {
          const verifiedCurr = String(verified?.currency || 'PKR').toUpperCase().trim();
          if (verifiedCurr !== 'PKR') {
            throw issue('CURRENCY_MISMATCH', `Refund currency mismatch: expected PKR, got ${verifiedCurr}.`, 422);
          }
          if (verified?.refundedAmount !== undefined && verified?.refundedAmount !== null) {
            const expStr = exactDecimal.toCanonicalString(refund.amount_pkr, 2);
            const gotStr = exactDecimal.toCanonicalString(verified.refundedAmount, 2);
            if (!exactDecimal.exactDecimalEquals(expStr, gotStr, 2)) {
              throw issue('REFUND_AMOUNT_MISMATCH', `Expected full refund ${expStr}, provider returned ${gotStr}.`, 422);
            }
          }
          const confirmed = await this._applyConfirmedRefund({
            refundId: refund.id,
            providerRefundReference: providerRefundRef,
            providerPayload,
            actorUser,
            source: 'provider_refund_status_verified'
          });
          await this._notifySupplierRefundStatus({
            supplierId: refund.supplier_id,
            subscriptionId: refund.subscription_id,
            planCode: refund.plan_code,
            amountPkr: refund.amount_pkr,
            rejectionReason: refund.rejection_reason,
            refundStatus: 'REFUNDED',
            refundReference: confirmed.refund.provider_refund_reference
          });
          return { refund: confirmed.refund, skipped_duplicate: false };
        }

        if (REFUND_PROCESSING_STATES.has(verifiedState) || REFUND_PROCESSING_STATES.has(initState)) {
          nextStatus = 'REFUND_PROCESSING';
          failureReason = null;
        } else if (REFUND_FAILED_STATES.has(verifiedState)) {
          nextStatus = 'REFUND_FAILED';
          failureReason = verified?.message || `Safepay refund status: ${verifiedState}`;
        } else {
          // Ambiguous or unconfirmed state (e.g. HTTP 200 without confirmed refund state) must NOT mark REFUNDED
          nextStatus = 'REFUND_PROCESSING';
          failureReason = null;
        }
      }
    } catch (err) {
      nextStatus = 'REFUND_FAILED';
      failureReason = String(err.message || 'Safepay refund initiation failed').slice(0, 480);
      if (err.details) {
        providerPayload = err.details;
      }
    }

    await db.query(
      `UPDATE subscription_refunds
       SET status = ?,
           provider_refund_reference = COALESCE(?, provider_refund_reference),
           provider_payload = COALESCE(?, provider_payload),
           failure_reason = ?,
           updated_at = NOW()
       WHERE id = ?`,
      [nextStatus, providerRefundRef, providerPayload ? JSON.stringify(providerPayload) : null, failureReason, refund.id]
    );
    await db.query(
      `UPDATE subscription_payments
       SET status = ?,
           failure_reason = ?,
           updated_at = NOW()
       WHERE id = ?`,
      [nextStatus, failureReason ? failureReason.slice(0, 250) : null, refund.payment_id]
    );
    await db.query(
      `INSERT INTO system_audit_logs (actor_id, actor_role, action, entity_name, entity_id, previous_value, new_value)
       VALUES (?, ?, ?, 'subscription_refunds', ?, ?, ?)`,
      [
        actorUser?.id || refund.initiated_by || refund.supplier_id,
        actorUser?.role || 'ADMIN',
        nextStatus === 'REFUND_PROCESSING' ? 'SUBSCRIPTION_REFUND_PROCESSING' : 'SUBSCRIPTION_REFUND_FAILED',
        refund.id,
        JSON.stringify({ status: refund.status }),
        JSON.stringify({
          status: nextStatus,
          subscription_id: refund.subscription_id,
          payment_id: refund.payment_id,
          provider_refund_reference: providerRefundRef,
          failure_reason: failureReason
        })
      ]
    );

    await this._notifySupplierRefundStatus({
      supplierId: refund.supplier_id,
      subscriptionId: refund.subscription_id,
      planCode: refund.plan_code,
      amountPkr: refund.amount_pkr,
      rejectionReason: refund.rejection_reason,
      refundStatus: nextStatus,
      refundReference: providerRefundRef,
      failureReason
    });

    const [updatedRows] = await db.query(`SELECT * FROM subscription_refunds WHERE id = ?`, [refund.id]);
    return { refund: updatedRows[0], skipped_duplicate: false };
  }

  async rejectPaidSubscription({ adminUser, subscriptionId, reason = '', mockClient = null }) {
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 5) {
      throw issue('REJECTION_REASON_REQUIRED', 'Provide a clear rejection reason (at least 5 characters).', 400);
    }

    const conn = await db.getConnection();
    let supplierId = null;
    let refundId = null;
    let existingRefund = null;

    try {
      await conn.beginTransaction();
      const [subRows] = await conn.query(
        `SELECT * FROM supplier_subscriptions WHERE id = ? FOR UPDATE`,
        [Number(subscriptionId)]
      );
      if (!subRows.length) throw issue('SUBSCRIPTION_NOT_FOUND', 'Subscription record not found.', 404);
      const sub = subRows[0];

      if (sub.status === 'CANCELLED') {
        const [refundRows] = await conn.query(
          `SELECT * FROM subscription_refunds WHERE subscription_id = ? LIMIT 1`,
          [sub.id]
        );
        if (refundRows.length) {
          existingRefund = refundRows[0];
          supplierId = sub.supplier_id;
          await conn.commit();
          return {
            entitlements: await subscriptionEntitlementService.getSupplierEntitlements(supplierId),
            rejected: true,
            already_rejected: true,
            refund: existingRefund
          };
        }
      }

      if (sub.status !== 'PAID_PENDING') {
        throw issue('INVALID_SUBSCRIPTION_STATUS', `Subscription in status ${sub.status} cannot be rejected.`, 409);
      }

      const [payRows] = await conn.query(
        `SELECT * FROM subscription_payments WHERE subscription_id = ? FOR UPDATE`,
        [sub.id]
      );
      if (!payRows.length) {
        throw issue('PAYMENT_NOT_REFUNDABLE', 'No payment record found for this subscription.', 409);
      }
      const payment = payRows[0];
      if (payment.status !== 'VERIFIED') {
        throw issue('PAYMENT_NOT_REFUNDABLE', `Payment in status ${payment.status} cannot be refunded through rejection workflow.`, 409);
      }
      if (String(payment.currency || 'PKR').toUpperCase() !== 'PKR' || Number(payment.amount_pkr) <= 0) {
        throw issue('INVALID_PAYMENT_AMOUNT', 'Payment amount or currency is invalid for refund.', 422);
      }

      const { transactionToken, providerReference } = this._extractOriginalTxIdentifiers(payment);
      if (!payment.tracker_token || (!transactionToken && !providerReference)) {
        throw issue('MISSING_REFUND_IDENTIFIERS', 'Verified payment lacks required Safepay tracker/transaction identifiers.', 422);
      }

      const [profileRows] = await conn.query(
        `SELECT subscription_plan FROM supplier_profiles WHERE supplier_id = ? FOR UPDATE`,
        [sub.supplier_id]
      );
      const currentEffectivePlan = (profileRows[0]?.subscription_plan || 'STARTER').toUpperCase();
      const revertedStatus = currentEffectivePlan === 'STARTER' ? 'STARTER_ACTIVE' : 'ACTIVE';

      await conn.query(
        `UPDATE supplier_subscriptions
         SET status = 'CANCELLED',
             updated_at = NOW()
         WHERE id = ?`,
        [sub.id]
      );
      await conn.query(
        `UPDATE supplier_profiles SET subscription_status = ?, updated_at = NOW() WHERE supplier_id = ?`,
        [revertedStatus, sub.supplier_id]
      );

      const idempotencyKey = `sub_refund_pay_${payment.id}`;
      const [refundInsert] = await conn.query(
        `INSERT INTO subscription_refunds
         (subscription_id, payment_id, supplier_id, amount_pkr, currency, provider_api_version, provider_environment,
          tracker_token, original_transaction_token, original_provider_reference, idempotency_key,
          status, rejection_reason, initiated_by)
         VALUES (?, ?, ?, ?, 'PKR', ?, ?, ?, ?, ?, ?, 'REFUND_PENDING', ?, ?)`,
        [
          sub.id,
          payment.id,
          sub.supplier_id,
          payment.amount_pkr,
          payment.provider_api_version || 'V1',
          payment.provider_environment || safepayAdapter.env || 'sandbox',
          payment.tracker_token,
          transactionToken,
          providerReference,
          idempotencyKey,
          cleanReason.slice(0, 500),
          adminUser.id
        ]
      );
      refundId = refundInsert.insertId;

      await conn.query(
        `UPDATE subscription_payments SET status = 'REFUND_PENDING', updated_at = NOW() WHERE id = ?`,
        [payment.id]
      );

      await conn.query(
        `INSERT INTO system_audit_logs (actor_id, actor_role, action, entity_name, entity_id, previous_value, new_value)
         VALUES (?, ?, 'SUBSCRIPTION_ADMIN_REJECTED', 'supplier_subscriptions', ?, ?, ?)`,
        [
          adminUser.id,
          adminUser.role,
          sub.id,
          JSON.stringify({ status: 'PAID_PENDING' }),
          JSON.stringify({
            status: 'CANCELLED',
            plan_code: sub.plan_code,
            reason: cleanReason,
            refund_id: refundId,
            refund_status: 'REFUND_PENDING',
            refund_amount_pkr: payment.amount_pkr
          })
        ]
      );

      supplierId = sub.supplier_id;
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    const executed = await this._executeRefundAttempt({
      refundId,
      actorUser: adminUser,
      mockClient
    });

    return {
      entitlements: await subscriptionEntitlementService.getSupplierEntitlements(supplierId),
      rejected: true,
      already_rejected: false,
      refund: executed.refund
    };
  }

  async retrySubscriptionRefund({ adminUser, subscriptionId, mockClient = null }) {
    const [rows] = await db.query(
      `SELECT * FROM subscription_refunds WHERE subscription_id = ? LIMIT 1`,
      [Number(subscriptionId)]
    );
    if (!rows.length) {
      throw issue('REFUND_RECORD_NOT_FOUND', 'No refund record exists for this subscription.', 404);
    }
    const refund = rows[0];
    if (refund.status === 'REFUNDED') {
      return {
        refund,
        already_refunded: true,
        entitlements: await subscriptionEntitlementService.getSupplierEntitlements(refund.supplier_id)
      };
    }
    if (refund.status === 'REFUND_PROCESSING') {
      return this.syncSubscriptionRefundStatus({ adminUser, subscriptionId, mockClient });
    }

    const executed = await this._executeRefundAttempt({
      refundId: refund.id,
      actorUser: adminUser,
      mockClient
    });
    return {
      refund: executed.refund,
      already_refunded: false,
      skipped_duplicate: executed.skipped_duplicate,
      entitlements: await subscriptionEntitlementService.getSupplierEntitlements(refund.supplier_id)
    };
  }

  async syncSubscriptionRefundStatus({ adminUser = null, subscriptionId, mockClient = null }) {
    const [rows] = await db.query(
      `SELECT sr.*, ss.plan_code
       FROM subscription_refunds sr
       JOIN supplier_subscriptions ss ON ss.id = sr.subscription_id
       WHERE sr.subscription_id = ? LIMIT 1`,
      [Number(subscriptionId)]
    );
    if (!rows.length) {
      throw issue('REFUND_RECORD_NOT_FOUND', 'No refund record exists for this subscription.', 404);
    }
    const refund = rows[0];
    if (refund.status === 'REFUNDED') {
      return {
        refund,
        already_refunded: true,
        entitlements: await subscriptionEntitlementService.getSupplierEntitlements(refund.supplier_id)
      };
    }

    const verified = await safepayAdapter.fetchRefundStatus({
      trackerToken: refund.tracker_token,
      refundReference: refund.provider_refund_reference,
      apiVersion: refund.provider_api_version || 'V1',
      mockClient
    });
    const verifiedState = String(verified?.providerStatus || '').toUpperCase().trim();

    if (REFUND_CONFIRMED_STATES.has(verifiedState)) {
      const verifiedCurr = String(verified?.currency || 'PKR').toUpperCase().trim();
      if (verifiedCurr !== 'PKR') {
        throw issue('CURRENCY_MISMATCH', `Refund currency mismatch: expected PKR, got ${verifiedCurr}.`, 422);
      }
      if (verified?.refundedAmount !== undefined && verified?.refundedAmount !== null) {
        const expStr = exactDecimal.toCanonicalString(refund.amount_pkr, 2);
        const gotStr = exactDecimal.toCanonicalString(verified.refundedAmount, 2);
        if (!exactDecimal.exactDecimalEquals(expStr, gotStr, 2)) {
          throw issue('REFUND_AMOUNT_MISMATCH', `Expected full refund ${expStr}, provider returned ${gotStr}.`, 422);
        }
      }
      const confirmed = await this._applyConfirmedRefund({
        refundId: refund.id,
        providerRefundReference: verified?.refundReference || refund.provider_refund_reference,
        providerPayload: verified?.rawResponse || null,
        actorUser: adminUser,
        source: 'admin_refund_sync'
      });
      await this._notifySupplierRefundStatus({
        supplierId: refund.supplier_id,
        subscriptionId: refund.subscription_id,
        planCode: refund.plan_code,
        amountPkr: refund.amount_pkr,
        rejectionReason: refund.rejection_reason,
        refundStatus: 'REFUNDED',
        refundReference: confirmed.refund.provider_refund_reference
      });
      return {
        refund: confirmed.refund,
        already_refunded: false,
        entitlements: await subscriptionEntitlementService.getSupplierEntitlements(refund.supplier_id)
      };
    }

    if (REFUND_FAILED_STATES.has(verifiedState)) {
      const reason = `Safepay refund status: ${verifiedState}`;
      await db.query(
        `UPDATE subscription_refunds SET status = 'REFUND_FAILED', failure_reason = ?, updated_at = NOW() WHERE id = ?`,
        [reason, refund.id]
      );
      await db.query(
        `UPDATE subscription_payments SET status = 'REFUND_FAILED', failure_reason = ?, updated_at = NOW() WHERE id = ?`,
        [reason, refund.payment_id]
      );
    }

    const [updated] = await db.query(`SELECT * FROM subscription_refunds WHERE id = ?`, [refund.id]);
    return {
      refund: updated[0],
      already_refunded: false,
      entitlements: await subscriptionEntitlementService.getSupplierEntitlements(refund.supplier_id)
    };
  }

  async manualReconcileSubscriptionRefund({ adminUser, subscriptionId, providerRefundReference, evidenceNotes }) {
    const cleanRef = String(providerRefundReference || '').trim();
    const cleanNotes = String(evidenceNotes || '').trim();

    if (!/^[A-Za-z0-9:_-]{6,120}$/.test(cleanRef)) {
      throw issue(
        'INVALID_REFUND_REFERENCE',
        'Provide a valid Safepay refund reference/receipt ID (6-120 alphanumeric, colon, dash, or underscore characters).',
        400
      );
    }
    if (cleanNotes.length < 10) {
      throw issue(
        'EVIDENCE_NOTES_REQUIRED',
        'Provide authoritative verification notes (at least 10 characters, e.g. Safepay Dashboard refund receipt confirmed).',
        400
      );
    }

    const conn = await db.getConnection();
    let supplierId = null;
    let planCode = null;
    let amountPkr = 0;
    let rejectionReason = '';

    try {
      await conn.beginTransaction();
      const [subRows] = await conn.query(
        `SELECT * FROM supplier_subscriptions WHERE id = ? FOR UPDATE`,
        [Number(subscriptionId)]
      );
      if (!subRows.length) throw issue('SUBSCRIPTION_NOT_FOUND', 'Subscription record not found.', 404);
      const sub = subRows[0];
      if (sub.status !== 'CANCELLED') {
        throw issue('INVALID_SUBSCRIPTION_STATUS', 'Only rejected/cancelled subscriptions can be manually refund-reconciled.', 409);
      }

      const [refundRows] = await conn.query(
        `SELECT * FROM subscription_refunds WHERE subscription_id = ? FOR UPDATE`,
        [sub.id]
      );
      if (!refundRows.length) {
        throw issue('REFUND_RECORD_NOT_FOUND', 'No refund record exists for this subscription.', 404);
      }
      const refund = refundRows[0];
      if (refund.status === 'REFUNDED') {
        throw issue('ALREADY_REFUNDED', 'This subscription payment is already marked REFUNDED.', 409);
      }

      const [dupRefRows] = await conn.query(
        `SELECT id FROM subscription_refunds WHERE provider_refund_reference = ? AND id <> ? LIMIT 1`,
        [cleanRef, refund.id]
      );
      if (dupRefRows.length) {
        throw issue('DUPLICATE_REFUND_REFERENCE', 'This Safepay refund reference is already assigned to another refund.', 409);
      }

      const evidencePayload = {
        manual_reconciliation: true,
        reconciled_by_admin_id: adminUser.id,
        reconciled_at: new Date().toISOString(),
        provider_refund_reference: cleanRef,
        evidence_notes: cleanNotes
      };

      await conn.query(
        `UPDATE subscription_refunds
         SET status = 'REFUNDED',
             provider_refund_reference = ?,
             provider_payload = ?,
             failure_reason = NULL,
             confirmed_at = NOW(),
             updated_at = NOW()
         WHERE id = ?`,
        [cleanRef, JSON.stringify(evidencePayload), refund.id]
      );
      await conn.query(
        `UPDATE subscription_payments
         SET status = 'REFUNDED',
             failure_reason = NULL,
             updated_at = NOW()
         WHERE id = ?`,
        [refund.payment_id]
      );
      await conn.query(
        `INSERT INTO system_audit_logs (actor_id, actor_role, action, entity_name, entity_id, previous_value, new_value)
         VALUES (?, ?, 'SUBSCRIPTION_REFUND_MANUAL_RECONCILED', 'subscription_refunds', ?, ?, ?)`,
        [
          adminUser.id,
          adminUser.role,
          refund.id,
          JSON.stringify({ status: refund.status, provider_refund_reference: refund.provider_refund_reference }),
          JSON.stringify({
            status: 'REFUNDED',
            subscription_id: refund.subscription_id,
            payment_id: refund.payment_id,
            amount_pkr: refund.amount_pkr,
            provider_refund_reference: cleanRef,
            evidence_notes: cleanNotes
          })
        ]
      );

      supplierId = refund.supplier_id;
      planCode = sub.plan_code;
      amountPkr = refund.amount_pkr;
      rejectionReason = refund.rejection_reason;
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    await this._notifySupplierRefundStatus({
      supplierId,
      subscriptionId: Number(subscriptionId),
      planCode,
      amountPkr,
      rejectionReason,
      refundStatus: 'REFUNDED',
      refundReference: cleanRef
    });

    const [updated] = await db.query(`SELECT * FROM subscription_refunds WHERE subscription_id = ? LIMIT 1`, [Number(subscriptionId)]);
    return {
      refund: updated[0],
      manually_reconciled: true,
      entitlements: await subscriptionEntitlementService.getSupplierEntitlements(supplierId)
    };
  }

  async handleRefundWebhookEvent({ paymentId, eventType, payloadData = {}, mockClient = null }) {
    const [refundRows] = await db.query(
      `SELECT sr.*, ss.plan_code
       FROM subscription_refunds sr
       JOIN supplier_subscriptions ss ON ss.id = sr.subscription_id
       WHERE sr.payment_id = ? LIMIT 1`,
      [Number(paymentId)]
    );
    if (!refundRows.length) {
      return { handled: false, reason: 'No subscription refund record for payment' };
    }
    const refund = refundRows[0];
    if (refund.status === 'REFUNDED') {
      return { refund, already_refunded: true };
    }

    if (eventType === 'refund.failed' || eventType === 'payment.refund_failed') {
      const failReason = payloadData?.failure_reason || payloadData?.reason || `Safepay webhook event: ${eventType}`;
      await db.query(
        `UPDATE subscription_refunds SET status = 'REFUND_FAILED', failure_reason = ?, provider_payload = ?, updated_at = NOW() WHERE id = ?`,
        [String(failReason).slice(0, 480), JSON.stringify(payloadData), refund.id]
      );
      await db.query(
        `UPDATE subscription_payments SET status = 'REFUND_FAILED', failure_reason = ?, updated_at = NOW() WHERE id = ?`,
        [String(failReason).slice(0, 250), refund.payment_id]
      );
      await this._notifySupplierRefundStatus({
        supplierId: refund.supplier_id,
        subscriptionId: refund.subscription_id,
        planCode: refund.plan_code,
        amountPkr: refund.amount_pkr,
        rejectionReason: refund.rejection_reason,
        refundStatus: 'REFUND_FAILED',
        refundReference: refund.provider_refund_reference,
        failureReason: String(failReason).slice(0, 250)
      });
      const [updated] = await db.query(`SELECT * FROM subscription_refunds WHERE id = ?`, [refund.id]);
      return { refund: updated[0], status: 'REFUND_FAILED' };
    }

    return this.syncSubscriptionRefundStatus({
      adminUser: null,
      subscriptionId: refund.subscription_id,
      mockClient
    });
  }
}

module.exports = new SubscriptionBillingService();
