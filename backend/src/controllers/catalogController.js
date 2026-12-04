// =============================================================================
// src/controllers/catalogController.js
// MilJor Canonical Catalog, Supplier Catalog Requests & Admin Moderation Controller
// (Package E2)
// =============================================================================
const catalogRepo = require('../repositories/catalogRepository');
const catalogService = require('../services/catalogService');
const listingRepo = require('../repositories/supplierListingRepo');
const db = require('../config/db');

class CatalogController {
  // ---------------------------------------------------------------------------
  // Helper: Standardized Error Response
  // ---------------------------------------------------------------------------
  _handleError(res, err, contextLabel) {
    const status = err.status || err.statusCode || 500;
    const code = err.code || 'SERVER_ERROR';
    if (status >= 500) {
      console.error(`[CatalogController:${contextLabel}]`, err);
    }
    const payload = {
      success: false,
      error: {
        code,
        message: err.message || 'An unexpected catalog error occurred.'
      }
    };
    if (err.subcode) payload.error.subcode = err.subcode;
    if (err.details) payload.error.details = err.details;
    if (err.existingFamily) payload.error.existing_family = err.existingFamily;
    if (err.existingSpecification) payload.error.existing_specification = err.existingSpecification;
    if (err.existingRequest) payload.error.existing_request = err.existingRequest;
    if (err.existingProduct) payload.error.existing_product = err.existingProduct;
    if (err.existingSku) payload.error.existing_sku = err.existingSku;
    return res.status(status).json(payload);
  }

  // ===========================================================================
  // A. PUBLIC / SHARED CATALOG DISCOVERY ENDPOINTS
  // ===========================================================================

  // GET /api/v1/catalog/categories
  async getCategories(req, res) {
    try {
      const includeInactive = req.query.include_inactive === 'true' && req.user && ['SUPER_ADMIN', 'OPERATIONS_ADMIN', 'VERIFICATION_ADMIN', 'ADMIN'].includes(req.user.role);
      const categories = await catalogRepo.findCategories({ includeInactive });
      return res.status(200).json({
        success: true,
        count: categories.length,
        data: { categories }
      });
    } catch (err) {
      return this._handleError(res, err, 'getCategories');
    }
  }

  // GET /api/v1/catalog/categories/:id/families
  async getCategoryFamilies(req, res) {
    try {
      const categoryId = Number(req.params.id);
      if (!Number.isInteger(categoryId) || categoryId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_CATEGORY_ID', message: 'Valid numeric category ID is required.' }
        });
      }

      const category = await catalogRepo.findCategoryById(categoryId);
      if (!category) {
        return res.status(404).json({
          success: false,
          error: { code: 'CATEGORY_NOT_FOUND', message: 'Catalog category not found.' }
        });
      }

