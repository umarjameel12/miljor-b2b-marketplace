import React, { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import {
  ShieldCheck,
  Users,
  RefreshCw,
  AlertTriangle,
  ArrowRight,
  Building2,
  Tag,
  Layers,
  ClipboardList
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import adminApi from '../api/admin';
import catalogApi from '../api/catalog';
import apiClient from '../api/client';

const VERIFIERS = ['SUPER_ADMIN', 'VERIFICATION_ADMIN', 'ADMIN'];
const ADMINS = [...VERIFIERS, 'OPERATIONS_ADMIN', 'FINANCE_ADMIN', 'SUPPORT_ADMIN'];
const CATALOG = ['SUPER_ADMIN', 'VERIFICATION_ADMIN', 'OPERATIONS_ADMIN', 'ADMIN'];
const SUB_APPROVERS = ['SUPER_ADMIN', 'OPERATIONS_ADMIN', 'FINANCE_ADMIN', 'ADMIN'];

export function AdminDashboardPage() {
  const { user, isAuthenticated } = useAuth();
  const [pending, setPending] = useState([]);
  const [pendingSubs, setPendingSubs] = useState([]);
  const [subRefunds, setSubRefunds] = useState([]);
  const [pendingRequests, setPendingRequests] = useState([]);
  const [poolEscrows, setPoolEscrows] = useState([]);
  const [escrowBusy, setEscrowBusy] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const role = user?.role;
  const canVerify = VERIFIERS.includes(role);
  const canCatalog = CATALOG.includes(role);
  const canApproveSubs = SUB_APPROVERS.includes(role);

  const refresh = async () => {
    setLoading(true);
    setError('');
    try {
      const [supRes, subRes, refundRes, reqRes, escrowRes] = await Promise.all([
        canVerify ? adminApi.getPendingSuppliers() : Promise.resolve(null),
        canApproveSubs ? adminApi.getPendingSubscriptions() : Promise.resolve(null),
        canApproveSubs ? adminApi.getSubscriptionRefunds() : Promise.resolve(null),
        canCatalog ? catalogApi.adminGetCatalogRequests({ status: 'PENDING_REVIEW' }).catch(() => null) : Promise.resolve(null),
        apiClient.get('/settlements/admin/pools-escrow').catch(() => null),
      ]);
      if (supRes) setPending(supRes?.data?.suppliers || []);
      if (subRes) setPendingSubs(subRes?.data?.pending || []);
      if (refundRes) setSubRefunds(refundRes?.data?.refunds || []);
      if (reqRes) setPendingRequests(reqRes?.data?.requests || []);
      if (escrowRes) setPoolEscrows(escrowRes?.data?.data?.pools || []);
    } catch (err) {
      setError(err.response?.data?.error?.message || 'Unable to load admin overview.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isAuthenticated && (canVerify || canApproveSubs || canCatalog)) refresh();
  }, [isAuthenticated, canVerify, canApproveSubs, canCatalog]);

  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (!ADMINS.includes(role)) {
    return <Navigate to={user?.role === 'SUPPLIER' ? '/supplier/dashboard' : '/'} replace />;
  }

  const openRefunds = subRefunds.filter((rf) => rf.refund_status !== 'REFUNDED').length;

  return (
    <AppShell title="Admin Console">
      <main className="miljor-fade-up mx-auto max-w-6xl w-full min-w-0 px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[var(--text-primary)]">
              Admin Console
            </h1>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1">
              Supplier verification, subscriptions, and catalog governance
            </p>
          </div>
          <button
            type="button"
            onClick={refresh}
            disabled={loading}
            className="miljor-btn-outline rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {error && (
          <p role="alert" className="rounded-xl border border-rose-500/30 bg-[var(--bg-card)] p-3.5 text-xs text-rose-600 dark:text-rose-400 flex gap-2 items-center">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </p>
        )}

        {/* Compact Executive KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3.5">
            <span className="block text-[11px] font-medium text-[var(--text-muted)]">Supplier Applications</span>
            <span className="mt-1 block text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
              {loading ? '…' : pending.length}
            </span>
          </div>
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3.5">
            <span className="block text-[11px] font-medium text-[var(--text-muted)]">Pending Subscriptions</span>
            <span className="mt-1 block text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
              {loading ? '…' : pendingSubs.length}
            </span>
          </div>
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3.5">
            <span className="block text-[11px] font-medium text-[var(--text-muted)]">Open Refunds</span>
            <span className="mt-1 block text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
              {loading ? '…' : openRefunds}
            </span>
          </div>
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3.5">
            <span className="block text-[11px] font-medium text-[var(--text-muted)]">Catalog Requests</span>
            <span className="mt-1 block text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
              {loading ? '…' : pendingRequests.length}
            </span>
          </div>
        </div>

        {/* Pool Escrow & Cohort Payout Release Summary Card */}
        <Link
          to="/admin/escrow"
          className="block rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 hover:border-[var(--brand-accent)]/50 transition-all group"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-[var(--text-primary)]">Pool Escrow &amp; Cohort Payout Release</h2>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                {poolEscrows.length} Active Cohort(s) · Open dedicated Escrow &amp; Payouts workspace to release payouts or assess refunds
              </p>
            </div>
            <ArrowRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--brand-accent)] transition-colors" />
          </div>
        </Link>

        {/* Focused Admin Workspaces */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {canVerify && (
            <Link
              to="/admin/verifications"
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3 hover:border-[var(--brand-accent)]/50 transition-all group"
            >
              <div className="flex items-center justify-between">
                <div className="p-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
                  <Users className="w-4 h-4 text-[var(--brand-accent)]" />
                </div>
                <ArrowRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--brand-accent)] transition-colors" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">Supplier Verification</h2>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  {pending.length} applications awaiting review
                </p>
              </div>
            </Link>
          )}

          {canApproveSubs && (
            <Link
              to="/admin/subscriptions"
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3 hover:border-[var(--brand-accent)]/50 transition-all group"
            >
              <div className="flex items-center justify-between">
                <div className="p-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
                  <Building2 className="w-4 h-4 text-[var(--brand-accent)]" />
                </div>
                <ArrowRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--brand-accent)] transition-colors" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">Subscriptions</h2>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  {pendingSubs.length} pending approvals · {openRefunds} refunds
                </p>
              </div>
            </Link>
          )}

          {canCatalog && (
            <>
              <Link
                to="/admin/catalog/categories"
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3 hover:border-[var(--brand-accent)]/50 transition-all group"
              >
                <div className="flex items-center justify-between">
                  <div className="p-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
                    <Tag className="w-4 h-4 text-[var(--brand-accent)]" />
                  </div>
                  <ArrowRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--brand-accent)] transition-colors" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">Categories</h2>
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                    Manage, archive, or delete categories
                  </p>
                </div>
              </Link>

              <Link
                to="/admin/catalog/families"
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3 hover:border-[var(--brand-accent)]/50 transition-all group"
              >
                <div className="flex items-center justify-between">
                  <div className="p-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
                    <Layers className="w-4 h-4 text-[var(--brand-accent)]" />
                  </div>
                  <ArrowRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--brand-accent)] transition-colors" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">Product Families</h2>
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                    Manage units, archive, or delete families
                  </p>
                </div>
              </Link>

              <Link
                to="/admin/catalog/requests"
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3 hover:border-[var(--brand-accent)]/50 transition-all group"
              >
                <div className="flex items-center justify-between">
                  <div className="p-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
                    <ClipboardList className="w-4 h-4 text-[var(--brand-accent)]" />
                  </div>
                  <ArrowRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--brand-accent)] transition-colors" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">Catalog Requests</h2>
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                    {pendingRequests.length} new family requests pending
                  </p>
                </div>
              </Link>
            </>
          )}
        </div>
      </main>
    </AppShell>
  );
}

export default AdminDashboardPage;
