import React, { useEffect, useState, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { Building2, Search, MapPin, ShieldCheck, Layers, Tag, ArrowRight } from 'lucide-react';
import { AppShell } from '../components/layout/AppShell';
import { Card } from '../components/ui/Card';
import { Skeleton } from '../components/ui/Skeleton';
import { SupplierVerificationBadge } from '../components/supplier/SupplierVerificationBadge';
import suppliersApi from '../api/suppliers';

export const SuppliersDirectoryPage = () => {
  const [loading, setLoading] = useState(true);
  const [suppliers, setSuppliers] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [verifiedOnly, setVerifiedOnly] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        setLoading(true);
        const data = await suppliersApi.listPublicSuppliers();
        if (active) {
          setSuppliers(Array.isArray(data?.suppliers) ? data.suppliers : []);
        }
      } catch (err) {
        console.error('[SuppliersDirectoryPage] Failed to load suppliers:', err);
      } finally {
        if (active) setLoading(false);
      }
    };
    load();
    return () => { active = false; };
  }, []);

  const filteredSuppliers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return suppliers.filter((s) => {
      if (verifiedOnly && s.verification_status !== 'VERIFIED') return false;
      if (!q) return true;
      return (
        (s.business_name || '').toLowerCase().includes(q) ||
        (s.business_type || '').toLowerCase().includes(q) ||
        (s.service_area || '').toLowerCase().includes(q) ||
        (s.business_description || '').toLowerCase().includes(q)
      );
    });
  }, [suppliers, searchQuery, verifiedOnly]);

  return (
    <AppShell title="Suppliers">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[var(--text-primary)]">
              Wholesale Suppliers
            </h1>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1">
              Explore verified Lahore suppliers, their active catalog offers, and live buying pools
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
            <span className="px-2.5 py-1 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] tabular-nums">
              {filteredSuppliers.length} suppliers
            </span>
          </div>
        </div>

        {/* Search & Filter Bar */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by supplier name, business type, or Lahore area..."
              className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] text-xs sm:text-sm text-[var(--text-primary)] focus:outline-none focus:border-[var(--brand-accent)]"
            />
          </div>
          <button
            type="button"
            onClick={() => setVerifiedOnly((prev) => !prev)}
            className={`h-10 px-4 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-2 transition-all cursor-pointer whitespace-nowrap ${
              verifiedOnly
                ? 'bg-[var(--brand-accent)] text-[var(--text-on-champagne)] border-[var(--brand-accent)]'
                : 'bg-[var(--bg-card)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:text-[var(--text-primary)]'
            }`}
          >
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>Verified Only</span>
          </button>
        </div>

        {/* Directory Grid */}
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <Skeleton key={n} className="h-56 rounded-2xl" />
            ))}
          </div>
        ) : filteredSuppliers.length === 0 ? (
          <Card className="p-10 text-center bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl space-y-2">
            <Building2 className="w-9 h-9 text-[var(--text-muted)] mx-auto" />
            <h2 className="text-base font-semibold text-[var(--text-primary)]">No suppliers match your filter</h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Try clearing your search or turning off the Verified Only filter.
            </p>
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {filteredSuppliers.map((supplier) => (
              <Link
                key={supplier.supplier_id}
                to={`/suppliers/${supplier.supplier_id}`}
                className="group block h-full"
              >
                <Card className="h-full p-5 bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl flex flex-col justify-between gap-4 transition-all duration-200 group-hover:-translate-y-0.5 group-hover:border-[var(--brand-accent)]/50">
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="w-10 h-10 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center text-[var(--brand-accent)] shrink-0">
                        <Building2 className="w-5 h-5" />
                      </div>
                      <SupplierVerificationBadge
                        status={supplier.verification_status}
                        level={supplier.verification_level}
                        size="sm"
                      />
                    </div>

                    <div>
                      <h2 className="text-base font-semibold text-[var(--text-primary)] group-hover:text-[var(--brand-accent)] transition-colors line-clamp-1">
                        {supplier.business_name}
                      </h2>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-muted)] mt-1">
                        <span>{supplier.business_type}</span>
                        {supplier.service_area && (
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="w-3 h-3" />
                            {supplier.service_area}
                          </span>
                        )}
                      </div>
                    </div>

                    {supplier.business_description && (
                      <p className="text-xs text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                        {supplier.business_description}
                      </p>
                    )}
                  </div>

                  <div className="pt-3 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-3 text-xs text-[var(--text-secondary)] tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <Tag className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                        {Number(supplier.active_offers_count || 0)} offers
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Layers className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                        {Number(supplier.active_pools_count || 0)} pools
                      </span>
                    </div>
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--brand-accent)]">
                      <span>View</span>
                      <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                    </span>
                  </div>
                </Card>
              </Link>
            ))}
          </div>
        )}
      </div>
    </AppShell>
  );
};

export default SuppliersDirectoryPage;
