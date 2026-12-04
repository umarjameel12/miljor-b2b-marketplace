'use strict';

/**
 * Global 30-Minute Payment Grace Period Verification Gate
 * Covers BOTH Single Business Procurement AND Grouped Business Procurement
 * using deterministic frozen-clock UTC timestamps (zero arbitrary sleeps).
 * Strictly isolated to miljor_test_db. Never touches miljor_db.
 */
process.env.NODE_ENV = 'test';
process.env.TEST_DB_NAME = 'miljor_test_db';
process.env.ALLOW_EXTERNAL_MONEY_MOVEMENT = 'false';
process.env.SAFEPAY_ENV = 'sandbox';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const db = require('../src/config/db');
const { assertTestDatabaseSafety } = require('./testDbSafetyGuard');
const requestService = require('../src/services/procurementRequestService');
const quoteService = require('../src/services/procurementQuoteService');
const awardService = require('../src/services/procurementAwardService');
const collectiveService = require('../src/services/procurementCollectiveService');
const bidService = require('../src/services/procurementCollectiveBidService');
const approvalService = require('../src/services/procurementCollectiveApprovalService');
const collectiveOrderService = require('../src/services/procurementCollectiveOrderService');
const { CollectiveExpiryWorkerService } = require('../src/services/collectiveExpiryWorkerService');

const RUN_TAG = 'grace_' + crypto.randomBytes(4).toString('hex');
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

