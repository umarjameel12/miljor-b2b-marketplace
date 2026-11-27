// =============================================================================
// src/pages/SupplierCatalogPage.jsx
// MilJor Package E2: Supplier Canonical Catalog, Supplier-Owned Products & SKUs,
// Commercial Offers, Immutable Regular Pools (24-72h Delivery SLA) & Requests
// 6-Level Hierarchy: Category -> Family -> Supplier Product -> Physical SKU -> Offer -> Pool
// =============================================================================
import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Skeleton } from '../components/ui/Skeleton';
import { SupplierVerificationBadge } from '../components/supplier/SupplierVerificationBadge';
import catalogApi from '../api/catalog';
import productsApi from '../api/products';
import supplierApi from '../api/supplier';
import { poolsApi } from '../api/pools';
import {
  Layers,
  Package,
  Plus,
  CheckCircle2,
  Clock,
  AlertCircle,
  Tag,
  Search,
  RefreshCw,
  Edit3,
  ArrowLeft,
  FileText,
  Lock,
  Archive,
  RotateCcw,
  Truck,
  X,
  ChevronRight,
  ChevronDown,
  Zap
} from 'lucide-react';
import { toast } from 'react-toastify';

// Category-aware dynamic attribute hints & presets
const FAMILY_ATTRIBUTE_HINTS = {
  'rice': {
    placeholderVariety: 'e.g., 1121 Kainat Steam, Super Kernel Basmati, PK-386',
    processingOptions: ['', 'Steam', 'Sella (Parboiled)', 'White Raw', 'Silky Sortexed'],
    gradeOptions: ['', 'XXL Long Grain (Export)', 'Grade A Commercial', 'Standard Sortexed', 'Tota / Broken'],
    packagingOptions: ['PP Woven Bag', 'Jute Sack', 'Master Carton', 'Non-Woven Fabric Bag'],
    extraAttrLabel: 'Grain Length / Broken % (Optional)',
    extraAttrKey: 'grain_profile'
  },
  'cooking-oil': {
    placeholderVariety: 'e.g., Refined Canola Oil, RBD Palm Olein, Blended Frying Oil',
    processingOptions: ['', 'Double Refined', 'RBD Olein', 'Winterized', 'Standard Refined'],
    gradeOptions: ['', 'Grade A Foodservice', 'Commercial Frying Grade', 'Premium Retail'],
    packagingOptions: ['5-Ply Pouch Carton', 'G.I Tin', 'HDPE Jerrycan'],
    extraAttrLabel: 'Oil Base / Smoke Point (Optional)',
    extraAttrKey: 'oil_composition'
  },
  'banaspati-ghee': {
    placeholderVariety: 'e.g., Danedar Banaspati Ghee, Commercial Bakery Ghee',
    processingOptions: ['', 'Danedar', 'Smooth / Bakery', 'Vitamin Fortified'],
    gradeOptions: ['', 'Grade A Commercial', 'Premium Danedar', 'Bakery Grade'],
    packagingOptions: ['G.I Tin', 'Pouch Carton', 'Plastic Bucket'],
    extraAttrLabel: 'Melting Point / Texture (Optional)',
    extraAttrKey: 'texture_type'
  },
  'sugar': {
    placeholderVariety: 'e.g., Refined White Cane Sugar S-30, Medium Crystal M-30',
    processingOptions: ['', 'Refined Sulphurless', 'Double Refined', 'Standard Mill White'],
    gradeOptions: ['', 'ICUMSA-45', 'S-30 Commercial', 'M-30 Bold Crystal'],
    packagingOptions: ['PP Woven Laminated Bag', 'Jute Sack'],
    extraAttrLabel: 'Crystal Grade / ICUMSA (Optional)',
    extraAttrKey: 'icumsa_grade'
  },
  'gur-jaggery': {
    placeholderVariety: 'e.g., Peshawari Desi Gur, Shakkar Powder, Charsadda Gur Cones',
    processingOptions: ['', 'Chemical-Free Desi Pan', 'Traditional Block', 'Granulated Shakkar'],
    gradeOptions: ['', 'Grade A Golden', 'Organic Dark', 'Standard Commercial'],
    packagingOptions: ['PP Woven Bag', 'Corrugated Carton', 'Jute Sack'],
    extraAttrLabel: 'Origin / Form (Optional)',
    extraAttrKey: 'gur_origin'
  },
  'default': {
    placeholderVariety: 'e.g., Commercial Variety / Commodity Type',
    processingOptions: ['', 'Standard', 'Sortexed / Cleaned', 'Stone-Ground', 'Machine Washed', 'Refined'],
    gradeOptions: ['', 'Grade A Commercial', 'Premium Export', 'Standard Wholesale'],
    packagingOptions: ['PP Woven Bag', 'Jute Sack', 'Carton', 'Tin', 'Jerrycan'],
    extraAttrLabel: 'Additional Physical Spec Note (Optional)',
    extraAttrKey: 'spec_note'
  }
};

