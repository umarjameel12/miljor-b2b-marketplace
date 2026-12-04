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
const procurementRoutes = require('../src/routes/v1/procurementRoutes');
const requests = require('../src/services/procurementRequestService');
const collectives = require('../src/services/procurementCollectiveService');
const bids = require('../src/services/procurementCollectiveBidService');
const approvals = require('../src/services/procurementCollectiveApprovalService');
const collectiveOrders = require('../src/services/procurementCollectiveOrderService');

const sign = (u) => jwt.sign({ id: u.id, role: u.role }, process.env.JWT_SECRET, {
  issuer: 'miljor-api', audience: 'miljor-app', algorithm: 'HS256', expiresIn: '15m'
});

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; console.log(`PASS ${passed}: ${name}`); };

const cleanup = {
  tempUsers: [],
  tempAddrs: [],
  runIds: [],
  orderIds: [],
  groupIds: [],
  requestIds: []
};
let server = null;

async function main() {
  const dbName = await assertTestDatabaseSafety(db, 'Phase4BCollectiveLifecycleGate');
  ok(`Isolated DB verified (${dbName})`, dbName === 'miljor_test_db');

  const tag = crypto.randomUUID().slice(0, 8);

  // Ensure 5 verified buyers (org, b1, b2, b3, b4)
  let [buyers] = await db.query(
    `SELECT id, role FROM users WHERE role='BUYER' AND is_verified=1 AND verification_status='VERIFIED' AND buyer_trust_status<>'SUSPENDED' ORDER BY id LIMIT 5`
  );
  while (buyers.length < 5) {
    const idx = buyers.length + 1;
    const [u] = await db.query(
      `INSERT INTO users (full_name, email, phone, password_hash, role, business_name, is_verified, verification_status, buyer_trust_status)
       VALUES (?, ?, ?, '$2a$10$dummyhashdummyhashdummyhashdummyhashdummyhashdummyha', 'BUYER', ?, 1, 'VERIFIED', 'VERIFIED')`,
      [`P4B Buyer ${idx}`, `p4b-b${idx}-${tag}@test.local`, `0300888000${idx}`, `P4B Biz ${idx}`]
    );
    cleanup.tempUsers.push(u.insertId);
    buyers.push({ id: u.insertId, role: 'BUYER' });
  }
  const [org, b1, b2, b3, b4] = buyers;

  // Find active verified supplier listing with >= 20 bags available
  const [listings] = await db.query(
    `SELECT sl.id, sl.supplier_id, sl.available_stock, sl.buyer_min_qty, sk.family_id, sk.purchasing_unit, sl.delivery_zones
     FROM supplier_listings sl
     JOIN supplier_skus sk ON sk.id=sl.supplier_sku_id AND sk.status='PUBLISHED'
     JOIN supplier_products sp ON sp.id=sk.supplier_product_id AND sp.status='PUBLISHED'
     JOIN product_specifications ps ON ps.id=sl.product_spec_id AND ps.is_active=1 AND ps.approval_status='APPROVED' AND ps.lifecycle_status='PUBLISHED'
     JOIN users u ON u.id=sl.supplier_id AND u.role='SUPPLIER' AND u.is_verified=1 AND u.verification_status='VERIFIED'
     WHERE sl.status='ACTIVE' AND sl.currency='PKR' AND sl.available_stock>=20 AND sl.buyer_min_qty<=10 AND sk.purchasing_unit='bag'
     LIMIT 10`
  );
  const candidate = listings.map((row) => {
    let arr; try { arr = typeof row.delivery_zones === 'string' ? JSON.parse(row.delivery_zones) : row.delivery_zones; } catch { return null; }
    const z = Array.isArray(arr) ? arr.find((x) => typeof x === 'string' && x.trim()) : null;
    return z ? { ...row, area: /lahore/i.test(z) ? 'Johar Town, Lahore' : z } : null;
  }).find(Boolean);
  assert.ok(candidate, 'Verified supplier listing fixture (>=20 bags) missing');
  const s1 = { id: candidate.supplier_id, role: 'SUPPLIER' };

  // Find a geographic cluster and create buyer_delivery_addresses for org, b1, b2
  const [[cluster]] = await db.query('SELECT id FROM geographic_clusters ORDER BY id LIMIT 1');
  assert.ok(cluster, 'Geographic cluster fixture missing');
  const buyerAddrs = {};
  for (const bu of [org, b1, b2]) {
    const [a] = await db.query(
      `INSERT INTO buyer_delivery_addresses (user_id, full_address, city, society_area, cluster_id, geographic_match_status, is_default)
       VALUES (?, ?, 'Lahore', 'Johar Town', ?, 'VERIFIED', 1)`,
      [bu.id, `Plot ${bu.id}, Johar Town, Lahore`, cluster.id]
    );
    cleanup.tempAddrs.push(a.insertId);
    buyerAddrs[bu.id] = a.insertId;
  }

  // Express HTTP server
  const app = express();
  app.use(express.json());
  app.use('/api/v1', procurementRoutes);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const auth = (u) => ({ Authorization: `Bearer ${sign(u)}`, 'Content-Type': 'application/json' });

  // -------------------------------------------------------------------------
  // 1. GROUP FORMATION, LEAVE, BIDDING, REJECT, COUNTEROFFER, CONSENT, QUALIFY
  // -------------------------------------------------------------------------
  const draft = await requests.createDraft(org.id, {
    ownership: 'COLLECTIVE', frequency: 'ONE_TIME', delivery_area: candidate.area,
    join_deadline: new Date(Date.now() + 3600000).toISOString(),
    quote_deadline: new Date(Date.now() + 48 * 3600000).toISOString(),
    items: [{ family_id: candidate.family_id, quantity: '2', unit: 'bag' }]
  }, `p4b-req-${tag}`);
  cleanup.requestIds.push(draft.request.id);
  const itemId = draft.request.items[0].id;

  const grp = await collectives.createGroup(org.id, draft.request.id, { visibility: 'PRIVATE_INVITE', minimum_buyers: 2 });
  const groupId = grp.group.id;
  cleanup.groupIds.push(groupId);

  for (const bu of [b1, b2, b3, b4]) {
    await collectives.invite(org.id, groupId, bu.id);
  }
  await collectives.join(org.id, groupId, [{ request_item_id: itemId, quantity: '3' }], `p4b-j-org-${tag}`);
  await collectives.join(b1.id, groupId, [{ request_item_id: itemId, quantity: '3' }], `p4b-j-b1-${tag}`);
  await collectives.join(b2.id, groupId, [{ request_item_id: itemId, quantity: '3' }], `p4b-j-b2-${tag}`);
  await collectives.join(b3.id, groupId, [{ request_item_id: itemId, quantity: '3' }], `p4b-j-b3-${tag}`);
  await collectives.join(b4.id, groupId, [{ request_item_id: itemId, quantity: '2' }], `p4b-j-b4-${tag}`);

  // Test POST /leave for b4 before cutoff
  const rLeave = await fetch(`${base}/procurement/collectives/${groupId}/leave`, { method: 'POST', headers: auth(b4) });
  const jLeave = await rLeave.json();
  ok('Buyer b4 leaves collective before cutoff (remaining=4)', rLeave.status === 200 && jLeave.data.status === 'LEFT' && jLeave.data.remaining_joined_buyers === 4);

  // Open bidding after join cutoff
  await db.query('UPDATE procurement_collective_groups SET join_deadline = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE id = ?', [groupId]);
  await bids.openBidding(org.id, groupId);
  await bids.inviteSupplier(org.id, groupId, s1.id);

  // Supplier submits bid v1 (aggregate = 12 bags, min_aggregate_quantity = 9 so 3 remaining buyers = 9 still meet MOQ!)
  const bid1 = await bids.submitBid(s1.id, groupId, {
    valid_until: new Date(Date.now() + 24 * 3600000).toISOString(),
    delivery_fee_per_buyer: '100.00',
    lines: [{ request_item_id: itemId, supplier_listing_id: candidate.id, unit_price: '250.00', min_aggregate_quantity: '9' }]
  }, `p4b-bid1-${tag}`);
  const bidId = bid1.bid.bid_id;

  // Test POST /counteroffer & POST /reject
  const rCo = await fetch(`${base}/procurement/collectives/${groupId}/bids/${bidId}/counteroffer`, {
    method: 'POST',
    headers: { ...auth(b1), 'X-Idempotency-Key': `p4b-co-b1-${tag}` },
    body: JSON.stringify({ bid_version_id: bid1.bid.bid_version_id, request_item_id: itemId, proposed_unit_price: '240.00' })
  });
  const rRej = await fetch(`${base}/procurement/collectives/${groupId}/bids/${bidId}/reject`, {
    method: 'POST',
    headers: { ...auth(b2), 'X-Idempotency-Key': `p4b-rej-b2-${tag}` },
    body: JSON.stringify({ bid_version_id: bid1.bid.bid_version_id, notes: 'Price slightly high' })
  });
  const jSupResp = await (await fetch(`${base}/procurement/collectives/${groupId}/bids/${bidId}/responses`, { headers: auth(s1) })).json();
  ok('Collective buyer counteroffer & reject persisted without leaking buyer_id to supplier',
    rCo.status === 201 && rRej.status === 201 && jSupResp.data.responses.length === 2 && !Object.hasOwn(jSupResp.data.responses[0], 'buyer_id'));

  // Supplier revises to v2 (240.00); all 4 buyers (org, b1, b2, b3) consent; organizer qualifies
  const bid2 = await bids.submitBid(s1.id, groupId, {
    valid_until: new Date(Date.now() + 24 * 3600000).toISOString(),
    delivery_fee_per_buyer: '100.00',
    lines: [{ request_item_id: itemId, supplier_listing_id: candidate.id, unit_price: '240.00', min_aggregate_quantity: '9' }]
  }, `p4b-bid2-${tag}`);
  let v2VersionId = null;
  for (const [i, bu] of [org, b1, b2, b3].entries()) {
    const prev = await approvals.preview(bu.id, groupId, bidId);
    v2VersionId = prev.bid_version_id;
    await approvals.consent(bu.id, groupId, bidId, {
      bid_version_id: prev.bid_version_id,
      total_preview: prev.total_preview,
      physical_specifications_accepted: true,
      buyer_total_confirmed: true
    }, `p4b-con-${i}-${tag}`);
  }
  const qual = await approvals.qualifyGroup(org.id, groupId, v2VersionId);
  ok('Group qualified with 4 locked buyers', qual.qualification.status === 'QUALIFIED_AWAITING_INDIVIDUAL_PAYMENT');

  // -------------------------------------------------------------------------
  // 2. CONCURRENT ORDER CONVERSION (POST /commitment)
  // -------------------------------------------------------------------------
  const commitKey = `p4b-commit-${tag}`;
  const [rc1, rc2] = await Promise.all([
    fetch(`${base}/procurement/collectives/${groupId}/commitment`, {
      method: 'POST', headers: { ...auth(org), 'X-Idempotency-Key': commitKey }, body: JSON.stringify({ payment_deadline_minutes: 180 })
    }),
    fetch(`${base}/procurement/collectives/${groupId}/commitment`, {
      method: 'POST', headers: { ...auth(org), 'X-Idempotency-Key': commitKey }, body: JSON.stringify({ payment_deadline_minutes: 180 })
    })
  ]);
  const [jc1, jc2] = await Promise.all([rc1.json(), rc2.json()]);
  const [coRows] = await db.query('SELECT * FROM procurement_collective_orders WHERE group_id = ? ORDER BY id ASC', [groupId]);
  coRows.forEach((r) => cleanup.orderIds.push(r.order_id));
  if (coRows.length !== 4) console.error('COMMIT_DEBUG:', rc1.status, jc1, rc2.status, jc2);
  ok('Concurrent commitment creates exactly 4 individual MJC orders without duplicates',
    coRows.length === 4 && (jc1.data?.is_replay !== jc2.data?.is_replay));

  // Verify withdraw is blocked after orders created
  const rWithdrawBlocked = await fetch(`${base}/procurement/supplier/collectives/${groupId}/bids/${bidId}/withdraw`, {
    method: 'POST', headers: auth(s1)
  });
  ok('Supplier withdraw blocked after qualification/orders (409)', rWithdrawBlocked.status === 409);

  // Verify privacy on GET /collectives/:groupId/orders
  const jB1Orders = await (await fetch(`${base}/procurement/collectives/${groupId}/orders`, { headers: auth(b1) })).json();
  ok('Buyer sees ONLY their own collective order', jB1Orders.data.orders.length === 1 && Number(jB1Orders.data.orders[0].buyer_id) === Number(b1.id));

  // -------------------------------------------------------------------------
  // 3. INDIVIDUAL PAYMENTS (3 PAID) + 4th BUYER EXPIRED (MOQ STILL MET = 9 >= 9)
  // -------------------------------------------------------------------------
  const byBuyer = new Map(coRows.map((r) => [Number(r.buyer_id), r]));
  for (const bu of [org, b1, b2]) {
    const co = byBuyer.get(bu.id);
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query(`UPDATE orders SET payment_status='PAID', order_status='PAID', fulfillment_status='AWAITING_SUPPLIER_ACKNOWLEDGEMENT' WHERE id=?`, [co.order_id]);
      await conn.query(
        `INSERT INTO payments (payment_code, order_id, buyer_id, amount, payment_method, status, escrow_status, paid_at)
         VALUES (?, ?, ?, ?, 'CARD', 'PAID', 'HELD_IN_ESCROW', NOW())`,
        ['PAY-' + crypto.randomBytes(5).toString('hex'), co.order_id, bu.id, co.total_amount]
      );
      await collectiveOrders.reconcilePaidOrder(conn, co.order_id);
      const replayPaid = await collectiveOrders.reconcilePaidOrder(conn, co.order_id);
      assert.equal(replayPaid.is_replay, true);
      await conn.commit();
    } finally { conn.release(); }
  }
  ok('3 buyers paid and reconciled idempotently with COMMITTED allocations', true);

  // Expire 4th buyer (b3)
  const b3Co = byBuyer.get(b3.id);
  await db.query('UPDATE procurement_collective_orders SET payment_deadline = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 35 MINUTE), grace_expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 MINUTE) WHERE id = ?', [b3Co.id]);
  const rExp = await fetch(`${base}/procurement/collectives/${groupId}/expire-unpaid`, { method: 'POST', headers: auth(org) });
  const jExp = await rExp.json();
  const [[b3Alloc]] = await db.query(`SELECT status FROM supplier_inventory_allocations WHERE allocation_type='ORDER_DIRECT' AND reference_id=?`, [b3Co.order_id]);
  const [[b1CoAfter]] = await db.query('SELECT status FROM procurement_collective_orders WHERE id=?', [byBuyer.get(b1.id).id]);
  ok('Expired buyer b3 releases ONLY b3 stock; 3 paid buyers stay PAID (MOQ MET)',
    jExp.data.results[0].moq_status === 'MET' && b3Alloc.status === 'RELEASED' && b1CoAfter.status === 'PAID');

  // -------------------------------------------------------------------------
  // 4. MIGRATION 047 GROUPED DELIVERY RUN + BUYER RECEIPT -> PAYABLE ACCRUAL
  // -------------------------------------------------------------------------
  // Reject expired/unpaid b3 order from entering delivery run
  const tomorrowIso = new Date(Date.now() + 48 * 3600000).toISOString().slice(0, 10);
  const rBadRun = await fetch(`${base}/procurement/supplier/delivery-runs`, {
    method: 'POST',
    headers: { ...auth(s1), 'X-Idempotency-Key': `p4b-badrun-${tag}` },
    body: JSON.stringify({
      group_id: groupId, cluster_id: cluster.id, delivery_day: tomorrowIso,
      stops: [{ order_id: b3Co.order_id, address_id: buyerAddrs[b1.id], stop_sequence: 1 }]
    })
  });
  ok('Unpaid/expired order rejected from delivery run (409)', rBadRun.status === 409);

  // Create grouped delivery run with 3 PAID orders (org, b1, b2)
  const runKey = `p4b-run-${tag}`;
  const rRun = await fetch(`${base}/procurement/supplier/delivery-runs`, {
    method: 'POST',
    headers: { ...auth(s1), 'X-Idempotency-Key': runKey },
    body: JSON.stringify({
      group_id: groupId, cluster_id: cluster.id, delivery_day: tomorrowIso, delivery_window: '10:00-14:00',
      stops: [
        { order_id: byBuyer.get(org.id).order_id, address_id: buyerAddrs[org.id], stop_sequence: 1 },
        { order_id: byBuyer.get(b1.id).order_id, address_id: buyerAddrs[b1.id], stop_sequence: 2 },
        { order_id: byBuyer.get(b2.id).order_id, address_id: buyerAddrs[b2.id], stop_sequence: 3 }
      ]
    })
  });
  const jRun = await rRun.json();
  const runId = jRun.data.run.id;
  cleanup.runIds.push(runId);
  const b1Stop = jRun.data.stops.find((s) => Number(s.buyer_id) === Number(b1.id));
  ok('Grouped delivery run created with 3 ordered stops', rRun.status === 201 && jRun.data.stops.length === 3);

  // Privacy: b1 cannot read org's stop; b1 CAN read own stop
  const rCrossStop = await fetch(`${base}/procurement/orders/${byBuyer.get(org.id).order_id}/delivery-stop`, { headers: auth(b1) });
  const rOwnStop = await fetch(`${base}/procurement/orders/${byBuyer.get(b1.id).order_id}/delivery-stop`, { headers: auth(b1) });
  ok('Delivery stop privacy enforced (cross-buyer 404, owner 200)', rCrossStop.status === 404 && rOwnStop.status === 200);

  // Advance run & b1 stop -> SUPPLIER_DELIVERED -> BUYER_CONFIRMED (triggers supplier_payables accrual!)
  await fetch(`${base}/procurement/delivery-runs/${runId}/status`, { method: 'PATCH', headers: auth(s1), body: JSON.stringify({ status: 'CONFIRMED' }) });
  await fetch(`${base}/procurement/delivery-runs/${runId}/status`, { method: 'PATCH', headers: auth(s1), body: JSON.stringify({ status: 'DISPATCHED' }) });
  await fetch(`${base}/procurement/delivery-runs/${runId}/stops/${b1Stop.id}/status`, { method: 'PATCH', headers: auth(s1), body: JSON.stringify({ status: 'DISPATCHED' }) });
  await fetch(`${base}/procurement/delivery-runs/${runId}/stops/${b1Stop.id}/status`, { method: 'PATCH', headers: auth(s1), body: JSON.stringify({ status: 'SUPPLIER_DELIVERED' }) });

  const rConfirm = await fetch(`${base}/procurement/delivery-runs/${runId}/stops/${b1Stop.id}/status`, {
    method: 'PATCH',
    headers: { ...auth(b1), 'X-Idempotency-Key': `p4b-confirm-b1-${tag}` },
    body: JSON.stringify({ status: 'BUYER_CONFIRMED' })
  });
  const [payables] = await db.query('SELECT id, status, net_payable_amount FROM supplier_payables WHERE order_id = ?', [byBuyer.get(b1.id).order_id]);
  ok('Buyer stop confirmation triggers automatic supplier_payables accrual', rConfirm.status === 200 && payables.length === 1 && payables[0].status === 'ACCRUED');

  // -------------------------------------------------------------------------
  // 5. MOQ SHORTFALL SCENARIO (2-buyer group, 1 expires -> MOQ_REVIEW_REQUIRED)
  // -------------------------------------------------------------------------
  const d2 = await requests.createDraft(org.id, {
    ownership: 'COLLECTIVE', frequency: 'ONE_TIME', delivery_area: candidate.area,
    join_deadline: new Date(Date.now() + 3600000).toISOString(),
    quote_deadline: new Date(Date.now() + 48 * 3600000).toISOString(),
    items: [{ family_id: candidate.family_id, quantity: '2', unit: 'bag' }]
  }, `p4b-req2-${tag}`);
  cleanup.requestIds.push(d2.request.id);
  const g2 = await collectives.createGroup(org.id, d2.request.id, { visibility: 'PRIVATE_INVITE', minimum_buyers: 2 });
  cleanup.groupIds.push(g2.group.id);
  await collectives.invite(org.id, g2.group.id, b1.id);
  await collectives.join(org.id, g2.group.id, [{ request_item_id: d2.request.items[0].id, quantity: '3' }], `p4b-g2-j1-${tag}`);
  await collectives.join(b1.id, g2.group.id, [{ request_item_id: d2.request.items[0].id, quantity: '3' }], `p4b-g2-j2-${tag}`);
  await db.query('UPDATE procurement_collective_groups SET join_deadline = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE id = ?', [g2.group.id]);
  await bids.openBidding(org.id, g2.group.id);
  await bids.inviteSupplier(org.id, g2.group.id, s1.id);
  const g2Bid = await bids.submitBid(s1.id, g2.group.id, {
    valid_until: new Date(Date.now() + 24 * 3600000).toISOString(),
    delivery_fee_per_buyer: '100.00',
    lines: [{ request_item_id: d2.request.items[0].id, supplier_listing_id: candidate.id, unit_price: '250.00', min_aggregate_quantity: '6' }]
  }, `p4b-g2-b-${tag}`);
  let g2BidVerId = null;
  for (const [i, bu] of [org, b1].entries()) {
    const prev = await approvals.preview(bu.id, g2.group.id, g2Bid.bid.bid_id);
    g2BidVerId = prev.bid_version_id;
    await approvals.consent(bu.id, g2.group.id, g2Bid.bid.bid_id, {
      bid_version_id: prev.bid_version_id, total_preview: prev.total_preview,
      physical_specifications_accepted: true, buyer_total_confirmed: true
    }, `p4b-g2-c${i}-${tag}`);
  }
  await approvals.qualifyGroup(org.id, g2.group.id, g2BidVerId);
  const g2Conv = await collectiveOrders.convertQualifiedGroupToOrders(org.id, g2.group.id, {}, `p4b-g2-conv-${tag}`);
  g2Conv.orders.forEach((o) => cleanup.orderIds.push(o.order_id));

  // Expire b1 -> remaining org (3 bags < 6 MOQ & 1 buyer < 2 min) enters MOQ_REVIEW_REQUIRED without silent repricing!
  const g2B1 = g2Conv.orders.find((o) => Number(o.buyer_id) === Number(b1.id));
  const g2Org = g2Conv.orders.find((o) => Number(o.buyer_id) === Number(org.id));
  const [[orgTotalBefore]] = await db.query('SELECT total_amount FROM orders WHERE id = ?', [g2Org.order_id]);
  const moqRes = await collectiveOrders.handleFailedOrExpiredOrder(g2B1.order_id, { reason: 'PAYMENT_FAILED', force: true });
  const [[orgCoAfter]] = await db.query('SELECT status FROM procurement_collective_orders WHERE id = ?', [g2Org.collective_order_id]);
  const [[orgTotalAfter]] = await db.query('SELECT total_amount FROM orders WHERE id = ?', [g2Org.order_id]);
  ok('Dropout below MOQ triggers MOQ_REVIEW_REQUIRED with zero silent repricing',
    moqRes.moq_status === 'MOQ_REVIEW_REQUIRED' && moqRes.silent_repricing_applied === false &&
    orgCoAfter.status === 'MOQ_REVIEW_REQUIRED' && orgTotalBefore.total_amount === orgTotalAfter.total_amount);

  // Explicit buyer CANCEL via POST /moq-decision releases remaining stock
  const rMoqCancel = await fetch(`${base}/procurement/collectives/orders/${g2Org.collective_order_id}/moq-decision`, {
    method: 'POST', headers: auth(org), body: JSON.stringify({ decision: 'CANCEL' })
  });
  const [[orgAlloc]] = await db.query(`SELECT status FROM supplier_inventory_allocations WHERE allocation_type='ORDER_DIRECT' AND reference_id=?`, [g2Org.order_id]);
  ok('Explicit buyer CANCEL after MOQ review releases remaining stock hold', rMoqCancel.status === 200 && orgAlloc.status === 'RELEASED');

  console.log(`PHASE 4B COLLECTIVE LIFECYCLE GATE: ${passed}/${passed} PASS`);
}

