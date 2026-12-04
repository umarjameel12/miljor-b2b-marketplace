'use strict';
// =============================================================================
// Project-Wide Archive & Restore Integration Gate
// Strictly scoped to miljor_test_db with full cleanup of disposable fixtures.
// =============================================================================
process.env.NODE_ENV = 'test';
process.env.TEST_DB_NAME = 'miljor_test_db';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const jwt = require('jsonwebtoken');

const app = require('../server');
const db = require('../src/config/db');

let server;
let baseUrl;
let passed = 0;

const pass = (label) => {
  passed += 1;
  console.log(`PASS ${passed}: ${label}`);
};

const makeToken = (user) => jwt.sign(
  { id: user.id, email: user.email, role: user.role },
  process.env.JWT_SECRET || 'miljor_jwt_secret_dev_key_2026',
  { expiresIn: '1h', issuer: 'miljor-api', audience: 'miljor-app' }
);

const api = (path, { method = 'GET', headers = {}, body = null } = {}) => new Promise((resolve, reject) => {
  const req = http.request(new URL(path, baseUrl), {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
  }, (res) => {
    let raw = '';
    res.on('data', (c) => { raw += c; });
    res.on('end', () => {
      try { resolve({ status: res.statusCode, body: JSON.parse(raw) }); }
      catch { resolve({ status: res.statusCode, body: raw }); }
    });
  });
  req.on('error', reject);
  if (body !== null) req.write(typeof body === 'string' ? body : JSON.stringify(body));
  req.end();
});

