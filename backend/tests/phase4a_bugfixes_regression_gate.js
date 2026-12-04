'use strict';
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
const notificationRoutes = require('../src/routes/v1/notificationRoutes');
const procurementRoutes = require('../src/routes/v1/procurementRoutes');
const notificationService = require('../src/services/notificationService');
const emailService = require('../src/services/emailService');
const requests = require('../src/services/procurementRequestService');
const recurring = require('../src/services/procurementRecurringService');
const matching = require('../src/services/procurementMatchingService');
const quotes = require('../src/services/procurementQuoteService');

const sign = (u) => jwt.sign({ id: u.id, role: u.role }, process.env.JWT_SECRET, {
  issuer: 'miljor-api', audience: 'miljor-app', algorithm: 'HS256', expiresIn: '10m'
});

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; console.log(`PASS ${passed}: ${name}`); };

const createdContracts = [];
const createdRequests = [];
const createdNotifs = [];
const createdOutbox = [];
let server = null;

async function main() {
  const dbName = await assertTestDatabaseSafety(db, 'Phase4ARegressionGate');
  ok(`Isolated DB verified (${dbName})`, dbName === 'miljor_test_db');

  const [buyers] = await db.query(
    `SELECT id, role FROM users WHERE role='BUYER' AND is_verified=1 AND verification_status='VERIFIED' AND buyer_trust_status<>'SUSPENDED' ORDER BY id LIMIT 2`
  );
  const [families] = await db.query(
    `SELECT id FROM catalog_product_families WHERE is_active=1 AND approval_status='APPROVED' AND JSON_CONTAINS(allowed_purchasing_units, JSON_QUOTE('bag')) ORDER BY id LIMIT 1`
  );
  const [suppliers] = await db.query(
    `SELECT sl.id AS listing_id, sl.supplier_id, sk.family_id, sk.purchasing_unit, sl.delivery_zones
     FROM supplier_listings sl
     JOIN supplier_skus sk ON sk.id=sl.supplier_sku_id AND sk.status='PUBLISHED'
     JOIN supplier_products sp ON sp.id=sk.supplier_product_id AND sp.status='PUBLISHED'
     JOIN product_specifications ps ON ps.id=sl.product_spec_id AND ps.is_active=1 AND ps.approval_status='APPROVED' AND ps.lifecycle_status='PUBLISHED'
     JOIN users u ON u.id=sl.supplier_id AND u.role='SUPPLIER' AND u.is_verified=1 AND u.verification_status='VERIFIED'
     JOIN supplier_profiles p ON p.supplier_id=u.id AND p.verification_status='VERIFIED'
     WHERE sl.status='ACTIVE' AND sl.currency='PKR' AND sl.available_stock>=10 AND sl.buyer_min_qty<=10 AND sk.purchasing_unit='bag'
     LIMIT 10`
  );
  const candidate = suppliers.map((r) => {
    let arr; try { arr = typeof r.delivery_zones === 'string' ? JSON.parse(r.delivery_zones) : r.delivery_zones; } catch { return null; }
    const z = Array.isArray(arr) ? arr.find((x) => typeof x === 'string' && x.trim()) : null;
    return z ? { ...r, area: /lahore/i.test(z) ? 'Johar Town, Lahore' : z } : null;
  }).find(Boolean);

  assert.ok(buyers.length >= 2 && families.length >= 1 && candidate, 'Required test fixtures missing in miljor_test_db');
  const [b1, b2] = buyers;
  const [otherSuppliers] = await db.query(`SELECT id, role FROM users WHERE role='SUPPLIER' AND id <> ? LIMIT 1`, [candidate.supplier_id]);
  const s1 = { id: candidate.supplier_id, role: 'SUPPLIER' };
  const s2 = otherSuppliers[0];

  const app = express();
  app.use(express.json());
  app.use('/api/v1/notifications', notificationRoutes);
  app.use('/api/v1', procurementRoutes);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const tB1 = sign(b1), tB2 = sign(b2), tS1 = sign(s1), tS2 = sign(s2);
  const tag = crypto.randomUUID().slice(0, 8);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

  // -------------------------------------------------------------------------
  // FIX A: Weekly & Monthly Recurring Pause -> Resume
  // -------------------------------------------------------------------------
  for (const cadence of ['WEEKLY', 'MONTHLY']) {
    const draft = await requests.createDraft(b1.id, {
      ownership: 'SINGLE_BUYER', frequency: cadence, delivery_area: 'Lahore',
      items: [{ family_id: families[0].id, quantity: '2', unit: 'bag' }]
    }, `p4a-${cadence}-d-${tag}`);
    createdRequests.push(draft.request.id);

    const schedule = cadence === 'WEEKLY'
      ? { cadence: 'WEEKLY', weekday_number: 2, local_run_time: '09:00', timezone_name: 'Asia/Karachi', starts_on: tomorrow, payment_policy: 'EXPLICIT_PER_CYCLE', pricing_policy: 'REQUOTE_EACH_CYCLE' }
      : { cadence: 'MONTHLY', month_day: 31, month_end_policy: 'LAST_DAY', local_run_time: '10:30', timezone_name: 'Asia/Karachi', starts_on: tomorrow, payment_policy: 'EXPLICIT_PER_CYCLE', pricing_policy: 'REQUOTE_EACH_CYCLE' };

    const con = await recurring.createDraft(b1.id, draft.request.id, schedule, `p4a-${cadence}-c-${tag}`);
    const cid = con.contract.id;
    createdContracts.push(cid);

    await recurring.changeStatus(b1.id, cid, 'ACTIVATE', 1, true);
    const mat = await recurring.prepareUpcoming(cid, { limit: 2 });
    const cy0 = mat.cycles[0].cycle_id;
    const cy1 = mat.cycles[1].cycle_id;

    // Repeated PAUSE -> RESUME
    await recurring.changeStatus(b1.id, cid, 'PAUSE', 2, false);
    await recurring.changeStatus(b1.id, cid, 'RESUME', 3, false);
    await recurring.changeStatus(b1.id, cid, 'PAUSE', 4, false);
    await recurring.changeStatus(b1.id, cid, 'RESUME', 5, false);

    await db.query('UPDATE procurement_recurring_cycles SET due_at_utc = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 MINUTE) WHERE id IN (?, ?)', [cy0, cy1]);
    const prep = await recurring.prepareDueCycle(b1.id, cid, cy0);
    createdRequests.push(prep.request_id);
    ok(`${cadence} cycle prepares cleanly after repeated PAUSE/RESUME`, prep.status === 'AWAITING_BUYER_APPROVAL' && prep.request_id > 0);

    // Genuine business-term change must still throw CYCLE_CONTRACT_CHANGED
    await db.query(`UPDATE procurement_recurring_contracts SET local_run_time = '11:45:00' WHERE id = ?`, [cid]);
    await assert.rejects(() => recurring.prepareDueCycle(b1.id, cid, cy1), (e) => e.code === 'CYCLE_CONTRACT_CHANGED');
    ok(`${cadence} genuine term change still blocked with CYCLE_CONTRACT_CHANGED`, true);
  }

  // -------------------------------------------------------------------------
  // FIX B: Notification Single-Read HTTP + DB
  // -------------------------------------------------------------------------
  const n1 = await notificationService.createNotification({
    userId: b1.id, role: 'BUYER', eventType: 'ORDER_CREATED',
    eventKey: `p4a-n1-${tag}`, title: 'P4A N1', message: 'Single read test'
  });
  createdNotifs.push(n1.notificationId);

  const rBadId = await fetch(`${base}/notifications/abc/read`, { method: 'PATCH', headers: { Authorization: `Bearer ${tB1}` } });
  ok('Invalid notification ID returns 400', rBadId.status === 400);

  const rOther = await fetch(`${base}/notifications/${n1.notificationId}/read`, { method: 'PATCH', headers: { Authorization: `Bearer ${tB2}` } });
  const jOther = await rOther.json();
  const [[n1AfterOther]] = await db.query('SELECT is_read FROM platform_notifications WHERE id=?', [n1.notificationId]);
  ok('Other user cannot mark notification read', rOther.status === 200 && jOther.data.updated === false && n1AfterOther.is_read === 0);

  const rMark = await fetch(`${base}/notifications/${n1.notificationId}/read`, { method: 'PATCH', headers: { Authorization: `Bearer ${tB1}` } });
  const jMark = await rMark.json();
  const [[n1AfterMark]] = await db.query('SELECT is_read, read_at FROM platform_notifications WHERE id=?', [n1.notificationId]);
  ok('Owner PATCH /:id/read marks is_read=1 in DB', rMark.status === 200 && jMark.data.updated === true && n1AfterMark.is_read === 1 && Boolean(n1AfterMark.read_at));

  const rRepeat = await fetch(`${base}/notifications/${n1.notificationId}/read`, { method: 'PATCH', headers: { Authorization: `Bearer ${tB1}` } });
  const jRepeat = await rRepeat.json();
  ok('Repeated PATCH /:id/read is safe (updated=false)', rRepeat.status === 200 && jRepeat.data.updated === false);

  // -------------------------------------------------------------------------
  // FIX C & D: Counteroffer Expiry, DTO Mapping & Response Persistence
  // -------------------------------------------------------------------------
  const reqDraft = await requests.createDraft(b1.id, {
    ownership: 'SINGLE_BUYER', frequency: 'ONE_TIME', delivery_area: candidate.area,
    quote_deadline: new Date(Date.now() + 48 * 3600000).toISOString(),
    items: [{ family_id: candidate.family_id, quantity: '5', unit: 'bag', requirements: 'P4A CO' }]
  }, `p4a-co-r-${tag}`);
  createdRequests.push(reqDraft.request.id);
  const actualItemId = reqDraft.request.items[0].id;
  await requests.publish(b1.id, reqDraft.request.id, 1, `p4a-co-pub-${tag}`);
  const invRes = await matching.invite(b1.id, reqDraft.request.id, s1.id, `p4a-co-inv-${tag}`);
  await matching.respond(s1.id, invRes.invitation_id ?? invRes.invitation?.id ?? invRes.id, 'INTERESTED', `p4a-co-resp-${tag}`);
  const qRes = await quotes.submit(s1.id, reqDraft.request.id, {
    valid_until: new Date(Date.now() + 24 * 3600000).toISOString(),
    delivery_fee: '100.00', delivery_lead_days: 2,
    lines: [{ request_item_id: actualItemId, supplier_listing_id: candidate.listing_id, quantity: '5', unit_price: '300.00' }]
  }, `p4a-co-q-${tag}`);
  const quoteId = qRes.quote?.id ?? qRes.quote_id;

  const rCo = await fetch(`${base}/procurement/requests/${reqDraft.request.id}/quotes/${quoteId}/counteroffers`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tB1}`, 'Content-Type': 'application/json', 'X-Idempotency-Key': `p4a-co-key-${tag}` },
    body: JSON.stringify({ version_number: 1, lines: [{ request_item_id: actualItemId, proposed_unit_price: '280.00' }] })
  });
  const offerId = (await rCo.json()).data.negotiation.id;

  const jInbox = await (await fetch(`${base}/procurement/supplier/counteroffers`, { headers: { Authorization: `Bearer ${tS1}` } })).json();
  const sOffer = jInbox.data.counteroffers.find((x) => x.id === offerId);
  ok('Supplier counteroffer DTO returns actual request_item_id & quoted_unit_price',
    Number(sOffer.request_item_id) === Number(actualItemId) && sOffer.quoted_unit_price === '300.00' && sOffer.buyer_proposed_unit_price === '280.00');

  const rUnauthCo = await fetch(`${base}/procurement/supplier/counteroffers/${offerId}/respond`, {
    method: 'POST', headers: { Authorization: `Bearer ${tS2}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ decision: 'ACCEPT' })
  });
  ok('Unauthorized supplier respond returns 404', rUnauthCo.status === 404);

  const rCounterAgain = await fetch(`${base}/procurement/supplier/counteroffers/${offerId}/respond`, {
    method: 'POST', headers: { Authorization: `Bearer ${tS1}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ decision: 'COUNTER_AGAIN', proposed_unit_price: '290.00' })
  });
  ok('Active quote COUNTER_AGAIN succeeds (200)', rCounterAgain.status === 200);

  const rDupCo = await fetch(`${base}/procurement/supplier/counteroffers/${offerId}/respond`, {
    method: 'POST', headers: { Authorization: `Bearer ${tS1}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ decision: 'ACCEPT' })
  });
  ok('Duplicate supplier counteroffer response blocked (409)', rDupCo.status === 409);

  const jBuyerCo = await (await fetch(`${base}/procurement/requests/${reqDraft.request.id}/counteroffers`, { headers: { Authorization: `Bearer ${tB1}` } })).json();
  const bOffer = jBuyerCo.data.counteroffers.find((x) => x.id === offerId);
  ok('Buyer counteroffer view persists supplier decision & proposed price',
    bOffer.supplier_decision === 'COUNTER_AGAIN' && bOffer.supplier_proposed_unit_price === '290.00' && Number(bOffer.request_item_id) === Number(actualItemId) && bOffer.quoted_unit_price === '300.00');

  // Expired quote & boundary check on a fresh quote/counteroffer
  const qRes2 = await quotes.submit(s1.id, reqDraft.request.id, {
    valid_until: new Date(Date.now() + 24 * 3600000).toISOString(),
    delivery_fee: '100.00', delivery_lead_days: 2,
    lines: [{ request_item_id: actualItemId, supplier_listing_id: candidate.listing_id, quantity: '5', unit_price: '295.00' }]
  }, `p4a-co-q2-${tag}`);
  const rCo2 = await fetch(`${base}/procurement/requests/${reqDraft.request.id}/quotes/${quoteId}/counteroffers`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tB1}`, 'Content-Type': 'application/json', 'X-Idempotency-Key': `p4a-co-key2-${tag}` },
    body: JSON.stringify({ version_number: qRes2.version_number ?? 2, lines: [{ request_item_id: actualItemId, proposed_unit_price: '285.00' }] })
  });
  const offerId2 = (await rCo2.json()).data.negotiation.id;
  await db.query('UPDATE procurement_quote_versions SET valid_until = UTC_TIMESTAMP() WHERE quote_id = ? AND version_number = 2', [quoteId]);
  const rExpired = await fetch(`${base}/procurement/supplier/counteroffers/${offerId2}/respond`, {
    method: 'POST', headers: { Authorization: `Bearer ${tS1}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ decision: 'ACCEPT' })
  });
  ok('Expired/boundary quote counteroffer rejected (409 QUOTE_EXPIRED)', rExpired.status === 409 && (await rExpired.json()).error.code === 'QUOTE_EXPIRED');

  // Expired request deadline check
  await db.query('UPDATE procurement_quote_versions SET valid_until = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 DAY) WHERE quote_id = ? AND version_number = 2', [quoteId]);
  await db.query('UPDATE procurement_requests SET quote_deadline = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE id = ?', [reqDraft.request.id]);
  const rReqExpired = await fetch(`${base}/procurement/supplier/counteroffers/${offerId2}/respond`, {
    method: 'POST', headers: { Authorization: `Bearer ${tS1}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ decision: 'ACCEPT' })
  });
  ok('Expired request deadline counteroffer rejected (409 REQUEST_EXPIRED)', rReqExpired.status === 409 && (await rReqExpired.json()).error.code === 'REQUEST_EXPIRED');

  // -------------------------------------------------------------------------
  // FIX E: Email Outbox Atomic Claim & Concurrency
  // -------------------------------------------------------------------------
  const origTransporter = emailService.transporter;
  const sentTo = [];
  emailService.transporter = {
    async sendMail(opts) {
      sentTo.push(opts.to);
      if (opts.to.includes('fail-mock')) throw new Error('Simulated SMTP error');
      return { messageId: `mock-${sentTo.length}` };
    }
  };

  const [ob1] = await db.query(
    `INSERT INTO transactional_email_outbox (recipient_email, template_name, subject, payload_json, status, attempt_count)
     VALUES (?, 'OTP', 'P4A Ok', '{"otp":"123456"}', 'QUEUED', 0)`,
    [`p4a-ok-${tag}@invalid.example`]
  );
  const [ob2] = await db.query(
    `INSERT INTO transactional_email_outbox (recipient_email, template_name, subject, payload_json, status, attempt_count, last_attempted_at)
     VALUES (?, 'OTP', 'P4A Fail', '{"otp":"654321"}', 'FAILED', 1, DATE_SUB(NOW(), INTERVAL 10 MINUTE))`,
    [`fail-mock-${tag}@invalid.example`]
  );
  createdOutbox.push(ob1.insertId, ob2.insertId);

  const [bRes1, bRes2] = await Promise.all([
    emailService.processOutboxBatch({ limit: 10 }),
    emailService.processOutboxBatch({ limit: 10 })
  ]);
  emailService.transporter = origTransporter;

  const okCount = sentTo.filter((x) => x === `p4a-ok-${tag}@invalid.example`).length;
  const failCount = sentTo.filter((x) => x === `fail-mock-${tag}@invalid.example`).length;
  const [obRows] = await db.query('SELECT id, status, attempt_count, claim_token FROM transactional_email_outbox WHERE id IN (?, ?) ORDER BY id', [ob1.insertId, ob2.insertId]);

  ok('Concurrent processOutboxBatch sends each row at most once', okCount === 1 && failCount === 1);
  ok('Outbox transitions to PROVIDER_ACCEPTED & FAILED with exact attempt_count',
    obRows[0].status === 'PROVIDER_ACCEPTED' && obRows[0].attempt_count === 1 && obRows[0].claim_token === null &&
    obRows[1].status === 'FAILED' && obRows[1].attempt_count === 2 && obRows[1].claim_token === null);

  console.log(`PHASE 4A REGRESSION GATE: ${passed}/${passed} PASS`, { bRes1, bRes2 });
}

main().catch((e) => { console.error('PHASE4A_FAIL:', e); process.exitCode = 1; })
  .finally(async () => {
    try {
      if (server) server.close();
      await assertTestDatabaseSafety(db, 'Phase4ACleanup');
      if (createdNotifs.length) await db.query('DELETE FROM platform_notifications WHERE id IN (?)', [createdNotifs]);
      if (createdOutbox.length) await db.query('DELETE FROM transactional_email_outbox WHERE id IN (?)', [createdOutbox]);
      for (const cid of createdContracts) {
        await db.query('DELETE FROM procurement_recurring_cycle_events WHERE cycle_id IN (SELECT id FROM procurement_recurring_cycles WHERE contract_id=?)', [cid]);
        await db.query('DELETE FROM procurement_recurring_cycles WHERE contract_id=?', [cid]);
        await db.query('DELETE FROM procurement_recurring_contracts WHERE id=?', [cid]);
      }
      for (const rid of [...new Set(createdRequests)].reverse()) {
        await db.query('DELETE FROM procurement_quote_negotiations WHERE request_id=?', [rid]);
        await db.query('DELETE FROM procurement_quote_lines WHERE quote_version_id IN (SELECT id FROM procurement_quote_versions WHERE quote_id IN (SELECT id FROM procurement_quotes WHERE request_id=?))', [rid]);
        await db.query('DELETE FROM procurement_quote_versions WHERE quote_id IN (SELECT id FROM procurement_quotes WHERE request_id=?)', [rid]);
        await db.query('DELETE FROM procurement_quotes WHERE request_id=?', [rid]);
        await db.query('DELETE FROM procurement_supplier_invitations WHERE request_id=?', [rid]);
        await db.query('DELETE FROM procurement_request_mutations WHERE request_id=?', [rid]);
        await db.query('DELETE FROM procurement_request_items WHERE request_id=?', [rid]);
        await db.query('DELETE FROM procurement_requests WHERE id=?', [rid]);
      }
    } catch (e) { console.error('CLEANUP_FAIL:', e); process.exitCode = 1; }
    await db.end();
  });