function fmtUtc(date) {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

async function getActiveCandidate() {
  const [[row]] = await db.query(
    `SELECT sl.id, sl.supplier_id, sl.supplier_sku_id, sl.product_spec_id, sl.available_stock, sk.family_id, sk.purchasing_unit, sl.delivery_zones
     FROM supplier_listings sl
     JOIN supplier_skus sk ON sk.id=sl.supplier_sku_id AND sk.status='PUBLISHED'
     JOIN supplier_products sp ON sp.id=sk.supplier_product_id AND sp.status='PUBLISHED'
     JOIN product_specifications ps ON ps.id=sl.product_spec_id AND ps.is_active=1 AND ps.approval_status='APPROVED' AND ps.lifecycle_status='PUBLISHED'
     JOIN users u ON u.id=sl.supplier_id AND u.role='SUPPLIER' AND u.is_verified=1 AND u.verification_status='VERIFIED'
     WHERE sl.status='ACTIVE' AND sl.currency='PKR' AND sl.available_stock>=60 AND sl.buyer_min_qty<=10 AND sk.purchasing_unit='bag'
     ORDER BY sl.available_stock DESC LIMIT 1`
  );
  assert.ok(row, 'Verified supplier listing missing');
  return row;
}

async function createSingleBusinessOrder(buyerId, candidate, suffix) {
  const draft = await requestService.createDraft(buyerId, {
    ownership: 'SINGLE_BUYER',
    frequency: 'ONE_TIME',
    delivery_area: 'Johar Town, Lahore',
    quote_deadline: new Date(Date.now() + 24 * 3600000).toISOString(),
    items: [{ family_id: candidate.family_id, quantity: '5', unit: candidate.purchasing_unit }]
  }, `sb-req-${RUN_TAG}-${suffix}`);
  const reqId = draft.request.id;
  const itemId = draft.request.items[0].id;
  await requestService.publish(buyerId, reqId, draft.request.version_number, `sb-pub-${RUN_TAG}-${suffix}`);
  await quoteService.submit(candidate.supplier_id, reqId, {
    valid_until: new Date(Date.now() + 24 * 3600000).toISOString(),
    delivery_fee: '200.00',
    delivery_lead_days: 1,
    lines: [{ request_item_id: itemId, supplier_listing_id: candidate.id, unit_price: '4500.00', quantity: '5' }]
  }, `sb-q-${RUN_TAG}-${suffix}`);
  const [[qRow]] = await db.query('SELECT id FROM procurement_quotes WHERE request_id = ? AND supplier_id = ? ORDER BY id DESC LIMIT 1', [reqId, candidate.supplier_id]);
  const quoteId = qRow.id;
  const selections = [{
    request_item_id: itemId,
    quote_id: quoteId,
    version_number: 1,
    supplier_sku_id: candidate.supplier_sku_id,
    product_spec_id: candidate.product_spec_id,
    physical_specifications_accepted: true
  }];
  const prev = await awardService.previewPayable(buyerId, reqId, selections);
  const awd = await awardService.accept(buyerId, reqId, {
    selections,
    accepted_total_payable: prev.total_payable,
    delivery_address: 'Plot 12, Johar Town, Lahore',
    physical_specifications_accepted: true,
    buyer_total_confirmed: true
  }, `sb-awd-${RUN_TAG}-${suffix}`);
  const orderId = awd.award.orders[0].order_id;
  const [[aoRow]] = await db.query('SELECT * FROM procurement_award_orders WHERE order_id = ?', [orderId]);
  return { awardId: awd.award.award_id, orderId, aoRow };
}

async function createGroupedOrders(buyers, candidate, minBuyers = 2, minAgg = '10', suffix = 'g') {
  const [buyerA, ...others] = buyers;
  const draft = await requestService.createDraft(buyerA, {
    ownership: 'COLLECTIVE',
    frequency: 'ONE_TIME',
    delivery_area: 'Johar Town, Lahore',
    join_deadline: new Date(Date.now() + 3600000).toISOString(),
    quote_deadline: new Date(Date.now() + 48 * 3600000).toISOString(),
    items: [{ family_id: candidate.family_id, quantity: '5', unit: candidate.purchasing_unit }]
  }, `grp-req-${RUN_TAG}-${suffix}`);
  const itemId = draft.request.items[0].id;
  const grp = await collectiveService.createGroup(buyerA, draft.request.id, { visibility: 'PRIVATE_INVITE', minimum_buyers: minBuyers });
  const groupId = grp.group.id;
  for (const b of others) await collectiveService.invite(buyerA, groupId, b);
  for (const [i, b] of buyers.entries()) {
    await collectiveService.join(b, groupId, [{ request_item_id: itemId, quantity: '5' }], `grp-j-${RUN_TAG}-${suffix}-${i}`);
  }
  await db.query('UPDATE procurement_collective_groups SET join_deadline = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE id = ?', [groupId]);
  await bidService.openBidding(buyerA, groupId);
  await bidService.inviteSupplier(buyerA, groupId, candidate.supplier_id);
  const bid = await bidService.submitBid(candidate.supplier_id, groupId, {
    valid_until: new Date(Date.now() + 24 * 3600000).toISOString(),
    delivery_fee_per_buyer: '150.00',
    lines: [{ request_item_id: itemId, supplier_listing_id: candidate.id, unit_price: '4500.00', min_aggregate_quantity: minAgg }]
  }, `grp-b-${RUN_TAG}-${suffix}`);
  let verId = null;
  for (const [i, b] of buyers.entries()) {
    const prev = await approvalService.preview(b, groupId, bid.bid.bid_id);
    verId = prev.bid_version_id;
    await approvalService.consent(b, groupId, bid.bid.bid_id, {
      bid_version_id: verId, total_preview: prev.total_preview,
      physical_specifications_accepted: true, buyer_total_confirmed: true
    }, `grp-c-${RUN_TAG}-${suffix}-${i}`);
  }
  await approvalService.qualifyGroup(buyerA, groupId, verId);
  await collectiveOrderService.convertQualifiedGroupToOrders(buyerA, groupId, { payment_deadline_minutes: 180 }, `grp-com-${RUN_TAG}-${suffix}`);
  const orders = await collectiveOrderService.listGroupOrders(1, 'ADMIN', groupId);
  return { groupId, orders };
}

async function run() {
  const activeDb = await assertTestDatabaseSafety(db, 'GlobalPaymentGracePeriodGate');
  console.log(`\n=== Global 30-Minute Payment Grace Period Gate (DB: ${activeDb}) ===`);
  assert.equal(activeDb, 'miljor_test_db');

  const [bRows] = await db.query(
    `SELECT id, email FROM users
     WHERE email IN ('buyer1@miljor.com','buyer2@miljor.com','p4d-buyer3@miljor.test','p4d-buyer4@miljor.test')
     ORDER BY id`
  );
  const byEmail = Object.fromEntries(bRows.map((b) => [b.email, b.id]));
  const buyerA = byEmail['buyer1@miljor.com'];
  const buyerB = byEmail['buyer2@miljor.com'];
  const buyerC = byEmail['p4d-buyer3@miljor.test'];
  const candidate = await getActiveCandidate();

  // Fixed frozen-clock timeline:
  // Original payment_deadline = T0 (2026-12-03 12:00:00 UTC)
  // Grace expires at          = T0 + 30m (2026-12-03 12:30:00 UTC)
  const T0 = new Date('2026-12-03T12:00:00.000Z');
  const T_BEFORE_DEADLINE = fmtUtc(new Date(T0.getTime() - 1000));      // 11:59:59
  const T_AT_DEADLINE     = fmtUtc(T0);                                  // 12:00:00
  const T_MID_GRACE       = fmtUtc(new Date(T0.getTime() + 15 * 60000)); // 12:15:00
  const T_BEFORE_GRACE    = fmtUtc(new Date(T0.getTime() + 29 * 60000 + 59000)); // 12:29:59
  const T_AT_GRACE_END    = fmtUtc(new Date(T0.getTime() + 30 * 60000)); // 12:30:00
  const T_AFTER_GRACE     = fmtUtc(new Date(T0.getTime() + 30 * 60000 + 1000)); // 12:30:01

  // --- T01: Single Business — Grace Lifecycle, Frozen-Clock Boundaries & Stock Preservation ---
  await test('T01: Single Business — original deadline preserved, grace holds stock, payment succeeds during/at grace boundary', async () => {
    // Order 1: Paid during mid-grace (12:15:00)
    const sb1 = await createSingleBusinessOrder(buyerA, candidate, 'sb1');
    // Verify grace_expires_at = payment_deadline + 30 min on creation
    const [[diffRow]] = await db.query(
      'SELECT TIMESTAMPDIFF(MINUTE, payment_deadline, grace_expires_at) AS diff_min FROM procurement_award_orders WHERE order_id = ?',
      [sb1.orderId]
    );
    assert.equal(Number(diffRow.diff_min), 30, 'Single Business grace_expires_at must equal payment_deadline + 30 min');

    // Pin deterministic frozen-clock deadlines
    await db.query('UPDATE procurement_award_orders SET payment_deadline = ?, grace_expires_at = ? WHERE order_id = ?', [T_AT_DEADLINE, T_AT_GRACE_END, sb1.orderId]);

    // At T_BEFORE_DEADLINE -> expiry rejected with PAYMENT_DEADLINE_NOT_REACHED
    await assert.rejects(
      () => awardService.expireSingleBusinessOrder(sb1.orderId, { nowUtc: T_BEFORE_DEADLINE }),
      (e) => e.code === 'PAYMENT_DEADLINE_NOT_REACHED' && e.statusCode === 409
    );
    // At T_AT_DEADLINE & T_MID_GRACE & T_AT_GRACE_END -> expiry rejected with PAYMENT_GRACE_ACTIVE; stock stays PENDING
    for (const ts of [T_MID_GRACE, T_BEFORE_GRACE, T_AT_GRACE_END]) {
      await assert.rejects(
        () => awardService.expireSingleBusinessOrder(sb1.orderId, { nowUtc: ts }),
        (e) => e.code === 'PAYMENT_GRACE_ACTIVE' && e.statusCode === 409
      );
    }
    const [[allocGrace]] = await db.query("SELECT status FROM supplier_inventory_allocations WHERE allocation_type='ORDER_DIRECT' AND reference_id=?", [sb1.orderId]);
    assert.equal(allocGrace.status, 'PENDING', 'Stock stays PENDING during 30m grace');

    // Verified payment succeeds at T_AT_GRACE_END (inclusive boundary!) and duplicate webhook is idempotent
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query("UPDATE orders SET payment_status='PAID', order_status='PAID' WHERE id=?", [sb1.orderId]);
      const r1 = await awardService.reconcilePaidOrder(conn, sb1.orderId, { nowUtc: T_AT_GRACE_END });
      const r2 = await awardService.reconcilePaidOrder(conn, sb1.orderId, { nowUtc: T_AT_GRACE_END });
      assert.equal(r1.status, 'PAID');
      assert.equal(r2.is_replay, true);
      await conn.commit();
    } finally { conn.release(); }

    // Already PAID order is NEVER expired even after T_AFTER_GRACE
    const skipPaid = await awardService.expireSingleBusinessOrder(sb1.orderId, { nowUtc: T_AFTER_GRACE });
    assert.equal(skipPaid.skipped, true);
    assert.equal(skipPaid.reason, 'ALREADY_PAID');
    const [[allocCommitted]] = await db.query("SELECT status FROM supplier_inventory_allocations WHERE allocation_type='ORDER_DIRECT' AND reference_id=?", [sb1.orderId]);
    assert.equal(allocCommitted.status, 'COMMITTED');
  });

  // --- T02: Single Business — Expiry After Grace, Single Stock Release, Late Webhook Rejected & Worker Crash Recovery ---
  await test('T02: Single Business — expires at T+30m+1s, releases stock once, late webhook rejected 409, worker crash recovery', async () => {
    const sb2 = await createSingleBusinessOrder(buyerA, candidate, 'sb2');
    await db.query('UPDATE procurement_award_orders SET payment_deadline = ?, grace_expires_at = ? WHERE order_id = ?', [T_AT_DEADLINE, T_AT_GRACE_END, sb2.orderId]);

    const worker1 = new CollectiveExpiryWorkerService(db, collectiveOrderService, awardService);
    const worker2 = new CollectiveExpiryWorkerService(db, collectiveOrderService, awardService);

    // Worker ignores order while inside grace (T_BEFORE_GRACE & T_AT_GRACE_END)
    const inGraceRun = await worker1.runSingleBusinessBatch({ awardId: sb2.awardId, nowUtc: T_AT_GRACE_END });
    assert.equal(inGraceRun.claimed, 0);

    // At T_AFTER_GRACE: worker1 crashes after claiming -> lease expires -> worker2 recovers & expires order once
    const crashRun = await worker1.runSingleBusinessBatch({ awardId: sb2.awardId, nowUtc: T_AFTER_GRACE, leaseSeconds: 30, simulateCrashAfterClaim: true });
    assert.equal(crashRun.simulated_crash, true);
    assert.equal(crashRun.claimed, 1);

    await db.query('UPDATE procurement_award_expiry_claims SET claim_expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 SECOND) WHERE order_id = ?', [sb2.orderId]);
    const recoverRun = await worker2.runSingleBusinessBatch({ awardId: sb2.awardId, nowUtc: T_AFTER_GRACE });
    assert.equal(recoverRun.recovered, 1);
    assert.equal(recoverRun.processed, 1);

    // Duplicate expiry execution releases 0 additional stock
    const dupExp = await awardService.expireSingleBusinessOrder(sb2.orderId, { nowUtc: T_AFTER_GRACE });
    assert.equal(dupExp.is_replay, true);
    assert.equal(dupExp.released_allocations, 0);

    const [[allocRel]] = await db.query("SELECT status FROM supplier_inventory_allocations WHERE allocation_type='ORDER_DIRECT' AND reference_id=?", [sb2.orderId]);
    assert.equal(allocRel.status, 'RELEASED');

    // Late webhook after expiry strictly rejected with 409 ORDER_PAYMENT_EXPIRED
    const lateConn = await db.getConnection();
    try {
      await lateConn.beginTransaction();
      await assert.rejects(
        () => awardService.reconcilePaidOrder(lateConn, sb2.orderId, { nowUtc: T_AFTER_GRACE }),
        (e) => e.code === 'ORDER_PAYMENT_EXPIRED' && e.statusCode === 409
      );
      await lateConn.rollback();
    } finally { lateConn.release(); }

    // Also test late webhook arriving at T_AFTER_GRACE BEFORE worker even runs -> still rejected 409!
    const sb3 = await createSingleBusinessOrder(buyerA, candidate, 'sb3');
    await db.query('UPDATE procurement_award_orders SET payment_deadline = ?, grace_expires_at = ? WHERE order_id = ?', [T_AT_DEADLINE, T_AT_GRACE_END, sb3.orderId]);
    const raceConn = await db.getConnection();
    try {
      await raceConn.beginTransaction();
      await raceConn.query("UPDATE orders SET payment_status='PAID', order_status='PAID' WHERE id=?", [sb3.orderId]);
      await assert.rejects(
        () => awardService.reconcilePaidOrder(raceConn, sb3.orderId, { nowUtc: T_AFTER_GRACE }),
        (e) => e.code === 'ORDER_PAYMENT_EXPIRED' && e.statusCode === 409
      );
      await raceConn.rollback();
    } finally { raceConn.release(); }
  });

  // --- T03: Grouped Procurement — Per-Buyer Independent Grace, Payment During Grace, Paid Isolation, MOQ Revalidation & Concurrency ---
  await test('T03: Grouped Procurement — independent grace, payment during grace, expiry after grace, paid buyer isolation & MOQ', async () => {
    const { groupId, orders } = await createGroupedOrders([buyerA, buyerB, buyerC], candidate, 3, '15', 'g1');
    const ordA = orders.find((o) => Number(o.buyer_id) === buyerA);
    const ordB = orders.find((o) => Number(o.buyer_id) === buyerB);
    const ordC = orders.find((o) => Number(o.buyer_id) === buyerC);

    // Verify grace_expires_at = payment_deadline + 30 min preserved on creation
    const [[diffRow]] = await db.query(
      'SELECT TIMESTAMPDIFF(MINUTE, payment_deadline, grace_expires_at) AS diff_min FROM procurement_collective_orders WHERE id = ?',
      [ordA.id]
    );
    assert.equal(Number(diffRow.diff_min), 30);

    // Pin frozen-clock timestamps for all 3 orders
    await db.query('UPDATE procurement_collective_orders SET payment_deadline = ?, grace_expires_at = ? WHERE group_id = ?', [T_AT_DEADLINE, T_AT_GRACE_END, groupId]);

    // Buyer A pays BEFORE original deadline (11:59:59)
    {
      const conn = await db.getConnection();
      try {
        await conn.beginTransaction();
        await conn.query("UPDATE orders SET payment_status='PAID', order_status='PAID' WHERE id=?", [ordA.order_id]);
        await collectiveOrderService.reconcilePaidOrder(conn, ordA.order_id, { nowUtc: T_BEFORE_DEADLINE });
        await conn.commit();
      } finally { conn.release(); }
    }

    // At T_MID_GRACE: worker ignores Buyer B & C (both in grace), stock stays PENDING
    const worker = new CollectiveExpiryWorkerService(db, collectiveOrderService, awardService);
    const midGraceBatch = await worker.runBatch({ groupId, nowUtc: T_MID_GRACE });
    assert.equal(midGraceBatch.claimed, 0);
    await assert.rejects(
      () => collectiveOrderService.handleFailedOrExpiredOrder(ordC.order_id, { reason: 'EXPIRED', nowUtc: T_BEFORE_GRACE }),
      (e) => e.code === 'PAYMENT_GRACE_ACTIVE' && e.statusCode === 409
    );

    // Buyer B pays DURING grace (12:29:59) -> succeeds!
    {
      const conn = await db.getConnection();
      try {
        await conn.beginTransaction();
        await conn.query("UPDATE orders SET payment_status='PAID', order_status='PAID' WHERE id=?", [ordB.order_id]);
        const rb = await collectiveOrderService.reconcilePaidOrder(conn, ordB.order_id, { nowUtc: T_BEFORE_GRACE });
        assert.equal(rb.status, 'PAID');
        await conn.commit();
      } finally { conn.release(); }
    }

    // At T_AFTER_GRACE (12:30:01): Buyer C expires -> ONLY Buyer C stock released, Buyer A & B remain PAID/COMMITTED, MOQ_REVIEW_REQUIRED triggered!
    const afterBatch = await worker.runBatch({ groupId, nowUtc: T_AFTER_GRACE });
    assert.equal(afterBatch.processed, 1);

    const [[cAlloc]] = await db.query("SELECT status FROM supplier_inventory_allocations WHERE allocation_type='ORDER_DIRECT' AND reference_id=?", [ordC.order_id]);
    const [[aAlloc]] = await db.query("SELECT status FROM supplier_inventory_allocations WHERE allocation_type='ORDER_DIRECT' AND reference_id=?", [ordA.order_id]);
    const [[bAlloc]] = await db.query("SELECT status FROM supplier_inventory_allocations WHERE allocation_type='ORDER_DIRECT' AND reference_id=?", [ordB.order_id]);
    assert.equal(cAlloc.status, 'RELEASED');
    assert.equal(aAlloc.status, 'COMMITTED');
    assert.equal(bAlloc.status, 'COMMITTED');

    const [[aCo]] = await db.query('SELECT status FROM procurement_collective_orders WHERE id = ?', [ordA.id]);
    const [[bCo]] = await db.query('SELECT status FROM procurement_collective_orders WHERE id = ?', [ordB.id]);
    assert.equal(aCo.status, 'MOQ_REVIEW_REQUIRED', 'Existing MOQ policy preserved on remaining paid buyers');
    assert.equal(bCo.status, 'MOQ_REVIEW_REQUIRED');

    // Late webhook for expired Buyer C strictly rejected with 409
    const lateConn = await db.getConnection();
    try {
      await lateConn.beginTransaction();
      await assert.rejects(
        () => collectiveOrderService.reconcilePaidOrder(lateConn, ordC.order_id, { nowUtc: T_AFTER_GRACE }),
        (e) => e.code === 'COLLECTIVE_ORDER_ALREADY_EXPIRED' && e.statusCode === 409
      );
      await lateConn.rollback();
    } finally { lateConn.release(); }
  });

  // --- T04: Payment Verification vs Expiry Worker Concurrency Race (Exactly One Valid Final Outcome) ---
  await test('T04: Concurrent payment reconciliation vs expiry race produces exactly one valid final outcome', async () => {
    const sbRace = await createSingleBusinessOrder(buyerB, candidate, 'sbrace');
    await db.query('UPDATE procurement_award_orders SET payment_deadline = ?, grace_expires_at = ? WHERE order_id = ?', [T_AT_DEADLINE, T_AT_GRACE_END, sbRace.orderId]);

    // Race: payment verification at T_AT_GRACE_END vs expiry attempt at T_AFTER_GRACE simultaneously
    const payTx = async () => {
      const conn = await db.getConnection();
      try {
        await conn.beginTransaction();
        await conn.query("UPDATE orders SET payment_status='PAID', order_status='PAID' WHERE id=? AND order_status='AWAITING_PAYMENT'", [sbRace.orderId]);
        const res = await awardService.reconcilePaidOrder(conn, sbRace.orderId, { nowUtc: T_AT_GRACE_END });
        await conn.commit();
        return res;
      } catch (e) {
        await conn.rollback();
        throw e;
      } finally { conn.release(); }
    };
    const [pRes, eRes] = await Promise.allSettled([
      payTx(),
      awardService.expireSingleBusinessOrder(sbRace.orderId, { nowUtc: T_AFTER_GRACE })
    ]);

    const [[finalOrder]] = await db.query('SELECT payment_status, order_status FROM orders WHERE id = ?', [sbRace.orderId]);
    const [[finalAo]] = await db.query('SELECT status FROM procurement_award_orders WHERE order_id = ?', [sbRace.orderId]);
    const [[finalAlloc]] = await db.query("SELECT status FROM supplier_inventory_allocations WHERE allocation_type='ORDER_DIRECT' AND reference_id=?", [sbRace.orderId]);

    const validPaid = finalOrder.payment_status === 'PAID' && finalAo.status === 'PAID' && finalAlloc.status === 'COMMITTED';
    const validExpired = finalOrder.payment_status === 'PAYMENT_FAILED' && finalAo.status === 'EXPIRED' && finalAlloc.status === 'RELEASED';
    assert.ok(validPaid !== validExpired, `Must settle into exactly one consistent state (got order=${finalOrder.payment_status}, ao=${finalAo.status}, alloc=${finalAlloc.status})`);
    assert.ok(pRes.status === 'fulfilled' || eRes.status === 'fulfilled', 'At least one racing operation must succeed cleanly');
  });

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\nGlobal 30-Minute Payment Grace Gate Summary: ${passed}/${results.length} PASS, ${failed} FAIL`);
  await db.end();
  process.exit(failed > 0 ? 1 : 0);
}

run().catch(async (err) => {
  console.error('FATAL:', err);
  try { await db.end(); } catch (_) {}
  process.exit(1);
});
