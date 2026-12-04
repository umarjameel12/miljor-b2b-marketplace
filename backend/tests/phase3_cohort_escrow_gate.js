// =============================================================================
// tests/phase3_cohort_escrow_gate.js
// Phase 3 Verification Gate: Cohort Escrow Hold & Delivery Confirmation Gate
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

  // 1. Admin pool escrow overview executes cleanly
  const overview = await financialSettlementService.getAdminPoolEscrowOverview();
  assert.ok(Array.isArray(overview.pools));
  ok('getAdminPoolEscrowOverview returns structured cohort list');

  // 2. Cohort payment & delivery hold checks on miljor_test_db
  const [poolRows] = await db.query("SELECT id, supplier_id FROM pools LIMIT 1");
  const [buyerRows] = await db.query("SELECT id FROM users WHERE role = 'BUYER' LIMIT 1");
  const [adminRows] = await db.query("SELECT id, role FROM users WHERE role IN ('SUPER_ADMIN','ADMIN','FINANCE_ADMIN') LIMIT 1");

  if (!poolRows.length || !buyerRows.length || !adminRows.length) {
    console.log('SKIP DB-backed disbursement cohort gate: missing pool/buyer/admin fixture');
    await db.end();
    console.log(`Phase 3 Gate: ${passed} passed`);
    return;
  }

  const poolId = poolRows[0].id;
  const supplierId = poolRows[0].supplier_id;
  const buyerId = buyerRows[0].id;
  const admin = adminRows[0];
  const suffix = Date.now().toString().slice(-6);
  let ord1 = null;
  let ord2 = null;
  let payRowId = null;
  let pay1 = null;

  try {
    await db.query('UPDATE users SET is_verified = 1 WHERE id = ?', [supplierId]);
    await db.query("UPDATE supplier_profiles SET verification_status = 'VERIFIED' WHERE supplier_id = ?", [supplierId]);

    const [o1] = await db.query(
      `INSERT INTO orders (order_code, buyer_id, supplier_id, pool_id, total_qty, unit_price, subtotal_amount, delivery_fee, buyer_platform_fee, total_amount, currency, delivery_type, payment_status, order_status, fulfillment_status)
       VALUES (?, ?, ?, ?, 10, 1000, 10000, 150, 200, 10350, 'PKR', 'DOORSTEP', 'PAID', 'PAID', 'BUYER_CONFIRMED')`,
      [`ORD-T3A-${suffix}`, buyerId, supplierId, poolId]
    );
    ord1 = o1.insertId;

    const [o2] = await db.query(
      `INSERT INTO orders (order_code, buyer_id, supplier_id, pool_id, total_qty, unit_price, subtotal_amount, delivery_fee, buyer_platform_fee, total_amount, currency, delivery_type, payment_status, order_status, fulfillment_status)
       VALUES (?, ?, ?, ?, 5, 1000, 5000, 150, 100, 5250, 'PKR', 'DOORSTEP', 'AWAITING_PAYMENT', 'AWAITING_PAYMENT', 'UNPAID')`,
      [`ORD-T3B-${suffix}`, buyerId, supplierId, poolId]
    );
    ord2 = o2.insertId;

    const [pmt] = await db.query(
      `INSERT INTO payments (payment_code, order_id, buyer_id, amount, buyer_fee, payment_method, status, escrow_status, paid_at)
       VALUES (?, ?, ?, 10350, 200, 'CARD', 'PAID', 'HELD_IN_ESCROW', NOW())`,
      [`PMT-T3-${suffix}`, ord1, buyerId]
    );
    payRowId = pmt.insertId;

    const [sp1] = await db.query(
      `INSERT INTO supplier_payables (payable_code, order_id, supplier_id, payment_id, gross_amount, commission_rate_percent, commission_amount, net_payable_amount, held_amount, available_amount, status)
       VALUES (?, ?, ?, ?, 10350, 3.00, 350, 10000, 0, 10000, 'ELIGIBLE_FOR_DISBURSEMENT')`,
      [`PAY-T3-${suffix}`, ord1, supplierId, payRowId]
    );
    pay1 = sp1.insertId;

    let blockedPayment = false;
    try {
      await financialSettlementService.prepareSupplierDisbursement({
        payableId: pay1,
        beneficiaryTitle: 'Verified Supplier',
        beneficiaryIban: 'PK36SCBL0000001123456702',
        actor: admin,
        idempotencyKey: `t3-pay-${suffix}`
      });
    } catch (err) {
      blockedPayment = err.code === 'COHORT_PAYMENTS_INCOMPLETE';
    }
    assert.strictEqual(blockedPayment, true, 'Must block payout when another cohort order is unpaid');
    ok('Cohort unpaid order blocks supplier payout (COHORT_PAYMENTS_INCOMPLETE)');

    await db.query("UPDATE orders SET payment_status = 'PAID', order_status = 'PAID', fulfillment_status = 'DISPATCHED' WHERE id = ?", [ord2]);
    let blockedDelivery = false;
    try {
      await financialSettlementService.prepareSupplierDisbursement({
        payableId: pay1,
        beneficiaryTitle: 'Verified Supplier',
        beneficiaryIban: 'PK36SCBL0000001123456702',
        actor: admin,
        idempotencyKey: `t3-del-${suffix}`
      });
    } catch (err) {
      blockedDelivery = err.code === 'COHORT_DELIVERIES_INCOMPLETE';
    }
    assert.strictEqual(blockedDelivery, true, 'Must block payout when another cohort delivery is unconfirmed');
    ok('Cohort unconfirmed delivery blocks supplier payout (COHORT_DELIVERIES_INCOMPLETE)');
  } finally {
    if (pay1) await db.query('DELETE FROM supplier_payables WHERE id = ?', [pay1]).catch(() => {});
    if (payRowId) await db.query('DELETE FROM payments WHERE id = ?', [payRowId]).catch(() => {});
    if (ord1) await db.query('DELETE FROM orders WHERE id = ?', [ord1]).catch(() => {});
    if (ord2) await db.query('DELETE FROM orders WHERE id = ?', [ord2]).catch(() => {});
    await db.end();
  }

  console.log(`Phase 3 Gate: ${passed}/${passed} assertions passed`);
}

run().catch((err) => {
  console.error('Phase 3 Gate failed:', err);
  process.exit(1);
});
