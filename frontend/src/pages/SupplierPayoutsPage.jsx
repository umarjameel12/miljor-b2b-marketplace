import React, { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Building2, RefreshCw, ShieldCheck, AlertTriangle } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import apiClient from '../api/client';

export function SupplierPayoutsPage() {
  const { user, isAuthenticated } = useAuth();
  const [payables, setPayables] = useState([]);
  const [summary, setSummary] = useState({ total_net_payable_pkr: 0, approved_payout_pkr: 0, held_pkr: 0, available_pkr: 0 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const refresh = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiClient.get('/settlements/payables/supplier');
      setPayables(res?.data?.data?.payables || []);
      setSummary(res?.data?.data?.summary || { total_net_payable_pkr: 0, approved_payout_pkr: 0, held_pkr: 0, available_pkr: 0 });
    } catch (err) {
      setError(err.response?.data?.error?.message || 'Unable to load supplier payouts.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isAuthenticated && user?.role === 'SUPPLIER') refresh();
  }, [isAuthenticated, user?.role]);

  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (user?.role !== 'SUPPLIER') return <Navigate to="/" replace />;

  return (
    <AppShell>
      <div className="miljor-fade-up max-w-6xl mx-auto p-4 sm:p-6 space-y-6">
        <header className="rounded-3xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 sm:p-6 shadow-sm flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Building2 className="w-5 h-5 text-[var(--brand-accent)]" />
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text-primary)]">
                Payouts &amp; Earnings
              </h1>
            </div>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
              Track your escrow-protected order earnings, platform commissions, and Admin-approved bank payouts.
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <Link to="/supplier/profile" className="miljor-btn-outline rounded-xl px-3.5 py-2 text-xs font-semibold">
              Bank Settings
            </Link>
            <button
              type="button"
              onClick={refresh}
              disabled={loading}
              className="miljor-btn-primary rounded-xl px-4 py-2 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </header>

        {error && (
          <div role="alert" className="rounded-xl border border-rose-400/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-600 dark:text-rose-400 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <span className="text-xs text-[var(--text-muted)] block">Approved / Released Payouts</span>
            <span className="mt-1.5 block text-2xl font-bold font-mono tabular-nums text-[var(--text-primary)]">
              PKR {Number(summary.approved_payout_pkr || 0).toLocaleString()}
            </span>
          </div>
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <span className="text-xs text-[var(--text-muted)] block">Awaiting Admin Release</span>
            <span className="mt-1.5 block text-2xl font-bold font-mono tabular-nums text-[var(--text-primary)]">
              PKR {Number(summary.available_pkr || 0).toLocaleString()}
            </span>
          </div>
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <span className="text-xs text-[var(--text-muted)] block">Held in Escrow / Disputes</span>
            <span className="mt-1.5 block text-2xl font-bold font-mono tabular-nums text-[var(--text-primary)]">
              PKR {Number(summary.held_pkr || 0).toLocaleString()}
            </span>
          </div>
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <span className="text-xs text-[var(--text-muted)] block">Total Net Earnings</span>
            <span className="mt-1.5 block text-2xl font-bold font-mono tabular-nums text-[var(--text-primary)]">
              PKR {Number(summary.total_net_payable_pkr || 0).toLocaleString()}
            </span>
          </div>
        </div>

        <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">Order Payables &amp; Disbursement History</h2>
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold border miljor-badge-pending">
              {payables.length} Record(s)
            </span>
          </div>
          {loading && payables.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">Loading payout records…</p>
          ) : payables.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">
              No accrued payables yet. Payables appear once buyer orders are paid, delivered, and accrued by Admin.
            </p>
          ) : (
            <div className="space-y-2.5">
              {payables.map((p) => (
                <div key={p.id} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold text-[var(--text-primary)]">{p.order_code}</span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold border miljor-badge-pending">{p.status}</span>
                      {p.disbursement_status && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold border miljor-badge-pending">
                          DISBURSEMENT: {p.disbursement_status}
                        </span>
                      )}
                    </div>
                    <p className="text-[var(--text-secondary)] tabular-nums">
                      Gross: PKR {Number(p.gross_amount || 0).toLocaleString()} · Commission ({p.commission_rate_percent}%): -PKR {Number(p.commission_amount || 0).toLocaleString()} · Net Payable: <strong className="text-[var(--text-primary)]">PKR {Number(p.net_payable_amount || 0).toLocaleString()}</strong>
                    </p>
                    {p.disbursement_code && (
                      <p className="text-[11px] font-mono text-[var(--text-muted)]">
                        Disbursement Ref: {p.disbursement_code}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                    <ShieldCheck className="w-3.5 h-3.5 text-[var(--brand-accent)]" />
                    <span>{p.fulfillment_status}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </AppShell>
  );
}

export default SupplierPayoutsPage;
