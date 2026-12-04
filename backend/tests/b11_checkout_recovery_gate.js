'use strict';
// =============================================================================
// Phase B11 Gate: Cancelled & Expired Safepay Checkout Session Recovery
// Strictly scoped to miljor_test_db with disposable fixture cleanup.
// =============================================================================
process.env.NODE_ENV = 'test';
process.env.TEST_DB_NAME = 'miljor_test_db';
process.env.SAFEPAY_ENV = 'sandbox';
process.env.SAFEPAY_PUBLIC_KEY = process.env.SAFEPAY_PUBLIC_KEY || 'sec_test_pub_key_b11';
process.env.SAFEPAY_SECRET_KEY = process.env.SAFEPAY_SECRET_KEY || 'sec_test_secret_key_b11';
process.env.SAFEPAY_WEBHOOK_SECRET = process.env.SAFEPAY_WEBHOOK_SECRET || 'sec_test_webhook_secret_b11';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const db = require('../src/config/db');
const subscriptionBillingService = require('../src/services/subscriptionBillingService');

let passed = 0;
function pass(label) {
  passed += 1;
  console.log(`PASS ${passed}: ${label}`);
}

async function run() {
  const [dbCheck] = await db.query('SELECT DATABASE() AS db_name');
  assert.equal(dbCheck[0].db_name, 'miljor_test_db', 'Must run exclusively on miljor_test_db');
  pass('Database isolation verified: miljor_test_db');

  const tag = `${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
  let supplierId = null;
  const createdPayIds = [];
  const createdSubIds = [];

  try {
    const [supIns] = await db.query(
      `INSERT INTO users (full_name, business_name, email, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, ?, 'hash_test', 'SUPPLIER', 1, 'VERIFIED')`,
      [`Recovery Supplier ${tag}`, `Lahore Grains ${tag}`, `rec_sup_${tag}@miljor.test`]
    );
    supplierId = supIns.insertId;

    await db.query(
      `INSERT INTO supplier_profiles
       (supplier_id, contact_person_name, contact_person_phone, verification_status, subscription_plan, subscription_status, max_active_listings, transaction_fee_percent)
       VALUES (?, ?, '+923001112233', 'VERIFIED', 'STARTER', 'STARTER_ACTIVE', 12, 3.00)`,
      [supplierId, `Recovery Supplier ${tag}`]
    );

    // 1. Cancelled tracker -> Verify Payment marks CANCELLED cleanly, resume creates fresh tracker
    const oldCancelledTracker = `track_old_cancel_${tag}`;
    const freshTracker1 = `track_fresh_1_${tag}`;
    const init1 = await subscriptionBillingService.initiateCheckout({
      supplierId,
      planCode: 'BUSINESS',
      idempotencyKey: `idem_rec_1_${tag}`,
      mockClient: {
        init: async () => ({ trackerToken: oldCancelledTracker, rawResponse: {} }),
        createPassportToken: async () => 'tbt_1'
      }
    });
    createdPayIds.push(init1.payment.id);

    const resumed1 = await subscriptionBillingService.resumeOrRecreateCheckout({
      supplierId,
      paymentId: init1.payment.id,
      mockClient: {
        fetchTracker: async (tok) => {
          assert.equal(tok, oldCancelledTracker);
          return { data: { token: tok, state: 'TRACKER_CANCELLED', amount: 5499, currency: 'PKR', transaction: null } };
        },
        init: async () => ({ trackerToken: freshTracker1, rawResponse: {} }),
        createPassportToken: async () => 'tbt_fresh_1'
      }
    });
    assert.equal(resumed1.action, 'CREATED_FRESH');
    assert.equal(resumed1.previous_status, 'CANCELLED');
    assert.equal(resumed1.replaced_payment_id, init1.payment.id);
    assert.notEqual(resumed1.payment.id, init1.payment.id);
    assert.equal(resumed1.payment.tracker_token, freshTracker1);
    assert.ok(resumed1.checkout_url.includes(freshTracker1));
    createdPayIds.push(resumed1.payment.id);

    const [oldRow1] = await db.query(`SELECT status, tracker_token FROM subscription_payments WHERE id = ?`, [init1.payment.id]);
    assert.equal(oldRow1[0].status, 'CANCELLED');
    assert.equal(oldRow1[0].tracker_token, oldCancelledTracker);
    pass('Cancelled tracker preserved as CANCELLED in history and fresh tracker created');

    // 2. Pending active tracker -> resume reuses active tracker, no duplicate attempt created
    const reused = await subscriptionBillingService.resumeOrRecreateCheckout({
      supplierId,
      paymentId: resumed1.payment.id,
      mockClient: {
        fetchTracker: async (tok) => ({
          data: { token: tok, state: 'TRACKER_STARTED', amount: 5499, currency: 'PKR' }
        }),
        init: async () => {
          throw new Error('Should NOT create a new tracker while old tracker is still active');
        }
      }
    });
    assert.equal(reused.action, 'REUSE_ACTIVE');
    assert.equal(reused.payment.id, resumed1.payment.id);
    assert.equal(reused.payment.tracker_token, freshTracker1);
    pass('Pending active tracker reused without creating duplicate checkout');

    // 3. Concurrent / repeated initiateCheckout clicks -> only one active PENDING attempt
    let initCalls = 0;
    const [clickA, clickB] = await Promise.all([
      subscriptionBillingService.initiateCheckout({
        supplierId,
        planCode: 'BUSINESS',
        idempotencyKey: `idem_click_a_${tag}`,
        mockClient: {
          fetchTracker: async (tok) => ({ data: { token: tok, state: 'TRACKER_STARTED', amount: 5499, currency: 'PKR' } }),
          init: async () => { initCalls += 1; return { trackerToken: `track_dup_${initCalls}`, rawResponse: {} }; }
        }
      }),
      subscriptionBillingService.initiateCheckout({
        supplierId,
        planCode: 'BUSINESS',
        idempotencyKey: `idem_click_b_${tag}`,
        mockClient: {
          fetchTracker: async (tok) => ({ data: { token: tok, state: 'TRACKER_STARTED', amount: 5499, currency: 'PKR' } }),
          init: async () => { initCalls += 1; return { trackerToken: `track_dup_${initCalls}`, rawResponse: {} }; }
        }
      })
    ]);
    assert.equal(initCalls, 0);
    assert.equal(clickA.payment.id, resumed1.payment.id);
    assert.equal(clickB.payment.id, resumed1.payment.id);
    pass('Repeated/concurrent checkout clicks produce only one active payment attempt');

    // 4. Expired tracker -> fresh tracker created, old preserved as EXPIRED
    const freshTracker2 = `track_fresh_2_${tag}`;
    const resumedExp = await subscriptionBillingService.resumeOrRecreateCheckout({
      supplierId,
      paymentId: resumed1.payment.id,
      mockClient: {
        fetchTracker: async (tok) => ({
          data: { token: tok, state: 'TRACKER_EXPIRED', amount: 5499, currency: 'PKR', transaction: null }
        }),
        init: async () => ({ trackerToken: freshTracker2, rawResponse: {} }),
        createPassportToken: async () => 'tbt_fresh_2'
      }
    });
    assert.equal(resumedExp.action, 'CREATED_FRESH');
    assert.equal(resumedExp.previous_status, 'EXPIRED');
    assert.equal(resumedExp.payment.tracker_token, freshTracker2);
    createdPayIds.push(resumedExp.payment.id);

    const [oldRow2] = await db.query(`SELECT status FROM subscription_payments WHERE id = ?`, [resumed1.payment.id]);
    assert.equal(oldRow2[0].status, 'EXPIRED');
    pass('Expired tracker preserved as EXPIRED and fresh tracker created');

    // 5. Successful old tracker -> verified as ALREADY_PAID, no new tracker created
    const paidVerifyResume = await subscriptionBillingService.resumeOrRecreateCheckout({
      supplierId,
      paymentId: resumedExp.payment.id,
      mockClient: {
        fetchTracker: async (tok) => ({
          data: {
            token: tok,
            state: 'TRACKER_ENDED',
            amount: 5499,
            currency: 'PKR',
            transaction: {
              token: `trans_paid_${tag}`,
              tracker: tok,
              amount: 5499,
              currency: 'PKR',
              reference: `REF_PAID_${tag}`
            }
          }
        }),
        init: async () => {
          throw new Error('Must NEVER create a new tracker when old tracker is already paid!');
        }
      }
    });
    assert.equal(paidVerifyResume.action, 'ALREADY_PAID');
    assert.equal(paidVerifyResume.already_paid, true);
    assert.equal(paidVerifyResume.payment.status, 'VERIFIED');
    if (paidVerifyResume.payment.subscription_id) {
      createdSubIds.push(paidVerifyResume.payment.subscription_id);
    }
    pass('Successful old tracker verified cleanly as ALREADY_PAID with zero new trackers created');

    console.log(`\nB11_CHECKOUT_RECOVERY_SUMMARY: ${passed} checks PASSED`);
  } finally {
    if (createdPayIds.length) {
      await db.query(`DELETE FROM subscription_payments WHERE id IN (?)`, [createdPayIds]);
    }
    if (createdSubIds.length) {
      await db.query(`DELETE FROM system_audit_logs WHERE entity_id IN (?) AND entity_name = 'supplier_subscriptions'`, [createdSubIds]);
      await db.query(`DELETE FROM supplier_subscriptions WHERE id IN (?)`, [createdSubIds]);
    }
    if (supplierId) {
      await db.query(`DELETE FROM platform_notifications WHERE user_id = ?`, [supplierId]);
      await db.query(`DELETE FROM supplier_profiles WHERE supplier_id = ?`, [supplierId]);
      await db.query(`DELETE FROM users WHERE id = ?`, [supplierId]);
    }
    await db.end();
  }
}

run().catch((err) => {
  console.error('B11_CHECKOUT_RECOVERY_GATE FAILED:', err);
  process.exit(1);
});
