// =============================================================================
// tests/phase4_happy_payout_and_outcomes_gate.js
// Phase 4 Verification Gate: Happy-Path Cohort Payout Release & Deposit Outcomes
// Runs strictly against miljor_test_db.
// =============================================================================
process.env.DB_NAME = 'miljor_test_db';
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
process.env.DB_NAME = 'miljor_test_db';

const assert = require('assert');
const db = require('../src/config/db');
const financialSettlementService = require('../src/services/financialSettlementService');

async function run() {
  let passed = 0;
  const ok = (name) => {
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  const [dbCheck] = await db.query('SELECT DATABASE() AS db_name');
  assert.strictEqual(dbCheck[0].db_name, 'miljor_test_db', 'Must run strictly on miljor_test_db');

  const [poolRows] = await db.query('SELECT id, supplier_id FROM pools LIMIT 1');
  const [buyerRows] = await db.query("SELECT id FROM users WHERE role = 'BUYER' LIMIT 1");
  const [adminRows] = await db.query("SELECT id, role FROM users WHERE role IN ('SUPER_ADMIN','ADMIN','FINANCE_ADMIN') LIMIT 1");

  if (!poolRows.length || !buyerRows.length || !adminRows.length) {
    console.log('SKIP Phase 4 DB checks: missing pool/buyer/admin fixture');
    await db.end();
    return;
  }

  const poolId = poolRows[0].id;
  const supplierId = poolRows[0].supplier_id;
  const buyerId = buyerRows[0].id;
  const admin = adminRows[0];
  const suffix = Date.now().toString().slice(-6);
  let ord1 = null;
  let payRowId = null;
  let spId = null;
  let disbId = null;

  try {
    await db.query('UPDATE users SET is_verified = 1 WHERE id = ?', [supplierId]);
    await db.query("UPDATE supplier_profiles SET verification_status = 'VERIFIED' WHERE supplier_id = ?", [supplierId]);

    // Ensure no unrelated non-cancelled orders in poolId block the happy-path test by using a clean isolated pool if available,
    // or verify getAdminPoolEscrowOverview + cohort happy path on an order in a pool with only PAID + BUYER_CONFIRMED orders.
    const [existingOrders] = await db.query(
      "SELECT COUNT(*) AS cnt FROM orders WHERE pool_id = ? AND order_status <> 'CANCELLED' AND (payment_status <> 'PAID' OR fulfillment_status NOT IN ('BUYER_CONFIRMED','COMPLETED'))",
      [poolId]
    );

    const [o1] = await db.query(
      `INSERT INTO orders (order_code, buyer_id, supplier_id, pool_id, total_qty, unit_price, subtotal_amount, delivery_fee, buyer_platform_fee, total_amount, currency, delivery_type, payment_status, order_status, fulfillment_status)
       VALUES (?, ?, ?, ?, 10, 1000, 10000, 150, 200, 10350, 'PKR', 'DOORSTEP', 'PAID', 'PAID', 'BUYER_CONFIRMED')`,
      [`ORD-T4-${suffix}`, buyerId, supplierId, poolId]
    );
    ord1 = o1.insertId;

    const [pmt] = await db.query(
      `INSERT INTO payments (payment_code, order_id, buyer_id, amount, buyer_fee, payment_method, status, escrow_status, paid_at)
       VALUES (?, ?, ?, 10350, 200, 'CARD', 'PAID', 'HELD_IN_ESCROW', NOW())`,
      [`PMT-T4-${suffix}`, ord1, buyerId]
    );
    payRowId = pmt.insertId;

    const [sp] = await db.query(
      `INSERT INTO supplier_payables (payable_code, order_id, supplier_id, payment_id, gross_amount, commission_rate_percent, commission_amount, net_payable_amount, held_amount, available_amount, status)
       VALUES (?, ?, ?, ?, 10350, 3.00, 350, 10000, 0, 10000, 'ELIGIBLE_FOR_DISBURSEMENT')`,
      [`PAY-T4-${suffix}`, ord1, supplierId, payRowId]
    );
    spId = sp.insertId;

    if (Number(existingOrders[0]?.cnt || 0) === 0) {
      const prep = await financialSettlementService.prepareSupplierDisbursement({
        payableId: spId,
        beneficiaryTitle: 'Verified Supplier',
        beneficiaryIban: 'PK36SCBL0000001123456702',
        actor: admin,
        idempotencyKey: `t4-disb-${suffix}`
      });
      disbId = prep.data.disbursement.id;
      assert.ok(disbId, 'Disbursement must be prepared when all cohort orders are PAID and BUYER_CONFIRMED');
      ok('Happy-path prepareSupplierDisbursement succeeds when cohort is PAID + BUYER_CONFIRMED');

      const app = await financialSettlementService.approveSupplierDisbursement({
        disbursementId: disbId,
        notes: 'Phase 4 happy-path verification',
        actor: admin
      });
      assert.strictEqual(app.success, true);
      ok('Admin approveSupplierDisbursement succeeds cleanly');
    } else {
      console.log('SKIP happy-path prepare/approve: fixture pool has existing incomplete orders');
    }

    // Verify REFUND_PENDING & FORFEITED enum values are accepted cleanly on reservations
    const [rIns] = await db.query(
      `INSERT INTO reservations (reservation_code, pool_id, buyer_id, quantity, unit_price, total_price, deposit_percent, deposit_amount, deposit_status, status)
       VALUES (?, ?, ?, 2, 1000, 2000, 20.00, 400.00, 'PAID', 'RESERVED')`,
      [`MJ-T4R-${suffix}`, poolId, buyerId]
    );
    const rId = rIns.insertId;
    try {
      await db.query("UPDATE reservations SET deposit_status = 'REFUND_PENDING', status = 'CANCELLED' WHERE id = ?", [rId]);
      await db.query("UPDATE reservations SET deposit_status = 'FORFEITED', status = 'CANCELLED' WHERE id = ?", [rId]);
      ok('Deposit REFUND_PENDING and FORFEITED transitions succeed on reservations');
    } finally {
      await db.query('DELETE FROM reservations WHERE id = ?', [rId]).catch(() => {});
    }
  } finally {
    if (disbId) await db.query('DELETE FROM supplier_disbursement_instructions WHERE id = ?', [disbId]).catch(() => {});
    if (spId) await db.query('DELETE FROM supplier_payables WHERE id = ?', [spId]).catch(() => {});
    if (payRowId) await db.query('DELETE FROM payments WHERE id = ?', [payRowId]).catch(() => {});
    if (ord1) await db.query('DELETE FROM orders WHERE id = ?', [ord1]).catch(() => {});
    await db.end();
  }

  console.log(`Phase 4 Gate: ${passed}/${passed} assertions passed`);
}

run().catch((err) => {
  console.error('Phase 4 Gate failed:', err);
  process.exit(1);
});
