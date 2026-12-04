import React, { useEffect, useState, useCallback } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Building2,
  MapPin,
  Tag,
  Layers,
  Package,
  Clock,
  Search,
  ClipboardList,
} from 'lucide-react';
import { AppShell } from '../components/layout/AppShell';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Skeleton } from '../components/ui/Skeleton';
import { SupplierVerificationBadge } from '../components/supplier/SupplierVerificationBadge';
import { BuyerPoolCard } from '../components/pools/BuyerPoolCard';
import suppliersApi from '../api/suppliers';

export const SupplierPublicProfilePage = () => {
  const { id } = useParams();
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [supplier, setSupplier] = useState(null);
  const [catalog, setCatalog] = useState([]);
  const [pools, setPools] = useState([]);
  const [serverTime, setServerTime] = useState(null);
  const [activeTab, setActiveTab] = useState('catalog');
  const [catalogSearch, setCatalogSearch] = useState('');

  const loadProfile = useCallback(async () => {
    try {
      setLoading(true);
      setNotFound(false);
      const data = await suppliersApi.getPublicSupplierProfile(id);
      if (!data?.supplier) {
        setNotFound(true);
        return;
      }
      setSupplier(data.supplier);
      setCatalog(Array.isArray(data.catalog) ? data.catalog : []);
      setPools(Array.isArray(data.pools) ? data.pools : []);
      setServerTime(data.serverTime || null);
    } catch (err) {
      if (err.response?.status === 404 || err.response?.status === 400) {
        setNotFound(true);
      }
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  const filteredCatalog = catalog.filter((item) => {
    const q = catalogSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      (item.title || '').toLowerCase().includes(q) ||
      (item.family_name || '').toLowerCase().includes(q) ||
      (item.category_name || '').toLowerCase().includes(q) ||
      (item.variety || '').toLowerCase().includes(q) ||
      (item.brand || '').toLowerCase().includes(q)
    );
  });

  if (loading) {
    return (
      <AppShell title="Supplier Profile">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-5">
          <Skeleton className="h-44 rounded-2xl" />
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {[1, 2, 3].map((n) => (
              <Skeleton key={n} className="h-52 rounded-2xl" />
            ))}
          </div>
        </div>
      </AppShell>
    );
  }

  if (notFound || !supplier) {
    return (
      <AppShell title="Supplier Not Found">
        <div className="max-w-3xl mx-auto px-4 py-12">
          <Card className="p-8 text-center bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl space-y-4">
            <Building2 className="w-10 h-10 text-[var(--text-muted)] mx-auto" />
            <h1 className="text-lg font-semibold text-[var(--text-primary)]">Supplier Profile Not Found</h1>
            <p className="text-xs text-[var(--text-secondary)]">
              This supplier profile may no longer be available.
            </p>
            <Link to="/suppliers">
              <Button size="sm" className="rounded-xl">Back to Suppliers</Button>
            </Link>
          </Card>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell title={supplier.business_name}>
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        <Link
          to="/suppliers"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Suppliers
        </Link>

        {/* Supplier Profile Header */}
        <Card className="p-5 sm:p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center text-[var(--brand-accent)] shrink-0">
                <Building2 className="w-6 h-6" />
              </div>
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h1 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
                    {supplier.business_name}
                  </h1>
                  <SupplierVerificationBadge
                    status={supplier.verification_status}
                    level={supplier.verification_level}
                    size="sm"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]">
                  <span>{supplier.business_type}</span>
                  {supplier.service_area && (
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                      {supplier.service_area}
                    </span>
                  )}
                  {supplier.verified_at && (
                    <span>Verified {new Date(supplier.verified_at).toLocaleDateString('en-PK')}</span>
                  )}
                </div>
              </div>
            </div>

            <Link to="/procurement" className="self-start shrink-0">
              <Button size="sm" variant="outline" icon={ClipboardList} className="rounded-xl text-xs whitespace-nowrap">
                Request Quote
              </Button>
            </Link>
          </div>

          {supplier.business_description && (
            <p className="text-xs sm:text-sm text-[var(--text-secondary)] leading-relaxed border-t border-[var(--border-subtle)] pt-3.5">
              {supplier.business_description}
            </p>
          )}
        </Card>

        {/* Tabs: Active Catalog & Live Pools */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] pb-3">
          {[
            { id: 'catalog', icon: Tag, label: 'Active Catalog', count: catalog.length },
            { id: 'pools', icon: Layers, label: 'Live Pools', count: pools.length },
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

        {/* Tab Content */}
        <div key={activeTab} className="miljor-tab-panel">
          {activeTab === 'catalog' && (
            <div className="space-y-4">
              {catalog.length > 0 && (
                <div className="relative max-w-md">
                  <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={catalogSearch}
                    onChange={(e) => setCatalogSearch(e.target.value)}
                    placeholder="Filter catalog by product, family, or brand..."
                    className="w-full pl-9 pr-4 py-2 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                  />
                </div>
              )}

              {filteredCatalog.length === 0 ? (
                <Card className="p-8 text-center bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl space-y-2">
                  <Package className="w-8 h-8 text-[var(--text-muted)] mx-auto" />
                  <p className="text-sm font-semibold text-[var(--text-primary)]">No Active Catalog Offers</p>
                  <p className="text-xs text-[var(--text-secondary)]">
                    This supplier currently has no active catalog listings matching your filter.
                  </p>
                </Card>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {filteredCatalog.map((item) => (
                    <Card
                      key={item.listing_id}
                      className="p-4 bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl flex flex-col justify-between gap-3"
                    >
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                          <span className="truncate">{item.category_name} · {item.family_name}</span>
                          {item.fulfilment_lead_time_days && (
                            <span className="inline-flex items-center gap-1 shrink-0">
                              <Clock className="w-3 h-3" />
                              {item.fulfilment_lead_time_days}d
                            </span>
                          )}
                        </div>
                        <h3 className="text-sm font-semibold text-[var(--text-primary)] line-clamp-2">
                          {item.title}
                        </h3>
                        <div className="text-xs text-[var(--text-secondary)] space-y-0.5">
                          <div>{item.pack_size} {item.pack_unit} {item.purchasing_unit} ({item.packaging_type})</div>
                          {item.quality_grade && <div>Grade: {item.quality_grade}</div>}
                        </div>
                      </div>

                      <div className="pt-3 border-t border-[var(--border-subtle)] flex items-end justify-between gap-2">
                        <div>
                          <div className="text-base font-bold text-[var(--text-primary)] tabular-nums">
                            PKR {Number(item.base_unit_price).toLocaleString()}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)]">
                            per {item.pricing_unit} · Min {item.buyer_min_qty}
                          </div>
                        </div>
                        <span className="text-[11px] font-medium px-2 py-0.5 rounded-full border miljor-badge-active">
                          {item.available_stock} in stock
                        </span>
                      </div>
                    </Card>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'pools' && (
            pools.length === 0 ? (
              <Card className="p-8 text-center bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl space-y-2">
                <Layers className="w-8 h-8 text-[var(--text-muted)] mx-auto" />
                <p className="text-sm font-semibold text-[var(--text-primary)]">No Live Pools Right Now</p>
                <p className="text-xs text-[var(--text-secondary)]">
                  Check back soon or request a quote directly via Sourcing Hub.
                </p>
              </Card>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {pools.map((pool) => (
                  <BuyerPoolCard
                    key={`${pool.type}-${pool.id}`}
                    pool={pool}
                    serverTime={serverTime}
                    onChange={loadProfile}
                  />
                ))}
              </div>
            )
          )}
        </div>
      </div>
    </AppShell>
  );
};

export default SupplierPublicProfilePage;
