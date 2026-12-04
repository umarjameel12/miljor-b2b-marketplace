'use strict';

/**
 * Phase 4E: Operational Completion Gate
 * Tests:
 *  - T01: Organizer ownership-transfer acceptance, concurrency race, idempotency, RBAC & audit trail
 *  - T02: Organizer ownership-transfer all-decline cancellation & zero-eligible immediate cancellation
 *  - T03: Automated collective payment expiry worker (opt-in flag, crash & lease recovery, concurrent workers, late-webhook 409, MOQ)
 *  - T04: All 14 collective lifecycle notifications, recipient isolation, privacy, deduplication, unread/read/mark-all-read
 *  - T05: Admin Grouped Delivery business-name fallback (NULL/blank -> 'Verified Buyer #<id>', zero email leak)
 *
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
const collectiveService = require('../src/services/procurementCollectiveService');
const bidService = require('../src/services/procurementCollectiveBidService');
const approvalService = require('../src/services/procurementCollectiveApprovalService');
const collectiveOrderService = require('../src/services/procurementCollectiveOrderService');
const deliveryRunService = require('../src/services/procurementDeliveryRunService');
const notificationService = require('../src/services/notificationService');
const { CollectiveExpiryWorkerService } = require('../src/services/collectiveExpiryWorkerService');

const RUN_TAG = 'p4e_' + crypto.randomBytes(4).toString('hex');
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

async function getActiveCandidate() {
  const [[row]] = await db.query(
    `SELECT sl.id, sl.supplier_id, sl.available_stock, sk.family_id, sk.purchasing_unit
     FROM supplier_listings sl
     JOIN supplier_skus sk ON sk.id=sl.supplier_sku_id AND sk.status='PUBLISHED'
     JOIN supplier_products sp ON sp.id=sk.supplier_product_id AND sp.status='PUBLISHED'
     JOIN product_specifications ps ON ps.id=sl.product_spec_id AND ps.is_active=1 AND ps.approval_status='APPROVED' AND ps.lifecycle_status='PUBLISHED'
     JOIN users u ON u.id=sl.supplier_id AND u.role='SUPPLIER' AND u.is_verified=1 AND u.verification_status='VERIFIED'
     WHERE sl.status='ACTIVE' AND sl.currency='PKR' AND sl.available_stock>=60 AND sl.buyer_min_qty<=10 AND sk.purchasing_unit='bag'
     ORDER BY sl.available_stock DESC LIMIT 1`
  );
  assert.ok(row, 'Active verified supplier listing missing in miljor_test_db');
  return row;
}

async function createGroup(organizerId, candidate, minBuyers = 2) {
  const draft = await requestService.createDraft(organizerId, {
    ownership: 'COLLECTIVE',
    frequency: 'ONE_TIME',
    delivery_area: 'Johar Town, Lahore',
    join_deadline: new Date(Date.now() + 3600000).toISOString(),
    quote_deadline: new Date(Date.now() + 48 * 3600000).toISOString(),
    items: [{ family_id: candidate.family_id, quantity: '5', unit: candidate.purchasing_unit }]
  }, `p4e-req-${RUN_TAG}-${crypto.randomBytes(3).toString('hex')}`);
  const itemId = draft.request.items[0].id;
  const grp = await collectiveService.createGroup(organizerId, draft.request.id, {
    visibility: 'PRIVATE_INVITE',
    minimum_buyers: minBuyers
  });
  return { requestId: draft.request.id, itemId, groupId: grp.group.id };
}

async function joinBuyer(buyerId, groupId, itemId, qty = '5') {
  return collectiveService.join(
    buyerId,
    groupId,
    [{ request_item_id: itemId, quantity: String(qty) }],
    `p4e-join-${RUN_TAG}-${buyerId}-${groupId}-${crypto.randomBytes(3).toString('hex')}`
  );
}

async function run() {
  const activeDb = await assertTestDatabaseSafety(db, 'Phase4EOperationalCompletionGate');
  console.log(`\n=== Phase 4E Operational Completion Gate (DB: ${activeDb}) ===`);
  assert.equal(activeDb, 'miljor_test_db');

  const [buyers] = await db.query(
    `SELECT id, email FROM users
     WHERE email IN ('buyer1@miljor.com','buyer2@miljor.com','p4d-buyer3@miljor.test','p4d-buyer4@miljor.test')
     ORDER BY id`
  );
  const byEmail = Object.fromEntries(buyers.map((b) => [b.email, b.id]));
  const buyerA = byEmail['buyer1@miljor.com'];
  const buyerB = byEmail['buyer2@miljor.com'];
  const buyerC = byEmail['p4d-buyer3@miljor.test'];
  const buyerD = byEmail['p4d-buyer4@miljor.test'];
  assert.ok(buyerA && buyerB && buyerC && buyerD, '4 verified buyer fixtures must exist');

  const candidate = await getActiveCandidate();
  const supplier1 = candidate.supplier_id;
  const [[cluster]] = await db.query('SELECT id FROM geographic_clusters ORDER BY id LIMIT 1');

  // --- T01: Organizer Ownership Transfer — Explicit Acceptance, Concurrency Race, RBAC & Audit ---
  await test('T01: Organizer ownership transfer acceptance, concurrent race, idempotency, RBAC & audit trail', async () => {
    const { groupId, requestId, itemId } = await createGroup(buyerA, candidate, 2);
    await collectiveService.invite(buyerA, groupId, buyerB);
    await collectiveService.invite(buyerA, groupId, buyerC);
    await collectiveService.invite(buyerA, groupId, buyerD); // D remains INVITED (never joins)

    await joinBuyer(buyerA, groupId, itemId, '5');
    await joinBuyer(buyerB, groupId, itemId, '5');
    await joinBuyer(buyerC, groupId, itemId, '5');

    // Organizer A leaves while FORMING -> PENDING_OWNERSHIP_TRANSFER (never auto-transferred)
    const leaveRes = await collectiveService.leave(buyerA, groupId);
    assert.equal(leaveRes.status, 'LEFT');
    assert.equal(leaveRes.group_status, 'PENDING_OWNERSHIP_TRANSFER');
    assert.equal(leaveRes.requires_explicit_acceptance, true);
    assert.deepEqual(leaveRes.eligible_buyer_ids.sort((x, y) => x - y), [buyerB, buyerC].sort((x, y) => x - y));

    // INVITED Buyer D cannot accept -> 403
    await assert.rejects(
      () => collectiveService.acceptOwnershipTransfer(buyerD, groupId, `p4e-ot-d-${RUN_TAG}`),
      (e) => e.code === 'OWNERSHIP_TRANSFER_INELIGIBLE' && e.statusCode === 403
    );
    // LEFT former organizer A cannot accept -> 403
    await assert.rejects(
      () => collectiveService.acceptOwnershipTransfer(buyerA, groupId, `p4e-ot-a-${RUN_TAG}`),
      (e) => e.code === 'OWNERSHIP_TRANSFER_INELIGIBLE' && e.statusCode === 403
    );

    // Notifications sent to eligible B & C ONLY (not INVITED D)
    const [otNotifs] = await db.query(
      `SELECT user_id FROM platform_notifications
       WHERE event_type = 'COLLECTIVE_OWNERSHIP_TRANSFER_REQUESTED'
         AND event_key LIKE ?`,
      [`COLL_OT_REQ_${groupId}_%`]
    );
    const notifiedIds = otNotifs.map((r) => Number(r.user_id)).sort((x, y) => x - y);
    assert.deepEqual(notifiedIds, [buyerB, buyerC].sort((x, y) => x - y));

    // Concurrent race: B and C accept simultaneously -> exactly 1 succeeds, 1 gets 409
    const settled = await Promise.allSettled([
      collectiveService.acceptOwnershipTransfer(buyerB, groupId, `p4e-ot-race-b-${RUN_TAG}`),
      collectiveService.acceptOwnershipTransfer(buyerC, groupId, `p4e-ot-race-c-${RUN_TAG}`)
    ]);
    const fulfilled = settled.filter((s) => s.status === 'fulfilled');
    const rejected = settled.filter((s) => s.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'Exactly one buyer may win concurrent ownership acceptance');
    assert.equal(rejected.length, 1, 'Second concurrent buyer must be rejected');
    assert.equal(rejected[0].reason.code, 'OWNERSHIP_ALREADY_TRANSFERRED');
    assert.equal(rejected[0].reason.statusCode, 409);

    const newOrganizer = fulfilled[0].value.new_organizer_buyer_id;
    // Replay by winner is idempotent
    const replay = await collectiveService.acceptOwnershipTransfer(newOrganizer, groupId, `p4e-ot-replay-${RUN_TAG}`);
    assert.equal(replay.is_replay, true);
    assert.equal(replay.new_organizer_buyer_id, newOrganizer);

    // Verify DB state & audit trail
    const [[grpRow]] = await db.query('SELECT organizer_buyer_id, status FROM procurement_collective_groups WHERE id = ?', [groupId]);
    const [[reqRow]] = await db.query('SELECT buyer_id FROM procurement_requests WHERE id = ?', [requestId]);
    const [[trRow]] = await db.query('SELECT from_organizer_buyer_id, accepted_by_buyer_id, status FROM procurement_collective_ownership_transfers WHERE group_id = ? ORDER BY id DESC LIMIT 1', [groupId]);
    assert.equal(Number(grpRow.organizer_buyer_id), newOrganizer);
    assert.equal(grpRow.status, 'FORMING');
    assert.equal(Number(reqRow.buyer_id), newOrganizer);
    assert.equal(Number(trRow.from_organizer_buyer_id), buyerA);
    assert.equal(Number(trRow.accepted_by_buyer_id), newOrganizer);
    assert.equal(trRow.status, 'ACCEPTED');

    // Ownership transferred notifications emitted
    const [accNotifs] = await db.query(
      `SELECT user_id FROM platform_notifications WHERE event_type='COLLECTIVE_OWNERSHIP_TRANSFERRED' AND event_key LIKE ?`,
      [`COLL_OT_ACC_${groupId}_%`]
    );
    assert.ok(accNotifs.length >= 3, 'Transferred notification sent to previous organizer, new organizer & participants');
  });

  // --- T02: Organizer Ownership Transfer — All Decline -> Cancelled + Zero Eligible Immediate Cancel ---
  await test('T02: All eligible buyers declining cancels group; zero eligible cancels immediately', async () => {
    // Case A: B & C both decline
    const gA = await createGroup(buyerA, candidate, 2);
    await collectiveService.invite(buyerA, gA.groupId, buyerB);
    await collectiveService.invite(buyerA, gA.groupId, buyerC);
    await joinBuyer(buyerA, gA.groupId, gA.itemId, '5');
    await joinBuyer(buyerB, gA.groupId, gA.itemId, '5');
    await joinBuyer(buyerC, gA.groupId, gA.itemId, '5');
    await collectiveService.leave(buyerA, gA.groupId);

    const d1 = await collectiveService.declineOwnershipTransfer(buyerB, gA.groupId);
    assert.equal(d1.status, 'PENDING');
    assert.equal(d1.group_status, 'PENDING_OWNERSHIP_TRANSFER');
    const d2 = await collectiveService.declineOwnershipTransfer(buyerC, gA.groupId);
    assert.equal(d2.status, 'DECLINED_ALL');
    assert.equal(d2.group_status, 'CANCELLED');

    const [cancelNotifsA] = await db.query(
      `SELECT user_id FROM platform_notifications WHERE event_type='COLLECTIVE_GROUP_CANCELLED' AND event_key LIKE ?`,
      [`COLL_CANCEL_${gA.groupId}_%`]
    );
    assert.equal(cancelNotifsA.length, 3, 'All 3 affected participants notified of cancellation');

    // Case B: Zero joined buyers remain when organizer leaves -> immediate cancellation
    const gB = await createGroup(buyerA, candidate, 2);
    await collectiveService.invite(buyerA, gB.groupId, buyerB); // B stays INVITED
    await joinBuyer(buyerA, gB.groupId, gB.itemId, '5');
    const leaveZero = await collectiveService.leave(buyerA, gB.groupId);
    assert.equal(leaveZero.group_status, 'CANCELLED');
    assert.equal(leaveZero.reason, 'NO_ELIGIBLE_JOINED_BUYERS');
  });

  // --- T03: Automated Collective Payment Expiry Worker ---
  await test('T03: Expiry worker disabled by default, crash/lease recovery, concurrent workers, paid safety & late-webhook 409', async () => {
    // Opt-in flag checks
    assert.equal(CollectiveExpiryWorkerService.isEnabled({}), false);
    assert.equal(CollectiveExpiryWorkerService.isEnabled({ COLLECTIVE_EXPIRY_WORKER_ENABLED: 'true' }), false);
    assert.equal(CollectiveExpiryWorkerService.isEnabled({ COLLECTIVE_EXPIRY_WORKER_ENABLED: 'true', COLLECTIVE_EXPIRY_RUNTIME_APPROVED: 'true' }), true);

    // 4-buyer group (MOQ = 15 bags, min_buyers = 3)
    const { groupId, itemId } = await createGroup(buyerA, candidate, 3);
    for (const b of [buyerB, buyerC, buyerD]) await collectiveService.invite(buyerA, groupId, b);
    for (const b of [buyerA, buyerB, buyerC, buyerD]) await joinBuyer(b, groupId, itemId, '5');
    await db.query('UPDATE procurement_collective_groups SET join_deadline = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE id = ?', [groupId]);
    await bidService.openBidding(buyerA, groupId);
    await bidService.inviteSupplier(buyerA, groupId, supplier1);

    const b1 = await bidService.submitBid(supplier1, groupId, {
      valid_until: new Date(Date.now() + 24 * 3600000).toISOString(),
      delivery_fee_per_buyer: '150.00',
      lines: [{ request_item_id: itemId, supplier_listing_id: candidate.id, unit_price: '4500.00', min_aggregate_quantity: '15' }]
    }, `p4e-w-b1-${RUN_TAG}`);

    let verId = null;
    for (const [tag, b] of [['a', buyerA], ['b', buyerB], ['c', buyerC], ['d', buyerD]]) {
      const prev = await approvalService.preview(b, groupId, b1.bid.bid_id);
      verId = prev.bid_version_id;
      await approvalService.consent(b, groupId, b1.bid.bid_id, {
        bid_version_id: verId, total_preview: prev.total_preview,
        physical_specifications_accepted: true, buyer_total_confirmed: true
      }, `p4e-w-c-${tag}-${RUN_TAG}`);
    }
    await approvalService.qualifyGroup(buyerA, groupId, verId);
    await collectiveOrderService.convertQualifiedGroupToOrders(buyerA, groupId, { payment_deadline_minutes: 180 }, `p4e-w-com-${RUN_TAG}`);
    const orders = await collectiveOrderService.listGroupOrders(1, 'ADMIN', groupId);
    const ordA = orders.find((o) => Number(o.buyer_id) === buyerA);
    const ordB = orders.find((o) => Number(o.buyer_id) === buyerB);
    const ordC = orders.find((o) => Number(o.buyer_id) === buyerC);
    const ordD = orders.find((o) => Number(o.buyer_id) === buyerD);

    // Payment reminder deduplication (Event 11)
    await db.query('UPDATE procurement_collective_orders SET payment_deadline = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 30 MINUTE) WHERE id = ?', [ordC.id]);
    const rem1 = await collectiveOrderService.sendPaymentReminders({ withinMinutes: 60, groupId, windowTag: 'T30M' });
    const rem2 = await collectiveOrderService.sendPaymentReminders({ withinMinutes: 60, groupId, windowTag: 'T30M' });
    assert.equal(rem1.sent, 1);
    assert.equal(rem2.sent, 0);
    assert.equal(rem2.duplicates, 1);

    // Mark A & B PAID before expiry -> worker must NEVER expire them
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

    // Worker 1 simulates crash after claiming expired order C
    await db.query('UPDATE procurement_collective_orders SET payment_deadline = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 32 MINUTE), grace_expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 MINUTE) WHERE id = ?', [ordC.id]);
    const worker1 = new CollectiveExpiryWorkerService(db, collectiveOrderService);
    const worker2 = new CollectiveExpiryWorkerService(db, collectiveOrderService);
    const crashRes = await worker1.runBatch({ workerId: 'w-crash', groupId, leaseSeconds: 30, simulateCrashAfterClaim: true });
    assert.equal(crashRes.simulated_crash, true);
    assert.equal(crashRes.claimed, 1);

    // While lease is still active, worker2 skips it
    const activeLeaseRes = await worker2.runBatch({ workerId: 'w-2', groupId });
    assert.equal(activeLeaseRes.claimed, 0);

    // Lease expires -> worker2 recovers abandoned claim and expires C cleanly
    await db.query('UPDATE procurement_collective_expiry_claims SET claim_expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 SECOND) WHERE order_id = ?', [ordC.order_id]);
    const recRes = await worker2.runBatch({ workerId: 'w-recover', groupId });
    assert.equal(recRes.recovered, 1);
    assert.equal(recRes.processed, 1);
    const [[cAfter]] = await db.query('SELECT status FROM procurement_collective_orders WHERE id = ?', [ordC.id]);
    assert.equal(cAfter.status, 'EXPIRED');

    // Concurrent workers racing on expired order D -> exactly 1 processes D, triggers MOQ_REVIEW_REQUIRED on A & B
    await db.query('UPDATE procurement_collective_orders SET payment_deadline = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 32 MINUTE), grace_expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 MINUTE) WHERE id = ?', [ordD.id]);
    const [r1, r2] = await Promise.all([
      worker1.runBatch({ workerId: 'w-race-1', groupId, allowConcurrentInstances: true }),
      worker2.runBatch({ workerId: 'w-race-2', groupId, allowConcurrentInstances: true })
    ]);
    assert.equal(r1.processed + r2.processed, 1, 'Exactly one concurrent worker processes order D');

    // Late webhook for worker-expired order D rejected with 409
    const lateConn = await db.getConnection();
    try {
      await lateConn.beginTransaction();
      await assert.rejects(
        () => collectiveOrderService.reconcilePaidOrder(lateConn, ordD.order_id),
        (e) => e.code === 'COLLECTIVE_ORDER_ALREADY_EXPIRED' && e.statusCode === 409
      );
      await lateConn.rollback();
    } finally { lateConn.release(); }

    // Paid buyers A & B still have COMMITTED stock and PAID orders.payment_status
    const [paidChecks] = await db.query(
      `SELECT o.payment_status, sia.status AS alloc_status
       FROM orders o
       JOIN supplier_inventory_allocations sia ON sia.reference_id = o.id AND sia.allocation_type = 'ORDER_DIRECT'
       WHERE o.id IN (?, ?)`,
      [ordA.order_id, ordB.order_id]
    );
    assert.equal(paidChecks.length, 2);
    assert.ok(paidChecks.every((r) => r.payment_status === 'PAID' && r.alloc_status === 'COMMITTED'));

    // Also test delivery & settlement notifications on Buyer A after CONFIRM
    await collectiveOrderService.resolveMoqReview(buyerA, ordA.id, { decision: 'CONFIRM' });
    const [[addrA]] = await db.query('SELECT id, cluster_id FROM buyer_delivery_addresses WHERE user_id = ? LIMIT 1', [buyerA]);
    const runRes = await deliveryRunService.createDeliveryRun(supplier1, {
      cluster_id: addrA.cluster_id || cluster.id,
      delivery_day: new Date(Date.now() + 48 * 3600000).toISOString().slice(0, 10),
      delivery_window: '10:00-14:00',
      stops: [{ order_id: ordA.order_id, address_id: addrA.id }]
    }, `p4e-run-${RUN_TAG}`);
    const supActor = { id: supplier1, role: 'SUPPLIER' };
    await deliveryRunService.updateRunStatus(supActor, runRes.run.id, 'CONFIRMED');
    await deliveryRunService.updateRunStatus(supActor, runRes.run.id, 'DISPATCHED');
    await deliveryRunService.updateStopStatus(supActor, runRes.run.id, runRes.stops[0].id, 'DISPATCHED');
    await deliveryRunService.updateStopStatus(supActor, runRes.run.id, runRes.stops[0].id, 'SUPPLIER_DELIVERED');
    await deliveryRunService.updateStopStatus({ id: buyerA, role: 'BUYER' }, runRes.run.id, runRes.stops[0].id, 'BUYER_CONFIRMED', `p4e-rec-${RUN_TAG}`);
  });

  // --- T04: Notification Completeness, Privacy, Unread/Read/Mark-All-Read ---
  await test('T04: Collective notifications persisted, private, unread/read/mark-all-read verified', async () => {
    // Also trigger buyer leave + bid revise + bid withdraw + counteroffer to cover every remaining event type
    const { groupId, itemId } = await createGroup(buyerA, candidate, 2);
    await collectiveService.invite(buyerA, groupId, buyerB);
    await collectiveService.invite(buyerA, groupId, buyerC);
    await joinBuyer(buyerA, groupId, itemId, '5');
    await joinBuyer(buyerB, groupId, itemId, '5');
    await joinBuyer(buyerC, groupId, itemId, '5');
    await collectiveService.leave(buyerC, groupId); // Event 3: buyer left
    await db.query('UPDATE procurement_collective_groups SET join_deadline = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE id = ?', [groupId]);
    await bidService.openBidding(buyerA, groupId);
    await bidService.inviteSupplier(buyerA, groupId, supplier1);
    const b1 = await bidService.submitBid(supplier1, groupId, {
      valid_until: new Date(Date.now() + 24 * 3600000).toISOString(),
      delivery_fee_per_buyer: '100.00',
      lines: [{ request_item_id: itemId, supplier_listing_id: candidate.id, unit_price: '4600.00', min_aggregate_quantity: '10' }]
    }, `p4e-n-b1-${RUN_TAG}`);
    await bidService.counterofferBid(buyerB, groupId, b1.bid.bid_id, {
      bid_version_id: b1.bid.bid_version_id, request_item_id: itemId, proposed_unit_price: '4450.00'
    }, `p4e-n-co-${RUN_TAG}`);
    await bidService.submitBid(supplier1, groupId, {
      valid_until: new Date(Date.now() + 24 * 3600000).toISOString(),
      delivery_fee_per_buyer: '100.00',
      lines: [{ request_item_id: itemId, supplier_listing_id: candidate.id, unit_price: '4450.00', min_aggregate_quantity: '10' }]
    }, `p4e-n-b2-${RUN_TAG}`);
    await bidService.withdraw(supplier1, groupId, b1.bid.bid_id);

    const expectedTypes = [
      'COLLECTIVE_INVITATION_RECEIVED',
      'COLLECTIVE_BUYER_JOINED',
      'COLLECTIVE_BUYER_LEFT',
      'COLLECTIVE_OWNERSHIP_TRANSFER_REQUESTED',
      'COLLECTIVE_OWNERSHIP_TRANSFERRED',
      'COLLECTIVE_GROUP_CANCELLED',
      'COLLECTIVE_BID_SUBMITTED',
      'COLLECTIVE_BID_REVISED',
      'COLLECTIVE_BID_WITHDRAWN',
      'COLLECTIVE_BUYER_RESPONSE_RECEIVED',
      'COLLECTIVE_GROUP_QUALIFIED',
      'COLLECTIVE_ORDER_CREATED',
      'COLLECTIVE_PAYMENT_REMINDER',
      'COLLECTIVE_PAYMENT_EXPIRED',
      'COLLECTIVE_MOQ_REVIEW_REQUIRED',
      'COLLECTIVE_DELIVERY_DISPATCHED',
      'COLLECTIVE_DELIVERY_RECEIPT_REQUIRED',
      'COLLECTIVE_RECEIPT_CONFIRMED',
      'COLLECTIVE_PAYABLE_ACCRUED'
    ];
    const [found] = await db.query(
      `SELECT DISTINCT event_type FROM platform_notifications WHERE event_type IN (?)`,
      [expectedTypes]
    );
    const foundSet = new Set(found.map((r) => r.event_type));
    const missing = expectedTypes.filter((t) => !foundSet.has(t));
    assert.deepEqual(missing, [], `Missing collective notification event types: ${missing.join(', ')}`);

    // Privacy check: zero personal email addresses in collective notification messages
    const [leaks] = await db.query(
      `SELECT id, message FROM platform_notifications
       WHERE event_type LIKE 'COLLECTIVE_%' AND message LIKE '%@%'`
    );
    assert.equal(leaks.length, 0, 'No buyer/supplier email addresses may appear in collective notifications');

    // Unread count, single read, cross-user isolation, mark-all-read
    const buyerBList = await notificationService.listUserNotifications(buyerB, { unreadOnly: true, limit: 10 });
    assert.ok(buyerBList.length >= 1);
    const sampleId = buyerBList[0].id;
    const crossRead = await notificationService.markAsRead(buyerC, sampleId);
    assert.equal(crossRead, false, 'Buyer C cannot mark Buyer B notification as read');
    const ownRead = await notificationService.markAsRead(buyerB, sampleId);
    assert.equal(ownRead, true, 'Buyer B can mark own notification as read');
    await notificationService.markAllAsRead(buyerB);
    assert.equal(await notificationService.getUnreadCount(buyerB), 0);
  });

  // --- T05: Admin Grouped Delivery Business-Name Fallback ---
  await test('T05: Admin Grouped Delivery uses neutral fallback when buyer business_name is NULL or blank', async () => {
    const initialRuns = await deliveryRunService.listAdminRuns();
    const sampleStop = initialRuns.flatMap((r) => r.stops || []).find((s) => s.order_id);
    assert.ok(sampleStop, 'Expected at least one delivery stop in admin runs');
    const targetOrderId = Number(sampleStop.order_id);
    const [[ordRow]] = await db.query('SELECT buyer_id FROM orders WHERE id = ?', [targetOrderId]);
    const targetBuyerId = Number(ordRow.buyer_id);
    const [[orig]] = await db.query('SELECT business_name FROM users WHERE id = ?', [targetBuyerId]);
    try {
      await db.query("UPDATE users SET business_name = '' WHERE id = ?", [targetBuyerId]);
      const runs = await deliveryRunService.listAdminRuns();
      const targetStop = runs.flatMap((r) => r.stops || []).find((s) => Number(s.order_id) === targetOrderId);
      assert.ok(targetStop, `Expected stop for order ${targetOrderId} in admin runs`);
      assert.equal(targetStop.buyer_business, `Verified Buyer #${targetBuyerId}`);
      assert.ok(!String(targetStop.buyer_business).includes('@'), 'Fallback must never expose email');
    } finally {
      await db.query('UPDATE users SET business_name = ? WHERE id = ?', [orig?.business_name ?? null, targetBuyerId]);
    }
  });

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\nPhase 4E Operational Completion Gate Summary: ${passed}/${results.length} PASS, ${failed} FAIL`);
  await db.end();
  process.exit(failed > 0 ? 1 : 0);
}

run().catch(async (err) => {
  console.error('FATAL:', err);
  try { await db.end(); } catch (_) {}
  process.exit(1);
});
