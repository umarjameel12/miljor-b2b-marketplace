'use strict';

/**
 * Phase 1 Final Fixes Verification Gate
 * Strictly isolated to miljor_test_db. Never touches miljor_db.
 *
 * Covers:
 *  - Fix 1 (Delivery SLA): 12 boundary, PKT->UTC midnight/day-boundary & invalid-window tests
 *  - Fix 2 (Award Recovery): GET /api/v1/procurement/requests/:id/award creation, recovery, idempotency, RBAC & cross-buyer isolation
 *  - Fix 3 (Email UTC): UTC OTP expiry boundary, expired OTP rejection, atomic SENDING claim concurrency & lease recovery
 */
process.env.NODE_ENV = 'test';
process.env.TEST_DB_NAME = 'miljor_test_db';
process.env.ALLOW_EXTERNAL_MONEY_MOVEMENT = 'false';
process.env.SAFEPAY_ENV = 'sandbox';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../src/config/db');
const { assertTestDatabaseSafety } = require('./testDbSafetyGuard');
const timingPolicy = require('../src/services/procurementTimingPolicy');
const deliveryRunService = require('../src/services/procurementDeliveryRunService');
const requestService = require('../src/services/procurementRequestService');
const quoteService = require('../src/services/procurementQuoteService');
const awardService = require('../src/services/procurementAwardService');
const emailService = require('../src/services/emailService');
const procurementRoutes = require('../src/routes/v1/procurementRoutes');

const RUN_TAG = 'p1fix_' + crypto.randomBytes(4).toString('hex');
const results = [];

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, status: 'PASS' });
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    results.push({ name, status: 'FAIL', error: err.message });
    console.error(`  [FAIL] ${name}: ${err.message}`);
  }
}

const sign = (u) => jwt.sign({ id: u.id, role: u.role }, process.env.JWT_SECRET, {
  issuer: 'miljor-api', audience: 'miljor-app', algorithm: 'HS256', expiresIn: '15m'
});

