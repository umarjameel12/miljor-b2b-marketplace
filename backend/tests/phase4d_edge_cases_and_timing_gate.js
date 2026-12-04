'use strict';

/**
 * Phase 4D: Complete Grouped Procurement Lifecycle, Timing Boundaries,
 * Edge-Case Failure Matrix & Concurrency Gate.
 * Strictly isolated to miljor_test_db. Never touches miljor_db.
 */
process.env.NODE_ENV = 'test';
process.env.TEST_DB_NAME = process.env.TEST_DB_NAME || 'miljor_test_db';
process.env.ALLOW_EXTERNAL_MONEY_MOVEMENT = 'false';
process.env.SAFEPAY_ENV = 'sandbox';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const { assertTestDatabaseSafety } = require('./testDbSafetyGuard');
const db = require('../src/config/db');
const paymentRoutes = require('../src/routes/v1/paymentRoutes');
const requestService = require('../src/services/procurementRequestService');
const collectiveService = require('../src/services/procurementCollectiveService');
const bidService = require('../src/services/procurementCollectiveBidService');
const approvalService = require('../src/services/procurementCollectiveApprovalService');
const collectiveOrderService = require('../src/services/procurementCollectiveOrderService');
const deliveryRunService = require('../src/services/procurementDeliveryRunService');

const RUN_TAG = 'p4d_' + crypto.randomBytes(4).toString('hex');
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

async function ensureBuyer(email, name, clusterId) {
  const [existing] = await db.query('SELECT id FROM users WHERE email = ?', [email]);
  let id;
  if (existing.length) {
    id = existing[0].id;
    await db.query(
      `UPDATE users SET role='BUYER', is_verified=1, verification_status='VERIFIED' WHERE id=?`,
      [id]
    );
  } else {
    const [ins] = await db.query(
      `INSERT INTO users (full_name, email, phone, password_hash, role, business_name, is_verified, verification_status)
       VALUES (?, ?, ?, '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy', 'BUYER', ?, 1, 'VERIFIED')`,
      [name, email, '0300' + String(Math.floor(1000000 + Math.random() * 8999999)), name]
    );
    id = ins.insertId;
  }
  const [addr] = await db.query('SELECT id FROM buyer_delivery_addresses WHERE user_id = ? LIMIT 1', [id]);
  if (!addr.length) {
    await db.query(
      `INSERT INTO buyer_delivery_addresses (user_id, full_address, city, society_area, cluster_id, geographic_match_status, is_default)
       VALUES (?, ?, 'Lahore', 'Johar Town', ?, 'VERIFIED', 1)`,
      [id, `Plot ${id}, Johar Town, Lahore`, clusterId]
    );
  }
  return id;
}

async function findActiveListingCandidate() {
  const [listings] = await db.query(
    `SELECT sl.id, sl.supplier_id, sl.available_stock, sl.buyer_min_qty, sk.family_id, sk.purchasing_unit, sl.delivery_zones
     FROM supplier_listings sl
     JOIN supplier_skus sk ON sk.id=sl.supplier_sku_id AND sk.status='PUBLISHED'
     JOIN supplier_products sp ON sp.id=sk.supplier_product_id AND sp.status='PUBLISHED'
     JOIN product_specifications ps ON ps.id=sl.product_spec_id AND ps.is_active=1 AND ps.approval_status='APPROVED' AND ps.lifecycle_status='PUBLISHED'
     JOIN users u ON u.id=sl.supplier_id AND u.role='SUPPLIER' AND u.is_verified=1 AND u.verification_status='VERIFIED'
     WHERE sl.status='ACTIVE' AND sl.currency='PKR' AND sl.available_stock>=60 AND sl.buyer_min_qty<=10 AND sk.purchasing_unit='bag'
     ORDER BY sl.available_stock DESC
     LIMIT 10`
  );
  const candidate = listings.map((row) => {
    let arr;
    try { arr = typeof row.delivery_zones === 'string' ? JSON.parse(row.delivery_zones) : row.delivery_zones; } catch { return null; }
    const z = Array.isArray(arr) ? arr.find((x) => typeof x === 'string' && x.trim()) : null;
    return z ? { ...row, area: /lahore/i.test(z) ? 'Johar Town, Lahore' : z } : null;
  }).find(Boolean);
  assert.ok(candidate, 'Verified supplier listing fixture (>=60 bags) missing in miljor_test_db');
  return candidate;
}