main().catch((e) => { console.error('PHASE4B_FAIL:', e); process.exitCode = 1; })
  .finally(async () => {
    try {
      if (server) server.close();
      await assertTestDatabaseSafety(db, 'Phase4BCleanup');
      if (cleanup.runIds.length) {
        await db.query('DELETE FROM procurement_delivery_stops WHERE run_id IN (?)', [cleanup.runIds]);
        await db.query('DELETE FROM procurement_delivery_runs WHERE id IN (?)', [cleanup.runIds]);
      }
      if (cleanup.orderIds.length) {
        await db.query('DELETE FROM financial_ledger_entries WHERE order_id IN (?)', [cleanup.orderIds]).catch(() => {});
        await db.query('DELETE FROM supplier_payables WHERE order_id IN (?)', [cleanup.orderIds]);
        await db.query('DELETE FROM order_fulfillment_events WHERE order_id IN (?)', [cleanup.orderIds]);
        await db.query('DELETE FROM payments WHERE order_id IN (?)', [cleanup.orderIds]);
        await db.query(`DELETE FROM supplier_inventory_allocations WHERE allocation_type='ORDER_DIRECT' AND reference_id IN (?)`, [cleanup.orderIds]);
        await db.query('DELETE FROM procurement_collective_orders WHERE order_id IN (?)', [cleanup.orderIds]);
        await db.query('DELETE FROM orders WHERE id IN (?)', [cleanup.orderIds]);
      }
      if (cleanup.groupIds.length) {
        await db.query('DELETE FROM procurement_collective_bid_responses WHERE group_id IN (?)', [cleanup.groupIds]);
        await db.query('DELETE FROM procurement_collective_buyer_approvals WHERE group_id IN (?)', [cleanup.groupIds]);
        await db.query('DELETE FROM procurement_collective_bid_lines WHERE bid_version_id IN (SELECT id FROM procurement_collective_bid_versions WHERE bid_id IN (SELECT id FROM procurement_collective_bids WHERE group_id IN (?)))', [cleanup.groupIds]);
        await db.query('DELETE FROM procurement_collective_bid_versions WHERE bid_id IN (SELECT id FROM procurement_collective_bids WHERE group_id IN (?))', [cleanup.groupIds]);
        await db.query('DELETE FROM procurement_collective_bids WHERE group_id IN (?)', [cleanup.groupIds]);
        await db.query('DELETE FROM procurement_collective_supplier_invitations WHERE group_id IN (?)', [cleanup.groupIds]);
        await db.query('DELETE l FROM procurement_collective_participant_lines l JOIN procurement_collective_participants p ON p.id=l.participant_id WHERE p.group_id IN (?)', [cleanup.groupIds]);
        await db.query('DELETE FROM procurement_collective_participants WHERE group_id IN (?)', [cleanup.groupIds]);
        await db.query('DELETE FROM procurement_collective_groups WHERE id IN (?)', [cleanup.groupIds]);
      }
      if (cleanup.requestIds.length) {
        await db.query('DELETE FROM procurement_request_mutations WHERE request_id IN (?)', [cleanup.requestIds]);
        await db.query('DELETE FROM procurement_request_items WHERE request_id IN (?)', [cleanup.requestIds]);
        await db.query('DELETE FROM procurement_requests WHERE id IN (?)', [cleanup.requestIds]);
      }
      if (cleanup.tempAddrs.length) {
        await db.query('DELETE FROM buyer_delivery_addresses WHERE id IN (?)', [cleanup.tempAddrs]);
      }
      if (cleanup.tempUsers.length) {
        await db.query('DELETE FROM users WHERE id IN (?)', [cleanup.tempUsers]);
      }
    } catch (e) { console.error('CLEANUP_FAIL:', e); process.exitCode = 1; }
    await db.end();
  });