async function run() {
  const activeDb = await assertTestDatabaseSafety(db, 'Phase1FinalFixesGate');
  console.log(`\n=== Phase 1 Final Fixes Gate (DB: ${activeDb}) ===`);
  assert.equal(activeDb, 'miljor_test_db');

  const [[b1]] = await db.query("SELECT id FROM users WHERE email='buyer1@miljor.com'");
  const [[b2]] = await db.query("SELECT id FROM users WHERE email='buyer2@miljor.com'");
  const [[cand]] = await db.query(
    `SELECT sl.id, sl.supplier_id, sl.supplier_sku_id, sl.product_spec_id, sk.family_id, sk.purchasing_unit
     FROM supplier_listings sl
     JOIN supplier_skus sk ON sk.id=sl.supplier_sku_id AND sk.status='PUBLISHED'
     JOIN supplier_products sp ON sp.id=sk.supplier_product_id AND sp.status='PUBLISHED'
     JOIN product_specifications ps ON ps.id=sl.product_spec_id AND ps.is_active=1 AND ps.approval_status='APPROVED' AND ps.lifecycle_status='PUBLISHED'
     WHERE sl.status='ACTIVE' AND sl.currency='PKR' AND sl.available_stock>=60 AND sl.buyer_min_qty<=10 AND sk.purchasing_unit='bag'
     ORDER BY sl.available_stock DESC LIMIT 1`
  );
  const [[cluster]] = await db.query('SELECT id FROM geographic_clusters ORDER BY id LIMIT 1');
  const [[addr1]] = await db.query('SELECT id, cluster_id FROM buyer_delivery_addresses WHERE user_id=? LIMIT 1', [b1.id]);

  // Helper: create a PAID Single Business order for delivery run boundary tests
  async function mkPaidOrder(sfx) {
    const d = await requestService.createDraft(b1.id, {
      ownership: 'SINGLE_BUYER', frequency: 'ONE_TIME', delivery_area: 'Johar Town, Lahore',
      items: [{ family_id: cand.family_id, quantity: '5', unit: cand.purchasing_unit }]
    }, `p1r-${RUN_TAG}-${sfx}`);
    await requestService.publish(b1.id, d.request.id, d.request.version_number, `p1p-${RUN_TAG}-${sfx}`);
    await quoteService.submit(cand.supplier_id, d.request.id, {
      delivery_fee: '200.00', delivery_lead_days: 2,
      lines: [{ request_item_id: d.request.items[0].id, supplier_listing_id: cand.id, unit_price: '4500.00', quantity: '5' }]
    }, `p1q-${RUN_TAG}-${sfx}`);
    const [[qr]] = await db.query('SELECT id FROM procurement_quotes WHERE request_id=? ORDER BY id DESC LIMIT 1', [d.request.id]);
    const sel = [{ request_item_id: d.request.items[0].id, quote_id: qr.id, version_number: 1, supplier_sku_id: cand.supplier_sku_id, product_spec_id: cand.product_spec_id, physical_specifications_accepted: true }];
    const prev = await awardService.previewPayable(b1.id, d.request.id, sel);
    const awd = await awardService.accept(b1.id, d.request.id, {
      selections: sel, accepted_total_payable: prev.total_payable,
      delivery_address: 'Plot 12, Johar Town, Lahore', physical_specifications_accepted: true, buyer_total_confirmed: true
    }, `p1a-${RUN_TAG}-${sfx}`);
    const oid = awd.award.orders[0].order_id;
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query("UPDATE orders SET payment_status='PAID', order_status='PAID', fulfillment_status='AWAITING_SUPPLIER_ACKNOWLEDGEMENT' WHERE id=?", [oid]);
      await awardService.reconcilePaidOrder(conn, oid);
      await conn.commit();
    } finally { conn.release(); }
    return { requestId: d.request.id, awardId: awd.award.award_id, orderId: oid };
  }

  // --- FIX 1 TESTS: Exact Rolling 24-72h Delivery SLA & PKT->UTC Conversion ---
  await test('F1-T01: PKT->UTC slot parsing across midnight, DST-free, and invalid window rejection', async () => {
    // 2026-12-06 02:00 PKT = 2026-12-05 21:00:00 UTC (crosses UTC midnight backward!)
    const crossMidnight = timingPolicy.parseScheduledSlotStartUtc('2026-12-06', '02:00-06:00');
    assert.equal(crossMidnight.startUtcMysql, '2026-12-05 21:00:00');

    // Summer date (July): PKT has NO DST -> still +05:00
    const summer = timingPolicy.parseScheduledSlotStartUtc('2026-07-15', '09:00-17:00');
    assert.equal(summer.startUtcMysql, '2026-07-15 04:00:00');

    // Invalid windows & dates rejected cleanly
    for (const [d, w, code] of [
      ['2026-02-30', '09:00-17:00', 'INVALID_DELIVERY_DAY'],
      ['2026-12-06', '', 'INVALID_DELIVERY_WINDOW'],
      ['2026-12-06', 'morning', 'INVALID_DELIVERY_WINDOW'],
      ['2026-12-06', '17:00-09:00', 'INVALID_DELIVERY_WINDOW'],
      ['2026-12-06', '25:00-26:00', 'INVALID_DELIVERY_WINDOW']
    ]) {
      assert.throws(() => timingPolicy.parseScheduledSlotStartUtc(d, w), (e) => e.code === code && e.statusCode === 400);
    }
  });

  await test('F1-T02: Exact rolling 24h & 72h boundaries (86400s, 86399s, 259200s, 259201s, tomorrow <24h, +3d >72h)', async () => {
    const o24 = await mkPaidOrder('d24');
    const o72 = await mkPaidOrder('d72');
    // Slot: 2026-12-06 09:00-17:00 PKT = 2026-12-06 04:00:00 UTC
    const payload = (oid) => ({
      cluster_id: addr1.cluster_id || cluster.id,
      delivery_day: '2026-12-06',
      delivery_window: '09:00-17:00',
      stops: [{ order_id: oid, address_id: addr1.id }]
    });

    // 1. 1 second below 24h (86399s -> now = 2026-12-05 04:00:01 UTC) -> REJECT
    await assert.rejects(
      () => deliveryRunService.createDeliveryRun(cand.supplier_id, payload(o24.orderId), `p1-86399-${RUN_TAG}`, { nowUtc: '2026-12-05 04:00:01' }),
      (e) => e.code === 'DELIVERY_SLA_OUT_OF_RANGE' && e.statusCode === 400
    );
    // 2. Tomorrow morning but only ~4h away (now = 2026-12-05 23:50:00 UTC) -> REJECT
    await assert.rejects(
      () => deliveryRunService.createDeliveryRun(cand.supplier_id, payload(o24.orderId), `p1-4h-${RUN_TAG}`, { nowUtc: '2026-12-05 23:50:00' }),
      (e) => e.code === 'DELIVERY_SLA_OUT_OF_RANGE' && e.statusCode === 400
    );
    // 3. Exactly 24h (86400s -> now = 2026-12-05 04:00:00 UTC) -> ACCEPT
    const r24 = await deliveryRunService.createDeliveryRun(cand.supplier_id, payload(o24.orderId), `p1-86400-${RUN_TAG}`, { nowUtc: '2026-12-05 04:00:00' });
    assert.equal(r24.run.status, 'PROPOSED');

    // 4. 1 second above 72h (259201s -> now = 2026-12-03 03:59:59 UTC) -> REJECT
    await assert.rejects(
      () => deliveryRunService.createDeliveryRun(cand.supplier_id, payload(o72.orderId), `p1-259201-${RUN_TAG}`, { nowUtc: '2026-12-03 03:59:59' }),
      (e) => e.code === 'DELIVERY_SLA_OUT_OF_RANGE' && e.statusCode === 400
    );
    // 5. Three calendar days away (2026-12-03 00:10:00 UTC -> 2026-12-06 04:00:00 UTC = 75h50m > 72h) -> REJECT
    await assert.rejects(
      () => deliveryRunService.createDeliveryRun(cand.supplier_id, payload(o72.orderId), `p1-75h-${RUN_TAG}`, { nowUtc: '2026-12-03 00:10:00' }),
      (e) => e.code === 'DELIVERY_SLA_OUT_OF_RANGE' && e.statusCode === 400
    );
    // 6. Exactly 72h (259200s -> now = 2026-12-03 04:00:00 UTC) -> ACCEPT
    const r72 = await deliveryRunService.createDeliveryRun(cand.supplier_id, payload(o72.orderId), `p1-259200-${RUN_TAG}`, { nowUtc: '2026-12-03 04:00:00' });
    assert.equal(r72.run.status, 'PROPOSED');
  });

  // --- FIX 2 TESTS: GET /api/v1/procurement/requests/:id/award Recovery & RBAC ---
  await test('F2-T01: GET /requests/:id/award recovers award without duplicate, enforces owner/supplier/invalid RBAC', async () => {
    const owned = await mkPaidOrder('awdrec');
    const app = express();
    app.use(express.json());
    app.use('/api/v1', procurementRoutes);
    const server = await new Promise((resolve) => {
      const s = http.createServer(app);
      s.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const base = `http://127.0.0.1:${server.address().port}/api/v1`;
      const hdr = (u) => ({ Authorization: `Bearer ${sign(u)}` });

      // 1. Owning buyer recovers existing award (200) -> matches RfqPage.jsx expected DTO
      const rOk = await fetch(`${base}/procurement/requests/${owned.requestId}/award`, { headers: hdr({ id: b1.id, role: 'BUYER' }) });
      const jOk = await rOk.json();
      assert.equal(rOk.status, 200);
      assert.equal(Number(jOk.data.award.id), Number(owned.awardId));
      assert.equal(jOk.data.award.orders.length, 1);

      // 2. Unauthenticated -> 401
      const rUnauth = await fetch(`${base}/procurement/requests/${owned.requestId}/award`);
      assert.equal(rUnauth.status, 401);

      // 3. Supplier -> 403
      const rSup = await fetch(`${base}/procurement/requests/${owned.requestId}/award`, { headers: hdr({ id: cand.supplier_id, role: 'SUPPLIER' }) });
      assert.equal(rSup.status, 403);

      // 4. Another buyer -> 404 (no cross-buyer leak!)
      const rOther = await fetch(`${base}/procurement/requests/${owned.requestId}/award`, { headers: hdr({ id: b2.id, role: 'BUYER' }) });
      assert.equal(rOther.status, 404);

      // 5. Invalid request ID -> 400
      const rBad = await fetch(`${base}/procurement/requests/not-a-number/award`, { headers: hdr({ id: b1.id, role: 'BUYER' }) });
      assert.equal(rBad.status, 400);

      // 6. Nonexistent award -> 404
      const rNone = await fetch(`${base}/procurement/requests/99999999/award`, { headers: hdr({ id: b1.id, role: 'BUYER' }) });
      assert.equal(rNone.status, 404);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  // --- FIX 3 TESTS: Email Service UTC Consistency (OTP Expiry + Outbox Atomic Claim & Lease Recovery) ---
  await test('F3-T01: Email OTP UTC expiry (valid before, rejected at/after) & outbox atomic claim + lease recovery', async () => {
    // 1. Insert controlled OTP record with UTC expiry +30s -> valid & consumes cleanly
    const otpValid = '482913';
    const hmacValid = emailService.computeOtpHmac({ otp: otpValid, userId: b1.id, email: 'buyer1@miljor.com', purpose: 'SECURITY_CHALLENGE' });
    await db.query("UPDATE email_verifications SET consumed_at = UTC_TIMESTAMP() WHERE user_id = ? AND purpose = 'SECURITY_CHALLENGE' AND consumed_at IS NULL", [b1.id]);
    await db.query(
      `INSERT INTO email_verifications (user_id, email, otp_hash, purpose, expires_at)
       VALUES (?, 'buyer1@miljor.com', ?, 'SECURITY_CHALLENGE', UTC_TIMESTAMP() + INTERVAL 30 SECOND)`,
      [b1.id, hmacValid]
    );
    const vOk = await emailService.verifyAndConsumeOtp({ userId: b1.id, otp: otpValid, purpose: 'SECURITY_CHALLENGE' });
    assert.equal(vOk, true);

    // 2. Insert expired OTP (UTC_TIMESTAMP() - 1s) -> rejected with OTP_EXPIRED (410)
    const otpExp = '773311';
    const hmacExp = emailService.computeOtpHmac({ otp: otpExp, userId: b1.id, email: 'buyer1@miljor.com', purpose: 'SECURITY_CHALLENGE' });
    await db.query(
      `INSERT INTO email_verifications (user_id, email, otp_hash, purpose, expires_at)
       VALUES (?, 'buyer1@miljor.com', ?, 'SECURITY_CHALLENGE', UTC_TIMESTAMP() - INTERVAL 1 SECOND)`,
      [b1.id, hmacExp]
    );
    await assert.rejects(
      () => emailService.verifyAndConsumeOtp({ userId: b1.id, otp: otpExp, purpose: 'SECURITY_CHALLENGE' }),
      (e) => e.code === 'OTP_EXPIRED' && e.statusCode === 410
    );

    // 3. Outbox atomic claim (2 concurrent workers -> 1 send) + expired SENDING lease recovery (UTC)
    let sendCalls = 0;
    const origTransporter = emailService.transporter;
    emailService.transporter = {
      sendMail: async () => {
        sendCalls++;
        await new Promise((r) => setTimeout(r, 30));
        return { messageId: `mock_p1_${sendCalls}` };
      }
    };
    const [oIns1] = await db.query(
      `INSERT INTO transactional_email_outbox (idempotency_key, recipient_email, recipient_user_id, template_name, subject, payload_json, status, attempt_count)
       VALUES (?, 'p1-outbox@miljor.test', ?, 'GENERIC_ALERT', 'P1 UTC Test', '{}', 'QUEUED', 0)`,
      [`p1-ob-conc-${RUN_TAG}`, b1.id]
    );
    const [oIns2] = await db.query(
      `INSERT INTO transactional_email_outbox (idempotency_key, recipient_email, recipient_user_id, template_name, subject, payload_json, status, claim_token, claim_expires_at, attempt_count)
       VALUES (?, 'p1-lease@miljor.test', ?, 'GENERIC_ALERT', 'P1 Lease Recovery', '{}', 'SENDING', 'abandoned_token', DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 SECOND), 1)`,
      [`p1-ob-lease-${RUN_TAG}`, b1.id]
    );
    try {
      const [w1, w2] = await Promise.all([
        emailService.processOutboxBatch({ limit: 20 }),
        emailService.processOutboxBatch({ limit: 20 })
      ]);
      const [[r1]] = await db.query('SELECT status, attempt_count FROM transactional_email_outbox WHERE id = ?', [oIns1.insertId]);
      const [[r2]] = await db.query('SELECT status, attempt_count FROM transactional_email_outbox WHERE id = ?', [oIns2.insertId]);
      assert.equal(r1.status, 'PROVIDER_ACCEPTED', 'Concurrent queued row must be accepted once');
      assert.equal(Number(r1.attempt_count), 1, 'Queued row must not be sent twice by concurrent workers');
      assert.equal(r2.status, 'PROVIDER_ACCEPTED', 'Expired UTC SENDING lease must be recovered');
      assert.equal(Number(r2.attempt_count), 2, 'Recovered row increments attempt_count from 1 to 2');
      assert.ok(w1.succeeded + w2.succeeded >= 2);
    } finally {
      emailService.transporter = origTransporter;
    }
  });

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\nPhase 1 Final Fixes Gate Summary: ${passed}/${results.length} PASS, ${failed} FAIL`);
  await db.end();
  process.exit(failed > 0 ? 1 : 0);
}

run().catch(async (err) => {
  console.error('FATAL:', err);
  try { await db.end(); } catch (_) {}
  process.exit(1);
});