      const families = await catalogRepo.findFamilies({ categoryId });
      return res.status(200).json({
        success: true,
        count: families.length,
        data: { category, families }
      });
    } catch (err) {
      return this._handleError(res, err, 'getCategoryFamilies');
    }
  }

  // GET /api/v1/catalog/families
  async getFamilies(req, res) {
    try {
      const { category_id, search } = req.query;
      const families = await catalogRepo.findFamilies({
        categoryId: category_id ? Number(category_id) : null,
        search: search || null
      });
      return res.status(200).json({
        success: true,
        count: families.length,
        data: { families }
      });
    } catch (err) {
      return this._handleError(res, err, 'getFamilies');
    }
  }

  // GET /api/v1/catalog/families/:id
  async getFamilyById(req, res) {
    try {
      const familyId = Number(req.params.id);
      if (!Number.isInteger(familyId) || familyId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_FAMILY_ID', message: 'Valid numeric family ID is required.' }
        });
      }

      const family = await catalogRepo.findFamilyById(familyId);
      if (!family) {
        return res.status(404).json({
          success: false,
          error: { code: 'FAMILY_NOT_FOUND', message: 'Product family not found.' }
        });
      }

      const variants = await catalogRepo.findVariants({ familyId });
      return res.status(200).json({
        success: true,
        data: { family, variants }
      });
    } catch (err) {
      return this._handleError(res, err, 'getFamilyById');
    }
  }

  // GET /api/v1/catalog/families/:id/variants
  async getFamilyVariants(req, res) {
    try {
      const familyId = Number(req.params.id);
      if (!Number.isInteger(familyId) || familyId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_FAMILY_ID', message: 'Valid numeric family ID is required.' }
        });
      }

      const family = await catalogRepo.findFamilyById(familyId);
      if (!family) {
        return res.status(404).json({
          success: false,
          error: { code: 'FAMILY_NOT_FOUND', message: 'Product family not found.' }
        });
      }

      const variants = await catalogRepo.findVariants({ familyId, search: req.query.search || null });
      return res.status(200).json({
        success: true,
        count: variants.length,
        data: { family, variants }
      });
    } catch (err) {
      return this._handleError(res, err, 'getFamilyVariants');
    }
  }

  // GET /api/v1/catalog/variants/:id
  async getVariantById(req, res) {
    try {
      const variantId = Number(req.params.id);
      if (!Number.isInteger(variantId) || variantId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_VARIANT_ID', message: 'Valid numeric variant ID is required.' }
        });
      }

      const variant = await catalogRepo.findVariantById(variantId);
      if (!variant) {
        return res.status(404).json({
          success: false,
          error: { code: 'VARIANT_NOT_FOUND', message: 'Approved physical variant not found.' }
        });
      }

      return res.status(200).json({
        success: true,
        data: { variant }
      });
    } catch (err) {
      return this._handleError(res, err, 'getVariantById');
    }
  }

  // ===========================================================================
  // B. SUPPLIER CATALOG REQUEST ENDPOINTS
  // ===========================================================================

  // POST /api/v1/catalog/requests
  async createCatalogRequest(req, res) {
    try {
      const supplierId = req.user.id;
      const created = await catalogService.createSupplierCatalogRequest(supplierId, req.body, req.user.role);
      return res.status(201).json({
        success: true,
        message: created.status === 'DRAFT'
          ? 'Catalog request saved as draft.'
          : 'Catalog request submitted for admin moderation.',
        data: { request: created }
      });
    } catch (err) {
      return this._handleError(res, err, 'createCatalogRequest');
    }
  }

  // GET /api/v1/catalog/requests/me
  async getMyCatalogRequests(req, res) {
    try {
      const supplierId = req.user.id;
      const { status, request_type } = req.query;
      const [requests, usageSummary] = await Promise.all([
        catalogRepo.findSupplierCatalogRequests(supplierId, {
          status: status || null,
          requestType: request_type || null
        }),
        listingRepo.getSupplierCatalogUsageSummary(supplierId)
      ]);
      return res.status(200).json({
        success: true,
        count: requests.length,
        data: {
          requests,
          catalog_usage: usageSummary
        }
      });
    } catch (err) {
      return this._handleError(res, err, 'getMyCatalogRequests');
    }
  }

  // GET /api/v1/catalog/requests/:id
  async getCatalogRequestById(req, res) {
    try {
      const requestId = Number(req.params.id);
      if (!Number.isInteger(requestId) || requestId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_REQUEST_ID', message: 'Valid numeric request ID is required.' }
        });
      }

      const request = await catalogRepo.findCatalogRequestById(requestId);
      if (!request) {
        return res.status(404).json({
          success: false,
          error: { code: 'REQUEST_NOT_FOUND', message: 'Catalog request not found.' }
        });
      }

      // Suppliers may only view their own requests; Admins may view any
      const isAdmin = ['SUPER_ADMIN', 'OPERATIONS_ADMIN', 'VERIFICATION_ADMIN', 'ADMIN'].includes(req.user.role);
      if (!isAdmin && Number(request.supplier_id) !== Number(req.user.id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'You are not authorized to view another supplier\'s catalog request.' }
        });
      }

      const logs = await catalogRepo.findModerationLogsByRequestId(requestId);
      return res.status(200).json({
        success: true,
        data: { request, moderation_logs: logs }
      });
    } catch (err) {
      return this._handleError(res, err, 'getCatalogRequestById');
    }
  }

  // PUT /api/v1/catalog/requests/:id
  async updateCatalogRequest(req, res) {
    try {
      const requestId = Number(req.params.id);
      if (!Number.isInteger(requestId) || requestId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_REQUEST_ID', message: 'Valid numeric request ID is required.' }
        });
      }

      const updated = await catalogService.updateSupplierCatalogRequest(
        req.user.id,
        requestId,
        req.body,
        req.user.role
      );

      return res.status(200).json({
        success: true,
        message: updated.status === 'SUBMITTED'
          ? 'Catalog request updated and resubmitted for review.'
          : 'Catalog request draft updated.',
        data: { request: updated }
      });
    } catch (err) {
      return this._handleError(res, err, 'updateCatalogRequest');
    }
  }

  // ===========================================================================
  // C. ADMIN CATALOG GOVERNANCE & MODERATION ENDPOINTS
  // ===========================================================================

  // GET /api/v1/admin/catalog/categories
  async adminGetCategories(req, res) {
    try {
      const categories = await catalogRepo.findCategories({ includeInactive: true });
      return res.status(200).json({
        success: true,
        count: categories.length,
        data: { categories }
      });
    } catch (err) {
      return this._handleError(res, err, 'adminGetCategories');
    }
  }

  // POST /api/v1/admin/catalog/categories
  async adminCreateCategory(req, res) {
    try {
      const created = await catalogService.createAdminCategory(req.user.id, req.user.role, req.body || {});
      return res.status(201).json({
        success: true,
        message: 'Catalog category created successfully.',
        data: { category: created }
      });
    } catch (err) {
      return this._handleError(res, err, 'adminCreateCategory');
    }
  }

  // PUT /api/v1/admin/catalog/categories/:id
  async adminUpdateCategory(req, res) {
    try {
      const id = Number(req.params.id);
      const existing = await catalogRepo.findCategoryById(id);
      if (!existing) {
        return res.status(404).json({
          success: false,
          error: { code: 'CATEGORY_NOT_FOUND', message: 'Catalog category not found.' }
        });
      }
      const updated = await catalogRepo.updateCategory(id, req.body || {});
      return res.status(200).json({
        success: true,
        message: 'Catalog category updated successfully.',
        data: { category: updated }
      });
    } catch (err) {
      return this._handleError(res, err, 'adminUpdateCategory');
    }
  }

  // DELETE /api/v1/admin/catalog/categories/:id
  async adminDeleteCategory(req, res) {
    try {
      const id = Number(req.params.id);
      const existing = await catalogRepo.findCategoryById(id);
      if (!existing) {
        return res.status(404).json({
          success: false,
          error: { code: 'CATEGORY_NOT_FOUND', message: 'Catalog category not found.' }
        });
      }
      const db = require('../config/db');
      const [[usage]] = await db.query(
        'SELECT COUNT(*) AS family_count FROM product_families WHERE category_id = ?',
        [id]
      );
      if (Number(usage.family_count) > 0) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'CATEGORY_IN_USE',
            message: 'Cannot delete a category that has product families. Archive it instead.'
          }
        });
      }
      await db.query('DELETE FROM product_categories WHERE id = ?', [id]);
      return res.status(200).json({
        success: true,
        message: 'Catalog category deleted.'
      });
    } catch (err) {
      return this._handleError(res, err, 'adminDeleteCategory');
    }
  }

  // GET /api/v1/admin/catalog/families
  async adminGetFamilies(req, res) {
    try {
      const { category_id, search } = req.query;
      const families = await catalogRepo.findFamilies({
        categoryId: category_id ? Number(category_id) : null,
        includeInactive: true,
        search: search || null
      });
      return res.status(200).json({
        success: true,
        count: families.length,
        data: { families }
      });
    } catch (err) {
      return this._handleError(res, err, 'adminGetFamilies');
    }
  }

  // POST /api/v1/admin/catalog/families
  async adminCreateFamily(req, res) {
    try {
      const created = await catalogService.createAdminFamily(req.user.id, req.user.role, req.body || {});
      return res.status(201).json({
        success: true,
        message: 'Product family created successfully.',
        data: { family: created }
      });
    } catch (err) {
      return this._handleError(res, err, 'adminCreateFamily');
    }
  }

  // PUT /api/v1/admin/catalog/families/:id
  async adminUpdateFamily(req, res) {
    try {
      const id = Number(req.params.id);
      const existing = await catalogRepo.findFamilyById(id);
      if (!existing) {
        return res.status(404).json({
          success: false,
          error: { code: 'FAMILY_NOT_FOUND', message: 'Product family not found.' }
        });
      }
      const updates = req.body || {};
      if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
        return res.status(400).json({success:false,error:{code:'INVALID_FAMILY_UPDATE',message:'An update object is required'}});
      }
      const identityFields = ['category_id','allowed_pack_units','allowed_purchasing_units','required_attributes','default_product_id'];
      if (identityFields.some(field => Object.prototype.hasOwnProperty.call(updates,field))) {
        const db = require('../config/db');
        const [[usage]] = await db.query(
          `SELECT
            (SELECT COUNT(*) FROM supplier_skus WHERE family_id=?) AS sku_count,
            (SELECT COUNT(*) FROM product_specifications WHERE family_id=?) AS historical_count`,
          [id,id]
        );
        if (Number(usage.sku_count) > 0 || Number(usage.historical_count) > 0) {
          return res.status(409).json({success:false,error:{
            code:'FAMILY_IDENTITY_LOCKED',
            message:'Cannot reclassify a family or change physical units after SKUs/specifications reference it. Create a new canonical family instead.'
          }});
        }
        if (updates.allowed_pack_units !== undefined) {
          const unitService=require('../services/unitConversionService');
          const units=updates.allowed_pack_units;
          if (!Array.isArray(units)||units.length===0 ||
              units.some(unit => !unitService.isMassUnit(unit) && !unitService.isVolumeUnit(unit)) ||
              (units.some(unit => unitService.isMassUnit(unit)) && units.some(unit => unitService.isVolumeUnit(unit)))) {
            return res.status(400).json({success:false,error:{
              code:'INCOMPATIBLE_FAMILY_UNITS',message:'Pack units must be a nonempty single dimension (mass or volume).'
            }});
          }
        }
      }
      const updated = await catalogRepo.updateFamily(id, updates);
      return res.status(200).json({
        success: true,
        message: 'Product family updated successfully.',
        data: { family: updated }
      });
    } catch (err) {
      return this._handleError(res, err, 'adminUpdateFamily');
    }
  }

  // DELETE /api/v1/admin/catalog/families/:id
  async adminDeleteFamily(req, res) {
    try {
      const id = Number(req.params.id);
      const existing = await catalogRepo.findFamilyById(id);
      if (!existing) {
        return res.status(404).json({
          success: false,
          error: { code: 'FAMILY_NOT_FOUND', message: 'Product family not found.' }
        });
      }
      const db = require('../config/db');
      const [[usage]] = await db.query(
        `SELECT
          (SELECT COUNT(*) FROM supplier_products WHERE family_id = ?) AS product_count,
          (SELECT COUNT(*) FROM supplier_skus WHERE family_id = ?) AS sku_count,
          (SELECT COUNT(*) FROM product_specifications WHERE family_id = ?) AS spec_count,
          (SELECT COUNT(*) FROM procurement_request_items WHERE family_id = ?) AS rfq_count`,
        [id, id, id, id]
      );
      if (
        Number(usage.product_count) > 0 ||
        Number(usage.sku_count) > 0 ||
        Number(usage.spec_count) > 0 ||
        Number(usage.rfq_count) > 0
      ) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'FAMILY_IN_USE',
            message: 'Cannot delete a family referenced by products, SKUs, or requests. Archive it instead.'
          }
        });
      }
      await db.query('DELETE FROM product_families WHERE id = ?', [id]);
      return res.status(200).json({
        success: true,
        message: 'Product family deleted.'
      });
    } catch (err) {
      return this._handleError(res, err, 'adminDeleteFamily');
    }
  }

  // POST /api/v1/admin/catalog/variants — retired for new supplier products (B1).
  // Historical E2 variant records/requests remain readable and reconcilable;
  // new SKUs belong to their suppliers, not to the central catalog.
  async adminCreateVariant(req, res) {
    return res.status(409).json({
      success: false,
      error: {
        code: 'SUPPLIER_OWNED_VARIANTS',
        message: 'MilJor administers categories and families only. Suppliers create their own physical products and SKUs under approved families.'
      }
    });
  }

  // GET /api/v1/admin/catalog/requests
  async adminGetCatalogRequests(req, res) {
    try {
      const { status, request_type, category_id, supplier_id } = req.query;
      const requests = await catalogRepo.findAllCatalogRequests({
        status: status || null,
        requestType: request_type || null,
        categoryId: category_id ? Number(category_id) : null,
        supplierId: supplier_id ? Number(supplier_id) : null
      });
      return res.status(200).json({
        success: true,
        count: requests.length,
        data: { requests }
      });
    } catch (err) {
      return this._handleError(res, err, 'adminGetCatalogRequests');
    }
  }

  // GET /api/v1/admin/catalog/requests/:id
  async adminGetCatalogRequestById(req, res) {
    try {
      const requestId = Number(req.params.id);
      const request = await catalogRepo.findCatalogRequestById(requestId);
      if (!request) {
        return res.status(404).json({
          success: false,
          error: { code: 'REQUEST_NOT_FOUND', message: 'Catalog request not found.' }
        });
      }
      const logs = await catalogRepo.findModerationLogsByRequestId(requestId);
      return res.status(200).json({
        success: true,
        data: { request, moderation_logs: logs }
      });
    } catch (err) {
      return this._handleError(res, err, 'adminGetCatalogRequestById');
    }
  }

  // POST /api/v1/admin/catalog/requests/:id/review
  async adminReviewCatalogRequest(req, res) {
    try {
      const requestId = Number(req.params.id);
      const updated = await catalogService.markRequestUnderReview(
        requestId,
        req.user.id,
        req.user.role,
        req.body?.review_notes || null
      );
      return res.status(200).json({
        success: true,
        message: 'Catalog request marked as UNDER_REVIEW.',
        data: { request: updated }
      });
    } catch (err) {
      return this._handleError(res, err, 'adminReviewCatalogRequest');
    }
  }

  // POST /api/v1/admin/catalog/requests/:id/approve
  async adminApproveCatalogRequest(req, res) {
    try {
      const requestId = Number(req.params.id);
      const result = await catalogService.approveCatalogRequest(
        requestId,
        req.user.id,
        req.user.role,
        req.body || {}
      );
      return res.status(200).json({
        success: true,
        message: result.alreadyApproved
          ? 'Catalog request was already approved.'
          : 'Catalog request approved and canonical catalog entity created.',
        data: {
          request: result.request,
          approved_family: result.approvedFamily || null,
          approved_variant: result.approvedSpec || null
        }
      });
    } catch (err) {
      return this._handleError(res, err, 'adminApproveCatalogRequest');
    }
  }

  // POST /api/v1/admin/catalog/requests/:id/reject
  async adminRejectCatalogRequest(req, res) {
    try {
      const requestId = Number(req.params.id);
      const { rejection_reason, review_notes } = req.body || {};
      const updated = await catalogService.rejectCatalogRequest(
        requestId,
        req.user.id,
        req.user.role,
        rejection_reason,
        review_notes || null
      );
      return res.status(200).json({
        success: true,
        message: 'Catalog request rejected with reason.',
        data: { request: updated }
      });
    } catch (err) {
      return this._handleError(res, err, 'adminRejectCatalogRequest');
    }
  }

  // ===========================================================================
  // D. SUPPLIER-OWNED PRODUCT & PHYSICAL SKU ENDPOINTS (Levels 3 & 4)
  // ===========================================================================

  // POST /api/v1/catalog/supplier-products
  async createSupplierProduct(req, res) {
    try {
      const product = await catalogService.createSupplierProduct(req.user.id, req.body || {}, req.user.role);
      return res.status(201).json({
        success: true,
        message: 'Supplier product created in DRAFT status.',
        data: { product }
      });
    } catch (err) {
      return this._handleError(res, err, 'createSupplierProduct');
    }
  }

  // GET /api/v1/catalog/supplier-products/me
  async getMySupplierProducts(req, res) {
    try {
      const { status, family_id, category_id } = req.query;
      const products = await catalogRepo.findSupplierProductsBySupplier(req.user.id, {
        status: status || null,
        familyId: family_id ? Number(family_id) : null,
        categoryId: category_id ? Number(category_id) : null
      });
      return res.status(200).json({
        success: true,
        count: products.length,
        data: { products }
      });
    } catch (err) {
      return this._handleError(res, err, 'getMySupplierProducts');
    }
  }

  // GET /api/v1/catalog/supplier-products/:id
  async getSupplierProductById(req, res) {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_ID', message: 'Valid numeric product ID is required.' }
        });
      }
      const product = await catalogRepo.findSupplierProductById(id);
      if (!product) {
        return res.status(404).json({
          success: false,
          error: { code: 'PRODUCT_NOT_FOUND', message: 'Supplier product not found.' }
        });
      }
      const isAdmin = ['SUPER_ADMIN', 'OPERATIONS_ADMIN', 'VERIFICATION_ADMIN', 'ADMIN'].includes(req.user.role);
      if (!isAdmin && Number(product.supplier_id) !== Number(req.user.id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'You are not authorized to access another supplier\'s product.' }
        });
      }
      const skus = await catalogRepo.findSupplierSkusBySupplier(product.supplier_id, {
        supplierProductId: product.id
      });
      return res.status(200).json({
        success: true,
        data: { product, skus }
      });
    } catch (err) {
      return this._handleError(res, err, 'getSupplierProductById');
    }
  }

  // PUT /api/v1/catalog/supplier-products/:id
  async updateSupplierProduct(req, res) {
    try {
      const id = Number(req.params.id);
      const product = await catalogService.updateSupplierProduct(req.user.id, id, req.body || {}, req.user.role);
      return res.status(200).json({
        success: true,
        message: 'Supplier product draft updated.',
        data: { product }
      });
    } catch (err) {
      return this._handleError(res, err, 'updateSupplierProduct');
    }
  }

  // POST /api/v1/catalog/supplier-products/:id/publish
  async publishSupplierProduct(req, res) {
    try {
      const id = Number(req.params.id);
      const product = await catalogService.publishSupplierProduct(req.user.id, id);
      return res.status(200).json({
        success: true,
        message: 'Supplier product published. Physical identity is now permanently locked.',
        data: { product }
      });
    } catch (err) {
      return this._handleError(res, err, 'publishSupplierProduct');
    }
  }

  // POST /api/v1/catalog/supplier-products/:id/archive
  async archiveSupplierProduct(req, res) {
    try {
      const id = Number(req.params.id);
      const product = await catalogService.archiveSupplierProduct(req.user.id, id);
      return res.status(200).json({
        success: true,
        message: 'Supplier product archived.',
        data: { product }
      });
    } catch (err) {
      return this._handleError(res, err, 'archiveSupplierProduct');
    }
  }

  // POST /api/v1/catalog/supplier-products/:id/restore
  async restoreSupplierProduct(req, res) {
    try {
      const id = Number(req.params.id);
      const product = await catalogService.restoreSupplierProduct(req.user.id, id);
      return res.status(200).json({
        success: true,
        message: 'Supplier product restored to published status.',
        data: { product }
      });
    } catch (err) {
      return this._handleError(res, err, 'restoreSupplierProduct');
    }
  }

  // POST /api/v1/catalog/supplier-skus
  async createSupplierSku(req, res) {
    try {
      const sku = await catalogService.createSupplierSku(req.user.id, req.body || {});
      return res.status(201).json({
        success: true,
        message: 'Supplier physical SKU created in DRAFT status.',
        data: { sku }
      });
    } catch (err) {
      return this._handleError(res, err, 'createSupplierSku');
    }
  }

  // GET /api/v1/catalog/supplier-skus/me
  async getMySupplierSkus(req, res) {
    try {
      const { status, supplier_product_id, family_id } = req.query;
      const skus = await catalogRepo.findSupplierSkusBySupplier(req.user.id, {
        status: status || null,
        supplierProductId: supplier_product_id ? Number(supplier_product_id) : null,
        familyId: family_id ? Number(family_id) : null
      });
      return res.status(200).json({
        success: true,
        count: skus.length,
        data: { skus }
      });
    } catch (err) {
      return this._handleError(res, err, 'getMySupplierSkus');
    }
  }

  // GET /api/v1/catalog/supplier-skus/:id
  async getSupplierSkuById(req, res) {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_ID', message: 'Valid numeric SKU ID is required.' }
        });
      }
      const sku = await catalogRepo.findSupplierSkuById(id);
      if (!sku) {
        return res.status(404).json({
          success: false,
          error: { code: 'SKU_NOT_FOUND', message: 'Supplier SKU not found.' }
        });
      }
      const isAdmin = ['SUPER_ADMIN', 'OPERATIONS_ADMIN', 'VERIFICATION_ADMIN', 'ADMIN'].includes(req.user.role);
      if (!isAdmin && Number(sku.supplier_id) !== Number(req.user.id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'You are not authorized to access another supplier\'s SKU.' }
        });
      }
      return res.status(200).json({
        success: true,
        data: { sku }
      });
    } catch (err) {
      return this._handleError(res, err, 'getSupplierSkuById');
    }
  }

  // PUT /api/v1/catalog/supplier-skus/:id
  async updateSupplierSku(req, res) {
    try {
      const id = Number(req.params.id);
      const sku = await catalogService.updateSupplierSku(req.user.id, id, req.body || {});
      return res.status(200).json({
        success: true,
        message: 'Supplier physical SKU draft updated.',
        data: { sku }
      });
    } catch (err) {
      return this._handleError(res, err, 'updateSupplierSku');
    }
  }

  // POST /api/v1/catalog/supplier-skus/:id/publish
  async publishSupplierSku(req, res) {
    try {
      const id = Number(req.params.id);
      const sku = await catalogService.publishSupplierSku(req.user.id, id);
      return res.status(200).json({
        success: true,
        message: 'Supplier physical SKU published. Physical identity is now permanently locked and ready for commercial offers.',
        data: { sku }
      });
    } catch (err) {
      return this._handleError(res, err, 'publishSupplierSku');
    }
  }

  // POST /api/v1/catalog/supplier-skus/:id/archive
  async archiveSupplierSku(req, res) {
    try {
      const id = Number(req.params.id);
      const sku = await catalogService.archiveSupplierSku(req.user.id, id);
      return res.status(200).json({
        success: true,
        message: 'Supplier physical SKU archived.',
        data: { sku }
      });
    } catch (err) {
      return this._handleError(res, err, 'archiveSupplierSku');
    }
  }

  // POST /api/v1/catalog/supplier-skus/:id/restore
  async restoreSupplierSku(req, res) {
    try {
      const id = Number(req.params.id);
      const sku = await catalogService.restoreSupplierSku(req.user.id, id);
      return res.status(200).json({
        success: true,
        message: 'Supplier physical SKU restored to published status.',
        data: { sku }
      });
    } catch (err) {
      return this._handleError(res, err, 'restoreSupplierSku');
    }
  }

  // DELETE /api/v1/catalog/requests/:id
  async deleteCatalogRequest(req, res) {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, error: { code: 'INVALID_ID', message: 'Invalid catalog request id.' } });
      }
      const [rows] = await db.query('SELECT id, supplier_id, status FROM catalog_requests WHERE id = ? LIMIT 1', [id]);
      const requestRow = rows[0];
      if (!requestRow) {
        return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Catalog request not found.' } });
      }
      if (Number(requestRow.supplier_id) !== Number(req.user.id)) {
        return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'You do not own this catalog request.' } });
      }
      if (!['DRAFT', 'REJECTED'].includes(requestRow.status)) {
        return res.status(409).json({
          success: false,
          error: { code: 'REQUEST_NOT_DELETABLE', message: 'Only draft or rejected catalog requests can be deleted.' }
        });
      }
      await db.query('DELETE FROM catalog_requests WHERE id = ?', [id]);
      return res.status(200).json({ success: true, message: 'Catalog request deleted.', data: { id } });
    } catch (err) {
      return this._handleError(res, err, 'deleteCatalogRequest');
    }
  }

  // DELETE /api/v1/catalog/supplier-products/:id
  async deleteSupplierProduct(req, res) {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, error: { code: 'INVALID_ID', message: 'Invalid supplier product id.' } });
      }
      const [rows] = await db.query('SELECT id, supplier_id, status FROM supplier_products WHERE id = ? LIMIT 1', [id]);
      const product = rows[0];
      if (!product) {
        return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Supplier product not found.' } });
      }
      if (Number(product.supplier_id) !== Number(req.user.id)) {
        return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'You do not own this supplier product.' } });
      }
      if (!['DRAFT', 'ARCHIVED'].includes(product.status)) {
        return res.status(409).json({
          success: false,
          error: { code: 'PRODUCT_NOT_DELETABLE', message: 'Published active products cannot be deleted. Archive it first.' }
        });
      }
      const [[skuCount]] = await db.query('SELECT COUNT(*) AS cnt FROM supplier_skus WHERE supplier_product_id = ?', [id]);
      if (Number(skuCount?.cnt || 0) > 0) {
        return res.status(409).json({
          success: false,
          error: { code: 'PRODUCT_HAS_SKUS', message: 'Delete or archive its pack sizes first before deleting this product.' }
        });
      }
      await db.query('DELETE FROM supplier_products WHERE id = ?', [id]);
      return res.status(200).json({ success: true, message: 'Draft product deleted.', data: { id } });
    } catch (err) {
      return this._handleError(res, err, 'deleteSupplierProduct');
    }
  }

  // DELETE /api/v1/catalog/supplier-skus/:id
  async deleteSupplierSku(req, res) {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, error: { code: 'INVALID_ID', message: 'Invalid pack size id.' } });
      }
      const [rows] = await db.query('SELECT id, supplier_id, status FROM supplier_skus WHERE id = ? LIMIT 1', [id]);
      const sku = rows[0];
      if (!sku) {
        return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Supplier pack size not found.' } });
      }
      if (Number(sku.supplier_id) !== Number(req.user.id)) {
        return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'You do not own this pack size.' } });
      }
      if (!['DRAFT', 'ARCHIVED'].includes(sku.status)) {
        return res.status(409).json({
          success: false,
          error: { code: 'SKU_NOT_DELETABLE', message: 'Published active pack sizes cannot be deleted. Archive it first.' }
        });
      }
      const [[listingRef]] = await db.query('SELECT COUNT(*) AS cnt FROM supplier_listings WHERE supplier_sku_id = ?', [id]);
      const [[specRef]] = await db.query('SELECT COUNT(*) AS cnt FROM product_specifications WHERE supplier_sku_id = ?', [id]);
      const [[poolRef]] = await db.query('SELECT COUNT(*) AS cnt FROM pools WHERE supplier_sku_id = ?', [id]);
      const [[flashRef]] = await db.query('SELECT COUNT(*) AS cnt FROM flash_pools WHERE supplier_sku_id = ?', [id]);
      if (Number(listingRef?.cnt || 0) > 0 || Number(specRef?.cnt || 0) > 0 || Number(poolRef?.cnt || 0) > 0 || Number(flashRef?.cnt || 0) > 0) {
        return res.status(409).json({
          success: false,
          error: { code: 'SKU_IN_USE', message: 'Published pack sizes cannot be deleted. Archive instead.' }
        });
      }
      await db.query('DELETE FROM supplier_skus WHERE id = ?', [id]);
      return res.status(200).json({ success: true, message: 'Draft pack size deleted.', data: { id } });
    } catch (err) {
      return this._handleError(res, err, 'deleteSupplierSku');
    }
  }
}

module.exports = new CatalogController();
