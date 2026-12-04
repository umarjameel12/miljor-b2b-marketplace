'use strict';
// =============================================================================
// Phase B11 Gate: Post-Rejection Automatic Full Refund
// Strictly scoped to miljor_test_db with disposable fixture cleanup.
// =============================================================================
process.env.NODE_ENV = 'test';
process.env.TEST_DB_NAME = 'miljor_test_db';
process.env.SAFEPAY_ENV = 'sandbox';
process.env.SAFEPAY_PUBLIC_KEY = process.env.SAFEPAY_PUBLIC_KEY || 'sec_test_pub_key_b11';
process.env.SAFEPAY_SECRET_KEY = process.env.SAFEPAY_SECRET_KEY || 'sec_test_secret_key_b11';
process.env.SAFEPAY_WEBHOOK_SECRET = process.env.SAFEPAY_WEBHOOK_SECRET || 'sec_test_webhook_secret_b11';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const jwt = require('jsonwebtoken');

const app = require('../server');
const db = require('../src/config/db');
const subscriptionBillingService = require('../src/services/subscriptionBillingService');
const subscriptionEntitlementService = require('../src/services/subscriptionEntitlementService');

let server;
let baseUrl;
let passed = 0;

function pass(label) {
  passed += 1;
  console.log(`PASS ${passed}: ${label}`);
}

function makeToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role },
    process.env.JWT_SECRET || 'miljor_jwt_secret_dev_key_2026',
    { expiresIn: '1h', issuer: 'miljor-api', audience: 'miljor-app' }
  );
}

