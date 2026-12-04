import React, { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import {
  Check,
  Shield,
  Zap,
  Crown,
  Sparkles,
  HelpCircle,
  AlertTriangle,
  RefreshCw,
  ExternalLink,
  CheckCircle2,
  XCircle,
  Clock
} from 'lucide-react';
import { toast } from 'react-toastify';

const PLAN_VISUALS = {
  STARTER: {
    icon: Shield,
    tagline: 'Ideal for independent producers & single-commodity millers',
    popular: false,
    highlights: [
      'Up to 4 active product families',
      'Unlimited physical SKUs within allowed families',
      'Standard Lahore cluster order routing',
      'Direct bank escrow settlement (T+2)',
    ],
  },
  GROWTH: {
    icon: Zap,
    tagline: 'For established distributors expanding bulk B2B restaurant reach',
    popular: true,
    highlights: [
      'Up to 13 active product families',
      'Reduced 2% supplier transaction fee',
      'Priority matching on Sourcing Hub open requests',
      'Flash pool clearance & multi-hub cluster routing',
    ],
  },
  BUSINESS: {
    icon: Crown,
    tagline: 'For major mills, commodity importers & large-scale FMCG wholesalers',
    popular: false,
    highlights: [
      'Up to 25 active product families',
      'Lowest 1.5% supplier transaction fee',
      'Full Sourcing Hub open-market & collective access',
      'Dedicated Lahore account & demand intelligence',
    ],
  },
};

export const SupplierSubscriptionPage = () => {
  const { token } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [submittingPlan, setSubmittingPlan] = useState(null);
  const [verifyingTracker, setVerifyingTracker] = useState(false);

  const [plans, setPlans] = useState([]);
  const [subscription, setSubscription] = useState(null);
  const [billingHistory, setBillingHistory] = useState([]);
  const [payments, setPayments] = useState([]);
  const [pendingCheckout, setPendingCheckout] = useState(null);
  const [resumingCheckout, setResumingCheckout] = useState(false);
  const [processingMessage, setProcessingMessage] = useState('');

  const loadSubscriptionData = useCallback(async () => {
    if (!token) {
      setLoading(false);
      setLoadError('Please sign in with your supplier account to view subscription plans.');
      return;
    }
    try {
      setLoading(true);
      setLoadError('');
      const [plansRes, subRes] = await Promise.all([
        fetch('/api/v1/supplier/subscription/plans', {
          headers: { Authorization: `Bearer ${token}` },
        }),
        fetch('/api/v1/supplier/subscription', {
          headers: { Authorization: `Bearer ${token}` },
        }),
      ]);

      const plansBody = await plansRes.json().catch(() => ({}));
      const subBody = await subRes.json().catch(() => ({}));

      if (plansRes.status === 401 || subRes.status === 401) {
        throw new Error('Your session has expired. Please sign in again to manage your subscription.');
      }
      if (!plansRes.ok) {
        throw new Error(plansBody.error?.message || 'Unable to load subscription plans.');
      }
      if (!subRes.ok) {
        throw new Error(subBody.error?.message || 'Unable to load your subscription status.');
      }

      const loadedPayments = subBody.data?.payments || [];
      setPlans(plansBody.data?.plans || []);
      setSubscription(subBody.data?.entitlements || null);
      setBillingHistory(subBody.data?.billing_history || []);
      setPayments(loadedPayments);
      setPendingCheckout((prev) => {
        if (!prev?.payment?.id) return prev;
        const match = loadedPayments.find((p) => p.id === prev.payment.id);
        return match && ['PENDING', 'INITIATED'].includes(match.status) ? prev : null;
      });
    } catch (err) {
      setLoadError(err.message || 'Failed to load subscription details.');
      setSubscription(null);
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    loadSubscriptionData();
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        loadSubscriptionData();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [loadSubscriptionData]);

  // Handle return from Safepay checkout (?payment_status=verify&tracker=... or cancelled)
  useEffect(() => {
    if (!token) return;
    const rawPaymentStatus = searchParams.get('payment_status') || '';
    const paymentStatus = rawPaymentStatus.split('?')[0];
    const rawTracker = searchParams.get('tracker') || searchParams.get('beacon') || '';
    const trackerMatch = rawTracker.match(/track_[A-Za-z0-9-]+/i);
    const tracker = trackerMatch ? trackerMatch[0] : '';
    const rawOrderCode = searchParams.get('order_code') || '';
    const orderCode = rawOrderCode.split('?')[0];
    if (!paymentStatus && !tracker) return;

    const handleReturn = async () => {
      try {
        setVerifyingTracker(true);
        if (paymentStatus === 'cancelled' && orderCode) {
          await fetch('/api/v1/supplier/subscription/cancel', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ order_code: orderCode }),
          });
          toast.info('Subscription checkout was cancelled. No plan changes were made.');
        } else if (tracker) {
          setProcessingMessage('Verifying your payment...');
          const backoffMs = [1000, 2000, 3000, 5000, 7000];
          let lastBody = null;
          for (let attempt = 0; attempt <= backoffMs.length; attempt += 1) {
            const res = await fetch('/api/v1/supplier/subscription/verify', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({ tracker_token: tracker }),
            });
            lastBody = await res.json();
            if (!res.ok) {
              throw new Error(lastBody.error?.message || 'Payment could not be verified. Please contact support.');
            }
            if (lastBody.data?.verified || lastBody.data?.activated || lastBody.data?.already_verified || lastBody.data?.status !== 'PENDING') {
              break;
            }
            if (attempt < backoffMs.length) {
              setProcessingMessage('Payment is still processing. We are checking again.');
              await new Promise((r) => setTimeout(r, backoffMs[attempt]));
            }
          }
          setProcessingMessage('');
          if (lastBody?.data?.pending_admin_approval) {
            setPendingCheckout(null);
            toast.success('Payment received. Awaiting Admin approval.');
          } else if (lastBody?.data?.activated || lastBody?.data?.already_verified) {
            setPendingCheckout(null);
            toast.success('Subscription activated');
          } else if (lastBody?.data?.status === 'PENDING') {
            toast.info('Payment is still processing. We are checking again.');
          } else if (lastBody?.data?.status === 'CANCELLED' || lastBody?.data?.status === 'EXPIRED' || lastBody?.data?.status === 'FAILED') {
            setPendingCheckout(null);
            toast.info('Payment failed or cancelled.');
          } else {
            setPendingCheckout(null);
            toast.error('Payment could not be verified. Please contact support.');
          }
        }
        await loadSubscriptionData();
      } catch (err) {
        toast.error(err.message);
      } finally {
        setProcessingMessage('');
        setVerifyingTracker(false);
        setSearchParams({}, { replace: true });
      }
    };

    handleReturn();
  }, [token, searchParams, setSearchParams, loadSubscriptionData]);

  const handlePlanAction = async (targetPlanCode) => {
    if (!subscription || targetPlanCode === subscription.plan_code) return;

    // Downgrade to free STARTER plan
    if (targetPlanCode === 'STARTER') {
      try {
        setSubmittingPlan('STARTER');
        const res = await fetch('/api/v1/supplier/subscription/upgrade', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ targetPlan: 'STARTER', billing_cycle: 'MONTHLY' }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error?.message || 'Downgrade failed.');
        }
        toast.success('Switched to Starter plan. Existing products remain preserved.');
        await loadSubscriptionData();
      } catch (err) {
        toast.error(err.message);
      } finally {
        setSubmittingPlan(null);
      }
      return;
    }

    // Paid plans (GROWTH / BUSINESS) initiate verified Safepay checkout
    try {
      setSubmittingPlan(targetPlanCode);
      const idempotencyKey = `sub-${targetPlanCode}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const res = await fetch('/api/v1/supplier/subscription/checkout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': idempotencyKey,
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          plan_code: targetPlanCode,
          billing_cycle: 'MONTHLY',
          frontend_origin: window.location.origin,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Could not initiate Safepay subscription checkout.');
      }
      setPendingCheckout(data.data);
      if (data.data?.already_paid) {
        setPendingCheckout(null);
        toast.success('Safepay payment is already verified! Subscription status updated.');
        await loadSubscriptionData();
        return;
      }
      toast.info('Redirecting to Safepay checkout...');
      if (data.data?.checkout_url && /^https:\/\//i.test(data.data.checkout_url)) {
        window.location.assign(data.data.checkout_url);
        return;
      }
      await loadSubscriptionData();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSubmittingPlan(null);
    }
  };

  const handleVerifyPending = async (payment) => {
    try {
      setVerifyingTracker(true);
      const res = await fetch('/api/v1/supplier/subscription/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ payment_id: payment.id }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error?.message || 'Verification failed.');
      }
      if (body.data?.pending_admin_approval) {
        toast.success('Payment received. Awaiting Admin approval.');
        setPendingCheckout(null);
      } else if (body.data?.activated || body.data?.already_verified) {
        toast.success('Subscription activated');
        setPendingCheckout(null);
      } else if (body.data?.status === 'PENDING') {
        toast.info('Payment is still processing. We are checking again.');
      } else if (body.data?.status === 'CANCELLED' || body.data?.status === 'EXPIRED' || body.data?.status === 'FAILED') {
        setPendingCheckout(null);
        toast.info('Payment failed or cancelled.');
      } else {
        setPendingCheckout(null);
        toast.error('Payment could not be verified. Please contact support.');
      }
      await loadSubscriptionData();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setVerifyingTracker(false);
    }
  };

  const handleResumeCheckout = async (payment) => {
    if (resumingCheckout || verifyingTracker) return;
    try {
      setResumingCheckout(true);
      const idempotencyKey = `sub-resume-${payment.plan_code}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const res = await fetch('/api/v1/supplier/subscription/checkout/resume', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': idempotencyKey,
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          payment_id: payment.id,
          plan_code: payment.plan_code,
          frontend_origin: window.location.origin,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error?.message || 'Unable to resume Safepay checkout.');
      }
      const result = body.data || {};
      if (result.action === 'ALREADY_PAID') {
        setPendingCheckout(null);
        toast.success('Payment was already completed on Safepay! Subscription status updated.');
      } else if (result.action === 'CREATED_FRESH') {
        setPendingCheckout(result);
        toast.info(`Previous session was ${(result.previous_status || 'cancelled').toLowerCase()}. Redirecting to fresh Safepay checkout...`);
        if (result.checkout_url && /^https:\/\//i.test(result.checkout_url)) {
          window.location.assign(result.checkout_url);
          return;
        }
      } else if (result.checkout_url && /^https:\/\//i.test(result.checkout_url)) {
        setPendingCheckout(result);
        window.location.assign(result.checkout_url);
        return;
      }
      await loadSubscriptionData();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setResumingCheckout(false);
    }
  };

  const currentPlan = subscription?.plan_code || null;
  const usedFamilies = subscription?.active_families_count ?? 0;
  const maxFamilies = subscription?.max_allowed_families ?? 0;
  const remainingSlots = subscription?.remaining_family_slots ?? 0;
  const latestPendingPayment = payments.find((p) => p.status === 'PENDING' || p.status === 'INITIATED');

  return (
    <AppShell title="Supplier Subscription">
      <div className="miljor-fade-up max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 w-full min-w-0 overflow-x-hidden space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[var(--text-primary)]">
              Subscription
            </h1>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1">
              Manage your plan, active product family quota, and Safepay billing
            </p>
          </div>
          {!loading && !loadError && (
            <button
              type="button"
              onClick={loadSubscriptionData}
              className="miljor-btn-outline rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 self-start sm:self-auto cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5 shrink-0" />
              <span>Refresh</span>
            </button>
          )}
        </div>

        {/* Loading / Error State — never silently pretend STARTER on API failure */}
        {loading ? (
          <div className="p-8 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-center text-xs text-[var(--text-secondary)]">
            Loading live subscription plans &amp; entitlements...
          </div>
        ) : loadError ? (
          <div
            role="alert"
            className="max-w-xl mx-auto p-6 rounded-2xl border border-rose-300 dark:border-rose-800 bg-[var(--bg-surface)] text-center space-y-3"
          >
            <AlertTriangle className="w-6 h-6 text-rose-600 dark:text-rose-400 mx-auto" />
            <p className="text-sm font-semibold text-[var(--text-primary)]">{loadError}</p>
            <button
              type="button"
              onClick={loadSubscriptionData}
              className="miljor-btn-primary inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold leading-none whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5 shrink-0" />
              <span>Retry</span>
            </button>
          </div>
        ) : (
          <>
            {/* Processing / Expiry / Pending / Admin Approval Banners */}
            {processingMessage && (
              <div role="status" className="p-4 rounded-2xl border border-[var(--brand-accent)]/50 bg-[var(--bg-surface)] flex items-start gap-3 text-xs">
                <RefreshCw className="w-4 h-4 text-[var(--brand-accent)] shrink-0 mt-0.5 animate-spin" />
                <div className="min-w-0">
                  <p className="font-semibold text-[var(--text-primary)]">Payment Processing</p>
                  <p className="text-[var(--text-secondary)] mt-0.5 break-words">{processingMessage}</p>
                </div>
              </div>
            )}

            {subscription?.subscription_status === 'PAID_PENDING' && (
              <div className="p-4 rounded-2xl border border-[var(--brand-accent)]/50 bg-[var(--bg-surface)] flex items-start gap-3 text-xs">
                <CheckCircle2 className="w-4 h-4 text-[var(--brand-accent)] shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-[var(--text-primary)]">
                    Safepay Payment Verified · Pending Admin Approval
                  </p>
                  <p className="text-[var(--text-secondary)] mt-0.5">
                    Your payment is verified. Paid entitlements activate once an administrator approves the upgrade.
                  </p>
                </div>
              </div>
            )}

            {subscription?.is_expired && (
              <div className="p-4 rounded-2xl border border-amber-400/50 bg-[var(--bg-surface)] flex items-start gap-3 text-xs">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-[var(--text-primary)]">
                    Your {subscription.configured_plan} subscription has expired
                  </p>
                  <p className="text-[var(--text-secondary)] mt-0.5">
                    Entitlements reverted to Starter limits (4 families, 3% fee). Renew via Safepay below.
                  </p>
                </div>
              </div>
            )}

            {(pendingCheckout?.payment || latestPendingPayment) && (
              <div className="p-4 rounded-2xl border border-[var(--brand-accent)]/50 bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-start gap-2.5">
                  <Clock className="w-4 h-4 text-[var(--brand-accent)] shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-[var(--text-primary)]">
                      Pending Safepay Checkout · {(pendingCheckout?.payment || latestPendingPayment).plan_code} · PKR{' '}
                      {Number((pendingCheckout?.payment || latestPendingPayment).amount_pkr).toLocaleString()}
                    </p>
                    <p className="text-[var(--text-muted)]">
                      Order {(pendingCheckout?.payment || latestPendingPayment).order_code} · Complete payment on Safepay, then verify.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={resumingCheckout || verifyingTracker}
                    onClick={() => handleResumeCheckout(pendingCheckout?.payment || latestPendingPayment)}
                    className="miljor-btn-outline inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold leading-none whitespace-nowrap cursor-pointer disabled:opacity-50"
                  >
                    <span>{resumingCheckout ? 'Checking...' : 'Open Safepay'}</span>
                    <ExternalLink className="w-3 h-3 shrink-0" />
                  </button>
                  <button
                    type="button"
                    disabled={verifyingTracker || resumingCheckout}
                    onClick={() => handleVerifyPending(pendingCheckout?.payment || latestPendingPayment)}
                    className="landing-gradient-cta px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {verifyingTracker ? 'Verifying...' : 'Verify Payment'}
                  </button>
                </div>
              </div>
            )}

            {/* Compact Current Status Bar */}
            {subscription && (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-5 py-4 flex flex-wrap items-center justify-between gap-4 text-xs">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-[var(--text-muted)]">Current plan</span>
                  <span className="font-semibold text-[var(--text-primary)]">
                    {subscription.plan_name}
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                    {Number(subscription.transaction_fee_pct)}% fee
                  </span>
                  {subscription.current_period_end && !subscription.is_expired && (
                    <span className="text-[var(--text-muted)]">
                      · Renews {new Date(subscription.current_period_end).toLocaleDateString()}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-[var(--text-muted)]">Family quota</span>
                  <div className="w-24 h-1.5 rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[var(--brand-accent)] transition-all"
                      style={{ width: `${maxFamilies > 0 ? Math.min(100, Math.round((usedFamilies / maxFamilies) * 100)) : 0}%` }}
                    />
                  </div>
                  <span className="font-semibold tabular-nums text-[var(--text-primary)]">
                    {usedFamilies} / {maxFamilies}
                  </span>
                  <span className="text-[var(--text-muted)]">({remainingSlots} left)</span>
                </div>
              </div>
            )}

            {/* Live Pricing Cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
              {plans.map((p) => {
                const visual = PLAN_VISUALS[p.plan_code] || PLAN_VISUALS.STARTER;
                const Icon = visual.icon;
                const isCurrent = currentPlan === p.plan_code;
                const monthlyPrice = Number(p.monthly_price_pkr || 0);
                const feePct = Number(p.transaction_fee_pct || 0);
                const busy = submittingPlan === p.plan_code;

                return (
                  <div
                    key={p.plan_code}
                    className={`min-w-0 rounded-2xl p-5 sm:p-6 border transition-all duration-200 flex flex-col justify-between bg-[var(--bg-surface)] ${
                      isCurrent
                        ? 'border-[var(--brand-accent)]/70 ring-1 ring-[var(--brand-accent)]/25'
                        : 'border-[var(--border-subtle)] hover:border-[var(--border-default)]'
                    }`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2 mb-4 min-h-[3.75rem]">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <div className="p-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] shrink-0">
                            <Icon className="w-4 h-4 text-[var(--brand-accent)]" />
                          </div>
                          <div className="min-w-0">
                            <h3 className="text-base font-semibold text-[var(--text-primary)] leading-snug">
                              {p.name}
                            </h3>
                            <span className="text-[11px] text-[var(--text-muted)] block mt-0.5">
                              {feePct}% transaction fee
                            </span>
                          </div>
                        </div>
                        {isCurrent ? (
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold border miljor-badge-active shrink-0">
                            Active
                          </span>
                        ) : visual.popular ? (
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold border miljor-badge-active shrink-0">
                            Popular
                          </span>
                        ) : null}
                      </div>

                      <p className="text-xs text-[var(--text-secondary)] leading-relaxed mb-5 min-h-[2.75rem]">
                        {visual.tagline}
                      </p>

                      <div className="flex items-baseline gap-1.5 mb-5">
                        <span className="text-2xl sm:text-3xl font-semibold tabular-nums text-[var(--text-primary)]">
                          {monthlyPrice === 0 ? 'PKR 0' : `PKR ${monthlyPrice.toLocaleString()}`}
                        </span>
                        <span className="text-xs text-[var(--text-muted)]">
                          {monthlyPrice === 0 ? '/ Free' : '/ month'}
                        </span>
                      </div>

                      <div className="border-t border-[var(--border-subtle)] pt-4 mb-6">
                        <div className="text-xs font-medium text-[var(--text-muted)] mb-3">
                          Includes up to {p.max_active_families} active families
                        </div>
                        <ul className="space-y-2.5">
                          {visual.highlights.map((feat, idx) => (
                            <li key={idx} className="flex items-start gap-2 text-xs text-[var(--text-primary)]">
                              <Check className="w-4 h-4 text-[var(--brand-accent)] shrink-0 mt-0.5" />
                              <span>{feat}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={isCurrent || Boolean(submittingPlan)}
                      onClick={() => handlePlanAction(p.plan_code)}
                      className={`w-full py-2.5 px-4 rounded-xl text-xs font-semibold transition-all cursor-pointer disabled:cursor-not-allowed ${
                        isCurrent
                          ? 'bg-[var(--bg-card)] text-[var(--text-muted)] border border-[var(--border-subtle)]'
                          : monthlyPrice === 0
                            ? 'miljor-btn-outline'
                            : 'landing-gradient-cta'
                      }`}
                    >
                      {isCurrent
                        ? 'Current Plan'
                        : busy
                          ? 'Processing...'
                          : monthlyPrice === 0
                            ? 'Switch to Starter'
                            : `Upgrade · PKR ${monthlyPrice.toLocaleString()}`}
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Subscription & Payment History */}
            {(payments.length > 0 || billingHistory.length > 0) && (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 sm:p-6 space-y-4">
                <h2 className="text-base font-semibold text-[var(--text-primary)]">
                  Payment &amp; Billing History
                </h2>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                        <th className="py-2 pr-4 font-medium">Reference</th>
                        <th className="py-2 pr-4 font-medium">Plan</th>
                        <th className="py-2 pr-4 font-medium">Amount</th>
                        <th className="py-2 pr-4 font-medium">Status</th>
                        <th className="py-2 pr-4 font-medium">Date</th>
                        <th className="py-2 font-medium">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {payments.map((pay) => (
                        <tr key={`pay-${pay.id}`}>
                          <td className="py-2.5 pr-4 font-mono text-[11px] text-[var(--text-primary)]">
                            {pay.order_code}
                          </td>
                          <td className="py-2.5 pr-4 font-semibold text-[var(--text-primary)]">{pay.plan_code}</td>
                          <td className="py-2.5 pr-4 tabular-nums text-[var(--text-primary)]">
                            PKR {Number(pay.amount_pkr).toLocaleString()}
                          </td>
                          <td className="py-2.5 pr-4">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                                pay.status === 'VERIFIED' || pay.status === 'REFUNDED'
                                  ? 'miljor-badge-verified'
                                  : ['PENDING', 'INITIATED', 'REFUND_PENDING', 'REFUND_PROCESSING'].includes(pay.status)
                                    ? 'miljor-badge-provisional'
                                    : 'miljor-badge-danger'
                              }`}
                            >
                              {pay.status === 'VERIFIED' || pay.status === 'REFUNDED' ? (
                                <CheckCircle2 className="w-3 h-3" />
                              ) : ['PENDING', 'INITIATED', 'REFUND_PENDING', 'REFUND_PROCESSING'].includes(pay.status) ? (
                                <Clock className="w-3 h-3" />
                              ) : (
                                <XCircle className="w-3 h-3" />
                              )}
                              <span>{pay.status}</span>
                            </span>
                          </td>
                          <td className="py-2.5 pr-4 text-[var(--text-secondary)]">
                            {new Date(pay.verified_at || pay.created_at).toLocaleDateString()}
                          </td>
                          <td className="py-2.5">
                            {(pay.status === 'PENDING' || pay.status === 'INITIATED') && (
                              <button
                                type="button"
                                disabled={verifyingTracker}
                                onClick={() => handleVerifyPending(pay)}
                                className="miljor-btn-outline rounded-lg px-2.5 py-1 text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                              >
                                Verify
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                      {billingHistory.slice(0, 5).map((sub) => (
                        <tr key={`sub-${sub.id}`}>
                          <td className="py-2.5 pr-4 text-[var(--text-muted)]">SUB-{sub.id}</td>
                          <td className="py-2.5 pr-4 font-semibold text-[var(--text-primary)]">{sub.plan_code}</td>
                          <td className="py-2.5 pr-4 tabular-nums text-[var(--text-primary)]">
                            PKR {Number(sub.price_pkr || 0).toLocaleString()}
                          </td>
                          <td className="py-2.5 pr-4 text-[var(--text-secondary)]">{sub.status}</td>
                          <td className="py-2.5 pr-4 text-[var(--text-secondary)]">
                            {new Date(sub.current_period_start || sub.created_at).toLocaleDateString()}
                          </td>
                          <td className="py-2.5 text-[var(--text-muted)]">
                            {sub.current_period_end ? `Ends ${new Date(sub.current_period_end).toLocaleDateString()}` : 'Ongoing'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Business Rule Guarantee */}
            <div className="px-4 py-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] flex items-center gap-3 text-xs text-[var(--text-secondary)]">
              <HelpCircle className="w-4 h-4 text-[var(--brand-accent)] shrink-0" />
              <span>
                Upgrades activate immediately after Safepay verification; downgrades preserve all existing published products.
              </span>
            </div>
          </>
        )}
      </div>
    </AppShell>
  );
};

export default SupplierSubscriptionPage;