async function createCollectiveDraft(organizerId, candidate, { joinOffsetSec = 3600, quoteOffsetSec = 7200, minBuyers = 2 } = {}) {
  const joinDeadline = new Date(Date.now() + joinOffsetSec * 1000).toISOString();
  const quoteDeadline = new Date(Date.now() + quoteOffsetSec * 1000).toISOString();
  const created = await requestService.createDraft(organizerId, {
    ownership: 'COLLECTIVE',
    frequency: 'ONE_TIME',
    delivery_area: candidate.area,
    join_deadline: joinDeadline,
    quote_deadline: quoteDeadline,
    items: [{ family_id: candidate.family_id, quantity: '5', unit: candidate.purchasing_unit, requirements: 'Fresh crop' }]
  }, `p4d-req-${RUN_TAG}-${crypto.randomBytes(3).toString('hex')}`);
  const reqId = created.request.id;
  const itemId = created.request.items[0].id;
  const grp = await collectiveService.createGroup(organizerId, reqId, {
    visibility: 'PRIVATE_INVITE',
    minimum_buyers: minBuyers
  });
  return { requestId: reqId, itemId, groupId: grp.group.id };
}

async function joinWithQty(buyerId, groupId, itemId, qty) {
  return collectiveService.join(
    buyerId,
    groupId,
    [{ request_item_id: itemId, quantity: String(qty) }],
    `p4d-join-${RUN_TAG}-${buyerId}-${groupId}-${crypto.randomBytes(3).toString('hex')}`
  );
}

async function consentBuyer(buyerId, groupId, bidId, key, forcedVersionId = null) {
  const prev = await approvalService.preview(buyerId, groupId, bidId);
  return approvalService.consent(buyerId, groupId, bidId, {
    bid_version_id: forcedVersionId || prev.bid_version_id,
    total_preview: prev.total_preview,
    physical_specifications_accepted: true,
    buyer_total_confirmed: true
  }, key);
}

async function openAndInviteSupplier(organizerId, groupId, supplierId) {
  await db.query('UPDATE procurement_collective_groups SET join_deadline = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 SECOND) WHERE id = ?', [groupId]);
  await bidService.openBidding(organizerId, groupId);
  await bidService.inviteSupplier(organizerId, groupId, supplierId);
}

async function submitBid(supplierId, groupId, itemId, listingId, price = '4800.00', minAgg = '15.0000', validSec = 3600) {
  const validUntil = new Date(Date.now() + validSec * 1000).toISOString();
  return bidService.submitBid(
    supplierId,
    groupId,
    {
      valid_until: validUntil,
      delivery_fee_per_buyer: '500.00',
      lines: [{
        request_item_id: itemId,
        supplier_listing_id: listingId,
        min_aggregate_quantity: minAgg,
        unit_price: price
      }]
    },
    `p4d-bid-${RUN_TAG}-${crypto.randomBytes(4).toString('hex')}`
  );
}