async function api(path, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(new URL(path, baseUrl), {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch {}
        resolve({ status: res.statusCode, json, raw });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

async function run() {
  const [dbCheck] = await db.query('SELECT DATABASE() AS db_name');
  assert.equal(dbCheck[0].db_name, 'miljor_test_db', 'Must run exclusively on miljor_test_db');
  pass('Database isolation verified: miljor_test_db');

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  const tag = `${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
  let supplierId = null;
  let adminId = null;
  const createdSubIds = [];
  const createdPayIds = [];

  try {
    // Seed disposable supplier + admin
    const [supIns] = await db.query(
      `INSERT INTO users (full_name, business_name, email, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, ?, 'hash_test', 'SUPPLIER', 1, 'VERIFIED')`,
      [`Refund Test Supplier ${tag}`, `Lahore Mills ${tag}`, `refund_sup_${tag}@miljor.test`]
    );
    supplierId = supIns.insertId;

    await db.query(
      `INSERT INTO supplier_profiles
       (supplier_id, contact_person_name, contact_person_phone, verification_status, subscription_plan, subscription_status, max_active_listings, transaction_fee_percent)
       VALUES (?, ?, '+923001112233', 'VERIFIED', 'STARTER', 'STARTER_ACTIVE', 12, 3.00)`,
      [supplierId, `Refund Test Supplier ${tag}`]
    );

    const [adminIns] = await db.query(
      `INSERT INTO users (full_name, email, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, 'hash_test', 'SUPER_ADMIN', 1, 'VERIFIED')`,
      [`Refund Test Admin ${tag}`, `refund_adm_${tag}@miljor.test`]
    );
    adminId = adminIns.insertId;

    const adminUser = { id: adminId, email: `refund_adm_${tag}@miljor.test`, role: 'SUPER_ADMIN' };
    const supplierToken = makeToken({ id: supplierId, email: `refund_sup_${tag}@miljor.test`, role: 'SUPPLIER' });
    const adminToken = makeToken(adminUser);

    // Helper to create a checkout + verified payment -> PAID_PENDING
    async function createVerifiedPendingSub(planCode, suffix) {
      const tracker = `track_test_${tag}_${suffix}`;
      const txToken = `trans_test_${tag}_${suffix}`;
      const provRef = `REF_${suffix}_${tag}`;
      const amount = planCode === 'BUSINESS' ? 5499 : 2999;

      const checkout = await subscriptionBillingService.initiateCheckout({
        supplierId,
        planCode,
        billingCycle: 'MONTHLY',
        idempotencyKey: `idem_ref_${tag}_${suffix}`,
        mockClient: {
          fetchTracker: async () => ({ data: { state: 'TRACKER_CANCELLED', currency: 'PKR', amount } }),
          init: async () => ({ trackerToken: tracker, rawResponse: { data: { token: tracker } } }),
          createPassportToken: async () => 'tbt_test_mock'
        }
      });
      createdPayIds.push(checkout.payment.id);

      const verified = await subscriptionBillingService.verifyAndActivatePayment({
        supplierId,
        paymentId: checkout.payment.id,
        mockClient: {
          fetchTracker: async () => ({
            data: {
              token: tracker,
              state: 'TRACKER_ENDED',
              amount,
              currency: 'PKR',
              transaction: {
                token: txToken,
                tracker,
                amount,
                currency: 'PKR',
                reference: provRef
              }
            }
          })
        }
      });
      assert.equal(verified.status, 'PAID_PENDING');
      const [payRow] = await db.query(`SELECT * FROM subscription_payments WHERE id = ?`, [checkout.payment.id]);
      createdSubIds.push(payRow[0].subscription_id);
      return { payment: payRow[0], subscriptionId: payRow[0].subscription_id, tracker, txToken, provRef, amount };
    }

    // 1. Mandatory rejection reason validation
    const case1 = await createVerifiedPendingSub('GROWTH', 'c1');
    await assert.rejects(
      () => subscriptionBillingService.rejectPaidSubscription({ adminUser, subscriptionId: case1.subscriptionId, reason: 'no' }),
      (err) => err.code === 'REJECTION_REASON_REQUIRED'
    );
    pass('Mandatory rejection reason enforced');

    // 2. Rejection triggers full refund + provider confirmation marks REFUNDED + keeps STARTER inactive
    let refundCallsC1 = 0;
    const mockConfirmedClient = {
      fetchTracker: async () => ({
        data: {
          token: case1.tracker,
          state: 'TRACKER_ENDED',
          currency: 'PKR',
          amount: 2999,
          transaction: { token: case1.txToken, tracker: case1.tracker, reference: case1.provRef, amount: 2999, currency: 'PKR' }
        }
      }),
      initiateRefund: async (params) => {
        refundCallsC1 += 1;
        assert.equal(params.amount, 2999);
        assert.equal(params.currency, 'PKR');
        assert.equal(params.trackerToken, case1.tracker);
        assert.equal(params.transactionToken, case1.txToken);
        return { httpStatus: 200, providerStatus: 'ACCEPTED', refundReference: `sf_ref_${tag}_1`, refundedAmount: 2999, currency: 'PKR', rawResponse: { ok: true } };
      },
      fetchRefundStatus: async () => ({
        providerStatus: 'REFUNDED',
        refundReference: `sf_ref_${tag}_1`,
        refundedAmount: 2999,
        currency: 'PKR',
        rawResponse: { state: 'REFUNDED', amount: 2999, currency: 'PKR' }
      })
    };

    const rej1 = await subscriptionBillingService.rejectPaidSubscription({
      adminUser,
      subscriptionId: case1.subscriptionId,
      reason: 'KYB documents mismatch for Growth tier',
      mockClient: mockConfirmedClient
    });
    assert.equal(rej1.rejected, true);
    assert.equal(rej1.refund.status, 'REFUNDED');
    assert.equal(Number(rej1.refund.amount_pkr), 2999);
    assert.equal(rej1.refund.provider_refund_reference, `sf_ref_${tag}_1`);
    assert.equal(rej1.entitlements.plan_code, 'STARTER');
    assert.equal(refundCallsC1, 1);

    const [p1Row] = await db.query(`SELECT status FROM subscription_payments WHERE id = ?`, [case1.payment.id]);
    assert.equal(p1Row[0].status, 'REFUNDED');
    const [s1Row] = await db.query(`SELECT status FROM supplier_subscriptions WHERE id = ?`, [case1.subscriptionId]);
    assert.equal(s1Row[0].status, 'CANCELLED');
    pass('Rejection triggered full PKR 2,999 refund, confirmed REFUNDED, kept STARTER active');

    // 3. Duplicate rejection / duplicate retry cannot issue duplicate refunds
    const dupRej = await subscriptionBillingService.rejectPaidSubscription({
      adminUser,
      subscriptionId: case1.subscriptionId,
      reason: 'Duplicate rejection attempt',
      mockClient: mockConfirmedClient
    });
    assert.equal(dupRej.already_rejected, true);
    assert.equal(dupRej.refund.status, 'REFUNDED');

    const dupRetry = await subscriptionBillingService.retrySubscriptionRefund({
      adminUser,
      subscriptionId: case1.subscriptionId,
      mockClient: mockConfirmedClient
    });
    assert.equal(dupRetry.already_refunded, true);
    assert.equal(refundCallsC1, 1, 'Safepay initiateRefund must NEVER be called twice for same payment');
    pass('Duplicate rejection and retry are strictly idempotent (zero duplicate refunds)');

    // 4. Rejected subscription can never be approved/activated
    await assert.rejects(
      () => subscriptionBillingService.approvePaidSubscription({ adminUser, subscriptionId: case1.subscriptionId }),
      (err) => err.code === 'INVALID_SUBSCRIPTION_STATUS'
    );
    const entAfter = await subscriptionEntitlementService.getSupplierEntitlements(supplierId);
    assert.equal(entAfter.plan_code, 'STARTER');
    pass('Rejected subscription cannot be activated');

    // 5. Supplier notification check
    const [notifRows] = await db.query(
      `SELECT event_type, title, message FROM platform_notifications WHERE user_id = ? AND event_type = 'SUBSCRIPTION_REJECTED' ORDER BY id DESC LIMIT 1`,
      [supplierId]
    );
    assert.equal(notifRows.length, 1);
    assert.ok(notifRows[0].message.includes('2,999'));
    assert.ok(notifRows[0].message.includes('REFUNDED'));
    pass('Supplier received rejection notification with full refund amount and REFUNDED status');

    // 6. Failed refund stays REFUND_FAILED, preserves rejection, and is safely retryable -> REFUNDED
    const case2 = await createVerifiedPendingSub('BUSINESS', 'c2');
    let attemptC2 = 0;
    const mockFailThenSuccessClient = {
      fetchTracker: async () => ({
        data: {
          token: case2.tracker,
          state: 'TRACKER_ENDED',
          currency: 'PKR',
          amount: 5499,
          transaction: { token: case2.txToken, tracker: case2.tracker, reference: case2.provRef, amount: 5499, currency: 'PKR' }
        }
      }),
      initiateRefund: async () => {
        attemptC2 += 1;
        if (attemptC2 === 1) {
          const e = new Error('Safepay refund API temporarily unavailable (503)');
          e.code = 'SAFEPAY_REFUND_API_ERROR';
          throw e;
        }
        return { httpStatus: 200, providerStatus: 'ACCEPTED', refundReference: `sf_ref_${tag}_2`, refundedAmount: 5499, currency: 'PKR' };
      },
      fetchRefundStatus: async () => ({
        providerStatus: 'REFUND_COMPLETED',
        refundReference: `sf_ref_${tag}_2`,
        refundedAmount: 5499,
        currency: 'PKR'
      })
    };

    const rej2 = await subscriptionBillingService.rejectPaidSubscription({
      adminUser,
      subscriptionId: case2.subscriptionId,
      reason: 'Compliance hold on Business upgrade',
      mockClient: mockFailThenSuccessClient
    });
    assert.equal(rej2.refund.status, 'REFUND_FAILED');
    assert.ok(rej2.refund.failure_reason.includes('503'));
    assert.equal(rej2.refund.attempt_count, 1);
    assert.equal(rej2.entitlements.plan_code, 'STARTER');

    const retry2 = await subscriptionBillingService.retrySubscriptionRefund({
      adminUser,
      subscriptionId: case2.subscriptionId,
      mockClient: mockFailThenSuccessClient
    });
    assert.equal(retry2.refund.status, 'REFUNDED');
    assert.equal(retry2.refund.attempt_count, 2);
    const [refundRowsC2] = await db.query(`SELECT COUNT(*) AS cnt FROM subscription_refunds WHERE payment_id = ?`, [case2.payment.id]);
    assert.equal(Number(refundRowsC2[0].cnt), 1, 'Unique constraint ensures single refund row across retries');
    pass('Failed refund recorded REFUND_FAILED, preserved rejection, and retried safely to REFUNDED');

    // 7. HTTP 200 without confirmed REFUNDED stays REFUND_PROCESSING until webhook confirms
    const case3 = await createVerifiedPendingSub('GROWTH', 'c3');
    const mockAsyncClient = {
      fetchTracker: async () => ({
        data: {
          token: case3.tracker,
          state: 'TRACKER_ENDED',
          currency: 'PKR',
          amount: 2999,
          transaction: { token: case3.txToken, tracker: case3.tracker, reference: case3.provRef, amount: 2999, currency: 'PKR' }
        }
      }),
      initiateRefund: async () => ({
        httpStatus: 200,
        providerStatus: 'REFUND_PROCESSING',
        refundReference: `sf_ref_${tag}_3`,
        refundedAmount: 2999,
        currency: 'PKR'
      }),
      fetchRefundStatus: async () => ({
        providerStatus: 'REFUND_PROCESSING',
        refundReference: `sf_ref_${tag}_3`,
        refundedAmount: 2999,
        currency: 'PKR'
      })
    };

    const rej3 = await subscriptionBillingService.rejectPaidSubscription({
      adminUser,
      subscriptionId: case3.subscriptionId,
      reason: 'Async settlement verification test',
      mockClient: mockAsyncClient
    });
    assert.equal(rej3.refund.status, 'REFUND_PROCESSING');
    const [p3Mid] = await db.query(`SELECT status FROM subscription_payments WHERE id = ?`, [case3.payment.id]);
    assert.equal(p3Mid[0].status, 'REFUND_PROCESSING', 'HTTP 200 processing must NOT falsely mark REFUNDED');

    const webhookBody = JSON.stringify({
      type: 'payment.refunded',
      data: { tracker: case3.tracker, refund: { reference: `sf_ref_${tag}_3`, amount: 2999, currency: 'PKR', state: 'REFUNDED' } }
    });
    const webhookSig = crypto
      .createHmac('sha512', process.env.SAFEPAY_WEBHOOK_SECRET)
      .update(Buffer.from(webhookBody, 'utf8'))
      .digest('hex');

    const webhookRes = await subscriptionBillingService.processSubscriptionWebhook({
      rawBody: Buffer.from(webhookBody, 'utf8'),
      signature: webhookSig,
      eventId: `evt_ref_${tag}_3`,
      eventType: 'payment.refunded',
      mockClient: {
        fetchRefundStatus: async () => ({
          providerStatus: 'REFUNDED',
          refundReference: `sf_ref_${tag}_3`,
          refundedAmount: 2999,
          currency: 'PKR'
        })
      }
    });
    assert.equal(webhookRes.handled, true);
    assert.equal(webhookRes.refund.status, 'REFUNDED');
    pass('HTTP 200 processing stayed REFUND_PROCESSING until authoritative webhook confirmation -> REFUNDED');

    // 8. Unverified/PENDING payment cannot be refunded through rejection workflow
    const pendingCheckout = await subscriptionBillingService.initiateCheckout({
      supplierId,
      planCode: 'GROWTH',
      billingCycle: 'MONTHLY',
      idempotencyKey: `idem_unverified_${tag}`,
      mockClient: {
        init: async () => ({ trackerToken: `track_unverified_${tag}`, rawResponse: {} }),
        createPassportToken: async () => 'tbt_mock'
      }
    });
    createdPayIds.push(pendingCheckout.payment.id);
    const [fakeSubIns] = await db.query(
      `INSERT INTO supplier_subscriptions (supplier_id, plan_code, status, current_period_start, current_period_end, billing_cycle, price_pkr)
       VALUES (?, 'GROWTH', 'PAID_PENDING', NOW(), DATE_ADD(NOW(), INTERVAL 30 DAY), 'MONTHLY', 2999.00)`,
      [supplierId]
    );
    createdSubIds.push(fakeSubIns.insertId);
    await db.query(`UPDATE subscription_payments SET subscription_id = ? WHERE id = ?`, [fakeSubIns.insertId, pendingCheckout.payment.id]);

    await assert.rejects(
      () => subscriptionBillingService.rejectPaidSubscription({
        adminUser,
        subscriptionId: fakeSubIns.insertId,
        reason: 'Attempt refund on unverified pending payment'
      }),
      (err) => err.code === 'PAYMENT_NOT_REFUNDABLE'
    );
    pass('Unverified PENDING payment blocked from refund workflow');

    // 9. Admin HTTP endpoints & RBAC enforcement
    const supDenied = await api('/api/v1/admin/subscriptions/refunds', {
      headers: { Authorization: `Bearer ${supplierToken}` }
    });
    assert.equal(supDenied.status, 403);

    const adminList = await api('/api/v1/admin/subscriptions/refunds', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(adminList.status, 200);
    assert.ok(adminList.json.data.refunds.some((r) => Number(r.subscription_id) === Number(case1.subscriptionId)));
    pass('Admin refunds list endpoint enforces RBAC and returns refund lifecycle records');

    // 10. Verify @sfpy/node-core SDK signature, path, auth header, minor units & TRACKER_ENDED guard
    const SafepaySdk = require('@sfpy/node-core');
    const sdkProbe = SafepaySdk(process.env.SAFEPAY_SECRET_KEY, {
      authType: 'secret',
      host: 'https://sandbox.api.getsafepay.com'
    });
    assert.equal(typeof sdkProbe.order.cancel.refund, 'function', '@sfpy/node-core order.cancel.refund must be available');
    const reqOpts = sdkProbe.order.cancel._getRequestOpts(
      ['track_07195ac0-9e62-4a13-9a0e-d6ed4e82cdca', { currency: 'PKR', amount: Math.round(5499 * 100) }],
      { method: 'POST', path: '/payments/v3/{tracker}/refund', urlParams: ['tracker'] }
    );
    assert.equal(reqOpts.requestMethod, 'POST');
    assert.equal(reqOpts.requestPath, '/order/payments/v3/track_07195ac0-9e62-4a13-9a0e-d6ed4e82cdca/refund');
    assert.deepEqual(reqOpts.bodyData, { currency: 'PKR', amount: 549900 });
    const builtHeaders = sdkProbe._requestSender._makeHeaders(null, reqOpts.headers);
    assert.equal(builtHeaders['x-sfpy-merchant-secret'], process.env.SAFEPAY_SECRET_KEY);

    const safepayAdapter = require('../src/services/safepayAdapter');
    const origFetchTracker = safepayAdapter.fetchTracker.bind(safepayAdapter);
    safepayAdapter.fetchTracker = async () => ({
      data: { token: `track_ended_${tag}`, state: 'TRACKER_ENDED', amount: 2999, currency: 'PKR' }
    });
    const nonRefundCheck = await safepayAdapter.fetchRefundStatus({ trackerToken: `track_ended_${tag}` });
    assert.equal(nonRefundCheck.providerStatus, 'NOT_REFUNDED_TRACKER_ENDED', 'TRACKER_ENDED must never be treated as refunded');

    safepayAdapter.fetchTracker = async () => ({
      data: { token: `track_refunded_${tag}`, state: 'TRACKER_REFUNDED', amount: 2999, currency: 'PKR' }
    });
    const refundedCheck = await safepayAdapter.fetchRefundStatus({ trackerToken: `track_refunded_${tag}` });
    assert.equal(refundedCheck.providerStatus, 'TRACKER_REFUNDED');
    safepayAdapter.fetchTracker = origFetchTracker;

    // V1 checkout must never silently run without mockClient
    await assert.rejects(
      () => safepayAdapter.createTracker({ amount: 2999, currency: 'PKR', orderCode: `ORD_V1_${tag}` }),
      (err) => err.code === 'V1_CHECKOUT_DISABLED'
    );

    // V1 trackers must NEVER be sent to V3 refund endpoint
    await assert.rejects(
      () => safepayAdapter.initiateRefund({
        trackerToken: `track_v1_legacy_${tag}`,
        transactionToken: `trans_v1_${tag}`,
        amount: 2999,
        currency: 'PKR',
        apiVersion: 'V1'
      }),
      (err) => err.code === 'V1_PROGRAMMATIC_REFUND_UNSUPPORTED'
    );
    pass('@sfpy/node-core SDK verified, V1 checkout disabled, and V1 blocked from V3 refund endpoint');

    const case4 = await createVerifiedPendingSub('GROWTH', 'c4');
    assert.equal(case4.payment.provider_api_version, 'V3');
    const rej4 = await subscriptionBillingService.rejectPaidSubscription({
      adminUser,
      subscriptionId: case4.subscriptionId,
      reason: 'Manual dashboard refund reconciliation test',
      mockClient: {
        fetchTracker: async () => ({
          data: {
            token: case4.tracker,
            state: 'TRACKER_ENDED',
            currency: 'PKR',
            amount: 2999,
            transaction: { token: case4.txToken, tracker: case4.tracker, reference: case4.provRef, amount: 2999, currency: 'PKR' }
          }
        }),
        initiateRefund: async () => {
          const e = new Error('Safepay SDK refund failed (HTTP 403): Merchant refund permission required');
          e.code = 'SAFEPAY_REFUND_API_ERROR';
          throw e;
        }
      }
    });
    assert.equal(rej4.refund.status, 'REFUND_FAILED');

    const badManual = await api(`/api/v1/admin/subscriptions/${case4.subscriptionId}/refund/manual-reconcile`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { provider_refund_reference: 'abc', evidence_notes: 'short' }
    });
    assert.equal(badManual.status, 400);

    const okManual = await api(`/api/v1/admin/subscriptions/${case4.subscriptionId}/refund/manual-reconcile`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        provider_refund_reference: `sfpy_dash_ref_${tag}`,
        evidence_notes: 'Verified full PKR 2,999 refund issued in Safepay Merchant Dashboard.'
      }
    });
    assert.equal(okManual.status, 200);
    assert.equal(okManual.json.data.refund.status, 'REFUNDED');
    assert.equal(okManual.json.data.refund.provider_refund_reference, `sfpy_dash_ref_${tag}`);

    const dupManual = await api(`/api/v1/admin/subscriptions/${case4.subscriptionId}/refund/manual-reconcile`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        provider_refund_reference: `sfpy_dash_ref_dup_${tag}`,
        evidence_notes: 'Attempt duplicate manual reconciliation.'
      }
    });
    assert.equal(dupManual.status, 409);
    pass('Admin manual refund reconciliation validates evidence, marks REFUNDED, and blocks duplicates');

    // Verify V3 hosted checkout URL uses /embedded/ with source=hosted and exact origin
    const v3Url = safepayAdapter.constructV3CheckoutUrl({
      trackerToken: `track_url_${tag}`,
      orderCode: `ORD_${tag}`,
      tbtToken: 'tbt_demo',
      redirectUrl: 'http://localhost:3001/supplier/subscription?payment_status=verify&tracker=track_url',
      cancelUrl: 'http://localhost:3001/supplier/subscription?payment_status=cancelled&order_code=ORD',
      webhooks: true
    });
    assert.ok(v3Url.includes('/embedded/?'), 'V3 checkout URL must use /embedded/ for V3 trackers');
    assert.ok(v3Url.includes('source=hosted'), 'V3 checkout URL must use source=hosted for redirect');
    assert.ok(v3Url.includes('tracker=track_url_'), 'V3 checkout URL must pass tracker');
    assert.ok(v3Url.includes('localhost%3A3001'), 'V3 checkout URL must preserve exact frontend origin');

    // Verify V3 tracker normalization against real Safepay V3 charge/capture payload
    const caseV3 = await subscriptionBillingService.initiateCheckout({
      supplierId,
      planCode: 'GROWTH',
      idempotencyKey: `idem_v3_charge_${tag}`,
      frontendOrigin: 'http://localhost:3001',
      mockClient: {
        createV3Session: async () => ({ trackerToken: `track_v3_cap_${tag}`, apiVersion: 'V3', environment: 'sandbox', rawResponse: {} }),
        createPassportToken: async () => 'tbt_v3_cap'
      }
    });
    createdPayIds.push(caseV3.payment.id);
    assert.ok(caseV3.checkout_url.includes('localhost%3A3001'));

    const v3Verified = await subscriptionBillingService.verifyAndActivatePayment({
      supplierId,
      paymentId: caseV3.payment.id,
      mockClient: {
        fetchTracker: async (tok) => ({
          data: {
            token: tok,
            state: 'TRACKER_ENDED',
            currency: 'PKR',
            amount: 2999,
            transaction: {
              token: `ch_${tag}`,
              reference: `7956382082286543204807`,
              tracker: tok,
              currency: 'PKR',
              amount: 2999,
              charge_token: `ch_${tag}`,
              capture_token: `cap_${tag}`
            }
          }
        })
      }
    });
    assert.equal(v3Verified.verified, true);
    assert.equal(v3Verified.pending_admin_approval, true);
    if (v3Verified.payment?.subscription_id) createdSubIds.push(v3Verified.payment.subscription_id);

    console.log(`\nB11_POST_REJECTION_REFUND_SUMMARY: ${passed} checks PASSED`);
  } finally {
    // Clean up only disposable fixtures created by this test
    if (createdPayIds.length) {
      await db.query(`DELETE FROM subscription_webhook_events WHERE tracker_token LIKE ?`, [`track_test_${tag}%`]);
      await db.query(`DELETE FROM subscription_refunds WHERE payment_id IN (?)`, [createdPayIds]);
      await db.query(`DELETE FROM subscription_payments WHERE id IN (?)`, [createdPayIds]);
    }
    if (createdSubIds.length) {
      await db.query(`DELETE FROM system_audit_logs WHERE entity_id IN (?) AND entity_name IN ('supplier_subscriptions','subscription_refunds')`, [createdSubIds]);
      await db.query(`DELETE FROM supplier_subscriptions WHERE id IN (?)`, [createdSubIds]);
    }
    if (supplierId) {
      await db.query(`DELETE FROM platform_notifications WHERE user_id = ?`, [supplierId]);
      await db.query(`DELETE FROM supplier_profiles WHERE supplier_id = ?`, [supplierId]);
      await db.query(`DELETE FROM users WHERE id = ?`, [supplierId]);
    }
    if (adminId) {
      await db.query(`DELETE FROM users WHERE id = ?`, [adminId]);
    }
    if (server) await new Promise((r) => server.close(r));
    await db.end();
  }
}

run().catch((err) => {
  console.error('B11_POST_REJECTION_REFUND_GATE FAILED:', err);
  process.exit(1);
});
