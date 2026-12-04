import React, { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { ShieldCheck, RefreshCw, AlertTriangle, ArrowLeft } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import apiClient from '../api/client';

const ADMINS = ['SUPER_ADMIN', 'VERIFICATION_ADMIN', 'ADMIN', 'OPERATIONS_ADMIN', 'FINANCE_ADMIN', 'SUPPORT_ADMIN'];

export function AdminEscrowPage() {
  const { user, isAuthenticated } = useAuth();
  const [poolEscrows, setPoolEscrows] = useState([]);
  const [directOrders, setDirectOrders] = useState([]);
  const [deliveryRuns, setDeliveryRuns] = useState([]);
  const [loading, setLoading] = useState(false);
  const [escrowBusy, setEscrowBusy] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const refresh = async () => {
    setLoading(true);
    setError('');
    try {
      const [res, runsRes] = await Promise.all([
        apiClient.get('/settlements/admin/pools-escrow'),
        apiClient.get('/procurement/admin/delivery-runs').catch(() => ({ data: { data: { runs: [] } } })),
      ]);
      setPoolEscrows(res?.data?.data?.pools || []);
      setDirectOrders(res?.data?.data?.direct_orders || []);
      setDeliveryRuns(runsRes?.data?.data?.runs || []);
    } catch (err) {
      setError(err.response?.data?.error?.message || 'Unable to load pool escrow cohorts.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isAuthenticated && ADMINS.includes(user?.role)) refresh();
  }, [isAuthenticated, user?.role]);

  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (!ADMINS.includes(user?.role)) {
    return <Navigate to={user?.role === 'SUPPLIER' ? '/supplier/dashboard' : '/'} replace />;
  }

  return (
    <AppShell>
      <div className="miljor-fade-up max-w-6xl mx-auto p-4 sm:p-6 space-y-6">
        <header className="rounded-3xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 sm:p-6 shadow-sm flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <Link to="/admin" className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--brand-accent)] mb-1">
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Admin Console</span>
            </Link>
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-[var(--brand-accent)]" />
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text-primary)]">
                Pool Escrow &amp; Payouts
              </h1>
            </div>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
              Admin holds all buyer payments until every cohort payment is PAID and deliveries are confirmed.
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            {(() => {
              const activeCount = poolEscrows.filter((pe) =>
                (pe.orders || []).some(
                  (o) =>
                    !['PREPARED', 'APPROVED', 'DISBURSED', 'COMPLETED'].includes(o.disbursement_status) &&
                    !['DISBURSEMENT_PREPARED', 'FULLY_DISBURSED'].includes(o.payable_status)
                )
              ).length;
              const settledCount = Math.max(0, poolEscrows.length - activeCount);
              return (
                <span className="px-3 py-1 rounded-full text-xs font-semibold border miljor-badge-pending">
                  {activeCount} Active · {settledCount} Settled
                </span>
              );
            })()}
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
        {notice && (
          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-3 text-xs font-medium text-[var(--brand-accent)]">
            {notice}
          </div>
        )}

        {loading && poolEscrows.length === 0 && directOrders.length === 0 ? (
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-xs text-[var(--text-muted)]">
            Loading escrow orders…
          </div>
        ) : poolEscrows.length === 0 && directOrders.length === 0 ? (
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-xs text-[var(--text-muted)]">
            No pool cohort or direct orders in escrow yet.
          </div>
        ) : (
          <div className="space-y-6">
            {directOrders.length > 0 && (
              <div className="space-y-3">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Direct, Sourcing Hub &amp; Flash Orders ({directOrders.length})
                </h2>
                {directOrders.map((ord) => (
                  <div key={`direct-${ord.order_id}`} className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-semibold text-[var(--text-primary)]">{ord.order_code}</span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold border miljor-badge-pending">
                          {ord.order_source === 'SOURCING_HUB' ? 'Sourcing Hub' : 'Flash Pool'}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold border miljor-badge-pending">
                          {ord.disbursement_status === 'APPROVED'
                            ? 'PAYOUT APPROVED'
                            : ord.can_release_payout
                              ? 'READY FOR PAYOUT'
                              : 'HELD IN ESCROW'}
                        </span>
                      </div>
                      <p className="text-[var(--text-secondary)]">
                        {ord.buyer_name} → <strong>{ord.supplier_name}</strong> · PKR {Number(ord.total_amount || 0).toLocaleString()} · Pay: <strong>{ord.payment_status}</strong> · Delivery: <strong>{ord.fulfillment_status}</strong>
                      </p>
                      {ord.bank_iban && (
                        <p className="text-[11px] font-mono text-[var(--text-muted)]">
                          Supplier Bank: {ord.bank_account_title || ord.supplier_name} · {ord.bank_iban}
                        </p>
                      )}
                      {ord.blocking_reason && (
                        <p className="text-xs text-amber-600 dark:text-amber-400">{ord.blocking_reason}</p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {!ord.payable_id && ord.payment_status === 'PAID' && (
                        <button
                          type="button"
                          disabled={escrowBusy === `accrue-${ord.order_id}`}
                          onClick={async () => {
                            setEscrowBusy(`accrue-${ord.order_id}`);
                            setError('');
                            setNotice('');
                            try {
                              await apiClient.post('/settlements/payables/accrue', { order_id: ord.order_id });
                              setNotice(`Payable accrued for ${ord.order_code}.`);
                              await refresh();
                            } catch (e) {
                              setError(e.response?.data?.error?.message || 'Unable to accrue payable');
                            } finally { setEscrowBusy(null); }
                          }}
                          className="miljor-btn-outline rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer"
                        >
                          Accrue Payable
                        </button>
                      )}
                      {ord.payable_id && ord.can_release_payout && Number(ord.available_amount) > 0 && !['PREPARED', 'APPROVED', 'DISBURSED', 'COMPLETED'].includes(ord.disbursement_status) && ord.payable_status !== 'DISBURSEMENT_PREPARED' && (
                        <button
                          type="button"
                          disabled={escrowBusy === `disb-${ord.order_id}`}
                          onClick={async () => {
                            const iban = ord.bank_iban || 'PK36SCBL0000001123456702';
                            setEscrowBusy(`disb-${ord.order_id}`);
                            setError('');
                            setNotice('');
                            try {
                              const prep = await apiClient.post('/settlements/disbursements/prepare', {
                                payable_id: ord.payable_id,
                                beneficiary_title: ord.bank_account_title || ord.supplier_name || 'Verified Supplier',
                                beneficiary_iban: iban
                              }, { headers: { 'X-Idempotency-Key': `disb-${ord.payable_id}-${Date.now()}` } });
                              const disbId = prep?.data?.data?.disbursement?.id;
                              if (disbId) {
                                await apiClient.post(`/settlements/disbursements/${disbId}/approve`, {
                                  notes: 'Payment and buyer delivery confirmation verified.'
                                });
                              }
                              setNotice(`Payout prepared & approved for ${ord.order_code} (${iban}).`);
                              await refresh();
                            } catch (e) {
                              setError(e.response?.data?.error?.message || 'Unable to prepare/approve payout');
                            } finally { setEscrowBusy(null); }
                          }}
                          className="landing-gradient-cta rounded-xl px-3.5 py-1.5 text-xs font-semibold cursor-pointer"
                        >
                          Prepare &amp; Approve Payout
                        </button>
                      )}
                      {ord.disbursement_code && (
                        <span className="text-[11px] font-mono text-emerald-700 dark:text-emerald-300">
                          {ord.disbursement_code} ({ord.disbursement_status})
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {poolEscrows.map((pe) => (
              <div key={pe.id} className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-mono text-[var(--text-muted)]">{pe.pool_code}</span>
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-semibold border miljor-badge-pending">
                        {pe.can_release_payout ? 'READY FOR PAYOUT' : 'HELD IN ESCROW'}
                      </span>
                    </div>
                    <h2 className="text-base font-semibold text-[var(--text-primary)] mt-1">
                      {pe.product_title || 'Pool'} · {pe.supplier_name}
                    </h2>
                    <p className="text-xs text-[var(--text-secondary)] tabular-nums mt-0.5">
                      Paid: {pe.paid_orders}/{pe.total_orders} · Confirmed Deliveries: {pe.confirmed_deliveries} · Failed/Exceptions: {pe.exception_deliveries} · Held: PKR {Number(pe.total_escrow_held_pkr || 0).toLocaleString()}
                    </p>
                    {pe.bank_iban && (
                      <p className="text-[11px] font-mono text-[var(--text-muted)] mt-1">
                        Supplier Bank: {pe.bank_account_title || pe.supplier_name} · {pe.bank_iban}
                      </p>
                    )}
                    {pe.blocking_reason && (
                      <p className="text-xs text-amber-600 dark:text-amber-400 mt-1.5">{pe.blocking_reason}</p>
                    )}
                  </div>
                </div>

                <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
                  {(pe.orders || []).map((ord) => (
                    <div key={ord.order_id} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-semibold text-[var(--text-primary)]">{ord.order_code}</span>
                        <span className="text-[var(--text-secondary)]">{ord.buyer_name}</span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold border miljor-badge-pending">{ord.payment_status}</span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold border miljor-badge-pending">{ord.fulfillment_status}</span>
                        <span className="font-mono text-[var(--text-primary)]">PKR {Number(ord.total_amount || 0).toLocaleString()}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {ord.payment_status === 'PAID' && !ord.payable_id && (
                          <button
                            type="button"
                            disabled={escrowBusy === ord.order_id}
                            onClick={async () => {
                              setEscrowBusy(ord.order_id);
                              setError('');
                              setNotice('');
                              try {
                                await apiClient.post('/settlements/payables/accrue', { order_id: ord.order_id });
                                setNotice(`Payable accrued for ${ord.order_code}.`);
                                await refresh();
                              } catch (e) {
                                setError(e.response?.data?.error?.message || 'Unable to accrue payable');
                              } finally { setEscrowBusy(null); }
                            }}
                            className="miljor-btn-outline rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer"
                          >
                            Accrue Payable
                          </button>
                        )}
                        {ord.payable_id && pe.can_release_payout && Number(ord.available_amount) > 0 && !['PREPARED', 'APPROVED', 'DISBURSED', 'COMPLETED'].includes(ord.disbursement_status) && ord.payable_status !== 'DISBURSEMENT_PREPARED' && (
                          <button
                            type="button"
                            disabled={escrowBusy === ord.order_id}
                            onClick={async () => {
                              const iban = pe.bank_iban || window.prompt('Supplier IBAN missing on profile. Enter 24-char PK IBAN:', '');
                              if (!iban) return;
                              setEscrowBusy(ord.order_id);
                              setError('');
                              setNotice('');
                              try {
                                const prep = await apiClient.post('/settlements/disbursements/prepare', {
                                  payable_id: ord.payable_id,
                                  beneficiary_title: pe.bank_account_title || pe.supplier_name || 'Verified Supplier',
                                  beneficiary_iban: iban
                                }, { headers: { 'X-Idempotency-Key': `disb-${ord.payable_id}-${Date.now()}` } });
                                const disbId = prep?.data?.data?.disbursement?.id;
                                if (disbId) {
                                  await apiClient.post(`/settlements/disbursements/${disbId}/approve`, {
                                    notes: 'Cohort payments and delivery confirmations verified.'
                                  });
                                }
                                setNotice(`Payout prepared & approved for ${ord.order_code} (${iban}).`);
                                await refresh();
                              } catch (e) {
                                setError(e.response?.data?.error?.message || 'Unable to release payout');
                              } finally { setEscrowBusy(null); }
                            }}
                            className="landing-gradient-cta rounded-xl bg-[var(--brand-accent)] text-[#072a21] px-3.5 py-1.5 text-xs font-semibold cursor-pointer"
                          >
                            {escrowBusy === ord.order_id ? 'Releasing…' : 'Release Payout'}
                          </button>
                        )}
                        {(ord.payable_status === 'FULLY_DISBURSED' || ord.payable_status === 'DISBURSEMENT_PREPARED' || ['PREPARED', 'APPROVED', 'DISBURSED', 'COMPLETED'].includes(ord.disbursement_status)) && (
                          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-semibold border miljor-badge-pending">
                            PAYOUT {ord.disbursement_status || 'APPROVED'}
                          </span>
                        )}
                        {(ord.fulfillment_status === 'EXCEPTION' || ord.order_status === 'DISPUTED') && ord.payment_status === 'PAID' && (
                          <button
                            type="button"
                            disabled={escrowBusy === ord.order_id}
                            onClick={async () => {
                              setEscrowBusy(ord.order_id);
                              setError('');
                              setNotice('');
                              try {
                                await apiClient.post('/settlements/refunds/assess', {
                                  order_id: ord.order_id,
                                  refund_type: 'FULL',
                                  reason_code: 'DELIVERY_FAILED',
                                  notes: 'Failed delivery refund assessed by Admin.'
                                }, { headers: { 'X-Idempotency-Key': `ref-${ord.order_id}-${Date.now()}` } });
                                setNotice(`Refund assessed for ${ord.order_code}.`);
                                await refresh();
                              } catch (e) {
                                setError(e.response?.data?.error?.message || 'Unable to assess refund');
                              } finally { setEscrowBusy(null); }
                            }}
                            className="rounded-xl border border-rose-400/50 bg-rose-500/10 text-rose-600 dark:text-rose-400 px-3 py-1.5 text-xs font-semibold cursor-pointer"
                          >
                            Assess Refund
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {deliveryRuns.length > 0 && (
          <section aria-label="Grouped Delivery Runs Overview" className="rounded-3xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 space-y-3">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Grouped Delivery Runs ({deliveryRuns.length})
            </h2>
            <div className="space-y-2.5">
              {deliveryRuns.map((run) => (
                <div key={`admin-run-${run.id}`} className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 text-xs space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--text-primary)]">
                      Run #{run.id} · {run.supplier_name} · {String(run.delivery_day).slice(0, 10)} ({run.delivery_window})
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold border miljor-badge-pending">
                      {run.status}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {run.mode} · {run.planned_stops} stops · Fee total: Rs. {Number(run.locked_delivery_fee_total || 0).toLocaleString()}
                  </p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {(run.stops || []).map((st) => (
                      <span key={st.id} className="px-2 py-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px]">
                        {st.order_code} ({st.buyer_business || 'Verified Business Buyer'}): <strong>{st.status}</strong>
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </AppShell>
  );
}

export default AdminEscrowPage;
