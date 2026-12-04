// =============================================================================
// tests/phase1_regular_deposit_gate.js
// Phase 1 Verification Gate: 20% Regular Pool Commitment Deposit & Freeze Window
// Runs strictly against miljor_test_db with mock Safepay V3 client (zero live money).
// =============================================================================
process.env.DB_NAME = 'miljor_test_db';
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
process.env.DB_NAME = 'miljor_test_db';

const assert = require('assert');
const db = require('../src/config/db');
const {
  ReservationDepositService,
  computeDepositSummary,
  isInsideCancellationFreezeWindow
} = require('../src/services/reservationDepositService');
const {
  isValidStatus,
  isDemandEligible,
  isTerminal
} = require('../src/services/reservationDemandPolicy');

async function run() {
  let passed = 0;
  const ok = (name) => {
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  // 1. Policy & math checks
  assert.strictEqual(isValidStatus('PENDING_DEPOSIT'), true, 'PENDING_DEPOSIT must be a valid status');
  assert.strictEqual(isDemandEligible('PENDING_DEPOSIT'), false, 'PENDING_DEPOSIT must NOT count as eligible demand');
  assert.strictEqual(isTerminal('PENDING_DEPOSIT'), false, 'PENDING_DEPOSIT must NOT be terminal');
  ok('Reservation demand policy excludes unpaid PENDING_DEPOSIT');

  const futureExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const summary = computeDepositSummary(150000, futureExpiry);
  assert.strictEqual(summary.depositPercent, 20);
  assert.strictEqual(summary.depositAmount, 30000);
  assert.strictEqual(
    Math.round((futureExpiry.getTime() - summary.freezeAt.getTime()) / (60 * 60 * 1000)),
    2
  );
  ok('20% deposit math and 2-hour freeze window calculation');

  assert.strictEqual(isInsideCancellationFreezeWindow({ freeze_at: new Date(Date.now() + 60000) }), false);
  assert.strictEqual(isInsideCancellationFreezeWindow({ freeze_at: new Date(Date.now() - 1000) }), true);
  ok('Cancellation freeze window boundary check');

  // 2. DB-backed Safepay 20% deposit checkout + reconciliation on miljor_test_db
  const [dbCheck] = await db.query('SELECT DATABASE() AS db_name');
  assert.strictEqual(dbCheck[0].db_name, 'miljor_test_db', 'Must run strictly on miljor_test_db');

  const [buyerRows] = await db.query("SELECT id FROM users WHERE role = 'BUYER' LIMIT 1");
  const [poolRows] = await db.query("SELECT id, expires_at, current_qty FROM pools WHERE status = 'ACTIVE' LIMIT 1");
  if (!buyerRows.length || !poolRows.length) {
    console.log('SKIP DB-backed checkout/reconcile: no active pool or buyer fixture in miljor_test_db');
    await db.end();
    console.log(`Phase 1 Gate: ${passed} passed`);
    return;
  }

  const buyerId = buyerRows[0].id;
  const poolId = poolRows[0].id;
  const initialPoolQty = Number(poolRows[0].current_qty || 0);
  const resCode = 'MJ-T1-' + Date.now().toString().slice(-6);
  let createdResId = null;
  let createdPaymentId = null;

  try {
    const [ins] = await db.query(
      `INSERT INTO reservations (
        reservation_code, pool_id, buyer_id, quantity, unit_price, total_price,
        deposit_percent, deposit_amount, deposit_status, freeze_at, status
      ) VALUES (?, ?, ?, 5, 2000, 10000, 20.00, 2000.00, 'PENDING', DATE_ADD(NOW(), INTERVAL 4 HOUR), 'PENDING_DEPOSIT')`,
      [resCode, poolId, buyerId]
    );
    createdResId = ins.insertId;

    const mockClient = {
      createV3Session: async () => ({
        trackerToken: `track_test_${resCode}`,
        rawResponse: { state: 'TRACKER_STARTED' }
      }),
      createPassportToken: async () => 'tbt_test_token',
      fetchTracker: async (token) => ({
        data: {
          token,
          state: mockPaid ? 'PAID' : 'TRACKER_STARTED',
          amount: 2000,
          transaction: mockPaid ? { amount: 2000, currency: 'PKR', tracker: token } : null
        }
      })
    };

    let mockPaid = false;
    const checkout = await ReservationDepositService.initiateDepositCheckout({
      reservationId: createdResId,
      actor: { id: buyerId, role: 'BUYER' },
      idempotencyKey: `idem-${resCode}`,
      mockClient
    });
    assert.strictEqual(checkout.deposit_amount, 2000);
    assert.strictEqual(checkout.deposit_percent, 20);
    assert.ok(checkout.checkout_url.includes(`track_test_${resCode}`));
    ok('20% Safepay deposit checkout session created');

    const unpaidCheck = await ReservationDepositService.reconcileDepositPayment({
      reservationId: createdResId,
      actor: { id: buyerId, role: 'BUYER' },
      mockClient
    });
    assert.strictEqual(unpaidCheck.verified, false);
    ok('Unpaid Safepay tracker keeps reservation in PENDING_DEPOSIT');

    mockPaid = true;
    const paidCheck = await ReservationDepositService.reconcileDepositPayment({
      reservationId: createdResId,
      actor: { id: buyerId, role: 'BUYER' },
      mockClient
    });
    assert.strictEqual(paidCheck.verified, true);
    assert.strictEqual(paidCheck.status, 'RESERVED');
    assert.strictEqual(paidCheck.deposit_status, 'PAID');
    createdPaymentId = paidCheck.payment_id;
    ok('Paid Safepay 20% deposit activates reservation to RESERVED & holds escrow');

    const [pRows] = await db.query('SELECT escrow_status, status, amount FROM payments WHERE id = ?', [createdPaymentId]);
    assert.strictEqual(pRows[0].escrow_status, 'HELD_IN_ESCROW');
    assert.strictEqual(pRows[0].status, 'PAID');
    assert.strictEqual(Number(pRows[0].amount), 2000);
    ok('Payment row recorded with HELD_IN_ESCROW');
  } finally {
    if (createdResId) {
      await db.query('DELETE FROM reservation_business_events WHERE reservation_id = ?', [createdResId]).catch(() => {});
      await db.query('DELETE FROM reservations WHERE id = ?', [createdResId]).catch(() => {});
    }
    if (createdPaymentId) {
      await db.query('DELETE FROM payments WHERE id = ?', [createdPaymentId]).catch(() => {});
    }
    await db.query('UPDATE pools SET current_qty = ? WHERE id = ?', [initialPoolQty, poolId]).catch(() => {});
    await db.end();
  }

  console.log(`Phase 1 Gate: ${passed}/${passed} assertions passed`);
}

run().catch((err) => {
  console.error('Phase 1 Gate failed:', err);
  process.exit(1);
});
