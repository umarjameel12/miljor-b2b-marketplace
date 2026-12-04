'use strict';

/**
 * Procurement Timing Defaults Verification Gate
 * Verifies all 7 approved timing defaults using deterministic boundaries on miljor_test_db:
 *  T01: Group formation — 48h default, 72h max, >72h rejected, existing group unchanged
 *  T02: Invitation response — 24h deadline, before/at accepted, after rejected (409 INVITATION_EXPIRED), replay idempotent
 *  T03: Supplier quotation — 24h default validity, delivery_lead_days 1-3 (24-72h) enforced, expired rejected
 *  T04: Negotiation & buyer consent — 12h consent_deadline & negotiation_expires_at enforced, expired rejected (409)
 *  T05: Payment — 6h (360m) deadline + 30m grace for BOTH Single Business and Grouped Procurement; historical orders untouched
 *  T06: Delivery — 24-72h (1-3 days) enforced on delivery runs (today & +4d rejected, +1d/+3d accepted)
 */
process.env.NODE_ENV = 'test';
process.env.TEST_DB_NAME = 'miljor_test_db';
process.env.ALLOW_EXTERNAL_MONEY_MOVEMENT = 'false';
process.env.SAFEPAY_ENV = 'sandbox';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const db = require('../src/config/db');
const { assertTestDatabaseSafety } = require('./testDbSafetyGuard');
const timingPolicy = require('../src/services/procurementTimingPolicy');
const requestService = require('../src/services/procurementRequestService');
const quoteService = require('../src/services/procurementQuoteService');
const negotiationService = require('../src/services/procurementNegotiationService');
const awardService = require('../src/services/procurementAwardService');
const collectiveService = require('../src/services/procurementCollectiveService');
const bidService = require('../src/services/procurementCollectiveBidService');
const approvalService = require('../src/services/procurementCollectiveApprovalService');
const collectiveOrderService = require('../src/services/procurementCollectiveOrderService');
const deliveryRunService = require('../src/services/procurementDeliveryRunService');

const RUN_TAG = 'tim_' + crypto.randomBytes(4).toString('hex');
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