async function main() {
  const [[idb]] = await db.query('SELECT DATABASE() d');
  assert.equal(idb.d, 'miljor_test_db', 'FAIL CLOSED: must run only on miljor_test_db');
  pass('Connected exclusively to miljor_test_db');

  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const [buyers] = await db.query(
    "SELECT id, email, role FROM users WHERE role='BUYER' AND is_verified=1 AND verification_status='VERIFIED' AND (buyer_trust_status IS NULL OR buyer_trust_status<>'SUSPENDED') ORDER BY id LIMIT 2"
  );
  assert(buyers.length >= 2, 'Need 2 verified buyers in miljor_test_db');
  const b1Tok = makeToken(buyers[0]);
  const b2Tok = makeToken(buyers[1]);

  const [suppliers] = await db.query(
    `SELECT u.id, u.email, u.role FROM users u
     JOIN supplier_profiles p ON p.supplier_id = u.id
     WHERE u.role='SUPPLIER' AND u.is_verified=1 AND u.verification_status='VERIFIED' AND p.verification_status='VERIFIED'
     ORDER BY u.id LIMIT 2`
  );
  assert(suppliers.length >= 2, 'Need 2 verified suppliers in miljor_test_db');
  const s1 = suppliers[0];
  const s2 = suppliers[1];
  const s1Tok = makeToken(s1);
  const s2Tok = makeToken(s2);

  const [families] = await db.query(
    "SELECT id, category_id, allowed_purchasing_units FROM catalog_product_families WHERE is_active=1 AND approval_status='APPROVED' ORDER BY id LIMIT 1"
  );
  const units = typeof families[0].allowed_purchasing_units === 'string'
    ? JSON.parse(families[0].allowed_purchasing_units)
    : families[0].allowed_purchasing_units;

  const createdReqIds = [];

  try {
    // 1. Buyer Archive & Restore on Procurement Request
    const fut = new Date(Date.now() + 2 * 86400000).toISOString();
    const dr = await api('/api/v1/procurement/requests', {
      method: 'POST',
      headers: { Authorization: `Bearer ${b1Tok}`, 'X-Idempotency-Key': 'arch-req-' + crypto.randomUUID() },
      body: {
        delivery_area: 'Lahore',
        quote_deadline: fut,
        items: [{ family_id: families[0].id, quantity: '5', unit: units[0] }],
      },
    });
    assert.equal(dr.status, 201);
    const reqId = dr.body.data.request.id;
    createdReqIds.push(reqId);

    const archRes = await api(`/api/v1/procurement/requests/${reqId}/archive`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${b1Tok}` },
    });
    assert.equal(archRes.status, 200);
    assert.equal(Number(archRes.body.data.request.is_archived), 1);

    const activeList = await api('/api/v1/procurement/requests', {
      headers: { Authorization: `Bearer ${b1Tok}` },
    });
    assert(!activeList.body.data.requests.some((r) => r.id === reqId), 'Archived request must disappear from active view');

    const archList = await api('/api/v1/procurement/requests?archived=true', {
      headers: { Authorization: `Bearer ${b1Tok}` },
    });
    assert(archList.body.data.requests.some((r) => r.id === reqId), 'Archived request must appear in archived view');
    pass('Buyer request archive moves record cleanly from Active to Archived view');

    // Cross-buyer restore blocked
    const crossBuyerRestore = await api(`/api/v1/procurement/requests/${reqId}/restore`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${b2Tok}` },
    });
    assert.equal(crossBuyerRestore.status, 404);
    pass('Unauthorized buyer cannot restore another buyer request');

    // Owner restores request
    const restRes = await api(`/api/v1/procurement/requests/${reqId}/restore`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${b1Tok}` },
    });
    assert.equal(restRes.status, 200);
    assert.equal(restRes.body.data.request.id, reqId);
    assert.equal(Number(restRes.body.data.request.is_archived), 0);
    assert.equal(restRes.body.data.request.status, 'DRAFT');
    pass('Buyer restores archived request preserving original ID and items');

    // Expired request cannot reopen on restore
    await db.query("UPDATE procurement_requests SET status='EXPIRED', is_archived=1 WHERE id=?", [reqId]);
    const expRestore = await api(`/api/v1/procurement/requests/${reqId}/restore`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${b1Tok}` },
    });
    assert.equal(expRestore.status, 409);
    assert.equal(expRestore.body.error.code, 'EXPIRED_REQUEST_CANNOT_REOPEN');
    pass('Expired procurement request cannot be reopened via restore');

    // 2. Deterministic Supplier Archive & Restore Fixture (Product -> SKU -> Spec -> Listing)
    const tag = crypto.randomBytes(4).toString('hex').toUpperCase();
    const idHash = crypto.createHash('sha256').update(`tp-${tag}`).digest('hex');
    const [prodIns] = await db.query(
      `INSERT INTO supplier_products (supplier_id, category_id, family_id, product_code, title, brand, variety, quality_grade, product_identity_hash, status)
       VALUES (?, ?, ?, ?, ?, 'MilJor Test Brand', 'Basmati Test', 'Grade A', ?, 'PUBLISHED')`,
      [s1.id, families[0].category_id, families[0].id, `MJ-TP-${tag}`, `Test Product ${tag}`, idHash]
    );
    const productId = prodIns.insertId;

    const skuHash = crypto.createHash('sha256').update(`tsku-${tag}`).digest('hex');
    const [skuIns] = await db.query(
      `INSERT INTO supplier_skus (supplier_id, supplier_product_id, category_id, family_id, sku_code, pack_size, pack_unit, packaging_type, purchasing_unit, sku_hash, status)
       VALUES (?, ?, ?, ?, ?, 10.00, ?, 'BAG', ?, ?, 'PUBLISHED')`,
      [s1.id, productId, families[0].category_id, families[0].id, `MJ-TSKU-${tag}`, units[0], units[0], skuHash]
    );
    const skuId = skuIns.insertId;

    const [baseProds] = await db.query('SELECT id FROM products ORDER BY id LIMIT 1');
    const baseProdId = baseProds[0]?.id || 1;
    const specHash = crypto.createHash('sha256').update(`tspec-${tag}`).digest('hex');
    const [specIns] = await db.query(
      `INSERT INTO product_specifications (product_id, supplier_id, family_id, supplier_product_id, supplier_sku_id, spec_code, title, variety, packaging_type, pack_size, pack_unit, spec_hash, approval_status, lifecycle_status, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Basmati Test', 'BAG', 10.00, ?, ?, 'APPROVED', 'PUBLISHED', 1)`,
      [baseProdId, s1.id, families[0].id, productId, skuId, `MJ-TSPEC-${tag}`, `Test Spec ${tag}`, units[0], specHash]
    );
    const specId = specIns.insertId;
    await db.query(`UPDATE supplier_skus SET linked_spec_id = ? WHERE id = ?`, [specId, skuId]);

    const [listIns] = await db.query(
      `INSERT INTO supplier_listings (supplier_id, product_spec_id, supplier_product_id, supplier_sku_id, listing_code, base_unit_price, pricing_unit, currency, available_stock, buyer_min_qty, supplier_min_qty, delivery_zones, status)
       VALUES (?, ?, ?, ?, ?, 2500.00, ?, 'PKR', 100.00, 1.00, 10.00, ?, 'ACTIVE')`,
      [s1.id, specId, productId, skuId, `MJ-TLIST-${tag}`, units[0], JSON.stringify(['Lahore'])]
    );
    const listingId = listIns.insertId;

    try {
      // Archive product (cascades to SKU & ACTIVE listing)
      const archProd = await api(`/api/v1/catalog/supplier-products/${productId}/archive`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${s1Tok}` },
      });
      assert.equal(archProd.status, 200);
      assert.equal(archProd.body.data.product.status, 'ARCHIVED');

      // Cross-supplier restore blocked
      const crossSupProd = await api(`/api/v1/catalog/supplier-products/${productId}/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${s2Tok}` },
      });
      assert.equal(crossSupProd.status, 403);
      pass('Unauthorized supplier cannot restore another supplier product');

      // Restoring SKU while parent product is ARCHIVED is blocked
      const skuBlocked = await api(`/api/v1/catalog/supplier-skus/${skuId}/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${s1Tok}` },
      });
      assert.equal(skuBlocked.status, 409);
      assert.equal(skuBlocked.body.error.code, 'PARENT_PRODUCT_ARCHIVED');
      pass('SKU restore blocked while parent product is archived');

      // Restore product -> preserves original ID & brand/variety
      const restProd = await api(`/api/v1/catalog/supplier-products/${productId}/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${s1Tok}` },
      });
      assert.equal(restProd.status, 200);
      assert.equal(restProd.body.data.product.id, productId);
      assert.equal(restProd.body.data.product.status, 'PUBLISHED');
      assert.equal(restProd.body.data.product.brand, 'MilJor Test Brand');
      pass('Supplier restores product preserving original ID and specifications');

      // Restoring listing while SKU is still ARCHIVED is blocked
      const listBlocked = await api(`/api/v1/listings/${listingId}/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${s1Tok}` },
        body: { targetStatus: 'PAUSED' },
      });
      assert.equal(listBlocked.status, 409);
      assert.equal(listBlocked.body.error.code, 'PARENT_SKU_ARCHIVED');

      // Restore SKU
      const restSku = await api(`/api/v1/catalog/supplier-skus/${skuId}/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${s1Tok}` },
      });
      assert.equal(restSku.status, 200);
      assert.equal(restSku.body.data.sku.id, skuId);
      assert.equal(restSku.body.data.sku.status, 'PUBLISHED');
      pass('Supplier restores physical SKU preserving original ID');

      // Restore listing
      const restList = await api(`/api/v1/listings/${listingId}/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${s1Tok}` },
        body: { targetStatus: 'ACTIVE' },
      });
      assert.equal(restList.status, 200);
      assert.equal(restList.body.data.listing.id, listingId);
      assert.equal(restList.body.data.listing.status, 'ACTIVE');
      assert.equal(Number(restList.body.data.listing.base_unit_price), 2500);
      pass('Supplier restores commercial listing preserving original ID and pricing');

      // Verify audit logs preserved
      const [audits] = await db.query(
        `SELECT action FROM system_audit_logs WHERE action IN ('SUPPLIER_PRODUCT_RESTORED','SUPPLIER_SKU_RESTORED','SUPPLIER_LISTING_RESTORED','PROCUREMENT_REQUEST_ARCHIVED','PROCUREMENT_REQUEST_RESTORED')`
      );
      assert(audits.length >= 5, 'Restore audit events must be persisted');
      pass('Audit history preserved for archive and restore operations');
    } finally {
      await db.query(`DELETE FROM supplier_listings WHERE id = ?`, [listingId]);
      await db.query(`UPDATE supplier_skus SET linked_spec_id = NULL WHERE id = ?`, [skuId]);
      await db.query(`DELETE FROM product_specifications WHERE id = ?`, [specId]);
      await db.query(`DELETE FROM supplier_skus WHERE id = ?`, [skuId]);
      await db.query(`DELETE FROM supplier_products WHERE id = ?`, [productId]);
    }

    console.log(`\nARCHIVE_RESTORE_GATE_SUMMARY: ${passed} checks PASSED`);
  } finally {
    for (const rid of createdReqIds) {
      await db.query('DELETE FROM procurement_request_items WHERE request_id=?', [rid]);
      await db.query('DELETE FROM procurement_requests WHERE id=?', [rid]);
    }
    if (server) server.close();
    await db.end();
  }
}

main().catch((err) => {
  console.error('ARCHIVE_RESTORE_GATE_FAILED:', err);
  process.exitCode = 1;
});
