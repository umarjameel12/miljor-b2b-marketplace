import React, { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import {
  CreditCard,
  RefreshCw,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Clock
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import adminApi from '../api/admin';
import { toast } from 'react-toastify';

const SUB_APPROVERS = ['SUPER_ADMIN', 'OPERATIONS_ADMIN', 'FINANCE_ADMIN', 'ADMIN'];

export function AdminSubscriptionsPage() {
  const { user, isAuthenticated } = useAuth();
  const [activeTab, setActiveTab] = useState('pending'); // 'pending' | 'refunds'
  const [pendingSubs, setPendingSubs] = useState([]);
  const [subRefunds, setSubRefunds] = useState([]);
  const [subBusyId, setSubBusyId] = useState(null);
  const [refundBusyId, setRefundBusyId] = useState(null);
  const [rejectReasons, setRejectReasons] = useState({});
  const [manualRefundForms, setManualRefundForms] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const canApproveSubs = SUB_APPROVERS.includes(user?.role);

  const refresh = async () => {
    setLoading(true);
    setError('');
    try {
      const [subRes, refundRes] = await Promise.all([
        adminApi.getPendingSubscriptions(),
        adminApi.getSubscriptionRefunds(),
      ]);
      setPendingSubs(subRes?.data?.pending || []);
      setSubRefunds(refundRes?.data?.refunds || []);
    } catch (err) {
      setError(err.response?.data?.error?.message || 'Unable to load subscription queue.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isAuthenticated && canApproveSubs) refresh();
    else setLoading(false);
  }, [isAuthenticated, canApproveSubs]);

  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (!canApproveSubs) return <Navigate to="/admin" replace />;

  const handleApproveSub = async (subId) => {
    try {
      setSubBusyId(subId);
      await adminApi.approveSubscription(subId, 'Verified Safepay payment approved by admin');
      toast.success('Subscription approved and activated.');
      await refresh();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'Failed to approve subscription.');
    } finally {
      setSubBusyId(null);
    }
  };

  const handleRejectSub = async (subId) => {
    const reason = String(rejectReasons[subId] || '').trim();
    if (reason.length < 5) {
      toast.error('Enter a rejection reason (at least 5 characters).');
      return;
    }
    try {
      setSubBusyId(subId);
      const res = await adminApi.rejectSubscription(subId, reason);
      const refundStatus = res?.data?.refund?.status || 'REFUND_PENDING';
      if (refundStatus === 'REFUNDED') {
        toast.info('Subscription rejected and full refund confirmed by Safepay.');
      } else if (refundStatus === 'REFUND_FAILED') {
        toast.warning('Subscription rejected; Safepay refund failed and is queued for retry.');
      } else {
        toast.info(`Subscription rejected; refund status: ${refundStatus}.`);
      }
      await refresh();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'Failed to reject subscription.');
    } finally {
      setSubBusyId(null);
    }
  };

  const handleRetryRefund = async (subscriptionId) => {
    try {
      setRefundBusyId(subscriptionId);
      const res = await adminApi.retrySubscriptionRefund(subscriptionId);
      const st = res?.data?.refund?.status || 'REFUND_PENDING';
      if (st === 'REFUNDED') toast.success('Full refund confirmed by Safepay.');
      else if (st === 'REFUND_FAILED') toast.error(res?.data?.refund?.failure_reason || 'Safepay refund retry failed.');
      else toast.info(`Refund status updated: ${st}.`);
      await refresh();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'Failed to retry refund.');
    } finally {
      setRefundBusyId(null);
    }
  };

  const handleSyncRefund = async (subscriptionId) => {
    try {
      setRefundBusyId(subscriptionId);
      const res = await adminApi.syncSubscriptionRefund(subscriptionId);
      const st = res?.data?.refund?.status || 'REFUND_PROCESSING';
      toast.info(`Synced Safepay refund status: ${st}.`);
      await refresh();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'Failed to sync refund status.');
    } finally {
      setRefundBusyId(null);
    }
  };

  const handleManualReconcileRefund = async (subscriptionId) => {
    const form = manualRefundForms[subscriptionId] || {};
    const ref = String(form.ref || '').trim();
    const notes = String(form.notes || '').trim();
    if (ref.length < 6 || notes.length < 10) {
      toast.error('Enter Safepay refund reference (6+ chars) and evidence notes (10+ chars).');
      return;
    }
    try {
      setRefundBusyId(subscriptionId);
      await adminApi.manualReconcileSubscriptionRefund(subscriptionId, {
        provider_refund_reference: ref,
        evidence_notes: notes,
      });
      toast.success('Manual Safepay refund recorded and confirmed REFUNDED.');
      await refresh();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || 'Failed to record manual refund.');
    } finally {
      setRefundBusyId(null);
    }
  };

  return (
    <AppShell title="Subscriptions">
      <div className="miljor-fade-up max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[var(--text-primary)]">
              Supplier Subscriptions
            </h1>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1">
              Review Safepay-verified upgrades and manage refund reconciliation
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

        {/* Compact KPI Strip */}
        <div className="grid grid-cols-2 gap-3 max-w-md">
          <button
            type="button"
            onClick={() => setActiveTab('pending')}
            className={`rounded-2xl border px-4 py-3 text-left transition-colors cursor-pointer ${
              activeTab === 'pending'
                ? 'border-[var(--brand-accent)]/50 bg-[var(--bg-surface)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-card)]'
            }`}
          >
            <span className="block text-[11px] font-medium text-[var(--text-muted)]">Pending Approvals</span>
            <span className="mt-0.5 block text-xl font-semibold tabular-nums text-[var(--text-primary)]">{pendingSubs.length}</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('refunds')}
            className={`rounded-2xl border px-4 py-3 text-left transition-colors cursor-pointer ${
              activeTab === 'refunds'
                ? 'border-[var(--brand-accent)]/50 bg-[var(--bg-surface)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-card)]'
            }`}
          >
            <span className="block text-[11px] font-medium text-[var(--text-muted)]">Refund Queue</span>
            <span className="mt-0.5 block text-xl font-semibold tabular-nums text-[var(--text-primary)]">{subRefunds.length}</span>
          </button>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] pb-3">
          {[
            { id: 'pending', label: 'Pending Approvals', count: pendingSubs.length, icon: Clock },
            { id: 'refunds', label: 'Refund Reconciliation', count: subRefunds.length, icon: CreditCard },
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
                    ? 'bg-[var(--brand-accent)] text-[#17332a] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                }`}
              >
                <IconComp className="w-3.5 h-3.5 shrink-0" />
                <span>{tab.label}</span>
                <span className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold tabular-nums ${
                  isActive ? 'bg-black/15 text-[#17332a]' : 'bg-[var(--bg-elevated)] text-[var(--text-muted)] border border-[var(--border-subtle)]'
                }`}>
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {error && (
          <div role="alert" className="rounded-xl border border-rose-500/30 bg-[var(--bg-card)] p-4 flex items-center gap-2 text-xs text-rose-600 dark:text-rose-400">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div key={activeTab} className="miljor-tab-panel">
          {activeTab === 'pending' && (
            <div className="space-y-3">
              {loading ? (
                <div className="p-8 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-center text-xs text-[var(--text-muted)]">
                  Loading pending subscriptions...
                </div>
              ) : pendingSubs.length === 0 ? (
                <div className="p-8 rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] text-center text-xs text-[var(--text-secondary)]">
                  No Safepay-verified subscription upgrades awaiting approval.
                </div>
              ) : (
                pendingSubs.map((sub) => (
                  <div key={sub.id} className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-[var(--text-primary)]">
                            {sub.business_name || sub.full_name || `Supplier #${sub.supplier_id}`}
                          </span>
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold border miljor-badge-pending">
                            {sub.plan_code}
                          </span>
                          <span className="miljor-badge-verified px-2 py-0.5 rounded-full text-[10px] font-semibold border">
                            {sub.payment_status || 'VERIFIED'}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--text-secondary)] tabular-nums">
                          {sub.currency || 'PKR'} {Number(sub.amount_pkr || sub.price_pkr || 0).toLocaleString()} · Order {sub.order_code}
                          {sub.tracker_token ? ` · Tracker ${sub.tracker_token}` : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={subBusyId === sub.id}
                        onClick={() => handleApproveSub(sub.id)}
                        className="landing-gradient-cta px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{subBusyId === sub.id ? 'Working...' : 'Approve & Activate'}</span>
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border-subtle)]">
                      <input
                        type="text"
                        placeholder="Rejection reason (min 5 chars)..."
                        value={rejectReasons[sub.id] || ''}
                        onChange={(e) => setRejectReasons((prev) => ({ ...prev, [sub.id]: e.target.value }))}
                        className="flex-1 min-w-[220px] px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                      />
                      <button
                        type="button"
                        disabled={subBusyId === sub.id}
                        onClick={() => handleRejectSub(sub.id)}
                        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:border-rose-400/50 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 inline-flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Reject &amp; Refund</span>
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {activeTab === 'refunds' && (
            <div className="space-y-3">
              {loading ? (
                <div className="p-8 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-center text-xs text-[var(--text-muted)]">
                  Loading refund reconciliation queue...
                </div>
              ) : subRefunds.length === 0 ? (
                <div className="p-8 rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] text-center text-xs text-[var(--text-secondary)]">
                  No subscription refunds in queue.
                </div>
              ) : (
                subRefunds.map((rf) => (
                  <div key={rf.refund_id || rf.id || rf.subscription_id} className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-[var(--text-primary)]">
                            {rf.business_name || rf.full_name || `Supplier #${rf.supplier_id}`}
                          </span>
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold border miljor-badge-pending">
                            {rf.refund_status}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--text-secondary)] tabular-nums">
                          {rf.plan_code} · {rf.currency || 'PKR'} {Number(rf.amount_pkr || rf.refund_amount_pkr || 0).toLocaleString()} · Order {rf.order_code}
                          {rf.attempt_count != null ? ` · Attempts: ${rf.attempt_count}` : ''}
                        </p>
                        {rf.rejection_reason && (
                          <p className="text-xs text-[var(--text-muted)]">Rejection: {rf.rejection_reason}</p>
                        )}
                        {rf.failure_reason && (
                          <p className="text-xs text-rose-600 dark:text-rose-400">Reason: {rf.failure_reason}</p>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {['REFUND_PENDING', 'REFUND_FAILED'].includes(rf.refund_status) && (
                          <button
                            type="button"
                            disabled={refundBusyId === rf.subscription_id}
                            onClick={() => handleRetryRefund(rf.subscription_id)}
                            className="miljor-btn-primary rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50"
                          >
                            Retry Refund
                          </button>
                        )}
                        {rf.refund_status !== 'REFUNDED' && (
                          <button
                            type="button"
                            disabled={refundBusyId === rf.subscription_id}
                            onClick={() => handleSyncRefund(rf.subscription_id)}
                            className="miljor-btn-outline rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50"
                          >
                            Sync Safepay
                          </button>
                        )}
                      </div>
                    </div>

                    {rf.refund_status !== 'REFUNDED' && (
                      <div className="grid sm:grid-cols-3 gap-2 pt-2 border-t border-[var(--border-subtle)]">
                        <input
                          type="text"
                          placeholder="Safepay refund ref (6+ chars)"
                          value={(manualRefundForms[rf.subscription_id] || {}).ref || ''}
                          onChange={(e) => setManualRefundForms((prev) => ({
                            ...prev,
                            [rf.subscription_id]: { ...(prev[rf.subscription_id] || {}), ref: e.target.value }
                          }))}
                          className="px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                        />
                        <input
                          type="text"
                          placeholder="Evidence notes (10+ chars)"
                          value={(manualRefundForms[rf.subscription_id] || {}).notes || ''}
                          onChange={(e) => setManualRefundForms((prev) => ({
                            ...prev,
                            [rf.subscription_id]: { ...(prev[rf.subscription_id] || {}), notes: e.target.value }
                          }))}
                          className="px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                        />
                        <button
                          type="button"
                          disabled={refundBusyId === rf.subscription_id}
                          onClick={() => handleManualReconcileRefund(rf.subscription_id)}
                          className="miljor-btn-outline rounded-xl px-3.5 py-2 text-xs font-semibold cursor-pointer disabled:opacity-50"
                        >
                          Record Manual Refund
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}

export default AdminSubscriptionsPage;
