import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import {
  Package,
  Layers,
  FileText,
  AlertCircle,
  ArrowRight,
  ShieldCheck,
  Tag,
  MapPin,
  Plus,
  ExternalLink,
  Clock,
  CreditCard
} from 'lucide-react';
import { toast } from 'react-toastify';

export const SupplierDashboardPage = () => {
  const { user, token } = useAuth();
  const [loading, setLoading] = useState(true);
  const [subscription, setSubscription] = useState(null);
  const [profile, setProfile] = useState(null);
  const [pools, setPools] = useState([]);
  const [openRequestsCount, setOpenRequestsCount] = useState(0);

  useEffect(() => {
    const fetchData = async () => {
      try {
        setLoading(true);
        const headers = { Authorization: `Bearer ${token}` };
        const [subRes, profRes, poolsRes, openReqRes] = await Promise.allSettled([
          fetch('/api/v1/supplier/subscription', { headers }),
          fetch('/api/v1/supplier/profile', { headers }),
          fetch('/api/v1/pools/supplier/my', { headers }),
          fetch('/api/v1/procurement/supplier/open-requests', { headers }),
        ]);

        if (subRes.status === 'fulfilled' && subRes.value.ok) {
          const subData = await subRes.value.json();
          setSubscription(subData.data?.entitlements || null);
        }
        if (profRes.status === 'fulfilled' && profRes.value.ok) {
          const profData = await profRes.value.json();
          setProfile(profData.data?.profile || null);
        }
        if (poolsRes.status === 'fulfilled' && poolsRes.value.ok) {
          const poolsData = await poolsRes.value.json();
          const list = poolsData.data?.pools || poolsData.pools || [];
          setPools(Array.isArray(list) ? list : []);
        }
        if (openReqRes.status === 'fulfilled' && openReqRes.value.ok) {
          const openData = await openReqRes.value.json();
          const reqs = openData.data?.requests || openData.requests || [];
          setOpenRequestsCount(Array.isArray(reqs) ? reqs.length : 0);
        }
      } catch {
        toast.error('Failed to load supplier dashboard data');
      } finally {
        setLoading(false);
      }
    };

    if (token) {
      fetchData();
    }
  }, [token]);

  const currentPlan = subscription?.plan_code || subscription?.current_plan || 'STARTER';
  const maxFam = subscription?.max_allowed_families ?? subscription?.max_families ?? 4;
  const usedFam = subscription?.active_families_count ?? subscription?.used_distinct_families ?? 0;
  const remainingFam =
    subscription?.remaining_family_slots !== undefined
      ? subscription.remaining_family_slots
      : subscription?.remaining_slots !== undefined
        ? subscription.remaining_slots
        : Math.max(0, maxFam - usedFam);
  const percentUsed = maxFam > 0 ? Math.min(100, Math.round((usedFam / maxFam) * 100)) : 0;

  const activePoolsCount = pools.filter((p) =>
    ['OPEN', 'ACTIVE', 'LOCKED', 'IN_PROGRESS'].includes(String(p.status || '').toUpperCase())
  ).length;
  const isVerified = profile?.verification_status === 'VERIFIED';

  return (
    <AppShell>
      <div className="miljor-fade-up max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-7 w-full space-y-6">
        {/* Editorial Header */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-5 border-b border-[var(--border-subtle)]">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-[11px] uppercase tracking-[0.16em] font-semibold text-[var(--brand-accent)]">
                Supplier Operations Hub
              </span>
              {isVerified ? (
                <span className="inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full border miljor-badge-active font-medium">
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>Verified Supplier</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full border miljor-badge-pending font-medium">
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span>{(profile?.verification_status || 'PENDING').replace(/_/g, ' ')}</span>
                </span>
              )}
            </div>

            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text-primary)]">
              {profile?.business_name || user?.business_name || user?.full_name || 'Supplier Portal'}
            </h1>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)] max-w-2xl">
              Manage wholesale catalog slots, live buying pools, buyer quote requests, and Lahore cluster fulfillment.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <Link
              to="/supplier/pools"
              className="inline-flex items-center justify-center gap-2 h-10 px-4 rounded-xl border border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--text-primary)] text-xs font-semibold hover:border-[var(--brand-accent)] transition-colors whitespace-nowrap"
            >
              <Layers className="w-4 h-4 shrink-0 text-[var(--brand-accent)]" />
              <span>Pool Management</span>
            </Link>
            <Link
              to="/supplier/catalog/new"
              className="miljor-btn-primary inline-flex items-center justify-center gap-2 h-10 px-4 rounded-xl text-xs font-semibold whitespace-nowrap"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span>Add Product</span>
            </Link>
          </div>
        </div>

        {/* Over-limit warning */}
        {subscription?.is_over_limit && (
          <div className="p-4 rounded-2xl border border-amber-500/30 bg-amber-500/10 flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <h4 className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                Active Catalog Exceeds Current Plan Allowance
              </h4>
              <p className="text-xs text-[var(--text-secondary)]">
                You have {usedFam} active product families published on a {maxFam}-slot plan. Upgrade to publish additional families.
              </p>
              <Link
                to="/supplier/subscription"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--brand-accent)] hover:underline pt-0.5"
              >
                <span>Upgrade Plan</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>
        )}

        {/* 4-Card Minimal KPI Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="miljor-card-lift p-5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Catalog Slots
              </span>
              <span className="text-[10px] px-2 py-0.5 rounded-full font-semibold border border-[var(--border-default)] text-[var(--brand-accent)]">
                {currentPlan}
              </span>
            </div>
            <div>
              <div className="flex items-baseline gap-1.5 tabular-nums">
                <span className="text-2xl font-bold text-[var(--text-primary)]">{loading ? '—' : usedFam}</span>
                <span className="text-xs text-[var(--text-muted)]">/ {maxFam} families</span>
              </div>
              <div className="w-full bg-[var(--bg-surface)] h-1.5 rounded-full overflow-hidden mt-2.5">
                <div
                  className="h-full transition-all duration-300 rounded-full"
                  style={{
                    width: `${percentUsed}%`,
                    backgroundColor: percentUsed >= 100 ? '#d97706' : 'var(--brand-accent)',
                  }}
                />
              </div>
            </div>
            <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
              <span>{remainingFam} slots left</span>
              <Link to="/supplier/subscription" className="font-semibold text-[var(--brand-accent)] hover:underline">
                Manage Plan
              </Link>
            </div>
          </div>

          <Link
            to="/supplier/pools"
            className="miljor-card-lift p-5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--brand-accent)] transition-colors flex flex-col justify-between gap-3"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Live Pools
              </span>
              <Layers className="w-4 h-4 text-[var(--brand-accent)]" />
            </div>
            <div className="flex items-baseline gap-2 tabular-nums">
              <span className="text-2xl font-bold text-[var(--text-primary)]">
                {loading ? '—' : activePoolsCount}
              </span>
              <span className="text-xs text-[var(--text-muted)]">active ({pools.length} total)</span>
            </div>
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--brand-accent)]">
              <span>Manage batches &amp; volume</span>
              <ArrowRight className="w-3 h-3" />
            </span>
          </Link>

          <Link
            to="/procurement"
            className="miljor-card-lift p-5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--brand-accent)] transition-colors flex flex-col justify-between gap-3"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Buyer Requests
              </span>
              <FileText className="w-4 h-4 text-[var(--brand-accent)]" />
            </div>
            <div className="flex items-baseline gap-2 tabular-nums">
              <span className="text-2xl font-bold text-[var(--text-primary)]">
                {loading ? '—' : openRequestsCount}
              </span>
              <span className="text-xs text-[var(--text-muted)]">open in Sourcing Hub</span>
            </div>
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--brand-accent)]">
              <span>Quote buyer demand</span>
              <ArrowRight className="w-3 h-3" />
            </span>
          </Link>

          <Link
            to="/supplier/profile"
            className="miljor-card-lift p-5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--brand-accent)] transition-colors flex flex-col justify-between gap-3"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Service Hub
              </span>
              <MapPin className="w-4 h-4 text-[var(--brand-accent)]" />
            </div>
            <div>
              <div className="text-sm font-semibold text-[var(--text-primary)] truncate">
                {profile?.lahore_service_area || 'Lahore — Configure Hub'}
              </div>
              <div className="text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                {profile?.warehouse_address || 'Update dispatch address'}
              </div>
            </div>
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--brand-accent)]">
              <span>Delivery &amp; cluster settings</span>
              <ArrowRight className="w-3 h-3" />
            </span>
          </Link>
        </div>

        {/* 2-Column Main Workspace */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left: Buyer-Facing Operations */}
          <div className="lg:col-span-7 p-6 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] space-y-4">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Buyer-Facing Operations
                </h2>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  Keep offers, pools, and specifications accurate so Lahore buyers can reserve with confidence.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Link
                to="/procurement"
                className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--brand-accent)] transition-colors flex items-start justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                    <FileText className="w-4 h-4 text-[var(--brand-accent)] shrink-0" />
                    <span>Sourcing Hub</span>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                    Submit direct quotes to commercial kitchens and caterers.
                  </p>
                </div>
                {openRequestsCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--brand-accent)]/15 text-[var(--brand-accent)] tabular-nums shrink-0">
                    {openRequestsCount}
                  </span>
                )}
              </Link>

              <Link
                to="/supplier/pools"
                className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--brand-accent)] transition-colors flex items-start justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                    <Layers className="w-4 h-4 text-[var(--brand-accent)] shrink-0" />
                    <span>Pool Management</span>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                    Launch bulk pools, track fill tiers, and confirm dispatches.
                  </p>
                </div>
                <ArrowRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0 mt-0.5" />
              </Link>

              <Link
                to="/supplier/catalog"
                className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--brand-accent)] transition-colors flex items-start justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                    <Package className="w-4 h-4 text-[var(--brand-accent)] shrink-0" />
                    <span>Approved Products</span>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                    Manage your verified product specifications and pack sizes.
                  </p>
                </div>
                <ArrowRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0 mt-0.5" />
              </Link>

              <Link
                to="/supplier/offers"
                className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--brand-accent)] transition-colors flex items-start justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                    <Tag className="w-4 h-4 text-[var(--brand-accent)] shrink-0" />
                    <span>Price &amp; Offers</span>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                    Update wholesale rates, MOQs, and volume discount tiers.
                  </p>
                </div>
                <ArrowRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0 mt-0.5" />
              </Link>
            </div>
          </div>

          {/* Right: Verification & Settlement Trust */}
          <div className="lg:col-span-5 p-6 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Trust &amp; Settlement
                </h2>
                <span className="text-[11px] font-medium text-[var(--text-muted)]">
                  {profile?.verification_level?.replace(/_/g, ' ') || 'LEVEL 1'}
                </span>
              </div>

              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                  <span className="text-[var(--text-secondary)] flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[var(--brand-accent)]" />
                    <span>Tax NTN</span>
                  </span>
                  <span className="font-semibold text-[var(--text-primary)] tabular-nums">
                    {profile?.tax_ntn || 'Not configured'}
                  </span>
                </div>

                <div className="flex items-center justify-between p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                  <span className="text-[var(--text-secondary)] flex items-center gap-2">
                    <CreditCard className="w-4 h-4 text-[var(--brand-accent)]" />
                    <span>Settlement Account</span>
                  </span>
                  <span className="font-semibold text-[var(--text-primary)] font-mono text-[11px]">
                    {profile?.bank_name ? `${profile.bank_name} · ${profile.bank_iban_masked || 'Configured'}` : 'Not configured'}
                  </span>
                </div>
              </div>

              {profile?.pending_change_request && (
                <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-[11px] text-amber-700 dark:text-amber-300 flex items-center gap-2">
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span>Profile edit request pending Admin approval.</span>
                </div>
              )}
            </div>

            <Link
              to="/supplier/profile"
              className="inline-flex items-center justify-between p-3 rounded-xl border border-[var(--border-default)] hover:border-[var(--brand-accent)] text-xs font-semibold text-[var(--text-primary)] transition-colors"
            >
              <span>Manage Business Profile &amp; Delivery Hub</span>
              <ArrowRight className="w-4 h-4 text-[var(--brand-accent)]" />
            </Link>
          </div>
        </div>
      </div>
    </AppShell>
  );
};

export default SupplierDashboardPage;
