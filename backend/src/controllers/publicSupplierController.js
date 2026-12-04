'use strict';
// =============================================================================
// src/controllers/publicSupplierController.js
// MilJor Public Supplier Directory & Public Supplier Profile Controller
// Strictly exposes only public business fields (never NTN, bank, phone, email).
// =============================================================================
const db = require('../config/db');
const unifiedPoolDiscoveryService = require('../services/unifiedPoolDiscoveryService');

class PublicSupplierController {
  // GET /api/v1/suppliers
  async listSuppliers(req, res) {
    try {
      const q = String(req.query?.q || '').trim().toLowerCase();
      const verifiedOnly = String(req.query?.verified_only || '').toLowerCase() === 'true';

      const conditions = ["u.role = 'SUPPLIER'"];
      const params = [];

      if (verifiedOnly) {
        conditions.push("sp.verification_status = 'VERIFIED'");
      }
      if (q) {
        conditions.push(
          '(LOWER(COALESCE(u.business_name, u.full_name, \'\')) LIKE ? OR LOWER(COALESCE(sp.business_type, u.business_type, \'\')) LIKE ? OR LOWER(COALESCE(sp.lahore_service_area, u.area, \'\')) LIKE ? OR LOWER(COALESCE(sp.business_description, \'\')) LIKE ?)'
        );
        const like = `%${q}%`;
        params.push(like, like, like, like);
      }

      const sql = `
        SELECT
          u.id AS supplier_id,
          COALESCE(NULLIF(TRIM(u.business_name), ''), u.full_name, 'MilJor Supplier') AS business_name,
          COALESCE(sp.business_type, u.business_type, 'Wholesale Supplier') AS business_type,
          COALESCE(sp.verification_status, 'UNVERIFIED') AS verification_status,
          sp.verification_level,
          sp.business_description,
          COALESCE(NULLIF(TRIM(sp.lahore_service_area), ''), NULLIF(TRIM(u.area), ''), u.city, 'Lahore') AS service_area,
          u.city,
          sp.verified_at,
          u.created_at,
          (
            SELECT COUNT(*)
            FROM supplier_listings sl
            WHERE sl.supplier_id = u.id AND sl.status = 'ACTIVE'
          ) AS active_offers_count,
          (
            (SELECT COUNT(*) FROM pools p WHERE p.supplier_id = u.id AND p.status IN ('ACTIVE', 'OPEN', 'PUBLISHED'))
            +
            (SELECT COUNT(*) FROM flash_pools fp WHERE fp.supplier_id = u.id AND fp.status IN ('LIVE', 'OPEN', 'ACTIVE'))
          ) AS active_pools_count
        FROM users u
        LEFT JOIN supplier_profiles sp ON sp.supplier_id = u.id
        WHERE ${conditions.join(' AND ')}
        ORDER BY
          CASE WHEN sp.verification_status = 'VERIFIED' THEN 0 ELSE 1 END ASC,
          active_offers_count DESC,
          active_pools_count DESC,
          business_name ASC
      `;

      const [rows] = await db.query(sql, params);

      return res.status(200).json({
        success: true,
        data: { suppliers: rows }
      });
    } catch (err) {
      console.error('[PublicSupplierController:listSuppliers]', err);
      return res.status(500).json({
        success: false,
        error: { code: 'SUPPLIER_DIRECTORY_ERROR', message: 'Unable to load suppliers directory.' }
      });
    }
  }

  // GET /api/v1/suppliers/:id
  async getSupplierProfile(req, res) {
    try {
      const supplierId = Number(req.params.id);
      if (!Number.isInteger(supplierId) || supplierId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_SUPPLIER_ID', message: 'Invalid supplier id.' }
        });
      }

      const [profileRows] = await db.query(
        `
        SELECT
          u.id AS supplier_id,
          COALESCE(NULLIF(TRIM(u.business_name), ''), u.full_name, 'MilJor Supplier') AS business_name,
          COALESCE(sp.business_type, u.business_type, 'Wholesale Supplier') AS business_type,
          COALESCE(sp.verification_status, 'UNVERIFIED') AS verification_status,
          sp.verification_level,
          sp.business_description,
          COALESCE(NULLIF(TRIM(sp.lahore_service_area), ''), NULLIF(TRIM(u.area), ''), u.city, 'Lahore') AS service_area,
          u.city,
          sp.verified_at,
          u.created_at
        FROM users u
        LEFT JOIN supplier_profiles sp ON sp.supplier_id = u.id
        WHERE u.id = ? AND u.role = 'SUPPLIER'
        LIMIT 1
        `,
        [supplierId]
      );

      const supplier = profileRows[0];
      if (!supplier) {
        return res.status(404).json({
          success: false,
          error: { code: 'SUPPLIER_NOT_FOUND', message: 'Supplier profile not found.' }
        });
      }

      const [catalogRows] = await db.query(
        `
        SELECT
          sl.id AS listing_id,
          sl.listing_code,
          sl.available_stock,
          sl.base_unit_price,
          sl.pricing_unit,
          sl.currency,
          sl.buyer_min_qty,
          sl.supplier_min_qty,
          sl.fulfilment_lead_time_days,
          sl.delivery_zones,
          ps.id AS product_spec_id,
          COALESCE(ps.variant_title, ps.title, 'Wholesale Item') AS title,
          ps.brand,
          ps.is_unbranded,
          ps.variety,
          ps.quality_grade,
          ps.processing_method,
          ps.packaging_type,
          ps.pack_size,
          ps.pack_unit,
          ps.purchasing_unit,
          cf.id AS family_id,
          cf.name AS family_name,
          cc.id AS category_id,
          cc.name AS category_name
        FROM supplier_listings sl
        INNER JOIN product_specifications ps ON ps.id = sl.product_spec_id
        LEFT JOIN catalog_product_families cf ON cf.id = ps.family_id
        LEFT JOIN catalog_categories cc ON cc.id = ps.category_id
        WHERE sl.supplier_id = ? AND sl.status = 'ACTIVE'
        ORDER BY cc.name ASC, cf.name ASC, sl.base_unit_price ASC
        `,
        [supplierId]
      );

      let pools = [];
      let serverTime = null;
      try {
        const discovery = await unifiedPoolDiscoveryService.list({});
        serverTime = discovery?.server_time || discovery?.serverTime || null;
        const allPools = Array.isArray(discovery?.pools) ? discovery.pools : [];
        pools = allPools.filter((p) => Number(p.supplier_id) === supplierId);
      } catch (poolErr) {
        console.warn('[PublicSupplierController:getSupplierProfile] pool discovery warning:', poolErr.message);
      }

      return res.status(200).json({
        success: true,
        data: {
          supplier,
          catalog: catalogRows,
          pools,
          serverTime
        }
      });
    } catch (err) {
      console.error('[PublicSupplierController:getSupplierProfile]', err);
      return res.status(500).json({
        success: false,
        error: { code: 'SUPPLIER_PROFILE_ERROR', message: 'Unable to load supplier profile.' }
      });
    }
  }
}

module.exports = new PublicSupplierController();