async function run() {
  const activeDb = await assertTestDatabaseSafety(db, 'Phase4DEdgeCasesAndTimingGate');
  console.log(`\n=== Phase 4D Edge-Case & Timing Gate (DB: ${activeDb}) ===`);
  assert.equal(activeDb, 'miljor_test_db', 'Must run strictly on miljor_test_db');

  const [[cluster]] = await db.query('SELECT id FROM geographic_clusters ORDER BY id LIMIT 1');
  assert.ok(cluster, 'Geographic cluster missing');

  const buyerA = await ensureBuyer('buyer1@miljor.com', 'Buyer A Organizer', cluster.id);
  const buyerB = await ensureBuyer('buyer2@miljor.com', 'Buyer B Restaurant', cluster.id);
  const buyerC = await ensureBuyer('p4d-buyer3@miljor.test', 'Buyer C Catering', cluster.id);
  const buyerD = await ensureBuyer('p4d-buyer4@miljor.test', 'Buyer D Hotel', cluster.id);
  const buyerE = await ensureBuyer('p4d-buyer5@miljor.test', 'Buyer E Unresponsive', cluster.id);

  const candidate = await findActiveListingCandidate();
  const supplier1 = candidate.supplier_id;
  const [[otherSup]] = await db.query(
    "SELECT id FROM users WHERE role='SUPPLIER' AND is_verified=1 AND verification_status='VERIFIED' AND id<>? LIMIT 1",
    [supplier1]
  );
  assert.ok(otherSup, 'Second verified supplier required');
  const supplier2 = otherSup.id;

  // --- TEST 1: Timing boundary — join_deadline (before, at = UTC_TIMESTAMP, 1s after) ---
  await test('T01: join_deadline boundary (before passes, at/after rejected)', async () => {
    const { groupId, itemId } = await createCollectiveDraft(buyerA, candidate, { joinOffsetSec: 600, quoteOffsetSec: 7200 });
    await collectiveService.invite(buyerA, groupId, buyerB);
    await collectiveService.invite(buyerA, groupId, buyerC);

    await db.query('UPDATE procurement_collective_groups SET join_deadline = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 4 SECOND) WHERE id = ?', [groupId]);
    await joinWithQty(buyerA, groupId, itemId, '10');

    await db.query('UPDATE procurement_collective_groups SET join_deadline = UTC_TIMESTAMP() WHERE id = ?', [groupId]);
    await assert.rejects(
      () => joinWithQty(buyerB, groupId, itemId, '10'),
      (e) => e.code === 'COLLECTIVE_JOIN_EXPIRED' && e.statusCode === 409
    );

    await db.query('UPDATE procurement_collective_groups SET join_deadline = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 SECOND) WHERE id = ?', [groupId]);
    await assert.rejects(
      () => joinWithQty(buyerC, groupId, itemId, '10'),
      (e) => e.code === 'COLLECTIVE_JOIN_EXPIRED' && e.statusCode === 409
    );
  });

  // --- TEST 2: Invited buyer non-response, leave before cutoff, unauthorized invite/join, organizer leave ---
  await test('T02: Invited buyer non-response, leave before cutoff, unauthorized invite/join, & organizer leave', async () => {
    const { groupId, itemId } = await createCollectiveDraft(buyerA, candidate, { minBuyers: 2 });
    await collectiveService.invite(buyerA, groupId, buyerB);
    await collectiveService.invite(buyerA, groupId, buyerC);
    await collectiveService.invite(buyerA, groupId, buyerE); // never responds

    await joinWithQty(buyerA, groupId, itemId, '10');
    await joinWithQty(buyerB, groupId, itemId, '10');
    await joinWithQty(buyerC, groupId, itemId, '10');

    const leftC = await collectiveService.leave(buyerC, groupId);
    assert.equal(leftC.status, 'LEFT');
    assert.equal(leftC.remaining_joined_buyers, 2);

    await assert.rejects(() => joinWithQty(buyerD, groupId, itemId, '5'), (e) => e.statusCode === 403);
    await assert.rejects(
      () => collectiveService.invite(buyerB, groupId, buyerD),
      (e) => e.code === 'COLLECTIVE_ORGANIZER_ONLY' && e.statusCode === 403
    );

    // Organizer leave behavior check
    const leftA = await collectiveService.leave(buyerA, groupId);
    assert.equal(leftA.status, 'LEFT');
    assert.equal(leftA.remaining_joined_buyers, 1);
  });

  // --- TEST 3: Bid valid_until boundary during negotiation & consent ---
  await test('T03: Bid valid_until boundary (before succeeds, at/after rejects counteroffer & consent)', async () => {
    const { groupId, itemId, requestId } = await createCollectiveDraft(buyerA, candidate, { minBuyers: 2 });
    await collectiveService.invite(buyerA, groupId, buyerB);
    await joinWithQty(buyerA, groupId, itemId, '10');
    await joinWithQty(buyerB, groupId, itemId, '10');
    await openAndInviteSupplier(buyerA, groupId, supplier1);

    const submitted = await submitBid(supplier1, groupId, itemId, candidate.id, '4900.00', '15', 600);
    const bidId = submitted.bid.bid_id;
    const [[ver]] = await db.query('SELECT id FROM procurement_collective_bid_versions WHERE bid_id = ? AND version_number = 1', [bidId]);

    await assert.rejects(
      () => collectiveService.leave(buyerB, groupId),
      (e) => e.code === 'COLLECTIVE_LEAVE_LOCKED' && e.statusCode === 409
    );

    await db.query('UPDATE procurement_collective_bid_versions SET valid_until = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 4 SECOND) WHERE id = ?', [ver.id]);
    const counter = await bidService.counterofferBid(buyerA, groupId, bidId, {
      bid_version_id: ver.id,
      request_item_id: itemId,
      proposed_unit_price: '4750.00',
      notes: 'Target rate for 20 bags'
    }, `p4d-cnt-ok-${RUN_TAG}`);
    assert.equal(counter.response.response_type, 'COUNTEROFFER');

    await db.query('UPDATE procurement_collective_bid_versions SET valid_until = UTC_TIMESTAMP() WHERE id = ?', [ver.id]);
    await assert.rejects(
      () => bidService.counterofferBid(buyerB, groupId, bidId, {
        bid_version_id: ver.id,
        request_item_id: itemId,
        proposed_unit_price: '4700.00'
      }, `p4d-cnt-exp-${RUN_TAG}`),
      (e) => e.code === 'BID_EXPIRED' && e.statusCode === 409
    );
    await assert.rejects(
      () => approvalService.consent(buyerA, groupId, bidId, {
        bid_version_id: ver.id,
        total_preview: '50000.00',
        physical_specifications_accepted: true,
        buyer_total_confirmed: true
      }, `p4d-apr-exp-${RUN_TAG}`),
      (e) => e.code === 'BID_EXPIRED' && e.statusCode === 409
    );
  });

  // --- TEST 4: Versioned consent invalidation, unconsented buyer block, & supplier withdrawal ---
  await test('T04: Versioned consent invalidation, unconsented buyer block, & supplier withdrawal rules', async () => {
    const { groupId, itemId, requestId } = await createCollectiveDraft(buyerA, candidate, { minBuyers: 2 });
    await collectiveService.invite(buyerA, groupId, buyerB);
    await collectiveService.invite(buyerA, groupId, buyerC);
    await collectiveService.invite(buyerA, groupId, buyerE);
    await joinWithQty(buyerA, groupId, itemId, '10');
    await joinWithQty(buyerB, groupId, itemId, '10');
    await joinWithQty(buyerC, groupId, itemId, '10');
    await openAndInviteSupplier(buyerA, groupId, supplier1);

    await assert.rejects(
      () => bidService.listForBuyer(buyerE, groupId),
      (e) => e.code === 'PARTICIPANT_NOT_JOINED' && e.statusCode === 403
    );

    const b1 = await submitBid(supplier1, groupId, itemId, candidate.id, '4900.00', '20', 3600);
    const bidId = b1.bid.bid_id;
    const [[v1]] = await db.query('SELECT id FROM procurement_collective_bid_versions WHERE bid_id = ? AND version_number = 1', [bidId]);

    await consentBuyer(buyerA, groupId, bidId, `p4d-a-v1-${RUN_TAG}`);
    await consentBuyer(buyerB, groupId, bidId, `p4d-b-v1-${RUN_TAG}`);

    await assert.rejects(
      () => approvalService.qualifyGroup(buyerB, groupId, v1.id),
      (e) => e.code === 'ORGANIZER_ONLY' && e.statusCode === 403
    );
    await assert.rejects(() => approvalService.qualifyGroup(buyerA, groupId, v1.id), (e) => e.statusCode === 409);

    await submitBid(supplier1, groupId, itemId, candidate.id, '4750.00', '20', 3600);
    const [[v2]] = await db.query('SELECT id FROM procurement_collective_bid_versions WHERE bid_id = ? AND version_number = 2', [bidId]);
    await assert.rejects(
      () => consentBuyer(buyerC, groupId, bidId, `p4d-c-stale-${RUN_TAG}`, v1.id),
      (e) => e.statusCode === 409
    );

    await assert.rejects(
      () => bidService.withdraw(supplier2, groupId, bidId),
      (e) => e.code === 'BID_FORBIDDEN' && e.statusCode === 403
    );

    const wd = await bidService.withdraw(supplier1, groupId, bidId);
    assert.equal(wd.status, 'WITHDRAWN');
    await assert.rejects(() => approvalService.qualifyGroup(buyerA, groupId, v2.id), (e) => e.statusCode === 409);
  });

  // --- TEST 5: Stock drops after quotation (before commitment) ---
  await test('T05: Stock drops after quotation blocks commitment with 409 SHARED_INVENTORY_EXHAUSTED', async () => {
    const origStock = candidate.available_stock;
    try {
      const { groupId, itemId, requestId } = await createCollectiveDraft(buyerA, candidate, { minBuyers: 2 });
      await collectiveService.invite(buyerA, groupId, buyerB);
      await joinWithQty(buyerA, groupId, itemId, '15');
      await joinWithQty(buyerB, groupId, itemId, '15');
      await openAndInviteSupplier(buyerA, groupId, supplier1);

      const b1 = await submitBid(supplier1, groupId, itemId, candidate.id, '4800.00', '20', 3600);
      const [[v1]] = await db.query('SELECT id FROM procurement_collective_bid_versions WHERE bid_id = ? AND version_number = 1', [b1.bid.bid_id]);
      await consentBuyer(buyerA, groupId, b1.bid.bid_id, `p4d-stk-a-${RUN_TAG}`);
      await consentBuyer(buyerB, groupId, b1.bid.bid_id, `p4d-stk-b-${RUN_TAG}`);
      await approvalService.qualifyGroup(buyerA, groupId, v1.id);

      await assert.rejects(
        () => bidService.withdraw(supplier1, groupId, b1.bid.bid_id),
        (e) => e.code === 'BID_WITHDRAW_LOCKED' && e.statusCode === 409
      );

      await db.query('UPDATE supplier_listings SET available_stock = 10.0000 WHERE id = ?', [candidate.id]);
      await assert.rejects(
        () => collectiveOrderService.convertQualifiedGroupToOrders(buyerA, groupId, { payment_deadline_minutes: 180 }, `p4d-stk-com-${RUN_TAG}`),
        (e) => e.code === 'SHARED_INVENTORY_EXHAUSTED' && e.statusCode === 409
      );
      const [[ordCnt]] = await db.query('SELECT COUNT(*) AS c FROM procurement_collective_orders WHERE group_id = ?', [groupId]);
      assert.equal(Number(ordCnt.c), 0, 'Zero orders created when stock drops');
    } finally {
      await db.query('UPDATE supplier_listings SET available_stock = ? WHERE id = ?', [origStock, candidate.id]);
    }
  });

  // --- TEST 6: 4-Buyer Full Lifecycle, Duplicate Commitment, Payment Deadline Boundary, Late Webhook Race, MOQ Review, Privacy & Delivery ---
  await test('T06: 4-Buyer commitment idempotency, payment deadline boundary, concurrent expiry & late webhook vs expiry/failed race', async () => {
    const { groupId, itemId, requestId } = await createCollectiveDraft(buyerA, candidate, { minBuyers: 3 });
    await collectiveService.invite(buyerA, groupId, buyerB);
    await collectiveService.invite(buyerA, groupId, buyerC);
    await collectiveService.invite(buyerA, groupId, buyerD);

    await joinWithQty(buyerA, groupId, itemId, '10');
    await joinWithQty(buyerB, groupId, itemId, '10');
    await joinWithQty(buyerC, groupId, itemId, '10');
    await joinWithQty(buyerD, groupId, itemId, '10');
    await openAndInviteSupplier(buyerA, groupId, supplier1);

    const b1 = await submitBid(supplier1, groupId, itemId, candidate.id, '4800.00', '30', 3600);
    const [[v1]] = await db.query('SELECT id FROM procurement_collective_bid_versions WHERE bid_id = ? AND version_number = 1', [b1.bid.bid_id]);

    for (const [tag, bidBuyer] of [['a', buyerA], ['b', buyerB], ['c', buyerC], ['d', buyerD]]) {
      await consentBuyer(bidBuyer, groupId, b1.bid.bid_id, `p4d-4b-${tag}-${RUN_TAG}`);
    }
    await approvalService.qualifyGroup(buyerA, groupId, v1.id);

    const [c1, c2] = await Promise.all([
      collectiveOrderService.convertQualifiedGroupToOrders(buyerA, groupId, { payment_deadline_minutes: 180 }, `p4d-com-1-${RUN_TAG}`),
      collectiveOrderService.convertQualifiedGroupToOrders(buyerA, groupId, { payment_deadline_minutes: 180 }, `p4d-com-2-${RUN_TAG}`)
    ]);
    assert.equal(c1.total_group_orders, 4);
    assert.equal(c2.total_group_orders, 4);
    const [[cntOrders]] = await db.query('SELECT COUNT(*) AS c FROM procurement_collective_orders WHERE group_id = ?', [groupId]);
    assert.equal(Number(cntOrders.c), 4);

    const buyerBList = await collectiveOrderService.listGroupOrders(buyerB, 'BUYER', groupId);
    assert.equal(buyerBList.length, 1);
    assert.equal(Number(buyerBList[0].buyer_id), buyerB);

    const allOrders = await collectiveOrderService.listGroupOrders(1, 'ADMIN', groupId);
    const ordA = allOrders.find((o) => Number(o.buyer_id) === buyerA);
    const ordB = allOrders.find((o) => Number(o.buyer_id) === buyerB);
    const ordC = allOrders.find((o) => Number(o.buyer_id) === buyerC);
    const ordD = allOrders.find((o) => Number(o.buyer_id) === buyerD);

    // 1s before payment_deadline must reject
    await db.query('UPDATE procurement_collective_orders SET payment_deadline = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 5 SECOND) WHERE id = ?', [ordD.id]);
    await assert.rejects(
      () => collectiveOrderService.handleFailedOrExpiredOrder(ordD.order_id, { reason: 'EXPIRED' }),
      (e) => e.code === 'PAYMENT_DEADLINE_NOT_REACHED' && e.statusCode === 409
    );

    // Pay A & B
    for (const o of [ordA, ordB]) {
      const conn = await db.getConnection();
      try {
        await conn.beginTransaction();
        await conn.query("UPDATE orders SET payment_status='PAID', order_status='PAID', fulfillment_status='AWAITING_SUPPLIER_ACKNOWLEDGEMENT' WHERE id=?", [o.order_id]);
        await conn.query(
          `INSERT INTO payments (payment_code, order_id, buyer_id, amount, payment_method, status, escrow_status, paid_at)
           VALUES (?, ?, ?, ?, 'CARD', 'PAID', 'HELD_IN_ESCROW', NOW())`,
          ['PAY-' + crypto.randomBytes(5).toString('hex'), o.order_id, o.buyer_id, o.total_amount]
        );
        await collectiveOrderService.reconcilePaidOrder(conn, o.order_id);
        await conn.commit();
      } finally { conn.release(); }
    }

    // Expire D concurrently at exact UTC_TIMESTAMP()
    await db.query('UPDATE procurement_collective_orders SET payment_deadline = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 31 MINUTE), grace_expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 SECOND) WHERE id = ?', [ordD.id]);
    const [exp1, exp2] = await Promise.all([
      collectiveOrderService.processExpiredCollectiveOrders({ groupId }),
      collectiveOrderService.processExpiredCollectiveOrders({ groupId })
    ]);
    assert(exp1.processed + exp2.processed >= 1);
    const [[ordDState]] = await db.query('SELECT status FROM procurement_collective_orders WHERE id = ?', [ordD.id]);
    assert.equal(ordDState.status, 'EXPIRED');
    const [[allocD]] = await db.query("SELECT status FROM supplier_inventory_allocations WHERE allocation_type='ORDER_DIRECT' AND reference_id=?", [ordD.order_id]);
    assert.equal(allocD.status, 'RELEASED');

    // Late webhook for EXPIRED Buyer D -> 409
    const lateConn = await db.getConnection();
    try {
      await lateConn.beginTransaction();
      await assert.rejects(
        () => collectiveOrderService.reconcilePaidOrder(lateConn, ordD.order_id),
        (e) => e.code === 'COLLECTIVE_ORDER_ALREADY_EXPIRED' && e.statusCode === 409
      );
      await lateConn.rollback();
    } finally { lateConn.release(); }

    // Fail Buyer C with PAYMENT_FAILED -> triggers MOQ_REVIEW_REQUIRED (2 remaining < 3 min_buyers and 20 < 30 MOQ)
    const failC = await collectiveOrderService.handleFailedOrExpiredOrder(ordC.order_id, { reason: 'PAYMENT_FAILED', force: true });
    assert.equal(failC.status, 'PAYMENT_FAILED');
    assert.equal(failC.moq_status, 'MOQ_REVIEW_REQUIRED');

    // Late webhook for PAYMENT_FAILED Buyer C (stock already RELEASED!) -> must reject with 409
    const failLateConn = await db.getConnection();
    try {
      await failLateConn.beginTransaction();
      await assert.rejects(
        () => collectiveOrderService.reconcilePaidOrder(failLateConn, ordC.order_id),
        (e) => e.statusCode === 409,
        'Late reconcilePaidOrder on PAYMENT_FAILED collective order MUST be rejected with 409'
      );
      await failLateConn.rollback();
    } finally { failLateConn.release(); }

    // MOQ Review resolution: A CONFIRMs, B CANCELs
    const resA = await collectiveOrderService.resolveMoqReview(buyerA, ordA.id, { decision: 'CONFIRM' });
    assert.equal(resA.status, 'PAID');
    const resB = await collectiveOrderService.resolveMoqReview(buyerB, ordB.id, { decision: 'CANCEL' });
    assert.equal(resB.status, 'CANCELLED');
    assert.equal(resB.stock_released, true);
    const [[allocB]] = await db.query("SELECT status FROM supplier_inventory_allocations WHERE allocation_type='ORDER_DIRECT' AND reference_id=?", [ordB.order_id]);
    assert.equal(allocB.status, 'RELEASED');

    // Delivery run for Buyer A
    const [[addrA]] = await db.query('SELECT id, cluster_id FROM buyer_delivery_addresses WHERE user_id = ? ORDER BY is_default DESC, id ASC LIMIT 1', [buyerA]);
    const runRes = await deliveryRunService.createDeliveryRun(supplier1, {
      cluster_id: addrA.cluster_id || cluster.id,
      delivery_day: new Date(Date.now() + 48 * 3600000).toISOString().slice(0, 10),
      delivery_window: '10:00-14:00',
      stops: [{ order_id: ordA.order_id, address_id: addrA.id }]
    }, `p4d-run-${RUN_TAG}`);
    const runId = runRes.run.id;
    const stopId = runRes.stops[0].id;
    const supActor = { id: supplier1, role: 'SUPPLIER' };

    await deliveryRunService.updateRunStatus(supActor, runId, 'CONFIRMED');
    await Promise.all([
      deliveryRunService.updateRunStatus(supActor, runId, 'DISPATCHED'),
      deliveryRunService.updateRunStatus(supActor, runId, 'DISPATCHED')
    ]);
    await deliveryRunService.updateStopStatus(supActor, runId, stopId, 'DISPATCHED');
    await deliveryRunService.updateStopStatus(supActor, runId, stopId, 'SUPPLIER_DELIVERED');

    // Buyer B tries to confirm Buyer A's delivery stop -> 403/404
    await assert.rejects(
      () => deliveryRunService.updateStopStatus({ id: buyerB, role: 'BUYER' }, runId, stopId, 'BUYER_CONFIRMED', `p4d-unauth-c-${RUN_TAG}`),
      (e) => e.statusCode === 403 || e.statusCode === 404
    );

    const rec1 = await deliveryRunService.updateStopStatus({ id: buyerA, role: 'BUYER' }, runId, stopId, 'BUYER_CONFIRMED', `p4d-conf-1-${RUN_TAG}`);
    assert.equal(rec1.status, 'BUYER_CONFIRMED');
    const rec2 = await deliveryRunService.updateStopStatus({ id: buyerA, role: 'BUYER' }, runId, stopId, 'BUYER_CONFIRMED', `p4d-conf-2-${RUN_TAG}`);
    assert.equal(rec2.is_replay, true);
    const [[payCnt]] = await db.query('SELECT COUNT(*) AS c FROM supplier_payables WHERE order_id = ?', [ordA.order_id]);
    assert.equal(Number(payCnt.c), 1, 'Exactly 1 supplier payable row on duplicate confirmation');
  });

  // --- TEST 7: Invalid Safepay Webhook Signature Rejected ---
  await test('T07: Invalid Safepay webhook signature rejected with 401', async () => {
    const app = express();
    app.use('/api/v1/payments', express.json({ verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); } }), paymentRoutes);
    const server = await new Promise((resolve) => {
      const s = http.createServer(app);
      s.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const port = server.address().port;
      const body = JSON.stringify({ type: 'payment.succeeded', data: { tracker: 'track_invalid_p4d' } });
      const statusCode = await new Promise((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port,
          path: '/api/v1/payments/webhook/safepay',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-SFPY-SIGNATURE': 'deadbeefinvalid',
            'Content-Length': Buffer.byteLength(body)
          }
        }, (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        });
        req.on('error', reject);
        req.write(body);
        req.end();
      });
      assert.equal(statusCode, 401, `Expected 401 for invalid Safepay webhook signature, got ${statusCode}`);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\nPhase 4D Edge-Case & Timing Gate Summary: ${passed}/${results.length} PASS, ${failed} FAIL`);
  await db.end();
  process.exit(failed > 0 ? 1 : 0);
}

run().catch(async (err) => {
  console.error('FATAL:', err);
  try { await db.end(); } catch (_) {}
  process.exit(1);
});