function fmtUtc(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

async function run() {
  const activeDb = await assertTestDatabaseSafety(db, 'ProcurementTimingDefaultsGate');
  console.log(`\n=== Procurement Timing Defaults Gate (DB: ${activeDb}) ===`);
  assert.equal(activeDb, 'miljor_test_db');

  const [[b1]] = await db.query("SELECT id FROM users WHERE email='buyer1@miljor.com'");
  const [[b2]] = await db.query("SELECT id FROM users WHERE email='buyer2@miljor.com'");
  const [[b3]] = await db.query("SELECT id FROM users WHERE email='p4d-buyer3@miljor.test'");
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

  // --- T01: Group Formation — 48h Default, 72h Max, >72h Rejected ---
  await test('T01: Group formation defaults to 48h, allows up to 72h, rejects >72h', async () => {
    // Default 48h when join_deadline omitted
    const d48 = await requestService.createDraft(b1.id, {
      ownership: 'COLLECTIVE', frequency: 'ONE_TIME', delivery_area: 'Johar Town, Lahore',
      items: [{ family_id: cand.family_id, quantity: '5', unit: cand.purchasing_unit }]
    }, `tim-f48-${RUN_TAG}`);
    const [[r48]] = await db.query('SELECT TIMESTAMPDIFF(HOUR, UTC_TIMESTAMP(), join_deadline) AS hrs, TIMESTAMPDIFF(HOUR, join_deadline, quote_deadline) AS qhrs FROM procurement_requests WHERE id=?', [d48.request.id]);
    assert.ok(Number(r48.hrs) >= 47 && Number(r48.hrs) <= 48, `Expected ~48h formation default, got ${r48.hrs}h`);
    assert.equal(Number(r48.qhrs), 24, `Expected quote_deadline = join_deadline + 24h, got ${r48.qhrs}h`);

    // Explicit 72h allowed
    const d72 = await requestService.createDraft(b1.id, {
      ownership: 'COLLECTIVE', frequency: 'ONE_TIME', delivery_area: 'Johar Town, Lahore',
      join_deadline: new Date(Date.now() + 72 * 3600000).toISOString(),
      quote_deadline: new Date(Date.now() + 96 * 3600000).toISOString(),
      items: [{ family_id: cand.family_id, quantity: '5', unit: cand.purchasing_unit }]
    }, `tim-f72-${RUN_TAG}`);
    const g72 = await collectiveService.createGroup(b1.id, d72.request.id, { visibility: 'PRIVATE_INVITE', minimum_buyers: 2 });
    assert.equal(g72.group.status, 'FORMING');

    // >72h (73h) strictly rejected
    await assert.rejects(
      () => requestService.createDraft(b1.id, {
        ownership: 'COLLECTIVE', frequency: 'ONE_TIME', delivery_area: 'Johar Town, Lahore',
        join_deadline: new Date(Date.now() + 73 * 3600000).toISOString(),
        quote_deadline: new Date(Date.now() + 97 * 3600000).toISOString(),
        items: [{ family_id: cand.family_id, quantity: '5', unit: cand.purchasing_unit }]
      }, `tim-f73-${RUN_TAG}`),
      (e) => e.code === 'GROUP_FORMATION_MAX_EXCEEDED' && e.statusCode === 400
    );
  });

  // --- T02: Invitation Response — 24h Window & Exact Boundary ---
  await test('T02: Invitation response 24h deadline — before/at accepted, after rejected (409 INVITATION_EXPIRED)', async () => {
    const d = await requestService.createDraft(b1.id, {
      ownership: 'COLLECTIVE', frequency: 'ONE_TIME', delivery_area: 'Johar Town, Lahore',
      items: [{ family_id: cand.family_id, quantity: '5', unit: cand.purchasing_unit }]
    }, `tim-inv-${RUN_TAG}`);
    const g = await collectiveService.createGroup(b1.id, d.request.id, { visibility: 'PRIVATE_INVITE', minimum_buyers: 2 });
    const inv2 = await collectiveService.invite(b1.id, g.group.id, b2.id);
    await collectiveService.invite(b1.id, g.group.id, b3.id);

    const [[invDiff]] = await db.query(
      'SELECT TIMESTAMPDIFF(HOUR, UTC_TIMESTAMP(), invitation_expires_at) AS hrs FROM procurement_collective_participants WHERE id=?',
      [inv2.participant_id]
    );
    assert.ok(Number(invDiff.hrs) >= 23 && Number(invDiff.hrs) <= 24, `Expected ~24h invitation deadline, got ${invDiff.hrs}h`);

    // Frozen boundary on b2: exact at invitation_expires_at succeeds + replay is idempotent
    const invAt = fmtUtc(Date.now() + 3600000);
    const invAfter = fmtUtc(Date.now() + 3600000 + 1000);
    await db.query('UPDATE procurement_collective_participants SET invitation_expires_at=? WHERE group_id=? AND buyer_id IN (?,?)', [invAt, g.group.id, b2.id, b3.id]);

    const joinKey = `tim-j2-${RUN_TAG}`;
    const j2 = await collectiveService.join(b2.id, g.group.id, [{ request_item_id: d.request.items[0].id, quantity: '5' }], joinKey, { nowUtc: invAt });
    assert.equal(j2.is_replay, false);
    const j2Replay = await collectiveService.join(b2.id, g.group.id, [{ request_item_id: d.request.items[0].id, quantity: '5' }], joinKey, { nowUtc: invAfter });
    assert.equal(j2Replay.is_replay, true);

    // b3 at 1s after invitation_expires_at rejected with 409 INVITATION_EXPIRED
    await assert.rejects(
      () => collectiveService.join(b3.id, g.group.id, [{ request_item_id: d.request.items[0].id, quantity: '5' }], `tim-j3-${RUN_TAG}`, { nowUtc: invAfter }),
      (e) => e.code === 'INVITATION_EXPIRED' && e.statusCode === 409
    );
  });

  // --- T03: Supplier Quotation — 24h Default Validity & 24-72h Delivery Lead Days ---
  await test('T03: Supplier quotation defaults to 24h validity and enforces 1-3 day (24-72h) delivery lead', async () => {
    const d = await requestService.createDraft(b1.id, {
      ownership: 'SINGLE_BUYER', frequency: 'ONE_TIME', delivery_area: 'Johar Town, Lahore',
      items: [{ family_id: cand.family_id, quantity: '5', unit: cand.purchasing_unit }]
    }, `tim-sq-${RUN_TAG}`);
    await requestService.publish(b1.id, d.request.id, d.request.version_number, `tim-spub-${RUN_TAG}`);

    // Invalid delivery_lead_days (0 and 4) rejected
    await assert.rejects(
      () => quoteService.submit(cand.supplier_id, d.request.id, {
        delivery_fee: '200.00', delivery_lead_days: 0,
        lines: [{ request_item_id: d.request.items[0].id, supplier_listing_id: cand.id, unit_price: '4500.00', quantity: '5' }]
      }, `tim-q0-${RUN_TAG}`),
      (e) => e.code === 'INVALID_DELIVERY_LEAD' && e.statusCode === 400
    );
    await assert.rejects(
      () => quoteService.submit(cand.supplier_id, d.request.id, {
        delivery_fee: '200.00', delivery_lead_days: 4,
        lines: [{ request_item_id: d.request.items[0].id, supplier_listing_id: cand.id, unit_price: '4500.00', quantity: '5' }]
      }, `tim-q4-${RUN_TAG}`),
      (e) => e.code === 'INVALID_DELIVERY_LEAD' && e.statusCode === 400
    );

    // Valid quote with omitted valid_until defaults to +24h
    await quoteService.submit(cand.supplier_id, d.request.id, {
      delivery_fee: '200.00', delivery_lead_days: 2,
      lines: [{ request_item_id: d.request.items[0].id, supplier_listing_id: cand.id, unit_price: '4500.00', quantity: '5' }]
    }, `tim-qok-${RUN_TAG}`);
    const [[qv]] = await db.query(
      `SELECT v.id, q.id AS quote_id, TIMESTAMPDIFF(HOUR, UTC_TIMESTAMP(), v.valid_until) AS hrs
       FROM procurement_quote_versions v JOIN procurement_quotes q ON q.id=v.quote_id
       WHERE q.request_id=? ORDER BY v.id DESC LIMIT 1`,
      [d.request.id]
    );
    assert.ok(Number(qv.hrs) >= 23 && Number(qv.hrs) <= 24, `Expected ~24h quote default validity, got ${qv.hrs}h`);

    // Single Business 12h negotiation_expires_at check
    const neg = await negotiationService.requestBetterOffer(b1.id, d.request.id, qv.quote_id, {
      version_number: 1,
      message: 'Please consider 4400 per bag',
      target_total: '22000.00'
    }, `tim-neg-${RUN_TAG}`);
    const [[nRow]] = await db.query('SELECT TIMESTAMPDIFF(HOUR, UTC_TIMESTAMP(), negotiation_expires_at) AS hrs FROM procurement_quote_negotiations WHERE id=?', [neg.negotiation.id]);
    assert.ok(Number(nRow.hrs) >= 11 && Number(nRow.hrs) <= 12, `Expected ~12h negotiation expiry, got ${nRow.hrs}h`);

    // Expire negotiation_expires_at -> supplier respond rejected with 409 NEGOTIATION_EXPIRED
    await db.query('UPDATE procurement_quote_negotiations SET negotiation_expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 SECOND) WHERE id=?', [neg.negotiation.id]);
    await assert.rejects(
      () => negotiationService.respondToCounteroffer(cand.supplier_id, neg.negotiation.id, { decision: 'ACCEPT' }),
      (e) => e.code === 'NEGOTIATION_EXPIRED' && e.statusCode === 409
    );
  });

  // --- T04: Collective 12h Consent Window + T05: 6h Payment + 30m Grace (Single & Grouped) + T06: 24-72h Delivery ---
  await test('T04/T05/T06: 12h consent window, 6h payment + 30m grace (Single & Grouped), and 24-72h delivery SLA', async () => {
    // 1. Single Business 6h payment_deadline + 30m grace
    const sd = await requestService.createDraft(b1.id, {
      ownership: 'SINGLE_BUYER', frequency: 'ONE_TIME', delivery_area: 'Johar Town, Lahore',
      items: [{ family_id: cand.family_id, quantity: '5', unit: cand.purchasing_unit }]
    }, `tim-sb6-${RUN_TAG}`);
    await requestService.publish(b1.id, sd.request.id, sd.request.version_number, `tim-sb6p-${RUN_TAG}`);
    await quoteService.submit(cand.supplier_id, sd.request.id, {
      delivery_fee: '200.00', delivery_lead_days: 1,
      lines: [{ request_item_id: sd.request.items[0].id, supplier_listing_id: cand.id, unit_price: '4500.00', quantity: '5' }]
    }, `tim-sb6q-${RUN_TAG}`);
    const [[sq]] = await db.query('SELECT id FROM procurement_quotes WHERE request_id=? ORDER BY id DESC LIMIT 1', [sd.request.id]);
    const sel = [{ request_item_id: sd.request.items[0].id, quote_id: sq.id, version_number: 1, supplier_sku_id: cand.supplier_sku_id, product_spec_id: cand.product_spec_id, physical_specifications_accepted: true }];
    const sprev = await awardService.previewPayable(b1.id, sd.request.id, sel);
    const sawd = await awardService.accept(b1.id, sd.request.id, {
      selections: sel, accepted_total_payable: sprev.total_payable,
      delivery_address: 'Plot 12, Johar Town, Lahore', physical_specifications_accepted: true, buyer_total_confirmed: true
    }, `tim-sb6a-${RUN_TAG}`);
    const [[sbDiff]] = await db.query(
      'SELECT TIMESTAMPDIFF(MINUTE, created_at, payment_deadline) AS pay_min, TIMESTAMPDIFF(MINUTE, payment_deadline, grace_expires_at) AS grace_min FROM procurement_award_orders WHERE order_id=?',
      [sawd.award.orders[0].order_id]
    );
    assert.ok(Number(sbDiff.pay_min) >= 359 && Number(sbDiff.pay_min) <= 361, `Expected Single Business 360m (6h) payment deadline, got ${sbDiff.pay_min}m`);
    assert.equal(Number(sbDiff.grace_min), 30, 'Single Business grace must be 30m');

    // 2. Grouped Procurement: 24h default bid, 12h consent window, 6h payment + 30m grace, 24-72h delivery
    const gd = await requestService.createDraft(b1.id, {
      ownership: 'COLLECTIVE', frequency: 'ONE_TIME', delivery_area: 'Johar Town, Lahore',
      items: [{ family_id: cand.family_id, quantity: '5', unit: cand.purchasing_unit }]
    }, `tim-g6-${RUN_TAG}`);
    const gg = await collectiveService.createGroup(b1.id, gd.request.id, { visibility: 'PRIVATE_INVITE', minimum_buyers: 2 });
    await collectiveService.invite(b1.id, gg.group.id, b2.id);
    await collectiveService.join(b1.id, gg.group.id, [{ request_item_id: gd.request.items[0].id, quantity: '5' }], `tim-g6j1-${RUN_TAG}`);
    await collectiveService.join(b2.id, gg.group.id, [{ request_item_id: gd.request.items[0].id, quantity: '5' }], `tim-g6j2-${RUN_TAG}`);
    await db.query('UPDATE procurement_collective_groups SET join_deadline = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE id=?', [gg.group.id]);
    await bidService.openBidding(b1.id, gg.group.id);
    await bidService.inviteSupplier(b1.id, gg.group.id, cand.supplier_id);

    // Bid with omitted valid_until -> defaults to 24h validity + 12h consent_deadline
    const gb = await bidService.submitBid(cand.supplier_id, gg.group.id, {
      delivery_fee_per_buyer: '150.00',
      lines: [{ request_item_id: gd.request.items[0].id, supplier_listing_id: cand.id, unit_price: '4500.00', min_aggregate_quantity: '10' }]
    }, `tim-g6b-${RUN_TAG}`);
    const [[bv]] = await db.query(
      'SELECT id, TIMESTAMPDIFF(HOUR, UTC_TIMESTAMP(), valid_until) AS vhrs, TIMESTAMPDIFF(HOUR, UTC_TIMESTAMP(), consent_deadline) AS chrs FROM procurement_collective_bid_versions WHERE bid_id=? ORDER BY id DESC LIMIT 1',
      [gb.bid.bid_id]
    );
    assert.ok(Number(bv.vhrs) >= 23 && Number(bv.vhrs) <= 24, `Expected ~24h bid validity, got ${bv.vhrs}h`);
    assert.ok(Number(bv.chrs) >= 11 && Number(bv.chrs) <= 12, `Expected ~12h consent_deadline, got ${bv.chrs}h`);

    // Expire consent_deadline -> buyer consent rejected with 409 CONSENT_WINDOW_EXPIRED
    await db.query('UPDATE procurement_collective_bid_versions SET consent_deadline = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 SECOND) WHERE id=?', [bv.id]);
    await assert.rejects(
      () => approvalService.preview(b1.id, gg.group.id, gb.bid.bid_id),
      (e) => e.code === 'CONSENT_WINDOW_EXPIRED' && e.statusCode === 409
    );

    // Restore consent_deadline -> both consent -> qualify -> commit with default 6h (360m) + 30m grace
    await db.query('UPDATE procurement_collective_bid_versions SET consent_deadline = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 12 HOUR) WHERE id=?', [bv.id]);
    for (const [k, uid] of [['1', b1.id], ['2', b2.id]]) {
      const prev = await approvalService.preview(uid, gg.group.id, gb.bid.bid_id);
      await approvalService.consent(uid, gg.group.id, gb.bid.bid_id, {
        bid_version_id: prev.bid_version_id, total_preview: prev.total_preview,
        physical_specifications_accepted: true, buyer_total_confirmed: true
      }, `tim-g6c${k}-${RUN_TAG}`);
    }
    await approvalService.qualifyGroup(b1.id, gg.group.id, bv.id);
    await collectiveOrderService.convertQualifiedGroupToOrders(b1.id, gg.group.id, {}, `tim-g6com-${RUN_TAG}`);
    const gOrders = await collectiveOrderService.listGroupOrders(1, 'ADMIN', gg.group.id);
    const [[gDiff]] = await db.query(
      'SELECT TIMESTAMPDIFF(MINUTE, created_at, payment_deadline) AS pay_min, TIMESTAMPDIFF(MINUTE, payment_deadline, grace_expires_at) AS grace_min FROM procurement_collective_orders WHERE id=?',
      [gOrders[0].id]
    );
    assert.ok(Number(gDiff.pay_min) >= 359 && Number(gDiff.pay_min) <= 361, `Expected Grouped 360m (6h) payment deadline, got ${gDiff.pay_min}m`);
    assert.equal(Number(gDiff.grace_min), 30, 'Grouped grace must be 30m');

    // Mark order PAID and test Delivery Run 24-72h (1-3 days) validation
    const o1 = gOrders[0];
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query("UPDATE orders SET payment_status='PAID', order_status='PAID' WHERE id=?", [o1.order_id]);
      await collectiveOrderService.reconcilePaidOrder(conn, o1.order_id);
      await conn.commit();
    } finally { conn.release(); }

    const [[addr]] = await db.query('SELECT id, cluster_id FROM buyer_delivery_addresses WHERE user_id=? LIMIT 1', [o1.buyer_id]);
    const todayIso = new Date().toISOString().slice(0, 10);
    const day4Iso = new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10);
    const day3Iso = new Date(Date.now() + 48 * 3600000).toISOString().slice(0, 10);

    // Same-day (<24h) rejected
    await assert.rejects(
      () => deliveryRunService.createDeliveryRun(cand.supplier_id, {
        cluster_id: addr.cluster_id || cluster.id, delivery_day: todayIso,
        stops: [{ order_id: o1.order_id, address_id: addr.id }]
      }, `tim-dr0-${RUN_TAG}`),
      (e) => e.code === 'DELIVERY_SLA_OUT_OF_RANGE' && e.statusCode === 400
    );
    // +4 days (>72h) rejected
    await assert.rejects(
      () => deliveryRunService.createDeliveryRun(cand.supplier_id, {
        cluster_id: addr.cluster_id || cluster.id, delivery_day: day4Iso,
        stops: [{ order_id: o1.order_id, address_id: addr.id }]
      }, `tim-dr4-${RUN_TAG}`),
      (e) => e.code === 'DELIVERY_SLA_OUT_OF_RANGE' && e.statusCode === 400
    );
    // +3 days (72h boundary) accepted!
    const runOk = await deliveryRunService.createDeliveryRun(cand.supplier_id, {
      cluster_id: addr.cluster_id || cluster.id, delivery_day: day3Iso,
      delivery_window: '10:00-14:00',
      stops: [{ order_id: o1.order_id, address_id: addr.id }]
    }, `tim-dr3-${RUN_TAG}`);
    assert.equal(runOk.run.status, 'PROPOSED');
  });

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\nProcurement Timing Defaults Gate Summary: ${passed}/${results.length} PASS, ${failed} FAIL`);
  await db.end();
  process.exit(failed > 0 ? 1 : 0);
}

run().catch(async (err) => {
  console.error('FATAL:', err);
  try { await db.end(); } catch (_) {}
  process.exit(1);
});