const toDatetimeLocalString = (dateObj) => {
  if (!dateObj) return '';
  const d = new Date(dateObj);
  if (isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

// The E2 supplier SKU repository returns sk.*, product_title and physical pack
// fields; it does NOT expose an invented `sku_title` column.
const supplierSkuDisplayTitle = (sku) => {
  if (!sku) return 'Physical SKU';
  if (sku.sku_title) return sku.sku_title;
  const product = sku.product_title || sku.variety || sku.family_name || 'Supplier Product';
  const quantity = sku.pack_size != null && sku.pack_unit
    ? `${sku.pack_size} ${sku.pack_unit}`
    : '';
  return [product, quantity, sku.packaging_type].filter(Boolean).join(' — ');
};

export const SupplierCatalogPage = () => {
  const { user, isAuthenticated } = useAuth();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState(null);
  const [categories, setCategories] = useState([]);
  const [families, setFamilies] = useState([]);
  const [variants, setVariants] = useState([]);
  const [mySupplierProducts, setMySupplierProducts] = useState([]);
  const [mySupplierSkus, setMySupplierSkus] = useState([]);
  const [myListings, setMyListings] = useState([]);
  const [myPools, setMyPools] = useState([]);
  const [myRequests, setMyRequests] = useState([]);
  const [familyEntitlements, setFamilyEntitlements] = useState(null);
  const [catalogUsage, setCatalogUsage] = useState({
    total_offers: 0,
    active_offers: 0,
    active_distinct_families: 0,
    published_supplier_products: 0,
    published_supplier_skus: 0
  });

  const location = useLocation();

  const resolveTabParam = (rawTab) => {
    if (rawTab === 'browse' || rawTab === 'my-skus') return 'products';
    return ['products', 'offers', 'pools', 'requests', 'archived'].includes(rawTab) ? rawTab : 'products';
  };

  // Active view tab: 'products' | 'offers' | 'pools' | 'requests' | 'archived'
  const [activeTab, setActiveTab] = useState(() => {
    const t = new URLSearchParams(window.location.search).get('tab');
    return resolveTabParam(t);
  });

  useEffect(() => {
    const t = new URLSearchParams(location.search).get('tab');
    if (t) {
      setActiveTab(resolveTabParam(t));
    }
  }, [location.search]);

  // Cascading Selection State
  const [selectedCategoryId, setSelectedCategoryId] = useState('');
  const [selectedFamilyId, setSelectedFamilyId] = useState('');
  const [variantSearch, setVariantSearch] = useState('');

  // Modal A: Create / Edit Supplier-Owned Product (Level 3)
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [editingSupplierProduct, setEditingSupplierProduct] = useState(null);
  const [productSubmitting, setProductSubmitting] = useState(false);
  const [productForm, setProductForm] = useState({
    category_id: '',
    family_id: '',
    is_unbranded: false,
    brand: '',
    variety: '',
    quality_grade: '',
    processing_method: '',
    crop_year: '',
    origin: '',
    description: ''
  });

  // Modal B: Create / Edit Supplier-Owned Physical SKU (Level 4)
  const [skuModalOpen, setSkuModalOpen] = useState(false);
  const [editingSupplierSku, setEditingSupplierSku] = useState(null);
  const [skuSubmitting, setSkuSubmitting] = useState(false);
  const [skuForm, setSkuForm] = useState({
    supplier_product_id: '',
    packaging_type: '',
    pack_size: '',
    pack_unit: 'kg',
    purchasing_unit: '',
    pack_specification: '',
    storage_requirements: '',
    shelf_life_days: ''
  });
  const [confirmPublishSku, setConfirmPublishSku] = useState(null);
  const [confirmArchive, setConfirmArchive] = useState(null);
  const [archiveSubmitting, setArchiveSubmitting] = useState(false);

  // Modal 1: Publish / Edit Commercial Offer against an Approved Variant or Published Supplier SKU
  const [offerModalVariant, setOfferModalVariant] = useState(null);
  const [editingListing, setEditingListing] = useState(null);
  const [offerSubmitting, setOfferSubmitting] = useState(false);
  const [priceHistory, setPriceHistory] = useState(null);
  const [priceHistoryLoading, setPriceHistoryLoading] = useState(false);
  const [offerForm, setOfferForm] = useState({
    base_unit_price: '',
    available_stock: '100',
    buyer_min_qty: '5',
    supplier_min_qty: '20',
    delivery_fee_policy: 'INCLUDED_IN_PRICE',
    fulfilment_lead_time_days: '2',
    notes: ''
  });

  // Modal 2: Submit or Edit Missing Family / Missing Variant Request
  const [requestModalOpen, setRequestModalOpen] = useState(false);
  const [editingRequestId, setEditingRequestId] = useState(null);
  const [requestSubmitting, setRequestSubmitting] = useState(false);
  const [requestForm, setRequestForm] = useState({
    request_type: 'NEW_VARIANT',
    category_id: '',
    family_id: '',
    proposed_family_name: '',
    is_unbranded: false,
    brand: '',
    variety: '',
    crop_year: '2026',
    processing_method: '',
    quality_grade: '',
    packaging_type: 'PP Woven Bag',
    pack_size: '',
    pack_unit: 'kg',
    purchasing_unit: 'bag',
    extra_attribute_value: '',
    supporting_notes: ''
  });

  // Modal 3: Create / Edit Draft Regular Pool & Publish Confirmation Modal
  const [poolModalOpen, setPoolModalOpen] = useState(false);
  const [editingDraftPool, setEditingDraftPool] = useState(null);
  const [poolSubmitting, setPoolSubmitting] = useState(false);
  const [confirmPublishPool, setConfirmPublishPool] = useState(null);
  const [viewingLockedPool, setViewingLockedPool] = useState(null);
  const [poolForm, setPoolForm] = useState({
    supplier_listing_id: '',
    target_qty: '50',
    supplier_min_qty: '20',
    buyer_min_qty: '2',
    max_capacity: '100',
    purchase_increment: '1',
    delivery_type: 'DOORSTEP',
    scheduled_close_at: '',
    promised_delivery_at: '',
    tier1_price: '',
    tier2_price: ''
  });

  // Guided 4-Step Add Product Wizard & My Products Workspace state
  const [selectedProductId, setSelectedProductId] = useState(null);
  const [productSearch, setProductSearch] = useState('');
  const [showApprovedCatalog, setShowApprovedCatalog] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState(1);
  const [wizardSubmitting, setWizardSubmitting] = useState(false);
  const [wizardCreatedSku, setWizardCreatedSku] = useState(null);
  const [wizardFamilySearch, setWizardFamilySearch] = useState('');
  const [wizardCategoryFilter, setWizardCategoryFilter] = useState('ALL');
  const [wizardProductForm, setWizardProductForm] = useState({
    family_id: '',
    is_unbranded: false,
    brand: '',
    variety: '',
    quality_grade: '',
    processing_method: '',
    crop_year: '',
    origin: '',
    description: ''
  });
  const [wizardSkuForm, setWizardSkuForm] = useState({
    packaging_type: 'PP Woven Bag',
    pack_size: '25',
    pack_unit: 'kg',
    purchasing_unit: 'bag',
    pack_specification: '',
    storage_requirements: '',
    shelf_life_days: ''
  });

  const isVerifiedSupplier = profile?.verification_status === 'VERIFIED';

  // Load initial portal data
  const loadPortalData = async () => {
    try {
      setLoading(true);
      const [profRes, catRes, famRes, spRes, skuRes, listRes, poolRes, reqRes, entRes] = await Promise.all([
        supplierApi.getProfile().catch(() => ({ data: { profile: null } })),
        catalogApi.getCategories(),
        catalogApi.getFamilies(),
        catalogApi.getMySupplierProducts().catch(() => ({ data: { products: [] } })),
        catalogApi.getMySupplierSkus().catch(() => ({ data: { skus: [] } })),
        catalogApi.getMyListings().catch(() => ({ data: { listings: [], catalog_usage: {} } })),
        poolsApi.getMyPools().catch(() => ({ data: { pools: [] } })),
        catalogApi.getMyCatalogRequests().catch(() => ({ data: { requests: [], catalog_usage: {} } })),
        supplierApi.getSubscription().catch(() => ({ data: { entitlements: null } }))
      ]);

      const loadedCategories = catRes.data?.categories || [];
      const loadedFamilies = famRes.data?.families || [];

      setProfile(profRes.data?.profile || null);
      setCategories(loadedCategories);
      setFamilies(loadedFamilies);
      setMySupplierProducts(spRes.data?.products || []);
      setMySupplierSkus(skuRes.data?.skus || []);
      setMyListings(listRes.data?.listings || []);
      setMyPools(poolRes.data?.pools || []);
      setMyRequests(reqRes.data?.requests || []);
      setFamilyEntitlements(entRes.data?.entitlements || null);
      setCatalogUsage(listRes.data?.catalog_usage || reqRes.data?.catalog_usage || {
        total_offers: 0,
        active_offers: 0,
        active_distinct_families: 0
      });

      if (loadedCategories.length > 0 && !selectedCategoryId) {
        const defaultCatId = String(loadedCategories[0].id);
        setSelectedCategoryId(defaultCatId);
        const firstFam = loadedFamilies.find(f => String(f.category_id) === defaultCatId);
        if (firstFam) {
          setSelectedFamilyId(String(firstFam.id));
        }
      }
    } catch (err) {
      console.error('Failed to load supplier catalog portal:', err);
      toast.error(err.response?.data?.error?.message || 'Failed to load catalog data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isAuthenticated) {
      navigate('/login?redirect=/supplier/catalog');
      return;
    }
    if (user && !['SUPPLIER', 'SUPER_ADMIN', 'OPERATIONS_ADMIN', 'ADMIN'].includes(user.role)) {
      toast.error('Supplier catalog portal is restricted to supplier accounts.');
      navigate('/profile');
      return;
    }
    loadPortalData();
  }, [isAuthenticated, user, navigate]);

  // Fetch approved variants whenever selectedFamilyId changes
  useEffect(() => {
    if (!selectedFamilyId) {
      setVariants([]);
      return;
    }
    let active = true;
    (async () => {
      try {
        const res = await catalogApi.getFamilyVariants(Number(selectedFamilyId));
        if (active) {
          setVariants(res.data?.variants || []);
        }
      } catch (err) {
        console.error('Error loading variants for family:', err);
      }
    })();
    return () => { active = false; };
  }, [selectedFamilyId]);

  // Dependent Reset Rule: Changing Category resets Family & Variant selection
  const handleSelectCategory = (catIdStr) => {
    setSelectedCategoryId(catIdStr);
    const matchingFamilies = families.filter(f => String(f.category_id) === String(catIdStr));
    if (matchingFamilies.length > 0) {
      setSelectedFamilyId(String(matchingFamilies[0].id));
    } else {
      setSelectedFamilyId('');
      setVariants([]);
    }
  };

  const filteredFamiliesForCategory = useMemo(() => {
    if (!selectedCategoryId) return [];
    return families.filter(f => String(f.category_id) === String(selectedCategoryId));
  }, [families, selectedCategoryId]);

  const currentFamily = useMemo(() => {
    return families.find(f => String(f.id) === String(selectedFamilyId)) || null;
  }, [families, selectedFamilyId]);

  const filteredVariants = useMemo(() => {
    const scoped = user?.role === 'SUPPLIER'
      ? variants.filter(v => Number(v.supplier_id) === Number(user.id))
      : variants;
    if (!variantSearch.trim()) return scoped;
    const q = variantSearch.toLowerCase();
    return scoped.filter(v =>
      (v.variant_title || '').toLowerCase().includes(q) ||
      (v.brand || '').toLowerCase().includes(q) ||
      (v.variety || '').toLowerCase().includes(q) ||
      (v.spec_code || '').toLowerCase().includes(q)
    );
  }, [variants, variantSearch, user]);

  // ---------------------------------------------------------------------------
  // Supplier-Owned Product Handlers (Level 3)
  // ---------------------------------------------------------------------------
  const openCreateSupplierProductModal = () => {
    const catId = selectedCategoryId || (categories[0] ? String(categories[0].id) : '');
    const fams = families.filter(f => String(f.category_id) === String(catId));
    const fam = currentFamily || fams[0] || null;
    setEditingSupplierProduct(null);
    setProductForm({
      category_id: catId,
      family_id: fam ? String(fam.id) : '',
      is_unbranded: false,
      brand: '',
      variety: '',
      quality_grade: '',
      processing_method: '',
      crop_year: '',
      origin: '',
      description: ''
    });
    setProductModalOpen(true);
  };

  const openEditSupplierProductModal = (sp) => {
    setEditingSupplierProduct(sp);
    setProductForm({
      category_id: String(sp.category_id || ''),
      family_id: String(sp.family_id || ''),
      is_unbranded: Boolean(sp.is_unbranded),
      brand: sp.brand || '',
      variety: sp.variety || '',
      quality_grade: sp.quality_grade || '',
      processing_method: sp.processing_method || '',
      crop_year: sp.crop_year || '',
      origin: sp.origin || '',
      description: sp.description || ''
    });
    setProductModalOpen(true);
  };

  const handleSaveSupplierProduct = async (e) => {
    e.preventDefault();
    try {
      setProductSubmitting(true);
      const payload = {
        family_id: Number(productForm.family_id),
        is_unbranded: productForm.is_unbranded,
        brand: productForm.is_unbranded ? null : (productForm.brand.trim() || null),
        variety: productForm.variety.trim(),
        quality_grade: productForm.quality_grade.trim() || null,
        processing_method: productForm.processing_method.trim() || null,
        crop_year: productForm.crop_year.trim() || null,
        origin: productForm.origin.trim() || null,
        description: productForm.description.trim() || null
      };

      if (editingSupplierProduct) {
        await catalogApi.updateSupplierProduct(editingSupplierProduct.id, payload);
        toast.success('Draft supplier product updated!');
      } else {
        await catalogApi.createSupplierProduct(payload);
        toast.success('Supplier product created in DRAFT status!');
      }
      setProductModalOpen(false);
      await loadPortalData();
      setActiveTab('products');
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'Failed to save supplier product.');
    } finally {
      setProductSubmitting(false);
    }
  };

  const openAddProductWizard = (preselectedFamilyId = '') => {
    const defaultFamilyId = preselectedFamilyId
      ? String(preselectedFamilyId)
      : (selectedFamilyId || (families[0]?.id ? String(families[0].id) : ''));
    const fam = families.find((f) => String(f.id) === defaultFamilyId);
    const allowedUnits = Array.isArray(fam?.allowed_pack_units) && fam.allowed_pack_units.length > 0
      ? fam.allowed_pack_units
      : ['kg'];
    setWizardProductForm({
      family_id: defaultFamilyId,
      is_unbranded: false,
      brand: '',
      variety: '',
      quality_grade: '',
      processing_method: '',
      crop_year: '',
      origin: '',
      description: ''
    });
    setWizardSkuForm({
      packaging_type: 'PP Woven Bag',
      pack_size: '25',
      pack_unit: allowedUnits[0] || 'kg',
      purchasing_unit: 'bag',
      pack_specification: '',
      storage_requirements: '',
      shelf_life_days: ''
    });
    setWizardFamilySearch('');
    setWizardCategoryFilter('ALL');
    setWizardCreatedSku(null);
    setWizardStep(preselectedFamilyId ? 2 : 1);
    setWizardOpen(true);
  };

  const handleWizardSubmit = async (shouldPublish = true) => {
    if (!wizardProductForm.family_id || !wizardProductForm.variety.trim()) {
      toast.error('Please choose a product type and enter the variety.');
      return;
    }
    if (!wizardSkuForm.packaging_type.trim() || !wizardSkuForm.pack_size || !wizardSkuForm.purchasing_unit.trim()) {
      toast.error('Please complete the pack size and packaging details.');
      return;
    }
    try {
      setWizardSubmitting(true);
      const prodPayload = {
        family_id: Number(wizardProductForm.family_id),
        is_unbranded: Boolean(wizardProductForm.is_unbranded),
        brand: wizardProductForm.is_unbranded ? null : (wizardProductForm.brand.trim() || null),
        variety: wizardProductForm.variety.trim(),
        quality_grade: wizardProductForm.quality_grade.trim() || null,
        processing_method: wizardProductForm.processing_method.trim() || null,
        crop_year: wizardProductForm.crop_year.trim() || null,
        origin: wizardProductForm.origin.trim() || null,
        description: wizardProductForm.description.trim() || null
      };
      const prodRes = await catalogApi.createSupplierProduct(prodPayload);
      const createdProduct = prodRes?.data?.product || prodRes?.product || prodRes?.data;
      if (!createdProduct?.id) {
        throw new Error('Product was created, but its ID was not returned.');
      }

      const skuPayload = {
        supplier_product_id: Number(createdProduct.id),
        packaging_type: wizardSkuForm.packaging_type.trim(),
        pack_size: Number(wizardSkuForm.pack_size),
        pack_unit: wizardSkuForm.pack_unit,
        purchasing_unit: wizardSkuForm.purchasing_unit.trim(),
        pack_specification: wizardSkuForm.pack_specification.trim() || null,
        storage_requirements: wizardSkuForm.storage_requirements.trim() || null,
        shelf_life_days: wizardSkuForm.shelf_life_days === '' ? null : Number(wizardSkuForm.shelf_life_days)
      };
      const skuRes = await catalogApi.createSupplierSku(skuPayload);
      let finalSku = skuRes?.data?.sku || skuRes?.sku || skuRes?.data;

      if (shouldPublish && finalSku?.id) {
        const pubRes = await catalogApi.publishSupplierSku(finalSku.id);
        finalSku = pubRes?.data?.sku || pubRes?.sku || { ...finalSku, lifecycle_status: 'PUBLISHED' };
        toast.success('Product & pack size published! You can now add your price & stock.');
      } else {
        toast.success('Product & pack size saved as incomplete draft.');
      }

      await loadPortalData();
      setSelectedProductId(createdProduct.id);
      setActiveTab('products');
      setWizardCreatedSku(finalSku);
      setWizardStep(5);
    } catch (err) {
      toast.error(err.response?.data?.error?.message || err.message || 'Failed to save product.');
    } finally {
      setWizardSubmitting(false);
    }
  };

  const handleArchiveSupplierProduct = async (productId) => {
    try {
      await catalogApi.archiveSupplierProduct(productId);
      toast.success('Supplier product archived.');
      await loadPortalData();
      return true;
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'Failed to archive supplier product.');
      return false;
    }
  };

  // ---------------------------------------------------------------------------
  // Supplier-Owned Physical SKU Handlers (Level 4)
  // ---------------------------------------------------------------------------
  const openCreateSkuModal = (sp) => {
    const fam = families.find(f => Number(f.id) === Number(sp.family_id));
    const defaultPackUnit = fam?.allowed_pack_units?.[0] || 'kg';
    setEditingSupplierSku(null);
    setSkuForm({
      supplier_product_id: String(sp.id),
      packaging_type: '',
      pack_size: '',
      pack_unit: defaultPackUnit,
      purchasing_unit: '',
      pack_specification: '',
      storage_requirements: '',
      shelf_life_days: ''
    });
    setSkuModalOpen(true);
  };

  const openEditSkuModal = (sku) => {
    setEditingSupplierSku(sku);
    setSkuForm({
      supplier_product_id: String(sku.supplier_product_id),
      packaging_type: sku.packaging_type || '',
      pack_size: sku.pack_size !== null && sku.pack_size !== undefined ? String(sku.pack_size) : '',
      pack_unit: sku.pack_unit || 'kg',
      purchasing_unit: sku.purchasing_unit || 'bag',
      pack_specification: sku.pack_specification || '',
      storage_requirements: sku.storage_requirements || '',
      shelf_life_days: sku.shelf_life_days == null ? '' : String(sku.shelf_life_days)
    });
    setSkuModalOpen(true);
  };

  const handleSaveSupplierSku = async (e) => {
    e.preventDefault();
    try {
      setSkuSubmitting(true);
      const payload = {
        supplier_product_id: Number(skuForm.supplier_product_id),
        packaging_type: skuForm.packaging_type,
        pack_size: Number(skuForm.pack_size),
        pack_unit: skuForm.pack_unit,
        purchasing_unit: skuForm.purchasing_unit,
        pack_specification: skuForm.pack_specification.trim() || null,
        storage_requirements: skuForm.storage_requirements.trim() || null,
        shelf_life_days: skuForm.shelf_life_days === '' ? null : Number(skuForm.shelf_life_days)
      };
      if (editingSupplierSku) {
        await catalogApi.updateSupplierSku(editingSupplierSku.id, payload);
        toast.success('Draft physical SKU updated!');
      } else {
        await catalogApi.createSupplierSku(payload);
        toast.success('Physical SKU created in DRAFT status!');
      }
      setSkuModalOpen(false);
      await loadPortalData();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'Failed to save physical SKU.');
    } finally {
      setSkuSubmitting(false);
    }
  };

  const handleConfirmPublishSku = async () => {
    if (!confirmPublishSku) return;
    try {
      await catalogApi.publishSupplierSku(confirmPublishSku.id);
      toast.success('Physical SKU published! Physical identity is now permanently locked for commercial listings and pools.');
      setConfirmPublishSku(null);
      await loadPortalData();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'Failed to publish physical SKU.');
    }
  };

  const handleArchiveSku = async (skuId) => {
    try {
      await catalogApi.archiveSupplierSku(skuId);
      toast.success('Physical SKU archived.');
      await loadPortalData();
      return true;
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'Failed to archive SKU.');
      return false;
    }
  };

  const handleConfirmArchive = async () => {
    if (!confirmArchive || archiveSubmitting) return;
    setArchiveSubmitting(true);
    try {
      const ok = confirmArchive.kind === 'product'
        ? await handleArchiveSupplierProduct(confirmArchive.id)
        : await handleArchiveSku(confirmArchive.id);
      if (ok) setConfirmArchive(null);
    } finally {
      setArchiveSubmitting(false);
    }
  };

  const handleRestoreSupplierProduct = async (productId) => {
    try {
      await catalogApi.restoreSupplierProduct(productId);
      toast.success('Supplier product restored to published status.');
      await loadPortalData();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'Failed to restore supplier product.');
    }
  };

  const handleRestoreSku = async (skuOrId) => {
    const skuId = typeof skuOrId === 'object' ? skuOrId.id : skuOrId;
    const skuObj = typeof skuOrId === 'object' ? skuOrId : mySupplierSkus.find((s) => s.id === skuId);
    try {
      if (skuObj?.supplier_product_id && archivedProducts.some((p) => Number(p.id) === Number(skuObj.supplier_product_id))) {
        await catalogApi.restoreSupplierProduct(skuObj.supplier_product_id);
      }
      await catalogApi.restoreSupplierSku(skuId);
      toast.success('Physical SKU restored to published status.');
      await loadPortalData();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'Failed to restore physical SKU.');
    }
  };

  const handleRestoreListing = async (listingOrId, targetStatus = 'PAUSED') => {
    const listingId = typeof listingOrId === 'object' ? listingOrId.id : listingOrId;
    const listingObj = typeof listingOrId === 'object' ? listingOrId : myListings.find((l) => l.id === listingId);
    try {
      if (listingObj?.supplier_product_id && archivedProducts.some((p) => Number(p.id) === Number(listingObj.supplier_product_id))) {
        await catalogApi.restoreSupplierProduct(listingObj.supplier_product_id);
      }
      if (listingObj?.supplier_sku_id && archivedSkus.some((s) => Number(s.id) === Number(listingObj.supplier_sku_id))) {
        await catalogApi.restoreSupplierSku(listingObj.supplier_sku_id);
      }
      await productsApi.restoreListing(listingId, targetStatus);
      toast.success(`Commercial offer restored (${targetStatus === 'ACTIVE' ? 'Active' : 'Paused'}).`);
      await loadPortalData();
    } catch (err) {
      console.error('[SupplierCatalog] Restore listing error:', err);
      toast.error(err.response?.data?.error?.message || err.response?.data?.message || err.message || 'Failed to restore commercial offer.');
    }
  };

  const archivedProducts = mySupplierProducts.filter((p) => p.status === 'ARCHIVED');
  const archivedSkus = mySupplierSkus.filter((s) => s.status === 'ARCHIVED');
  const archivedListings = myListings.filter((l) => l.status === 'ARCHIVED');
  const totalArchivedCount = archivedProducts.length + archivedSkus.length + archivedListings.length;

  // ---------------------------------------------------------------------------
  // Catalog Request Modal Helpers
  // ---------------------------------------------------------------------------
  const modalSelectedFamily = useMemo(() => {
    return families.find(f => String(f.id) === String(requestForm.family_id)) || null;
  }, [families, requestForm.family_id]);

  const modalHints = useMemo(() => {
    const slug = modalSelectedFamily?.slug || 'default';
    return FAMILY_ATTRIBUTE_HINTS[slug] || FAMILY_ATTRIBUTE_HINTS['default'];
  }, [modalSelectedFamily]);

  const modalFamiliesForCategory = useMemo(() => {
    if (!requestForm.category_id) return [];
    return families.filter(f => String(f.category_id) === String(requestForm.category_id));
  }, [families, requestForm.category_id]);

  const handleRequestCategoryChange = (newCatId) => {
    const fams = families.filter(f => String(f.category_id) === String(newCatId));
    const defaultFam = fams[0] || null;
    const defaultUnit = defaultFam?.allowed_pack_units?.[0] || 'kg';
    const defaultPurchUnit = defaultFam?.allowed_purchasing_units?.[0] || 'bag';
    const hints = FAMILY_ATTRIBUTE_HINTS[defaultFam?.slug || 'default'] || FAMILY_ATTRIBUTE_HINTS['default'];

    setRequestForm(prev => ({
      ...prev,
      category_id: String(newCatId),
      family_id: defaultFam ? String(defaultFam.id) : '',
      variety: '',
      processing_method: '',
      quality_grade: '',
      packaging_type: hints.packagingOptions[0] || 'PP Woven Bag',
      pack_unit: defaultUnit,
      purchasing_unit: defaultPurchUnit,
      extra_attribute_value: ''
    }));
  };

  const handleRequestFamilyChange = (newFamId) => {
    const fam = families.find(f => String(f.id) === String(newFamId)) || null;
    const defaultUnit = fam?.allowed_pack_units?.[0] || 'kg';
    const defaultPurchUnit = fam?.allowed_purchasing_units?.[0] || 'bag';
    const hints = FAMILY_ATTRIBUTE_HINTS[fam?.slug || 'default'] || FAMILY_ATTRIBUTE_HINTS['default'];

    setRequestForm(prev => ({
      ...prev,
      family_id: String(newFamId),
      variety: '',
      processing_method: '',
      quality_grade: '',
      packaging_type: hints.packagingOptions[0] || 'PP Woven Bag',
      pack_unit: defaultUnit,
      purchasing_unit: defaultPurchUnit,
      extra_attribute_value: ''
    }));
  };

  const openNewRequestModal = (type = 'NEW_FAMILY') => {
    const catId = selectedCategoryId || (categories[0] ? String(categories[0].id) : '');
    const fams = families.filter(f => String(f.category_id) === String(catId));
    const fam = currentFamily || fams[0] || null;
    const defaultUnit = fam?.allowed_pack_units?.[0] || 'kg';
    const defaultPurchUnit = fam?.allowed_purchasing_units?.[0] || 'bag';
    const hints = FAMILY_ATTRIBUTE_HINTS[fam?.slug || 'default'] || FAMILY_ATTRIBUTE_HINTS['default'];

    setEditingRequestId(null);
    setRequestForm({
      request_type: type,
      category_id: catId,
      family_id: fam ? String(fam.id) : '',
      proposed_family_name: '',
      is_unbranded: false,
      brand: '',
      variety: '',
      crop_year: '2026',
      processing_method: '',
      quality_grade: '',
      packaging_type: hints.packagingOptions[0] || 'PP Woven Bag',
      pack_size: defaultUnit === 'L' ? '16' : '25',
      pack_unit: defaultUnit,
      purchasing_unit: defaultPurchUnit,
      extra_attribute_value: '',
      supporting_notes: ''
    });
    setRequestModalOpen(true);
  };

  const openEditRequestModal = (reqItem) => {
    setEditingRequestId(reqItem.id);
    const attrs = reqItem.spec_attributes || {};
    const firstAttrVal = Object.values(attrs)[0] || '';

    setRequestForm({
      request_type: reqItem.request_type,
      category_id: String(reqItem.category_id || ''),
      family_id: reqItem.family_id ? String(reqItem.family_id) : '',
      proposed_family_name: reqItem.proposed_family_name || '',
      is_unbranded: !reqItem.brand,
      brand: reqItem.brand || '',
      variety: reqItem.variety || '',
      crop_year: reqItem.crop_year || '2026',
      processing_method: reqItem.processing_method || '',
      quality_grade: reqItem.quality_grade || '',
      packaging_type: reqItem.packaging_type || 'PP Woven Bag',
      pack_size: reqItem.pack_size ? String(reqItem.pack_size) : '',
      pack_unit: reqItem.pack_unit || 'kg',
      purchasing_unit: reqItem.purchasing_unit || 'bag',
      extra_attribute_value: String(firstAttrVal),
      supporting_notes: reqItem.supporting_notes || ''
    });
    setRequestModalOpen(true);
  };

  const handleSubmitCatalogRequest = async (saveAsDraft = false) => {
    try {
      setRequestSubmitting(true);

      const payload = {
        request_type: requestForm.request_type,
        category_id: Number(requestForm.category_id),
        supporting_notes: requestForm.supporting_notes,
        save_as_draft: saveAsDraft
      };

      if (requestForm.request_type === 'NEW_FAMILY') {
        payload.proposed_family_name = requestForm.proposed_family_name;
      } else {
        payload.family_id = Number(requestForm.family_id);
        payload.is_unbranded = requestForm.is_unbranded;
        payload.brand = requestForm.is_unbranded ? null : (requestForm.brand.trim() || null);
        payload.variety = requestForm.variety;
        payload.crop_year = requestForm.crop_year;
        payload.processing_method = requestForm.processing_method || null;
        payload.quality_grade = requestForm.quality_grade || null;
        payload.packaging_type = requestForm.packaging_type;
        payload.pack_size = requestForm.pack_size;
        payload.pack_unit = requestForm.pack_unit;
        payload.purchasing_unit = requestForm.purchasing_unit;

        if (requestForm.extra_attribute_value.trim()) {
          payload.spec_attributes = {
            [modalHints.extraAttrKey]: requestForm.extra_attribute_value.trim()
          };
        }
      }

      if (editingRequestId) {
        await catalogApi.updateCatalogRequest(editingRequestId, payload);
        toast.success(saveAsDraft ? 'Draft request updated.' : 'Catalog request resubmitted for review!');
      } else {
        await catalogApi.createCatalogRequest(payload);
        toast.success(saveAsDraft ? 'Request saved as draft.' : 'Catalog request submitted to Admin Moderation Queue!');
      }

      setRequestModalOpen(false);
      setEditingRequestId(null);
      await loadPortalData();
      setActiveTab('requests');
    } catch (err) {
      const msg = err.response?.data?.error?.message || err.message || 'Failed to submit catalog request.';
      toast.error(msg);
    } finally {
      setRequestSubmitting(false);
    }
  };

  // ---------------------------------------------------------------------------
  // Commercial Offer Handlers (Level 5)
  // ---------------------------------------------------------------------------
  const openCreateOfferModal = (variantOrSku) => {
    if (!isVerifiedSupplier) {
      toast.warning('Only VERIFIED suppliers can publish active commercial offers.');
      return;
    }
    const specId = variantOrSku.linked_spec_id || variantOrSku.id;
    const existingOffer = myListings.find(l => Number(l.product_spec_id) === Number(specId));
    if (existingOffer) {
      setEditingListing(existingOffer);
      setOfferModalVariant(variantOrSku);
      setOfferForm({
        base_unit_price: String(existingOffer.base_unit_price || ''),
        available_stock: String(existingOffer.available_stock || '100'),
        buyer_min_qty: String(existingOffer.buyer_min_qty || '5'),
        supplier_min_qty: String(existingOffer.supplier_min_qty || '20'),
        delivery_fee_policy: existingOffer.delivery_fee_policy || 'INCLUDED_IN_PRICE',
        fulfilment_lead_time_days: String(existingOffer.fulfilment_lead_time_days || '2'),
        notes: existingOffer.notes || ''
      });
    } else {
      setEditingListing(null);
      setOfferModalVariant(variantOrSku);
      setOfferForm({
        base_unit_price: '',
        available_stock: '100',
        buyer_min_qty: '5',
        supplier_min_qty: '20',
        delivery_fee_policy: 'INCLUDED_IN_PRICE',
        fulfilment_lead_time_days: '2',
        notes: ''
      });
    }
  };

  const handleSaveOffer = async (e) => {
    e.preventDefault();
    if (!offerModalVariant) return;
    try {
      setOfferSubmitting(true);
      const payload = {
        product_spec_id: offerModalVariant.linked_spec_id || offerModalVariant.id,
        supplier_sku_id: offerModalVariant.sku_code ? offerModalVariant.id : undefined,
        // Preserve exact typed decimal strings for the B3 MySQL money contract.
        base_unit_price: offerForm.base_unit_price.trim(),
        available_stock: offerForm.available_stock.trim(),
        buyer_min_qty: offerForm.buyer_min_qty.trim(),
        supplier_min_qty: offerForm.supplier_min_qty.trim(),
        delivery_fee_policy: offerForm.delivery_fee_policy,
        fulfilment_lead_time_days: Number(offerForm.fulfilment_lead_time_days),
        notes: offerForm.notes
      };

      if (editingListing) {
        const { product_spec_id, supplier_sku_id, ...commercialChanges } = payload;
        await catalogApi.updateSupplierListing(editingListing.id, {
          ...commercialChanges,
          price_change_reason: 'Updated via Supplier Catalog Portal'
        });
        toast.success('Commercial offer updated successfully!');
      } else {
        await catalogApi.createSupplierListing(payload);
        toast.success('Commercial offer published!');
      }

      setOfferModalVariant(null);
      setEditingListing(null);
      await loadPortalData();
    } catch (err) {
      const msg = err.response?.data?.error?.message || err.message || 'Failed to save commercial offer.';
      toast.error(msg);
    } finally {
      setOfferSubmitting(false);
    }
  };

  const handleViewPriceHistory = async (listing) => {
    setPriceHistoryLoading(true);
    try {
      const response = await catalogApi.getSupplierListingPriceHistory(listing.id);
      setPriceHistory({ listing, entries: response.data?.history || [] });
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'Unable to load supplier price history.');
    } finally {
      setPriceHistoryLoading(false);
    }
  };

  const handleToggleListingStatus = async (listing) => {
    const nextStatus = listing.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
    try {
      await catalogApi.updateSupplierListingStatus(listing.id, nextStatus);
      toast.success(`Offer status changed to ${nextStatus}.`);
      await loadPortalData();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'Failed to update offer status.');
    }
  };

  // ---------------------------------------------------------------------------
  // Regular Pool Draft Creation, Editing & Publishing (Level 6 — Rules P1–P12)
  // ---------------------------------------------------------------------------
  // Unified supplier Pool Management is the sole new creation/editing UI.
  const openCreatePoolModal = (listing) =>
    navigate(`/supplier/pools?create=1&type=regular${listing?.id?`&listing=${listing.id}`:''}`);
  const openEditDraftPoolModal = (pool) =>
    navigate(`/supplier/pools?edit=REGULAR:${pool.id}`);

  // Real-time 24–72 hour Delivery SLA calculation for UI validation
  const poolSlaStatus = useMemo(() => {
    if (!poolForm.scheduled_close_at || !poolForm.promised_delivery_at) {
      return { valid: false, message: 'Both participation close and promised delivery timestamps are required.' };
    }
    const closeDate = new Date(poolForm.scheduled_close_at);
    const delivDate = new Date(poolForm.promised_delivery_at);
    const diffHours = (delivDate.getTime() - closeDate.getTime()) / (3600 * 1000);
    if (diffHours <= 0) {
      return { valid: false, diffHours, message: 'Promised delivery must be after pool participation cutoff.' };
    }
    if (diffHours < 24) {
      return { valid: false, diffHours, message: `Too early (${diffHours.toFixed(1)}h after close). Minimum SLA is 24 hours (1 day).` };
    }
    if (diffHours > 72) {
      return { valid: false, diffHours, message: `Too late (${diffHours.toFixed(1)}h after close). Maximum SLA is 72 hours (3 days).` };
    }
    return { valid: true, diffHours, message: `Valid SLA: +${diffHours.toFixed(1)} hours (${(diffHours / 24).toFixed(1)} days) after pool close.` };
  }, [poolForm.scheduled_close_at, poolForm.promised_delivery_at]);

  const handleSaveDraftPool = async (e) => {
    e.preventDefault();
    if (!poolSlaStatus.valid) {
      toast.error(poolSlaStatus.message);
      return;
    }
    try {
      setPoolSubmitting(true);
      const selectedListing = myListings.find(l => String(l.id) === String(poolForm.supplier_listing_id));
      const targetQty = Number(poolForm.target_qty);
      const suppMin = Number(poolForm.supplier_min_qty);
      const maxCap = Number(poolForm.max_capacity);
      const increment = Number(poolForm.purchase_increment);
      const unit = selectedListing?.pricing_unit || 'bag';
      const decimalValues = [poolForm.target_qty, poolForm.supplier_min_qty, poolForm.buyer_min_qty,
        poolForm.max_capacity, poolForm.purchase_increment, poolForm.tier1_price,
        ...(poolForm.tier2_price ? [poolForm.tier2_price] : [])];
      if (!selectedListing || selectedListing.status !== 'ACTIVE' ||
          decimalValues.some(v => !/^\d+(?:\.\d{1,4})?$/.test(String(v).trim())) ||
          !Number.isFinite(targetQty) || !Number.isFinite(suppMin) ||
          !Number.isFinite(maxCap) || !Number.isFinite(increment) ||
          targetQty < suppMin || maxCap < targetQty || increment <= 0) {
        toast.error('Choose an active offer and enter valid quantities, prices and purchase increments (maximum four decimals).');
        return;
      }

      const tiers = [];
      if (poolForm.tier1_price) {
        if (poolForm.tier2_price && Number(poolForm.tier2_price) < Number(poolForm.tier1_price) && targetQty > suppMin) {
          const firstTierMax = ((Math.round(targetQty * 10000) - Math.round(increment * 10000)) / 10000).toFixed(4);
          if (Number(firstTierMax) < suppMin) {
            toast.error('First pricing tier must cover the supplier minimum before the discount threshold.');
            return;
          }
          tiers.push({ min_qty: poolForm.supplier_min_qty, max_qty: firstTierMax, price_per_unit: poolForm.tier1_price, pricing_unit: unit });
          tiers.push({ min_qty: poolForm.target_qty, max_qty: poolForm.max_capacity, price_per_unit: poolForm.tier2_price, pricing_unit: unit });
        } else {
          tiers.push({ min_qty: poolForm.supplier_min_qty, max_qty: poolForm.max_capacity, price_per_unit: poolForm.tier1_price, pricing_unit: unit });
        }
      }

      const payload = {
        product_id: selectedListing?.product_id,
        product_spec_id: selectedListing?.product_spec_id,
        supplier_sku_id: selectedListing?.supplier_sku_id || undefined,
        supplier_listing_id: Number(poolForm.supplier_listing_id),
        target_qty: poolForm.target_qty,
        supplier_min_qty: poolForm.supplier_min_qty,
        buyer_min_qty: poolForm.buyer_min_qty,
        max_capacity: poolForm.max_capacity,
        purchase_increment: poolForm.purchase_increment,
        pool_unit: unit,
        delivery_type: poolForm.delivery_type,
        scheduled_close_at: new Date(poolForm.scheduled_close_at).toISOString(),
        promised_delivery_at: new Date(poolForm.promised_delivery_at).toISOString(),
        price_tiers: tiers
      };

      if (editingDraftPool) {
        await poolsApi.updateDraftPool(editingDraftPool.id, payload);
        toast.success('Draft Regular Pool updated!');
      } else {
        await poolsApi.createPool(payload);
        toast.success('Draft Regular Pool created!');
      }
      setPoolModalOpen(false);
      await loadPortalData();
      setActiveTab('pools');
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'Failed to save draft pool.');
    } finally {
      setPoolSubmitting(false);
    }
  };

  const handleConfirmPublishPool = async () => {
    if (!confirmPublishPool) return;
    try {
      await poolsApi.publishPool(confirmPublishPool.id, {
        promised_delivery_at: confirmPublishPool.promised_delivery_at
      });
      toast.success('Regular Pool published! Commercial terms and 1–3 day delivery promise are now permanently locked.');
      setConfirmPublishPool(null);
      await loadPortalData();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'Failed to publish pool.');
    }
  };

  if (loading) {
    return (
      <AppShell title="Supplier Catalog & Offers">
        <div className="max-w-6xl mx-auto space-y-6">
          <Skeleton className="h-32 w-full rounded-2xl" />
          <Skeleton className="h-96 w-full rounded-2xl" />
        </div>
      </AppShell>
    );
  }

  const activeFamiliesCount = familyEntitlements?.active_families_count ?? catalogUsage.active_distinct_families ?? 0;
  const maxAllowedFamilies = familyEntitlements?.max_allowed_families ?? (profile?.subscription_plan === 'BUSINESS' ? 25 : profile?.subscription_plan === 'GROWTH' ? 13 : 4);
  const familyQuotaPct = maxAllowedFamilies > 0 ? Math.min(100, Math.round((activeFamiliesCount / maxAllowedFamilies) * 100)) : 0;

  return (
    <AppShell title="My Business Catalog">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Top Header Banner */}
        <Card className="p-5 sm:p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl">
          <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-5">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <Link
                  to="/supplier/profile"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Business Profile
                </Link>
                <SupplierVerificationBadge
                  status={profile?.verification_status}
                  level={profile?.verification_level}
                  size="sm"
                />
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                  {profile?.subscription_plan || 'STARTER'} Plan
                </span>
              </div>
              <h1 className="font-display text-xl sm:text-2xl font-bold text-[var(--text-primary)]">
                My Business Catalog
              </h1>
              <p className="text-xs sm:text-sm text-[var(--text-secondary)] max-w-2xl">
                Add your wholesale products and pack sizes, set live prices and stock, and launch buying pools for Lahore buyers.
              </p>
            </div>

            {/* Quota Progress, Counts & Primary Actions */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full lg:w-auto">
              <div className="px-4 py-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] min-w-[210px] space-y-1.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[10px] font-semibold text-[var(--text-muted)] uppercase tracking-wider">
                    Product Family Quota
                  </span>
                  <span className="text-xs font-bold tabular-nums text-[var(--text-primary)]">
                    {activeFamiliesCount} / {maxAllowedFamilies}
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      familyQuotaPct >= 90 ? 'bg-amber-500' : 'bg-[var(--brand-accent)]'
                    }`}
                    style={{ width: `${familyQuotaPct}%` }}
                  />
                </div>
                <p className="text-[10px] text-[var(--text-muted)] leading-snug">
                  Counts active product families, not individual pack sizes.
                </p>
              </div>

              <div className="flex items-center gap-2.5">
                <div className="px-3.5 py-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-center min-w-[74px]">
                  <span className="text-[10px] text-[var(--text-muted)] block uppercase tracking-wider">Products</span>
                  <span className="text-sm font-bold tabular-nums text-[var(--text-primary)]">
                    {mySupplierProducts.length}
                  </span>
                </div>
                <div className="px-3.5 py-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-center min-w-[74px]">
                  <span className="text-[10px] text-[var(--text-muted)] block uppercase tracking-wider">Packs</span>
                  <span className="text-sm font-bold tabular-nums text-[var(--text-primary)]">
                    {mySupplierSkus.length}
                  </span>
                </div>
                <Button
                  size="sm"
                  icon={Plus}
                  onClick={() => openAddProductWizard()}
                  className="text-xs whitespace-nowrap shrink-0 h-10 px-4"
                >
                  Add Product
                </Button>
              </div>
            </div>
          </div>
        </Card>

        {/* Navigation Tabs (5 Intuitive Sections) */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
          <div className="flex flex-wrap items-center gap-2">
            {[
              { id: 'products', icon: Package, label: 'My Products', count: mySupplierProducts.length },
              { id: 'offers', icon: Tag, label: 'My Offers', count: myListings.length },
              { id: 'pools', icon: Truck, label: 'My Pools', count: myPools.length },
              { id: 'requests', icon: FileText, label: 'Requests', count: myRequests.length },
              { id: 'archived', icon: Archive, label: 'Archived', count: totalArchivedCount },
            ].map((tab) => {
              const IconComp = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-all inline-flex items-center gap-2 leading-none whitespace-nowrap cursor-pointer ${
                    isActive
                      ? 'bg-[var(--brand-accent)] text-[var(--text-on-champagne)] shadow-xs'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <IconComp className="w-3.5 h-3.5 shrink-0" />
                  <span>{tab.label}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold tabular-nums leading-none ${
                      isActive
                        ? 'bg-black/15 text-[var(--text-on-champagne)]'
                        : 'bg-[var(--bg-elevated)] text-[var(--text-muted)] border border-[var(--border-subtle)]'
                    }`}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={loadPortalData}
            className="miljor-btn-primary h-9 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 leading-none whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 shrink-0" />
            <span>Refresh</span>
          </button>
        </div>

        {/* TAB 1: MY PRODUCTS (Primary Supplier Workspace + Integrated Approved Catalog Discovery) */}
        {activeTab === 'products' && (
          <div className="space-y-5">
            <Card className="p-5 sm:p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-5">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
                <div>
                  <h2 className="text-lg font-bold text-[var(--text-primary)]">
                    My Products &amp; Pack Sizes
                  </h2>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Select any product to view its pack sizes, publish ready packs, or set price and stock.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    icon={Layers}
                    onClick={() => setShowApprovedCatalog((prev) => !prev)}
                    className="text-xs whitespace-nowrap"
                  >
                    {showApprovedCatalog ? 'Hide Approved Catalog' : 'Browse Approved Catalog'}
                  </Button>
                  <Button
                    size="sm"
                    icon={Plus}
                    onClick={() => openAddProductWizard()}
                    className="text-xs whitespace-nowrap"
                  >
                    Add Product
                  </Button>
                </div>
              </div>

              {/* Search My Products */}
              {mySupplierProducts.length > 0 && (
                <div className="relative">
                  <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    placeholder="Search your products by name, brand, variety, or category..."
                    className="w-full pl-9 pr-4 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                  />
                </div>
              )}

              {mySupplierProducts.length === 0 ? (
                <div className="p-8 rounded-2xl bg-[var(--bg-elevated)] border border-dashed border-[var(--border-subtle)] text-center space-y-3">
                  <Package className="w-9 h-9 text-[var(--brand-accent)] mx-auto" />
                  <p className="text-sm font-bold text-[var(--text-primary)]">Start Your Business Catalog</p>
                  <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
                    Add your first product in 4 simple steps — pick a product type, enter your brand or commodity details, add a pack size, and set your wholesale price.
                  </p>
                  <Button size="sm" icon={Plus} onClick={() => openAddProductWizard()}>
                    Add Your First Product
                  </Button>
                </div>
              ) : (
                <div className="space-y-3">
                  {mySupplierProducts
                    .filter((sp) => {
                      const q = productSearch.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        (sp.title || '').toLowerCase().includes(q) ||
                        (sp.variety || '').toLowerCase().includes(q) ||
                        (sp.brand || '').toLowerCase().includes(q) ||
                        (sp.family_name || '').toLowerCase().includes(q) ||
                        (sp.category_name || '').toLowerCase().includes(q)
                      );
                    })
                    .map((sp) => {
                      const productSkus = mySupplierSkus.filter((s) => Number(s.supplier_product_id) === Number(sp.id));
                      const activeOfferCount = productSkus.filter((sku) => {
                        const specId = sku.linked_spec_id || sku.id;
                        return myListings.some((l) => Number(l.product_spec_id) === Number(specId) && l.status === 'ACTIVE');
                      }).length;
                      const anyOfferCount = productSkus.filter((sku) => {
                        const specId = sku.linked_spec_id || sku.id;
                        return myListings.some((l) => Number(l.product_spec_id) === Number(specId));
                      }).length;

                      const hasPublishedPack = productSkus.some((s) => s.status === 'PUBLISHED');
                      const statusLabel = sp.status === 'ARCHIVED'
                        ? 'Archived'
                        : (sp.status === 'PUBLISHED' || hasPublishedPack)
                        ? 'Ready'
                        : 'Incomplete';

                      let nextActionText = '';
                      if (sp.status === 'ARCHIVED') {
                        nextActionText = 'Restore to sell again';
                      } else if (productSkus.length === 0) {
                        nextActionText = 'Next: Add a pack size';
                      } else if (!hasPublishedPack) {
                        nextActionText = 'Next: Publish a pack size';
                      } else if (anyOfferCount === 0) {
                        nextActionText = 'Next: Add price & stock';
                      } else if (activeOfferCount === 0) {
                        nextActionText = 'Activate an offer to sell';
                      } else {
                        nextActionText = 'Live & ready for pools';
                      }

                      const isExpanded = Number(selectedProductId) === Number(sp.id);

                      return (
                        <div
                          key={sp.id}
                          className={`rounded-2xl border transition-all ${
                            isExpanded
                              ? 'bg-[var(--bg-elevated)] border-[var(--brand-accent)]/60 shadow-xs'
                              : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] hover:border-[var(--brand-accent)]/40'
                          }`}
                        >
                          {/* Product Summary Row */}
                          <div className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                            <button
                              type="button"
                              onClick={() => setSelectedProductId(isExpanded ? null : sp.id)}
                              className="flex-1 text-left space-y-1.5 cursor-pointer"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 ${
                                  statusLabel === 'Ready'
                                    ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                    : statusLabel === 'Archived'
                                    ? 'bg-stone-500/15 text-stone-500'
                                    : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                }`}>
                                  {statusLabel === 'Ready' ? <CheckCircle2 className="w-3 h-3" /> : statusLabel === 'Incomplete' ? <Clock className="w-3 h-3" /> : <Archive className="w-3 h-3" />}
                                  {statusLabel}
                                </span>
                                <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                                  {sp.category_name} → {sp.family_name}
                                </span>
                                <span className="text-[11px] text-[var(--text-muted)]">
                                  {nextActionText}
                                </span>
                              </div>

                              <div className="flex items-center gap-2">
                                <h3 className="text-sm sm:text-base font-bold text-[var(--text-primary)]">
                                  {sp.title || sp.variety}
                                </h3>
                                {isExpanded ? (
                                  <ChevronDown className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                                ) : (
                                  <ChevronRight className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]">
                                <span><strong>Brand:</strong> {sp.is_unbranded || !sp.brand ? 'Unbranded / Mill-Direct' : sp.brand}</span>
                                <span><strong>Variety:</strong> {sp.variety}</span>
                                {sp.quality_grade && <span><strong>Grade:</strong> {sp.quality_grade}</span>}
                                <span><strong>Pack Sizes:</strong> {productSkus.length}</span>
                                <span><strong>Active Offers:</strong> {activeOfferCount}</span>
                              </div>
                            </button>

                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => setSelectedProductId(isExpanded ? null : sp.id)}
                                className="text-xs whitespace-nowrap"
                              >
                                {isExpanded ? 'Hide Packs' : `View Packs (${productSkus.length})`}
                              </Button>
                              {sp.status === 'DRAFT' && (
                                <Button size="sm" variant="outline" icon={Edit3} className="whitespace-nowrap" onClick={() => openEditSupplierProductModal(sp)}>
                                  Edit Draft
                                </Button>
                              )}
                              {sp.status !== 'ARCHIVED' && (
                                <Button size="sm" icon={Plus} className="whitespace-nowrap" onClick={() => { setSelectedProductId(sp.id); openCreateSkuModal(sp); }}>
                                  Add Pack Size
                                </Button>
                              )}
                              {sp.status !== 'ARCHIVED' && (
                                <Button size="sm" variant="outline" icon={Archive} className="whitespace-nowrap" onClick={() => setConfirmArchive({ kind: 'product', id: sp.id, title: sp.title || sp.variety })}>
                                  Archive
                                </Button>
                              )}
                              {sp.status === 'ARCHIVED' && (
                                <Button size="sm" variant="outline" icon={RotateCcw} className="whitespace-nowrap" onClick={() => handleRestoreSupplierProduct(sp.id)}>
                                  Restore
                                </Button>
                              )}
                            </div>
                          </div>

                          {/* Expanded Pack Size Detail View */}
                          {isExpanded && (
                            <div className="px-4 pb-4 pt-2 border-t border-[var(--border-subtle)] space-y-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-[var(--text-secondary)]">
                                  Pack Sizes for {sp.title || sp.variety}
                                </span>
                                {sp.status !== 'ARCHIVED' && (
                                  <button
                                    type="button"
                                    onClick={() => openCreateSkuModal(sp)}
                                    className="text-xs font-semibold text-[var(--brand-accent)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Plus className="w-3.5 h-3.5" />
                                    Add Another Pack Size
                                  </button>
                                )}
                              </div>

                              {productSkus.length === 0 ? (
                                <div className="p-4 rounded-xl bg-[var(--bg-card)] border border-dashed border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                  <span>No pack sizes added yet (for example: 25 kg bag or 50 kg bag).</span>
                                  {sp.status !== 'ARCHIVED' && (
                                    <Button size="sm" icon={Plus} onClick={() => openCreateSkuModal(sp)}>
                                      Add Pack Size
                                    </Button>
                                  )}
                                </div>
                              ) : (
                                <div className="space-y-2.5">
                                  {productSkus.map((sku) => {
                                    const specId = sku.linked_spec_id || sku.id;
                                    const linkedOffer = myListings.find((l) => Number(l.product_spec_id) === Number(specId));
                                    const packStatusLabel = sku.status === 'PUBLISHED'
                                      ? 'Ready'
                                      : sku.status === 'ARCHIVED'
                                      ? 'Archived'
                                      : 'Incomplete';

                                    return (
                                      <div
                                        key={sku.id}
                                        className="p-3.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                                      >
                                        <div className="space-y-1">
                                          <div className="flex flex-wrap items-center gap-2">
                                            <span className="text-xs sm:text-sm font-bold text-[var(--text-primary)]">
                                              {sku.pack_size} {sku.pack_unit} {sku.purchasing_unit} ({sku.packaging_type})
                                            </span>
                                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full inline-flex items-center gap-1 ${
                                              sku.status === 'PUBLISHED'
                                                ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                                : sku.status === 'ARCHIVED'
                                                ? 'bg-stone-500/15 text-stone-500'
                                                : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                            }`}>
                                              {sku.status === 'PUBLISHED' && <Lock className="w-2.5 h-2.5" />}
                                              {packStatusLabel}
                                            </span>
                                            {linkedOffer && (
                                              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-primary)]">
                                                PKR {Number(linkedOffer.base_unit_price).toLocaleString()} · {linkedOffer.available_stock} in stock ({linkedOffer.status})
                                              </span>
                                            )}
                                          </div>
                                          {sku.status === 'PUBLISHED' && (
                                            <p className="text-[11px] text-[var(--text-muted)] flex items-start gap-1.5">
                                              <Lock className="w-3 h-3 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
                                              <span>Pack details are locked because buyers may already have ordered this product. You can still update its price and stock.</span>
                                            </p>
                                          )}
                                        </div>

                                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                                          {sku.status === 'DRAFT' && (
                                            <>
                                              <Button size="sm" variant="outline" icon={Edit3} className="whitespace-nowrap" onClick={() => openEditSkuModal(sku)}>
                                                Edit Pack
                                              </Button>
                                              <Button size="sm" icon={Lock} className="whitespace-nowrap" onClick={() => setConfirmPublishSku(sku)}>
                                                Publish &amp; Lock
                                              </Button>
                                            </>
                                          )}
                                          {sku.status === 'PUBLISHED' && (
                                            <Button size="sm" icon={Tag} className="whitespace-nowrap" onClick={() => openCreateOfferModal(sku)}>
                                              Manage Price &amp; Stock
                                            </Button>
                                          )}
                                          {sku.status !== 'ARCHIVED' && (
                                            <Button size="sm" variant="outline" icon={Archive} className="whitespace-nowrap" onClick={() => setConfirmArchive({ kind: 'sku', id: sku.id, title: supplierSkuDisplayTitle(sku) })}>
                                              Archive
                                            </Button>
                                          )}
                                          {sku.status === 'ARCHIVED' && (
                                            <Button size="sm" variant="outline" icon={RotateCcw} className="whitespace-nowrap" onClick={() => handleRestoreSku(sku.id)}>
                                              Restore
                                            </Button>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              )}
            </Card>

            {/* Collapsible Approved MilJor Catalog Discovery */}
            {showApprovedCatalog && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-4 space-y-4">
                  <Card className="p-4 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-3">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                      Approved Categories ({categories.length})
                    </span>
                    <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                      {categories.map((cat) => {
                        const isSelected = String(cat.id) === String(selectedCategoryId);
                        return (
                          <button
                            key={cat.id}
                            type="button"
                            onClick={() => handleSelectCategory(String(cat.id))}
                            className={`w-full text-left px-3 py-2.5 rounded-xl border text-xs transition-all flex items-center justify-between cursor-pointer ${
                              isSelected
                                ? 'bg-[var(--brand-accent)] border-[var(--brand-accent)] text-[var(--text-on-champagne)] font-semibold shadow-xs'
                                : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-[var(--brand-accent)]/50'
                            }`}
                          >
                            <div className="font-semibold">{cat.name}</div>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] tabular-nums ${
                              isSelected
                                ? 'bg-black/10 text-[var(--text-on-champagne)]'
                                : 'bg-[var(--bg-card)] text-[var(--text-primary)] border border-[var(--border-subtle)]'
                            }`}>
                              {cat.active_family_count} types
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </Card>

                  <Card className="p-4 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                        Product Types ({filteredFamiliesForCategory.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => openNewRequestModal('NEW_FAMILY')}
                        className="text-[11px] font-semibold text-[var(--brand-accent)] hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                        Missing Product Type?
                      </button>
                    </div>

                    <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
                      {filteredFamiliesForCategory.map((fam) => {
                        const isSelected = String(fam.id) === String(selectedFamilyId);
                        return (
                          <button
                            key={fam.id}
                            type="button"
                            onClick={() => setSelectedFamilyId(String(fam.id))}
                            className={`w-full text-left px-3 py-2.5 rounded-xl border text-xs transition-all flex items-center justify-between cursor-pointer ${
                              isSelected
                                ? 'bg-[var(--brand-accent)] text-[var(--text-on-champagne)] border-[var(--brand-accent)] font-semibold shadow-xs'
                                : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-[var(--brand-accent)]/50'
                            }`}
                          >
                            <div>
                              <div>{fam.name}</div>
                              <div className={`text-[10px] ${isSelected ? 'opacity-80' : 'text-[var(--text-muted)]'}`}>
                                Units: {(fam.allowed_pack_units || ['kg']).join(', ')}
                              </div>
                            </div>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] tabular-nums ${
                              isSelected ? 'bg-black/10 text-[var(--text-on-champagne)]' : 'bg-[var(--bg-card)] text-[var(--text-secondary)] border border-[var(--border-subtle)]'
                            }`}>
                              {fam.approved_variant_count || 0}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </Card>
                </div>

                <div className="lg:col-span-8 space-y-4">
                  <Card className="p-5 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
                      <div>
                        <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--brand-accent)]">
                          Approved MilJor Catalog
                        </span>
                        <h3 className="text-base font-bold text-[var(--text-primary)]">
                          {currentFamily ? `${currentFamily.name}` : 'Select a Product Type'}
                        </h3>
                      </div>
                      <Button size="sm" icon={Plus} onClick={() => openAddProductWizard(selectedFamilyId)} className="text-xs">
                        Add Product Here
                      </Button>
                    </div>

                    <div className="relative">
                      <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={variantSearch}
                        onChange={(e) => setVariantSearch(e.target.value)}
                        placeholder="Search by brand, variety, grade, or pack size..."
                        className="w-full pl-9 pr-4 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                      />
                    </div>

                    <div className="space-y-3">
                      {filteredVariants.length === 0 && (
                        <div className="p-6 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 text-center space-y-2">
                          <p className="text-xs font-semibold text-[var(--text-primary)]">
                            No published packs in this product type yet
                          </p>
                          <p className="text-xs text-[var(--text-secondary)]">
                            Use &ldquo;Add Product Here&rdquo; to create your own product and pack size under {currentFamily?.name || 'this family'}.
                          </p>
                        </div>
                      )}
                      {filteredVariants.map((variant) => {
                        const myExistingOffer = myListings.find((l) => Number(l.product_spec_id) === Number(variant.id));
                        return (
                          <div
                            key={variant.id}
                            className="p-4 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                          >
                            <div className="space-y-1">
                              <h4 className="text-sm font-bold text-[var(--text-primary)]">
                                {variant.variant_title || variant.title}
                              </h4>
                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]">
                                <span><strong>Brand:</strong> {variant.brand || 'Unbranded'}</span>
                                <span><strong>Variety:</strong> {variant.variety}</span>
                                {variant.quality_grade && <span><strong>Grade:</strong> {variant.quality_grade}</span>}
                                <span><strong>Pack:</strong> {variant.pack_size}{variant.pack_unit} ({variant.packaging_type})</span>
                              </div>
                            </div>
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() => openCreateOfferModal(variant)}
                              className="text-xs shrink-0"
                            >
                              {myExistingOffer ? 'Edit Price & Stock' : 'Add Price & Stock'}
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  </Card>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 5: ARCHIVED */}
        {activeTab === 'archived' && (
          <Card className="p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-6">
            <div className="space-y-1.5 border-b border-[var(--border-subtle)] pb-4">
              <h2 className="text-lg font-bold text-[var(--text-primary)]">Archived Items</h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Archived products, pack sizes, and offers keep all specifications and order history safe. Restoring a pack size or offer automatically restores its parent product if needed, within your active family quota.
              </p>
            </div>
            {totalArchivedCount === 0 ? (
              <div className="p-8 rounded-2xl bg-[var(--bg-elevated)] text-center space-y-2">
                <Archive className="w-8 h-8 text-[var(--text-muted)] mx-auto" />
                <p className="text-sm font-semibold text-[var(--text-primary)]">No Archived Items</p>
                <p className="text-xs text-[var(--text-secondary)]">
                  Products, pack sizes, or offers you archive will appear here for safe restoration anytime.
                </p>
              </div>
            ) : (
              <div className="space-y-5">
                {archivedProducts.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">Archived Products ({archivedProducts.length})</h3>
                    {archivedProducts.map((sp) => (
                      <div key={`arch-p-${sp.id}`} className="p-3.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <div className="text-xs font-bold text-[var(--text-primary)]">{sp.title || sp.variety}</div>
                          <div className="text-[11px] text-[var(--text-secondary)]">{sp.category_name} → {sp.family_name}</div>
                        </div>
                        <Button size="sm" variant="outline" icon={RotateCcw} onClick={() => handleRestoreSupplierProduct(sp.id)}>
                          Restore Product
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
                {archivedSkus.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">Archived Pack Sizes ({archivedSkus.length})</h3>
                    {archivedSkus.map((sku) => (
                      <div key={`arch-s-${sku.id}`} className="p-3.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <div className="text-xs font-bold text-[var(--text-primary)]">{supplierSkuDisplayTitle(sku)}</div>
                          <div className="text-[11px] text-[var(--text-secondary)]">{sku.pack_size} {sku.pack_unit} {sku.purchasing_unit} ({sku.packaging_type})</div>
                        </div>
                        <Button size="sm" variant="outline" icon={RotateCcw} onClick={() => handleRestoreSku(sku)}>
                          Restore Pack Size
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
                {archivedListings.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">Archived Offers ({archivedListings.length})</h3>
                    {archivedListings.map((l) => (
                      <div key={`arch-l-${l.id}`} className="p-3.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <div className="text-xs font-bold text-[var(--text-primary)]">{l.variant_title || l.spec_title}</div>
                          <div className="text-[11px] text-[var(--text-secondary)]">PKR {Number(l.base_unit_price).toLocaleString()} · {l.available_stock} packs</div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button size="sm" variant="outline" onClick={() => handleRestoreListing(l, 'PAUSED')}>
                            Restore as Paused
                          </Button>
                          <Button size="sm" onClick={() => handleRestoreListing(l, 'ACTIVE')}>
                            Restore &amp; Activate
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </Card>
        )}

        {/* TAB 2: MY OFFERS (Price & Stock) */}
        {activeTab === 'offers' && (
          <Card className="p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
              <div>
                <h2 className="text-lg font-bold text-[var(--text-primary)]">My Offers — Price &amp; Stock</h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Set your wholesale unit price, available stock, minimum buyer order, and batch dispatch minimum, or launch a Regular Buying Pool.
                </p>
              </div>
              <Button size="sm" icon={Plus} onClick={() => setActiveTab('products')} className="shrink-0 whitespace-nowrap">
                Add Price &amp; Stock
              </Button>
            </div>

            {myListings.length === 0 ? (
              <div className="p-8 rounded-2xl bg-[var(--bg-elevated)] text-center space-y-3">
                <Tag className="w-8 h-8 text-[var(--text-muted)] mx-auto" />
                <p className="text-sm font-semibold text-[var(--text-primary)]">No Offers Listed Yet</p>
                <p className="text-xs text-[var(--text-secondary)]">
                  Publish a product pack size in My Products, then click &ldquo;Manage Price &amp; Stock&rdquo; to list your wholesale offer.
                </p>
                <Button size="sm" onClick={() => setActiveTab('products')}>
                  Go to My Products
                </Button>
              </div>
            ) : (
              <div className="space-y-3">
                {myListings.map((listing) => (
                  <div
                    key={listing.id}
                    className="p-4 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full ${
                          listing.status === 'ACTIVE'
                            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                            : listing.status === 'ARCHIVED'
                            ? 'bg-stone-500/15 text-stone-500'
                            : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                        }`}>
                          {listing.status === 'ACTIVE' ? 'Active' : listing.status === 'ARCHIVED' ? 'Archived' : 'Paused'}
                        </span>
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
                          {listing.listing_code}
                        </span>
                      </div>
                      <h3 className="text-sm font-bold text-[var(--text-primary)]">
                        {listing.variant_title || listing.spec_title}
                      </h3>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]">
                        <span><strong>Price:</strong> PKR {Number(listing.base_unit_price).toLocaleString()} / {listing.pricing_unit}</span>
                        <span><strong>Stock:</strong> {listing.available_stock} packs</span>
                        <span><strong>Min Buyer Order:</strong> {listing.buyer_min_qty}</span>
                        <span><strong>Batch Dispatch Min:</strong> {listing.supplier_min_qty}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {listing.status === 'ACTIVE' && (
                        <Button size="sm" onClick={() => openCreatePoolModal(listing)}>
                          Create Regular Pool
                        </Button>
                      )}
                      {listing.status === 'ARCHIVED' && (
                        <Button size="sm" variant="outline" icon={RotateCcw} onClick={() => handleRestoreListing(listing, 'PAUSED')}>
                          Restore Offer
                        </Button>
                      )}
                      {listing.status !== 'ARCHIVED' && (
                        <Button
                          size="sm"
                          variant="outline"
                          icon={Edit3}
                          onClick={() => openCreateOfferModal({
                            id: listing.product_spec_id,
                            spec_code: listing.spec_code,
                            variant_title: listing.variant_title || listing.spec_title,
                            pack_size: listing.pack_size,
                            pack_unit: listing.pack_unit,
                            purchasing_unit: listing.purchasing_unit
                          })}
                        >
                          Edit Price &amp; Stock
                        </Button>
                      )}
                      <Button size="sm" variant="outline" disabled={priceHistoryLoading} onClick={() => handleViewPriceHistory(listing)}>
                        Price History
                      </Button>
                      {listing.status !== 'ARCHIVED' && (
                        <Button size="sm" variant="outline" onClick={() => handleToggleListingStatus(listing)}>
                          {listing.status === 'ACTIVE' ? 'Pause' : 'Activate'}
                        </Button>
                      )}
                      {listing.status !== 'ARCHIVED' && (
                        <Button
                          size="sm"
                          variant="outline"
                          icon={Archive}
                          onClick={async () => {
                            try {
                              await catalogApi.updateSupplierListingStatus(listing.id, 'ARCHIVED');
                              toast.success('Offer archived.');
                              await loadPortalData();
                            } catch (err) {
                              toast.error(err.response?.data?.error?.message || 'Failed to archive offer.');
                            }
                          }}
                        >
                          Archive
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        )}

        {/* TAB 3: MY POOLS (Regular & Flash Buying Pools) */}
        {activeTab === 'pools' && (
          <Card className="p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
              <div>
                <h2 className="text-lg font-bold text-[var(--text-primary)]">
                  My Pools — Regular &amp; Flash Buying Pools
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Pools are editable while in <strong>Draft</strong>. Once published, all commercial terms and your 24–72 hour promised delivery window are locked.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {myListings.some((l) => l.status === 'ACTIVE') && (
                  <Button
                    size="sm"
                    icon={Plus}
                    className="whitespace-nowrap"
                    onClick={() => openCreatePoolModal(myListings.find((l) => l.status === 'ACTIVE'))}
                  >
                    Create Regular Pool
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  icon={Zap}
                  className="whitespace-nowrap"
                  onClick={() => navigate('/supplier/pools?create=1&type=flash')}
                >
                  Create Flash Pool
                </Button>
              </div>
            </div>

            {myPools.length === 0 ? (
              <div className="p-8 rounded-2xl bg-[var(--bg-elevated)] text-center space-y-3">
                <Truck className="w-8 h-8 text-[var(--text-muted)] mx-auto" />
                <p className="text-sm font-semibold text-[var(--text-primary)]">No Buying Pools Yet</p>
                <p className="text-xs text-[var(--text-secondary)]">
                  Create a Regular Buying Pool from any active offer, or launch a ready-stock Flash Pool.
                </p>
              </div>
            ) : (
              <div className="space-y-5">
                {[
                  { key: 'draft', title: 'Draft', match: (p) => p.status === 'DRAFT' },
                  { key: 'published', title: 'Published (Live)', match: (p) => ['ACTIVE', 'OPEN', 'PUBLISHED'].includes(p.status) },
                  { key: 'locked', title: 'Locked / In Fulfillment', match: (p) => ['LOCKED', 'IN_PROGRESS', 'FULFILLING', 'DISPATCHED'].includes(p.status) },
                  { key: 'completed', title: 'Completed', match: (p) => ['COMPLETED', 'DELIVERED', 'SETTLED'].includes(p.status) },
                  { key: 'expired', title: 'Expired / Closed', match: (p) => ['EXPIRED', 'CANCELLED', 'CLOSED'].includes(p.status) },
                ].map((group) => {
                  const groupPools = myPools.filter(group.match);
                  if (groupPools.length === 0) return null;
                  return (
                    <div key={group.key} className="space-y-2.5">
                      <div className="flex items-center gap-2">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
                          {group.title}
                        </h3>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                          {groupPools.length}
                        </span>
                      </div>
                      <div className="space-y-2.5">
                        {groupPools.map((pool) => {
                          const isLocked = pool.status !== 'DRAFT' || Boolean(pool.is_terms_locked);
                          return (
                            <div
                              key={pool.id}
                              className="p-4 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex flex-col md:flex-row md:items-center justify-between gap-4"
                            >
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)]">
                                    {pool.pool_code}
                                  </span>
                                  {pool.pool_type && (
                                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                                      {pool.pool_type === 'FLASH' ? 'Flash Pool' : 'Regular Buying Pool'}
                                    </span>
                                  )}
                                  <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 ${
                                    isLocked
                                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                      : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                  }`}>
                                    {isLocked && <Lock className="w-3 h-3" />}
                                    {pool.status} {isLocked ? '· Terms Locked' : '· Editable Draft'}
                                  </span>
                                </div>
                                <h4 className="text-sm font-bold text-[var(--text-primary)]">
                                  {pool.product_title || pool.product_name || pool.spec_title || 'Wholesale Pool'} — Target: {pool.target_qty} {pool.pool_unit}
                                </h4>
                                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]">
                                  <span><strong>Closes:</strong> {new Date(pool.scheduled_close_at || pool.expires_at).toLocaleString('en-PK', { timeZone: 'Asia/Karachi' })}</span>
                                  {pool.promised_delivery_at && (
                                    <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                                      <strong>Promised Delivery:</strong> {new Date(pool.promised_delivery_at).toLocaleString('en-PK', { timeZone: 'Asia/Karachi' })}
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-2 shrink-0">
                                {!isLocked ? (
                                  <>
                                    <Button size="sm" variant="outline" onClick={() => openEditDraftPoolModal(pool)}>
                                      Edit Draft
                                    </Button>
                                    <Button size="sm" onClick={() => setConfirmPublishPool(pool)}>
                                      Publish Pool
                                    </Button>
                                  </>
                                ) : (
                                  <Button size="sm" variant="outline" onClick={() => setViewingLockedPool(pool)}>
                                    <Lock className="w-3.5 h-3.5 mr-1" />
                                    View Locked Terms
                                  </Button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        )}

        {/* TAB 4: REQUESTS */}
        {activeTab === 'requests' && (
          <Card className="p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
              <div>
                <h2 className="text-lg font-bold text-[var(--text-primary)]">Product Family Requests</h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Need a product category or family that is not in the MilJor catalog yet? Submit a request below.
                  <span className="block mt-1 text-[11px] text-[var(--text-muted)]">
                    <strong>Draft:</strong> Saved for later · <strong>Pending:</strong> Under MilJor team review · <strong>Approved:</strong> Ready to add products · <strong>Rejected:</strong> Edit and resubmit with requested details.
                  </span>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  icon={Plus}
                  className="shrink-0 whitespace-nowrap"
                  onClick={() => openNewRequestModal('NEW_FAMILY')}
                >
                  Request New Product Family
                </Button>
              </div>
            </div>

            <div className="space-y-3">
              {myRequests.map((reqItem) => {
                const canEdit = ['DRAFT', 'REJECTED'].includes(reqItem.status);
                return (
                  <div
                    key={reqItem.id}
                    className="p-4 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] space-y-2"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)]">
                          {reqItem.request_code}
                        </span>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-purple-500/10 text-purple-600 dark:text-purple-400">
                          {reqItem.request_type}
                        </span>
                        <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400">
                          {reqItem.status}
                        </span>
                      </div>
                      {canEdit && (
                        <Button size="sm" variant="outline" onClick={() => openEditRequestModal(reqItem)}>
                          <Edit3 className="w-3.5 h-3.5 mr-1" />
                          Edit & Resubmit
                        </Button>
                      )}
                    </div>
                    <h3 className="text-sm font-bold text-[var(--text-primary)]">
                      {reqItem.request_type === 'NEW_FAMILY'
                        ? `Proposed Family: ${reqItem.proposed_family_name}`
                        : reqItem.proposed_variant_title || `${reqItem.brand || 'Unbranded'} — ${reqItem.variety} — ${reqItem.pack_size}${reqItem.pack_unit}`}
                    </h3>
                  </div>
                );
              })}
            </div>
          </Card>
        )}

        {/* MODAL A: CREATE / EDIT SUPPLIER-OWNED PRODUCT */}
        {productModalOpen && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
            <Card className="w-full max-w-xl p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-4">
              <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600">
                    Supplier-Owned Product Identity (Level 3)
                  </span>
                  <h3 className="text-base font-bold text-[var(--text-primary)]">
                    {editingSupplierProduct ? 'Edit Draft Supplier Product' : 'Define Supplier-Owned Product'}
                  </h3>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Brand and quality grade are completely optional. Unbranded commodities are first-class citizens.
                  </p>
                </div>
                <button type="button" onClick={() => setProductModalOpen(false)} className="p-1 text-[var(--text-muted)]">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleSaveSupplierProduct} className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                      Canonical Family *
                    </label>
                    <select
                      value={productForm.family_id}
                      onChange={(e) => setProductForm({ ...productForm, family_id: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                    >
                      {families.map((f) => (
                        <option key={f.id} value={f.id}>{f.category_name} → {f.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                      Variety / Commodity Sub-Type *
                    </label>
                    <input
                      type="text"
                      required
                      value={productForm.variety}
                      onChange={(e) => setProductForm({ ...productForm, variety: e.target.value })}
                      placeholder="e.g., 1121 Kainat Steam, Fine Chakki Atta, RBD Palm Olein"
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                    />
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] space-y-2">
                  <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={productForm.is_unbranded}
                      onChange={(e) => setProductForm({ ...productForm, is_unbranded: e.target.checked, brand: e.target.checked ? '' : productForm.brand })}
                    />
                    <span>This is an Unbranded / Mill-Direct Commodity (No Brand Name)</span>
                  </label>
                  {!productForm.is_unbranded && (
                    <div>
                      <label className="block text-xs text-[var(--text-secondary)] mb-1">
                        Brand / Mill Label (Optional — leave blank if unbranded)
                      </label>
                      <input
                        type="text"
                        value={productForm.brand}
                        onChange={(e) => setProductForm({ ...productForm, brand: e.target.value })}
                        placeholder="Optional: e.g., Guard, Sufi, or your own mill name"
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                      />
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                      Quality Grade (Optional)
                    </label>
                    <input
                      type="text"
                      value={productForm.quality_grade}
                      onChange={(e) => setProductForm({ ...productForm, quality_grade: e.target.value })}
                      placeholder="Optional (leave blank if no grade)"
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                      Processing Method (Optional)
                    </label>
                    <input
                      type="text"
                      value={productForm.processing_method}
                      onChange={(e) => setProductForm({ ...productForm, processing_method: e.target.value })}
                      placeholder="Optional (e.g., Sortexed, Double Refined)"
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block text-xs text-[var(--text-secondary)]">
                    Crop Year (Optional)
                    <input type="text" maxLength={30} value={productForm.crop_year}
                      onChange={(e) => setProductForm({ ...productForm, crop_year: e.target.value })}
                      placeholder="Supplier-defined, if relevant"
                      className="mt-1 w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]" />
                  </label>
                  <label className="block text-xs text-[var(--text-secondary)]">
                    Origin (Optional)
                    <input type="text" maxLength={120} value={productForm.origin}
                      onChange={(e) => setProductForm({ ...productForm, origin: e.target.value })}
                      placeholder="Actual origin, if known"
                      className="mt-1 w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]" />
                  </label>
                </div>
                <label className="block text-xs text-[var(--text-secondary)]">
                  Description (Optional)
                  <textarea rows={2} value={productForm.description}
                    onChange={(e) => setProductForm({ ...productForm, description: e.target.value })}
                    placeholder="Describe the actual product without invented claims"
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]" />
                </label>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => setProductModalOpen(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" size="sm" disabled={productSubmitting}>
                    {productSubmitting ? 'Saving...' : 'Save Supplier Product (DRAFT)'}
                  </Button>
                </div>
              </form>
            </Card>
          </div>
        )}

        {/* MODAL B: CREATE / EDIT SUPPLIER PHYSICAL SKU */}
        {skuModalOpen && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
            <Card className="w-full max-w-md p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-4">
              <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--brand-accent)]">
                    Physical Package SKU
                  </span>
                  <h3 className="text-base font-bold text-[var(--text-primary)]">
                    {editingSupplierSku ? 'Edit Draft Physical SKU' : 'Add Physical Package SKU'}
                  </h3>
                </div>
                <button type="button" onClick={() => setSkuModalOpen(false)} className="p-1 text-[var(--text-muted)]">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleSaveSupplierSku} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                    Packaging Type *
                  </label>
                  <input
                    type="text"
                    required
                    value={skuForm.packaging_type}
                    onChange={(e) => setSkuForm({ ...skuForm, packaging_type: e.target.value })}
                    placeholder="e.g., PP Woven Bag, Jute Sack, G.I Tin, Pouch Carton"
                    className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                      Pack Size *
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      required
                      value={skuForm.pack_size}
                      onChange={(e) => setSkuForm({ ...skuForm, pack_size: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                      Pack Unit *
                    </label>
                    <select
                      value={skuForm.pack_unit}
                      onChange={(e) => setSkuForm({ ...skuForm, pack_unit: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                    >
                      <option value="kg">kg (Mass)</option>
                      <option value="g">g (Mass)</option>
                      <option value="L">L (Volume)</option>
                      <option value="mL">mL (Volume)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                      Purchasing Unit *
                    </label>
                    <input
                      type="text"
                      required
                      value={skuForm.purchasing_unit}
                      onChange={(e) => setSkuForm({ ...skuForm, purchasing_unit: e.target.value })}
                      placeholder="e.g., bag, sack, tin, drum, carton"
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                    />
                  </div>
                </div>

                <label className="block text-xs text-[var(--text-secondary)]">
                  Packaging Specification (Optional)
                  <input type="text" maxLength={200} value={skuForm.pack_specification}
                    onChange={(e) => setSkuForm({ ...skuForm, pack_specification: e.target.value })}
                    placeholder="e.g., heat-sealed food-grade tin"
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]" />
                </label>
                <label className="block text-xs text-[var(--text-secondary)]">
                  Storage Requirements (Optional)
                  <input type="text" maxLength={255} value={skuForm.storage_requirements}
                    onChange={(e) => setSkuForm({ ...skuForm, storage_requirements: e.target.value })}
                    placeholder="Supplier-defined storage instructions"
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]" />
                </label>
                <label className="block text-xs text-[var(--text-secondary)]">
                  Shelf Life in Days (Optional)
                  <input type="number" min="1" max="36500" step="1" value={skuForm.shelf_life_days}
                    onChange={(e) => setSkuForm({ ...skuForm, shelf_life_days: e.target.value })}
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]" />
                </label>
                <div className="flex items-center justify-end gap-2 pt-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => setSkuModalOpen(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" size="sm" disabled={skuSubmitting}>
                    {skuSubmitting ? 'Saving...' : 'Save SKU (DRAFT)'}
                  </Button>
                </div>
              </form>
            </Card>
          </div>
        )}

        {/* B2: Archiving is intentionally explicit and does not bypass open pools. */}
        {confirmArchive && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
            <Card className="w-full max-w-md p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-4">
              <h3 className="text-base font-bold text-[var(--text-primary)]">Archive {confirmArchive.kind === 'product' ? 'Product' : 'SKU'}?</h3>
              <p className="text-xs text-[var(--text-secondary)]">
                {confirmArchive.title} will stop accepting new commercial offers. Published physical identity and historical records remain locked.
                Archiving is blocked if any related non-terminal pool still has commitments.
              </p>
              <div className="flex items-center justify-end gap-2">
                <Button size="sm" variant="outline" disabled={archiveSubmitting} onClick={() => setConfirmArchive(null)}>Keep Active</Button>
                <Button size="sm" disabled={archiveSubmitting} onClick={handleConfirmArchive}>{archiveSubmitting ? 'Archiving...' : 'Confirm Archive'}</Button>
              </div>
            </Card>
          </div>
        )}

        {/* CONFIRM PUBLISH SKU MODAL */}
        {confirmPublishSku && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
            <Card className="w-full max-w-md p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-4">
              <div className="flex items-center gap-2 text-amber-500">
                <Lock className="w-5 h-5" />
                <h3 className="text-base font-bold text-[var(--text-primary)]">Publish & Lock Physical SKU?</h3>
              </div>
              <p className="text-xs text-[var(--text-secondary)]">
                Once published, the physical identity of <strong>{supplierSkuDisplayTitle(confirmPublishSku)}</strong> (variety, brand/unbranded status, grade, pack size, and unit) is permanently locked and cannot be edited.
              </p>
              <div className="flex items-center justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setConfirmPublishSku(null)}>
                  Keep as Draft
                </Button>
                <Button size="sm" onClick={handleConfirmPublishSku}>
                  Confirm & Lock SKU
                </Button>
              </div>
            </Card>
          </div>
        )}

        {priceHistory && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
            <Card className="w-full max-w-lg p-5 bg-[var(--bg-card)] border border-[var(--border-subtle)] space-y-3 max-h-[80vh] overflow-y-auto">
              <div className="flex justify-between items-center gap-3">
                <h3 className="text-base font-bold text-[var(--text-primary)]">Offer Price History</h3>
                <Button size="sm" variant="outline" onClick={() => setPriceHistory(null)}>Close</Button>
              </div>
              <p className="text-xs text-[var(--text-secondary)]">{priceHistory.listing.listing_code}</p>
              {priceHistory.entries.length === 0 ? (
                <p className="text-sm text-[var(--text-secondary)]">No recorded price changes.</p>
              ) : priceHistory.entries.map(entry => (
                <div key={entry.id} className="rounded-xl border border-[var(--border-subtle)] p-3 space-y-1">
                  <p className="text-xs font-semibold text-[var(--text-primary)]">PKR {entry.previous_price} → PKR {entry.new_price}</p>
                  <p className="text-[11px] text-[var(--text-secondary)]">{entry.change_reason || 'Supplier price adjustment'}</p>
                  <p className="text-[11px] text-[var(--text-secondary)]">{entry.effective_from ? new Date(entry.effective_from).toLocaleString() : ''}</p>
                </div>
              ))}
            </Card>
          </div>
        )}

        {/* MODAL 1: PUBLISH / EDIT COMMERCIAL OFFER */}
        {offerModalVariant && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
            <Card className="w-full max-w-lg p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-4">
              <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                    {editingListing ? 'Update Commercial Offer' : 'Publish Commercial Offer'}
                  </span>
                  <h3 className="text-base font-bold text-[var(--text-primary)]">
                    {offerModalVariant.variant_title || offerModalVariant.title || supplierSkuDisplayTitle(offerModalVariant)}
                  </h3>
                </div>
                <button type="button" onClick={() => setOfferModalVariant(null)} className="p-1 text-[var(--text-muted)]">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleSaveOffer} className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                      Base Price per {offerModalVariant.purchasing_unit || 'pack'} (PKR) *
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      required
                      value={offerForm.base_unit_price}
                      onChange={(e) => setOfferForm({ ...offerForm, base_unit_price: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                      Available Stock (Packs) *
                    </label>
                    <input
                      type="number"
                      required
                      value={offerForm.available_stock}
                      onChange={(e) => setOfferForm({ ...offerForm, available_stock: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                      Buyer Min Order Qty (MOQ) *
                    </label>
                    <input
                      type="number"
                      required
                      value={offerForm.buyer_min_qty}
                      onChange={(e) => setOfferForm({ ...offerForm, buyer_min_qty: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                      Supplier Dispatch Batch Min *
                    </label>
                    <input
                      type="number"
                      required
                      value={offerForm.supplier_min_qty}
                      onChange={(e) => setOfferForm({ ...offerForm, supplier_min_qty: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => setOfferModalVariant(null)}>
                    Cancel
                  </Button>
                  <Button type="submit" size="sm" disabled={offerSubmitting}>
                    {offerSubmitting ? 'Saving...' : editingListing ? 'Update Offer' : 'Publish Offer'}
                  </Button>
                </div>
              </form>
            </Card>
          </div>
        )}

        {/* MODAL 3: CREATE / EDIT DRAFT REGULAR POOL (WITH 24-72H DELIVERY SLA) */}
        {poolModalOpen && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
            <Card className="w-full max-w-xl p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-4">
              <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600">
                    Regular Pool Configuration (DRAFT)
                  </span>
                  <h3 className="text-base font-bold text-[var(--text-primary)]">
                    {editingDraftPool ? 'Edit Draft Regular Pool' : 'Create Regular Pool Draft'}
                  </h3>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Configure participation cutoff and promised delivery timestamp (strictly 24 to 72 hours after pool close).
                  </p>
                </div>
                <button type="button" onClick={() => setPoolModalOpen(false)} className="p-1 text-[var(--text-muted)]">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleSaveDraftPool} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                    Active Commercial Offer *
                  </label>
                  <select
                    value={poolForm.supplier_listing_id}
                    onChange={(e) => setPoolForm({ ...poolForm, supplier_listing_id: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                  >
                    {myListings.filter(l => l.status === 'ACTIVE').map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.listing_code} — {l.variant_title || l.spec_title} (PKR {l.base_unit_price}/{l.pricing_unit})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div>
                    <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">Supplier Min *</label>
                    <input
                      type="number"
                      required
                      value={poolForm.supplier_min_qty}
                      onChange={(e) => setPoolForm({ ...poolForm, supplier_min_qty: e.target.value })}
                      className="w-full px-2.5 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">Target Qty *</label>
                    <input
                      type="number"
                      required
                      value={poolForm.target_qty}
                      onChange={(e) => setPoolForm({ ...poolForm, target_qty: e.target.value })}
                      className="w-full px-2.5 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">Max Capacity *</label>
                    <input
                      type="number"
                      required
                      value={poolForm.max_capacity}
                      onChange={(e) => setPoolForm({ ...poolForm, max_capacity: e.target.value })}
                      className="w-full px-2.5 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">Buyer Min *</label>
                    <input
                      type="number"
                      required
                      value={poolForm.buyer_min_qty}
                      onChange={(e) => setPoolForm({ ...poolForm, buyer_min_qty: e.target.value })}
                      className="w-full px-2.5 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs"
                    />
                  </div>
                </div>

                <label className="block text-xs font-semibold text-[var(--text-secondary)]">
                  Purchase Increment (in listing units) *
                  <input type="number" min="0.0001" step="0.0001" required
                    value={poolForm.purchase_increment}
                    onChange={(e) => setPoolForm({ ...poolForm, purchase_increment: e.target.value })}
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs"
                  />
                </label>

                {/* Schedule & Mandatory 24-72h Delivery SLA */}
                <div className="p-3.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                        1. Pool Participation Close (PKT) *
                      </label>
                      <input
                        type="datetime-local"
                        required
                        value={poolForm.scheduled_close_at}
                        onChange={(e) => setPoolForm({ ...poolForm, scheduled_close_at: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                        2. Promised Delivery (+24h to +72h) *
                      </label>
                      <input
                        type="datetime-local"
                        required
                        value={poolForm.promised_delivery_at}
                        onChange={(e) => setPoolForm({ ...poolForm, promised_delivery_at: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] text-xs"
                      />
                    </div>
                  </div>
                  <div className={`text-xs font-medium flex items-center gap-1.5 ${
                    poolSlaStatus.valid ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                  }`}>
                    {poolSlaStatus.valid ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
                    <span>{poolSlaStatus.message}</span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                      Tier 1 Price (PKR) *
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      required
                      value={poolForm.tier1_price}
                      onChange={(e) => setPoolForm({ ...poolForm, tier1_price: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                      Tier 2 Discount Price (PKR)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={poolForm.tier2_price}
                      onChange={(e) => setPoolForm({ ...poolForm, tier2_price: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => setPoolModalOpen(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" size="sm" disabled={poolSubmitting || !poolSlaStatus.valid}>
                    {poolSubmitting ? 'Saving...' : 'Save Pool Draft'}
                  </Button>
                </div>
              </form>
            </Card>
          </div>
        )}

        {/* MANDATORY PUBLISH POOL CONFIRMATION MODAL */}
        {confirmPublishPool && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
            <Card className="w-full max-w-md p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-4">
              <div className="flex items-center gap-2 text-amber-500">
                <Lock className="w-5 h-5" />
                <h3 className="text-base font-bold text-[var(--text-primary)]">Publish & Permanently Lock Pool?</h3>
              </div>
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-[var(--text-primary)] font-medium">
                Once published, this pool&apos;s commercial terms and delivery promise cannot be changed.
              </div>
              <div className="text-xs text-[var(--text-secondary)] space-y-1">
                <div><strong>Pool Code:</strong> {confirmPublishPool.pool_code}</div>
                <div><strong>Target / Min Qty:</strong> {confirmPublishPool.target_qty} / {confirmPublishPool.supplier_min_qty} {confirmPublishPool.pool_unit}</div>
                <div><strong>Participation Cutoff:</strong> {new Date(confirmPublishPool.scheduled_close_at || confirmPublishPool.expires_at).toLocaleString('en-PK', { timeZone: 'Asia/Karachi' })}</div>
                <div><strong>Promised Delivery:</strong> {confirmPublishPool.promised_delivery_at ? new Date(confirmPublishPool.promised_delivery_at).toLocaleString('en-PK', { timeZone: 'Asia/Karachi' }) : 'Not set'}</div>
              </div>
              <div className="flex items-center justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setConfirmPublishPool(null)}>
                  Keep as Draft
                </Button>
                <Button size="sm" onClick={handleConfirmPublishPool}>
                  Publish & Lock Terms
                </Button>
              </div>
            </Card>
          </div>
        )}

        {/* READ-ONLY LOCKED PUBLISHED POOL VIEW MODAL */}
        {viewingLockedPool && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
            <Card className="w-full max-w-lg p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-4">
              <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3">
                <div className="flex items-center gap-2">
                  <Lock className="w-4 h-4 text-emerald-600" />
                  <h3 className="text-base font-bold text-[var(--text-primary)]">
                    Locked Published Pool ({viewingLockedPool.pool_code})
                  </h3>
                </div>
                <button type="button" onClick={() => setViewingLockedPool(null)} className="p-1 text-[var(--text-muted)]">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300">
                This pool is published ({viewingLockedPool.status}). All commercial parameters, price tiers, clusters, and the promised delivery timestamp are permanently immutable.
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs text-[var(--text-secondary)]">
                <div><strong>Target Qty:</strong> {viewingLockedPool.target_qty} {viewingLockedPool.pool_unit}</div>
                <div><strong>Supplier Min:</strong> {viewingLockedPool.supplier_min_qty} {viewingLockedPool.pool_unit}</div>
                <div><strong>Buyer Min:</strong> {viewingLockedPool.buyer_min_qty} {viewingLockedPool.pool_unit}</div>
                <div><strong>Delivery Mode:</strong> {viewingLockedPool.delivery_type}</div>
                <div className="col-span-2">
                  <strong>Participation Cutoff:</strong> {new Date(viewingLockedPool.scheduled_close_at || viewingLockedPool.expires_at).toLocaleString('en-PK', { timeZone: 'Asia/Karachi' })}
                </div>
                <div className="col-span-2 text-emerald-600 dark:text-emerald-400">
                  <strong>Promised Delivery SLA:</strong> {viewingLockedPool.promised_delivery_at ? new Date(viewingLockedPool.promised_delivery_at).toLocaleString('en-PK', { timeZone: 'Asia/Karachi' }) : 'N/A'}
                </div>
              </div>
              <div className="flex justify-end">
                <Button size="sm" variant="outline" onClick={() => setViewingLockedPool(null)}>
                  Close Read-Only View
                </Button>
              </div>
            </Card>
          </div>
        )}

        {/* MODAL 2: REQUEST MISSING FAMILY OR PHYSICAL VARIANT */}
        {requestModalOpen && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
            <Card className="w-full max-w-2xl p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-4 my-8">
              <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                    Moderated Catalog Governance
                  </span>
                  <h3 className="text-base font-bold text-[var(--text-primary)]">
                    {editingRequestId ? 'Edit & Resubmit Catalog Request' : 'Request Missing Product Family'}
                  </h3>
                </div>
                <button type="button" onClick={() => setRequestModalOpen(false)} className="p-1 text-[var(--text-muted)]">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                      1. Canonical Category *
                    </label>
                    <select
                      value={requestForm.category_id}
                      onChange={(e) => handleRequestCategoryChange(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                    >
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </div>

                  {requestForm.request_type === 'NEW_VARIANT' ? (
                    <div>
                      <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                        2. Canonical Product Family *
                      </label>
                      <select
                        value={requestForm.family_id}
                        onChange={(e) => handleRequestFamilyChange(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                      >
                        {modalFamiliesForCategory.map((f) => (
                          <option key={f.id} value={f.id}>{f.name}</option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div>
                      <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                        2. Proposed Product Family Name *
                      </label>
                      <input
                        type="text"
                        value={requestForm.proposed_family_name}
                        onChange={(e) => setRequestForm({ ...requestForm, proposed_family_name: e.target.value })}
                        placeholder="e.g., Corn Flour, Black Chickpeas (Kala Chana)"
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                      />
                    </div>
                  )}
                </div>

                {requestForm.request_type === 'NEW_VARIANT' && (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                          Brand / Mill Name (Optional — leave blank if unbranded)
                        </label>
                        <input
                          type="text"
                          value={requestForm.brand}
                          onChange={(e) => setRequestForm({ ...requestForm, brand: e.target.value })}
                          placeholder="Optional: e.g., Guard, Sufi, or leave blank"
                          className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                          Variety / Sub-Type *
                        </label>
                        <input
                          type="text"
                          value={requestForm.variety}
                          onChange={(e) => setRequestForm({ ...requestForm, variety: e.target.value })}
                          placeholder={modalHints.placeholderVariety}
                          className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                          Quality Grade (Optional)
                        </label>
                        <input
                          type="text"
                          value={requestForm.quality_grade}
                          onChange={(e) => setRequestForm({ ...requestForm, quality_grade: e.target.value })}
                          placeholder="Optional"
                          className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                          Pack Size *
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          value={requestForm.pack_size}
                          onChange={(e) => setRequestForm({ ...requestForm, pack_size: e.target.value })}
                          className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                          Allowed Pack Unit *
                        </label>
                        <select
                          value={requestForm.pack_unit}
                          onChange={(e) => setRequestForm({ ...requestForm, pack_unit: e.target.value })}
                          className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                        >
                          {(modalSelectedFamily?.allowed_pack_units || ['kg', 'g']).map((u) => (
                            <option key={u} value={u}>{u}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
                  <Button type="button" variant="outline" size="sm" onClick={() => setRequestModalOpen(false)}>
                    Cancel
                  </Button>
                  <Button type="button" variant="outline" size="sm" disabled={requestSubmitting} onClick={() => handleSubmitCatalogRequest(true)}>
                    Save as Draft
                  </Button>
                  <Button type="button" size="sm" disabled={requestSubmitting} onClick={() => handleSubmitCatalogRequest(false)}>
                    {requestSubmitting ? 'Submitting...' : 'Submit Request'}
                  </Button>
                </div>
              </div>
            </Card>
          </div>
        )}
        {/* GUIDED 4-STEP ADD PRODUCT WIZARD */}
        {wizardOpen && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
            <Card className="w-full max-w-2xl p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] space-y-5 my-8">
              <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3">
                <div className="space-y-1">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--brand-accent)]">
                    Guided Product Setup · Step {Math.min(wizardStep, 4)} of 4
                  </span>
                  <h3 className="text-lg font-bold text-[var(--text-primary)]">
                    {wizardStep === 1 && 'Step 1: Choose Product Type'}
                    {wizardStep === 2 && 'Step 2: Enter Product Details'}
                    {wizardStep === 3 && 'Step 3: Add Pack Size'}
                    {wizardStep === 4 && 'Step 4: Review & Publish'}
                    {wizardStep === 5 && 'Product Ready — Set Price & Stock'}
                  </h3>
                </div>
                <button type="button" onClick={() => setWizardOpen(false)} className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer">
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Stepper Progress */}
              {wizardStep <= 4 && (
                <div className="grid grid-cols-4 gap-2">
                  {[
                    { num: 1, label: 'Choose Product' },
                    { num: 2, label: 'Product Details' },
                    { num: 3, label: 'Pack Size' },
                    { num: 4, label: 'Review' }
                  ].map((s) => (
                    <div
                      key={s.num}
                      className={`px-2.5 py-2 rounded-xl border text-[11px] font-semibold text-center transition-all ${
                        wizardStep === s.num
                          ? 'bg-[var(--brand-accent)] text-[var(--text-on-champagne)] border-[var(--brand-accent)]'
                          : wizardStep > s.num
                          ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                          : 'bg-[var(--bg-elevated)] text-[var(--text-muted)] border-[var(--border-subtle)]'
                      }`}
                    >
                      {s.num}. {s.label}
                    </div>
                  ))}
                </div>
              )}

              {/* STEP 1: CHOOSE PRODUCT FAMILY */}
              {wizardStep === 1 && (() => {
                const wizardActiveFamilyIds = new Set(mySupplierProducts.filter((p) => p.status !== 'ARCHIVED').map((p) => Number(p.family_id)));
                const matchingFamilies = families.filter((f) => {
                  const catOk = wizardCategoryFilter === 'ALL' || String(f.category_id) === String(wizardCategoryFilter);
                  const q = wizardFamilySearch.trim().toLowerCase();
                  const searchOk = !q || (f.name || '').toLowerCase().includes(q) || (f.category_name || '').toLowerCase().includes(q);
                  return catOk && searchOk;
                });
                return (
                  <div className="space-y-4">
                    <div className="p-3 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-[var(--text-secondary)]">
                        Active Product Family Quota: <strong className="text-[var(--text-primary)]">{activeFamiliesCount} / {maxAllowedFamilies}</strong>
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setWizardOpen(false);
                          openNewRequestModal('NEW_FAMILY');
                        }}
                        className="text-xs font-semibold text-[var(--brand-accent)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Request New Product Family
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="relative">
                        <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={wizardFamilySearch}
                          onChange={(e) => setWizardFamilySearch(e.target.value)}
                          placeholder="Search product type (e.g., Basmati Rice, Atta)..."
                          className="w-full pl-9 pr-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                        />
                      </div>
                      <select
                        value={wizardCategoryFilter}
                        onChange={(e) => setWizardCategoryFilter(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                      >
                        <option value="ALL">All Categories ({categories.length})</option>
                        {categories.map((c) => (
                          <option key={c.id} value={c.id}>{c.name}</option>
                        ))}
                      </select>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-64 overflow-y-auto pr-1">
                      {matchingFamilies.map((fam) => {
                        const isSelected = String(wizardProductForm.family_id) === String(fam.id);
                        const alreadyUsed = wizardActiveFamilyIds.has(Number(fam.id));
                        return (
                          <button
                            key={fam.id}
                            type="button"
                            onClick={() => {
                              const allowedUnits = Array.isArray(fam.allowed_pack_units) && fam.allowed_pack_units.length > 0 ? fam.allowed_pack_units : ['kg'];
                              setWizardProductForm({ ...wizardProductForm, family_id: String(fam.id) });
                              setWizardSkuForm((prev) => ({
                                ...prev,
                                pack_unit: allowedUnits.includes(prev.pack_unit) ? prev.pack_unit : allowedUnits[0]
                              }));
                            }}
                            className={`p-3 rounded-xl border text-left transition-all cursor-pointer space-y-1 ${
                              isSelected
                                ? 'bg-[var(--brand-accent)]/15 border-[var(--brand-accent)] text-[var(--text-primary)]'
                                : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-[var(--brand-accent)]/50'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-bold">{fam.name}</span>
                              {alreadyUsed && (
                                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                                  In Your Catalog
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)]">
                              {fam.category_name} · Units: {(fam.allowed_pack_units || ['kg']).join(', ')}
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
                      <Button type="button" variant="outline" size="sm" onClick={() => setWizardOpen(false)}>
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={!wizardProductForm.family_id}
                        onClick={() => setWizardStep(2)}
                      >
                        Next: Product Details
                      </Button>
                    </div>
                  </div>
                );
              })()}

              {/* STEP 2: PRODUCT DETAILS */}
              {wizardStep === 2 && (
                <div className="space-y-3.5">
                  <div>
                    <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                      Variety / Product Name *
                    </label>
                    <input
                      type="text"
                      required
                      value={wizardProductForm.variety}
                      onChange={(e) => setWizardProductForm({ ...wizardProductForm, variety: e.target.value })}
                      placeholder="e.g., 1121 Kainat Steam, Fine Chakki Atta, RBD Palm Olein"
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                    />
                  </div>

                  <div className="p-3 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] space-y-2">
                    <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={wizardProductForm.is_unbranded}
                        onChange={(e) => setWizardProductForm({ ...wizardProductForm, is_unbranded: e.target.checked, brand: e.target.checked ? '' : wizardProductForm.brand })}
                      />
                      <span>Unbranded / Mill-Direct Commodity (No Brand Name)</span>
                    </label>
                    {!wizardProductForm.is_unbranded && (
                      <input
                        type="text"
                        value={wizardProductForm.brand}
                        onChange={(e) => setWizardProductForm({ ...wizardProductForm, brand: e.target.value })}
                        placeholder="Brand or Mill Name (Optional)"
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                      />
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">Quality Grade (Optional)</label>
                      <input
                        type="text"
                        value={wizardProductForm.quality_grade}
                        onChange={(e) => setWizardProductForm({ ...wizardProductForm, quality_grade: e.target.value })}
                        placeholder="e.g., Grade A, Export Quality"
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">Processing Method (Optional)</label>
                      <input
                        type="text"
                        value={wizardProductForm.processing_method}
                        onChange={(e) => setWizardProductForm({ ...wizardProductForm, processing_method: e.target.value })}
                        placeholder="e.g., Steam, Sortexed, Double Refined"
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
                    <Button type="button" variant="outline" size="sm" onClick={() => setWizardStep(1)}>
                      Back
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={!wizardProductForm.variety.trim()}
                      onClick={() => setWizardStep(3)}
                    >
                      Next: Pack Size
                    </Button>
                  </div>
                </div>
              )}

              {/* STEP 3: PACK SIZE DETAILS */}
              {wizardStep === 3 && (() => {
                const chosenFamily = families.find((f) => String(f.id) === String(wizardProductForm.family_id));
                const allowedUnits = Array.isArray(chosenFamily?.allowed_pack_units) && chosenFamily.allowed_pack_units.length > 0
                  ? chosenFamily.allowed_pack_units
                  : ['kg', 'g', 'L', 'mL'];
                return (
                  <div className="space-y-3.5">
                    <div>
                      <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">Packaging Type *</label>
                      <input
                        type="text"
                        required
                        value={wizardSkuForm.packaging_type}
                        onChange={(e) => setWizardSkuForm({ ...wizardSkuForm, packaging_type: e.target.value })}
                        placeholder="e.g., PP Woven Bag, Jute Sack, Tin, Carton"
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                      />
                    </div>
                    <div className="grid grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">Pack Size *</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          required
                          value={wizardSkuForm.pack_size}
                          onChange={(e) => setWizardSkuForm({ ...wizardSkuForm, pack_size: e.target.value })}
                          className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">Unit *</label>
                        <select
                          value={wizardSkuForm.pack_unit}
                          onChange={(e) => setWizardSkuForm({ ...wizardSkuForm, pack_unit: e.target.value })}
                          className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                        >
                          {allowedUnits.map((u) => (
                            <option key={u} value={u}>{u}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">Sold Per *</label>
                        <input
                          type="text"
                          required
                          value={wizardSkuForm.purchasing_unit}
                          onChange={(e) => setWizardSkuForm({ ...wizardSkuForm, purchasing_unit: e.target.value })}
                          placeholder="e.g., bag, tin, carton"
                          className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
                      <Button type="button" variant="outline" size="sm" onClick={() => setWizardStep(2)}>
                        Back
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={!wizardSkuForm.packaging_type.trim() || !wizardSkuForm.pack_size || !wizardSkuForm.purchasing_unit.trim()}
                        onClick={() => setWizardStep(4)}
                      >
                        Next: Review
                      </Button>
                    </div>
                  </div>
                );
              })()}

              {/* STEP 4: REVIEW & SAVE / PUBLISH */}
              {wizardStep === 4 && (() => {
                const chosenFamily = families.find((f) => String(f.id) === String(wizardProductForm.family_id));
                return (
                  <div className="space-y-4">
                    <div className="p-4 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] space-y-2 text-xs">
                      <div><strong>Product Type:</strong> {chosenFamily?.category_name} → {chosenFamily?.name}</div>
                      <div><strong>Variety:</strong> {wizardProductForm.variety}</div>
                      <div><strong>Brand:</strong> {wizardProductForm.is_unbranded || !wizardProductForm.brand ? 'Unbranded / Mill-Direct' : wizardProductForm.brand}</div>
                      {wizardProductForm.quality_grade && <div><strong>Quality Grade:</strong> {wizardProductForm.quality_grade}</div>}
                      <div><strong>Pack Size:</strong> {wizardSkuForm.pack_size} {wizardSkuForm.pack_unit} {wizardSkuForm.purchasing_unit} ({wizardSkuForm.packaging_type})</div>
                    </div>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      When you publish, pack details are locked so buyers can order reliably. You can always update your price and stock anytime.
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
                      <Button type="button" variant="outline" size="sm" disabled={wizardSubmitting} onClick={() => setWizardStep(3)}>
                        Back
                      </Button>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button type="button" variant="outline" size="sm" disabled={wizardSubmitting} onClick={() => handleWizardSubmit(false)}>
                          {wizardSubmitting ? 'Saving...' : 'Save as Draft'}
                        </Button>
                        <Button type="button" size="sm" disabled={wizardSubmitting} onClick={() => handleWizardSubmit(true)}>
                          {wizardSubmitting ? 'Publishing...' : 'Publish & Lock Pack'}
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* STEP 5: POST-CREATE GUIDANCE TO ADD PRICE & STOCK */}
              {wizardStep === 5 && (
                <div className="space-y-4 text-center py-2">
                  <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
                  <div className="space-y-1">
                    <h4 className="text-base font-bold text-[var(--text-primary)]">
                      {wizardCreatedSku?.lifecycle_status === 'PUBLISHED' || wizardCreatedSku?.status === 'PUBLISHED'
                        ? 'Product & Pack Published!'
                        : 'Draft Saved!'}
                    </h4>
                    <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
                      {wizardCreatedSku?.lifecycle_status === 'PUBLISHED' || wizardCreatedSku?.status === 'PUBLISHED'
                        ? 'Your product is ready. Next, add your wholesale price and available stock so Lahore buyers can order.'
                        : 'Your product is saved in My Products as Incomplete. Publish its pack size whenever you are ready to sell.'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => setWizardOpen(false)}>
                      Done
                    </Button>
                    {(wizardCreatedSku?.lifecycle_status === 'PUBLISHED' || wizardCreatedSku?.status === 'PUBLISHED') && (
                      <Button
                        type="button"
                        size="sm"
                        icon={Tag}
                        onClick={() => {
                          const created = wizardCreatedSku;
                          setWizardOpen(false);
                          if (created) openCreateOfferModal(created);
                        }}
                      >
                        Add Price &amp; Stock Now
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </Card>
          </div>
        )}
      </div>
    </AppShell>
  );
};

export default SupplierCatalogPage;
