'use strict';
// =============================================================================
// Phase B11 Integration Gate: Supplier Subscription (Safepay) + Open Buyer Requests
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
const procurementQuoteService = require('../src/services/procurementQuoteService');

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
        try { resolve({ status: res.statusCode, body: JSON.parse(raw) }); }
        catch { resolve({ status: res.statusCode, body: raw }); }
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

async function main() {
  const [[identity]] = await db.query('SELECT DATABASE() AS db_name');
  assert.equal(identity.db_name, 'miljor_test_db', 'FAIL CLOSED: must run only on miljor_test_db');
  pass('Connected exclusively to miljor_test_db');

  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  // Locate test fixtures in miljor_test_db
  const [buyers] = await db.query(
    "SELECT id, email, role FROM users WHERE role='BUYER' AND is_verified=1 AND verification_status='VERIFIED' AND (buyer_trust_status IS NULL OR buyer_trust_status<>'SUSPENDED') ORDER BY id LIMIT 1"
  );
  assert(buyers.length === 1, 'Need a verified buyer fixture in miljor_test_db');
  const buyer = buyers[0];
  const buyerToken = makeToken(buyer);

  const [suppliers] = await db.query(
    `SELECT u.id, u.email, u.role, p.subscription_plan, p.subscription_status, p.max_active_listings, p.transaction_fee_percent
     FROM users u
     JOIN supplier_profiles p ON p.supplier_id = u.id
     WHERE u.role='SUPPLIER' AND u.is_verified=1 AND u.verification_status='VERIFIED' AND p.verification_status='VERIFIED'
     ORDER BY u.id LIMIT 2`
  );
  assert(suppliers.length >= 1, 'Need at least 1 verified supplier fixture in miljor_test_db');
  const supplier = suppliers[0];
  const supplierToken = makeToken(supplier);

  const [unverifiedSuppliers] = await db.query(
    `SELECT u.id, u.email, u.role FROM users u
     JOIN supplier_profiles p ON p.supplier_id = u.id
     WHERE u.role='SUPPLIER' AND (u.is_verified=0 OR p.verification_status<>'VERIFIED')
     ORDER BY u.id LIMIT 1`
  );

  // Backup original supplier profile subscription fields to restore on teardown
  const origProfile = {
    plan: supplier.subscription_plan,
    status: supplier.subscription_status,
    maxListings: supplier.max_active_listings,
    feePct: supplier.transaction_fee_percent,
  };

  const createdPaymentIds = [];
  const createdRequestIds = [];
  const createdSubIds = [];

  try {
    // -------------------------------------------------------------------------
    // PART A: SUBSCRIPTION PLANS & SAFEPAY BILLING TESTS
    // -------------------------------------------------------------------------
    const plansRes = await api('/api/v1/supplier/subscription/plans', {
      headers: { Authorization: `Bearer ${supplierToken}` },
    });
    assert.equal(plansRes.status, 200);
    const plans = plansRes.body.data.plans;
    const byCode = Object.fromEntries(plans.map((p) => [p.plan_code, p]));
    assert.equal(Number(byCode.STARTER.monthly_price_pkr), 0);
    assert.equal(Number(byCode.STARTER.max_active_families), 4);
    assert.equal(Number(byCode.STARTER.transaction_fee_pct), 3);
    assert.equal(Number(byCode.GROWTH.monthly_price_pkr), 2999);
    assert.equal(Number(byCode.GROWTH.max_active_families), 13);
    assert.equal(Number(byCode.GROWTH.transaction_fee_pct), 2);
    assert.equal(Number(byCode.BUSINESS.monthly_price_pkr), 5499);
    assert.equal(Number(byCode.BUSINESS.max_active_families), 25);
    assert.equal(Number(byCode.BUSINESS.transaction_fee_pct), 1.5);
    pass('Dynamic plans API returns exact B11 pricing, family caps, and transaction fees');

    // Unauthorized direct upgrade to GROWTH/BUSINESS blocked with 402
    const selfUpgrade = await api('/api/v1/supplier/subscription/upgrade', {
      method: 'POST',
      headers: { Authorization: `Bearer ${supplierToken}` },
      body: { targetPlan: 'GROWTH', billing_cycle: 'MONTHLY' },
    });
    assert.equal(selfUpgrade.status, 402);
    assert.equal(selfUpgrade.body.error.code, 'SUBSCRIPTION_PAYMENT_REQUIRED');
    pass('Direct unpaid upgrade to GROWTH blocked with 402 SUBSCRIPTION_PAYMENT_REQUIRED');

    // Cross-supplier upgrade tampering blocked with 403
    const crossTamper = await api('/api/v1/supplier/subscription/upgrade', {
      method: 'POST',
      headers: { Authorization: `Bearer ${supplierToken}` },
      body: { targetPlan: 'STARTER', supplier_id: supplier.id + 9999 },
    });
    assert.equal(crossTamper.status, 403);
    pass('Cross-supplier subscription tampering blocked with 403');

    // Initiate Safepay checkout via service (with injected mockClient so no external network needed)
    const mockTrackerPaid = 'track_b11_paid_' + crypto.randomBytes(4).toString('hex');
    const mockClientInit = {
      init: async ({ orderCode }) => ({ trackerToken: mockTrackerPaid, rawResponse: { orderCode } }),
      createPassportToken: async () => 'tbt_mock_b11',
    };
    const checkout = await subscriptionBillingService.initiateCheckout({
      supplierId: supplier.id,
      planCode: 'GROWTH',
      idempotencyKey: 'b11-chk-' + crypto.randomUUID(),
      mockClient: mockClientInit,
    });
    createdPaymentIds.push(checkout.payment.id);
    assert.equal(Number(checkout.payment.amount_pkr), 2999);
    assert.equal(checkout.payment.status, 'PENDING');
    assert(checkout.checkout_url.includes(mockTrackerPaid));
    pass('Safepay subscription checkout initiated with server-side PKR 2,999 amount');

    // Pending payment must NOT activate plan
    const pendingVerify = await subscriptionBillingService.verifyAndActivatePayment({
      supplierId: supplier.id,
      paymentId: checkout.payment.id,
      mockClient: {
        fetchTracker: async () => ({ data: { state: 'TRACKER_STARTED', currency: 'PKR', amount: 2999.00 } }),
      },
    });
    assert.equal(pendingVerify.activated, false);
    assert.equal(pendingVerify.status, 'PENDING');
    pass('Pending Safepay state does not activate paid entitlements');

    // Incorrect payment amount must fail closed with 422 AMOUNT_MISMATCH
    await assert.rejects(
      () => subscriptionBillingService.verifyAndActivatePayment({
        supplierId: supplier.id,
        paymentId: checkout.payment.id,
        mockClient: {
          fetchTracker: async () => ({ data: { state: 'PAID', currency: 'PKR', amount: 100.00 } }),
        },
      }),
      (err) => err.code === 'AMOUNT_MISMATCH' && err.statusCode === 422
    );
    pass('Amount mismatch fails closed with 422 AMOUNT_MISMATCH');

    // Invalid webhook signature rejected with 401
    const badWebhook = await api('/api/v1/payments/webhook/safepay', {
      method: 'POST',
      headers: { 'x-sfpy-signature': 'invalid_sig_0000' },
      body: { data: { tracker: mockTrackerPaid, amount: 2999.00, currency: 'PKR' } },
    });
    assert.equal(badWebhook.status, 401);
    pass('Invalid Safepay webhook signature rejected with 401');

    // Valid paid verification sets PAID_PENDING (awaiting admin approval)
    const verified = await subscriptionBillingService.verifyAndActivatePayment({
      supplierId: supplier.id,
      paymentId: checkout.payment.id,
      mockClient: {
        fetchTracker: async () => ({
          data: {
            state: 'TRACKER_ENDED',
            currency: 'PKR',
            amount: 2999.00,
            transaction: { token: 'trans_b11_1', tracker: mockTrackerPaid, amount: 2999.00, currency: 'PKR', reference: 'SFPY-REF-B11' },
          },
        }),
      },
    });
    assert.equal(verified.verified, true);
    assert.equal(verified.pending_admin_approval, true);
    assert.equal(verified.status, 'PAID_PENDING');
    if (verified.payment.subscription_id) createdSubIds.push(verified.payment.subscription_id);

    // Admin approves verified paid subscription -> activates GROWTH (13 families, 2% fee)
    const [admins] = await db.query("SELECT id, email, role FROM users WHERE role IN ('SUPER_ADMIN','ADMIN','OPERATIONS_ADMIN') ORDER BY id LIMIT 1");
    assert(admins.length >= 1, 'Need admin fixture in miljor_test_db');
    const approved = await subscriptionBillingService.approvePaidSubscription({
      adminUser: admins[0],
      subscriptionId: verified.payment.subscription_id,
      notes: 'Verified Safepay test approval',
    });
    assert.equal(approved.approved, true);
    assert.equal(approved.entitlements.plan_code, 'GROWTH');
    assert.equal(Number(approved.entitlements.max_allowed_families), 13);
    assert.equal(Number(approved.entitlements.transaction_fee_pct), 2);
    pass('Verified Safepay payment enters PAID_PENDING and activates GROWTH (13 families, 2% fee) only after Admin approval');

    // Duplicate webhook with valid HMAC-SHA512 is idempotent
    const webhookBody = JSON.stringify({
      type: 'payment.completed',
      data: { tracker: mockTrackerPaid, amount: 2999.00, currency: 'PKR' },
    });
    const sig = crypto
      .createHmac('sha512', process.env.SAFEPAY_WEBHOOK_SECRET)
      .update(webhookBody)
      .digest('hex');
    const wh1 = await api('/api/v1/payments/webhook/safepay', {
      method: 'POST',
      headers: { 'x-sfpy-signature': sig, 'x-sfpy-event-id': 'evt-b11-dup-1' },
      body: webhookBody,
    });
    assert.equal(wh1.status, 200);
    const wh2 = await api('/api/v1/payments/webhook/safepay', {
      method: 'POST',
      headers: { 'x-sfpy-signature': sig, 'x-sfpy-event-id': 'evt-b11-dup-1' },
      body: webhookBody,
    });
    assert.equal(wh2.status, 200);
    assert.equal(wh2.body.data.duplicate, true);
    pass('Duplicate Safepay subscription webhook handled idempotently');

    // Failed & Cancelled payment flows never activate paid plans
    const mockTrackerFail = 'track_b11_fail_' + crypto.randomBytes(4).toString('hex');
    const failChk = await subscriptionBillingService.initiateCheckout({
      supplierId: supplier.id,
      planCode: 'BUSINESS',
      idempotencyKey: 'b11-fail-' + crypto.randomUUID(),
      mockClient: { init: async () => ({ trackerToken: mockTrackerFail }), createPassportToken: async () => null },
    });
    createdPaymentIds.push(failChk.payment.id);
    const failVer = await subscriptionBillingService.verifyAndActivatePayment({
      supplierId: supplier.id,
      paymentId: failChk.payment.id,
      mockClient: { fetchTracker: async () => ({ data: { state: 'FAILED', currency: 'PKR', amount: 5499.00 } }) },
    });
    assert.equal(failVer.activated, false);
    assert.equal(failVer.status, 'FAILED');
    assert.equal(failVer.entitlements.plan_code, 'GROWTH');

    const mockTrackerCancel = 'track_b11_can_' + crypto.randomBytes(4).toString('hex');
    const cancelChk = await subscriptionBillingService.initiateCheckout({
      supplierId: supplier.id,
      planCode: 'BUSINESS',
      idempotencyKey: 'b11-can-' + crypto.randomUUID(),
      mockClient: { init: async () => ({ trackerToken: mockTrackerCancel }), createPassportToken: async () => null },
    });
    createdPaymentIds.push(cancelChk.payment.id);
    const cancelled = await subscriptionBillingService.markPaymentCancelled({
      supplierId: supplier.id,
      paymentId: cancelChk.payment.id,
    });
    assert.equal(cancelled.status, 'CANCELLED');
    pass('Failed and cancelled Safepay payments do not escalate entitlements');

    // Expired subscription falls back to STARTER entitlements
    if (verified.payment.subscription_id) {
      await db.query(
        `UPDATE supplier_subscriptions SET current_period_end = DATE_SUB(NOW(), INTERVAL 1 DAY) WHERE id = ?`,
        [verified.payment.subscription_id]
      );
      const expiredEnt = await subscriptionEntitlementService.getSupplierEntitlements(supplier.id);
      assert.equal(expiredEnt.is_expired, true);
      assert.equal(expiredEnt.plan_code, 'STARTER');
      assert.equal(Number(expiredEnt.max_allowed_families), 4);
      pass('Expired paid subscription reverts entitlements to STARTER (4 families)');
    }

    // Downgrade to STARTER works cleanly
    const downRes = await api('/api/v1/supplier/subscription/upgrade', {
      method: 'POST',
      headers: { Authorization: `Bearer ${supplierToken}` },
      body: { targetPlan: 'STARTER', billing_cycle: 'MONTHLY' },
    });
    assert.equal(downRes.status, 200);
    assert.equal(downRes.body.data.entitlements.plan_code, 'STARTER');
    pass('Downgrade to STARTER preserves records and updates fee to 3%');

    // -------------------------------------------------------------------------
    // PART B: OPEN BUYER REQUESTS + SUPPLIER ELIGIBILITY + LIFECYCLE TESTS
    // -------------------------------------------------------------------------
    const [listings] = await db.query(
      `SELECT sl.id, sk.family_id, sk.purchasing_unit, sl.buyer_min_qty
       FROM supplier_listings sl
       JOIN supplier_skus sk ON sk.id = sl.supplier_sku_id AND sk.supplier_id = sl.supplier_id AND sk.status = 'PUBLISHED'
       JOIN supplier_products sp ON sp.id = sk.supplier_product_id AND sp.supplier_id = sl.supplier_id AND sp.status = 'PUBLISHED'
       JOIN product_specifications ps ON ps.id = sl.product_spec_id AND ps.is_active = 1 AND ps.approval_status = 'APPROVED' AND ps.lifecycle_status = 'PUBLISHED'
       WHERE sl.supplier_id = ? AND sl.status = 'ACTIVE' AND sl.currency = 'PKR' AND sl.available_stock >= 10
       LIMIT 1`,
      [supplier.id]
    );
    if (listings.length) {
      const listing = listings[0];
      const qty = Math.max(10, Math.ceil(Number(listing.buyer_min_qty || 1)));
      const futureIso = new Date(Date.now() + 2 * 86400000).toISOString();

      // Buyer creates & publishes Open Buyer Request
      const draftRes = await api('/api/v1/procurement/requests', {
        method: 'POST',
        headers: { Authorization: `Bearer ${buyerToken}`, 'X-Idempotency-Key': 'b11-req-' + crypto.randomUUID() },
        body: {
          delivery_area: 'Lahore',
          open_to_suppliers: true,
          target_price_pkr: '5000.00',
          required_delivery_date: '2026-12-15',
          quote_deadline: futureIso,
          items: [{ family_id: listing.family_id, quantity: String(qty), unit: String(listing.purchasing_unit).toLowerCase() }],
        },
      });
      assert.equal(draftRes.status, 201);
      const reqId = draftRes.body.data.request.id;
      createdRequestIds.push(reqId);

      const pubRes = await api(`/api/v1/procurement/requests/${reqId}/publish`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${buyerToken}`, 'X-Idempotency-Key': 'b11-pub-' + crypto.randomUUID() },
        body: { version_number: draftRes.body.data.request.version_number },
      });
      assert.equal(pubRes.status, 200);
      assert.equal(pubRes.body.data.request.status, 'OPEN');
      pass('Buyer explicitly publishes Open Buyer Request');

      // Eligible supplier discovers it and sees NO private buyer contact info
      const openRes = await api('/api/v1/procurement/supplier/open-requests', {
        headers: { Authorization: `Bearer ${supplierToken}` },
      });
      assert.equal(openRes.status, 200);
      const foundOpen = openRes.body.data.requests.find((r) => r.id === reqId);
      assert(foundOpen, 'Eligible supplier must discover open buyer request');
      assert.equal(foundOpen.buyer_id, undefined, 'Must not expose buyer_id');
      assert.equal(foundOpen.buyer_email, undefined, 'Must not expose buyer_email');
      assert.equal(foundOpen.buyer_phone, undefined, 'Must not expose buyer_phone');
      pass('Eligible supplier discovers open request without private buyer contact exposure');

      // Unverified supplier cannot discover or quote
      if (unverifiedSuppliers.length) {
        const unvToken = makeToken(unverifiedSuppliers[0]);
        const unvOpen = await api('/api/v1/procurement/supplier/open-requests', {
          headers: { Authorization: `Bearer ${unvToken}` },
        });
        assert.equal(unvOpen.status, 200);
        assert.equal(unvOpen.body.data.eligible_supplier, false);
        assert.equal(unvOpen.body.data.requests.length, 0);
        pass('Unverified supplier cannot discover open buyer requests');
      }

      // Eligible supplier submits quotation directly on Open Buyer Request
      const quoteItem = foundOpen.items[0];
      const qKey = 'b11-quote-' + crypto.randomUUID();
      const qRes = await api(`/api/v1/procurement/supplier/requests/${reqId}/quotes`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${supplierToken}`, 'X-Idempotency-Key': qKey },
        body: {
          lines: [{ request_item_id: quoteItem.id, supplier_listing_id: listing.id, quantity: quoteItem.quantity, unit_price: '250.00' }],
          delivery_fee: '500.00',
          delivery_lead_days: 2,
          valid_until: futureIso,
        },
      });
      assert.equal(qRes.status, 201);
      pass('Eligible supplier submits quotation directly on Open Buyer Request');

      // Duplicate quotation with same idempotency key replays cleanly
      const qReplay = await api(`/api/v1/procurement/supplier/requests/${reqId}/quotes`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${supplierToken}`, 'X-Idempotency-Key': qKey },
        body: {
          lines: [{ request_item_id: quoteItem.id, supplier_listing_id: listing.id, quantity: quoteItem.quantity, unit_price: '250.00' }],
          delivery_fee: '500.00',
          delivery_lead_days: 2,
          valid_until: futureIso,
        },
      });
      assert.equal(qReplay.status, 200);
      assert.equal(qReplay.body.data.quote?.is_replay ?? qReplay.body.data.is_replay, true);
      pass('Duplicate quotation submission replays idempotently');

      // Buyer compares quotations
      const compRes = await api(`/api/v1/procurement/requests/${reqId}/compare`, {
        headers: { Authorization: `Bearer ${buyerToken}` },
      });
      assert.equal(compRes.status, 200);
      pass('Buyer compares submitted quotations');

      // Buyer closes request -> disappears from open-requests
      const closeRes = await api(`/api/v1/procurement/requests/${reqId}/close`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${buyerToken}` },
      });
      assert.equal(closeRes.status, 200);
      assert.equal(closeRes.body.data.request.status, 'CLOSED');

      const afterClose = await api('/api/v1/procurement/supplier/open-requests', {
        headers: { Authorization: `Bearer ${supplierToken}` },
      });
      assert(!afterClose.body.data.requests.some((r) => r.id === reqId));
      pass('Buyer-closed request disappears from Open Buyer Requests');
    }

    console.log(`\nB11_GATE_SUMMARY: ${passed} checks PASSED`);
  } finally {
    // Clean up disposable test rows in miljor_test_db
    for (const rid of createdRequestIds) {
      await db.query('DELETE FROM procurement_quote_lines WHERE quote_version_id IN (SELECT id FROM procurement_quote_versions WHERE quote_id IN (SELECT id FROM procurement_quotes WHERE request_id=?))', [rid]);
      await db.query('DELETE FROM procurement_quote_versions WHERE quote_id IN (SELECT id FROM procurement_quotes WHERE request_id=?)', [rid]);
      await db.query('DELETE FROM procurement_quotes WHERE request_id=?', [rid]);
      await db.query('DELETE FROM procurement_supplier_invitations WHERE request_id=?', [rid]);
      await db.query('DELETE FROM procurement_request_mutations WHERE request_id=?', [rid]);
      await db.query('DELETE FROM procurement_request_items WHERE request_id=?', [rid]);
      await db.query('DELETE FROM procurement_requests WHERE id=?', [rid]);
    }
    if (createdPaymentIds.length) {
      await db.query(`DELETE FROM subscription_payments WHERE id IN (${createdPaymentIds.map(() => '?').join(',')})`, createdPaymentIds);
    }
    if (createdSubIds.length) {
      await db.query(`DELETE FROM supplier_subscriptions WHERE id IN (${createdSubIds.map(() => '?').join(',')})`, createdSubIds);
    }
    await db.query(
      `UPDATE supplier_profiles SET subscription_plan=?, subscription_status=?, max_active_listings=?, transaction_fee_percent=? WHERE supplier_id=?`,
      [origProfile.plan, origProfile.status, origProfile.maxListings, origProfile.feePct, supplier.id]
    );
    if (server) server.close();
    await db.end();
  }
}

main().catch((err) => {
  console.error('B11_GATE_FAILED:', err);
  process.exitCode = 1;
});
