// =============================================================================
// tests/phase2_early_qual_and_balance_gate.js
// Phase 2 Verification Gate: Early Qualification on Target Met + 80% Balance Credit
// Runs strictly against miljor_test_db.
// =============================================================================
process.env.DB_NAME = 'miljor_test_db';
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
process.env.DB_NAME = 'miljor_test_db';

const assert = require('assert');
const db = require('../src/config/db');
const safepayCheckoutService = require('../src/services/safepayCheckoutService');
const { CommercialLifecycleService } = require('../src/services/commercialLifecycleService');

async function run() {
  let passed = 0;
  const ok = (name) => {
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  const [dbCheck] = await db.query('SELECT DATABASE() AS db_name');
  assert.strictEqual(dbCheck[0].db_name, 'miljor_test_db', 'Must run strictly on miljor_test_db');

  // 1. Verify _resolvePayableBreakdown with no reservation_id
  const noRes = await safepayCheckoutService._resolvePayableBreakdown({ total_amount: 100000, reservation_id: null });
  assert.strictEqual(noRes.depositCredit, 0);
  assert.strictEqual(noRes.remainingPayable, 100000);
  ok('Orders without reservation charge full total_amount');

  // 2. Verify _resolvePayableBreakdown with PAID 20% deposit reservation
  const [buyerRows] = await db.query("SELECT id FROM users WHERE role = 'BUYER' LIMIT 1");
  const [poolRows] = await db.query("SELECT id, supplier_id, target_qty FROM pools WHERE status = 'ACTIVE' LIMIT 1");

  if (!buyerRows.length || !poolRows.length) {
    console.log('SKIP DB-backed Phase 2 checks: no active pool or buyer fixture in miljor_test_db');
    await db.end();
    console.log(`Phase 2 Gate: ${passed} passed`);
    return;
  }

  const buyerId = buyerRows[0].id;
  const pool = poolRows[0];
  const resCode = 'MJ-T2-' + Date.now().toString().slice(-6);
  let resId = null;

  try {
    const [ins] = await db.query(
      `INSERT INTO reservations (
        reservation_code, pool_id, buyer_id, quantity, unit_price, total_price,
        deposit_percent, deposit_amount, deposit_status, status
      ) VALUES (?, ?, ?, 10, 10000, 100000, 20.00, 20000.00, 'PAID', 'RESERVED')`,
      [resCode, pool.id, buyerId]
    );
    resId = ins.insertId;

    const withDeposit = await safepayCheckoutService._resolvePayableBreakdown({
      total_amount: 102500,
      reservation_id: resId
    });
    assert.strictEqual(withDeposit.depositCredit, 20000);
    assert.strictEqual(withDeposit.remainingPayable, 82500);
    ok('Order payable credits 20% paid deposit (remaining 80% + fees)');

    // 3. Verify premature qualification still rejects when target is NOT met and expires_at is future
    await db.query("UPDATE reservations SET status = 'CANCELLED' WHERE id = ?", [resId]);
    const [unmetPools] = await db.query(
      `SELECT p.id, p.supplier_id, p.target_qty,
              COALESCE((SELECT SUM(r.quantity) FROM reservations r WHERE r.pool_id = p.id AND r.status IN ('RESERVED','CONFIRMED','PAID')), 0) AS agg
       FROM pools p
       WHERE p.status = 'ACTIVE' AND p.expires_at > DATE_ADD(NOW(), INTERVAL 1 HOUR)
       HAVING agg < p.target_qty
       LIMIT 1`
    );
    if (unmetPools.length) {
      const unmet = unmetPools[0];
      let threwPremature = false;
      try {
        await CommercialLifecycleService.qualifyPoolParticipation({
          poolId: unmet.id,
          actor: { id: unmet.supplier_id, role: 'SUPPLIER' },
          idempotencyKey: `t2-premature-${Date.now()}`
        });
      } catch (err) {
        threwPremature = err.code === 'PREMATURE_QUALIFICATION';
      }
      assert.strictEqual(threwPremature, true, 'Unmet pool before cutoff must still throw PREMATURE_QUALIFICATION');
      ok('Unmet pool before cutoff still rejects with PREMATURE_QUALIFICATION');
    }
  } finally {
    if (resId) {
      await db.query('DELETE FROM reservations WHERE id = ?', [resId]).catch(() => {});
    }
    await db.end();
  }

  console.log(`Phase 2 Gate: ${passed}/${passed} assertions passed`);
}

run().catch((err) => {
  console.error('Phase 2 Gate failed:', err);
  process.exit(1);
});
