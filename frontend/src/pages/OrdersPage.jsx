import React, { useEffect, useState } from 'react';
import apiClient from '../api/client';
import { RegularPaymentHoldCard } from '../components/RegularPaymentHoldCard';
import {FlashBuyerOrdersPanel} from '../components/pools/FlashBuyerOrdersPanel';
import {BuyerRegularReservationsPanel} from '../components/pools/BuyerRegularReservationsPanel';
import { GroupedDeliveryRunsPanel } from '../components/procurement/GroupedDeliveryRunsPanel';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import {
  ClipboardList,
  Layers,
  ShieldCheck,
  Clock,
  CheckCircle2,
  Truck,
  ArrowRight,
  Receipt,
} from 'lucide-react';
import FLAGS from '../config/featureFlags';

export const OrdersPage = () => {
  const { user, isAuthenticated } = useAuth();
  const [activeTab, setActiveTab] = useState('ALL');
  const [showSamplePreview, setShowSamplePreview] = useState(false);
  const [realOrders,setRealOrders]=useState([]);
  const [flashHolds,setFlashHolds]=useState([]);
  const [ordersLoading,setOrdersLoading]=useState(false);
  const [ordersError,setOrdersError]=useState('');
  const [fulfillmentBusyId,setFulfillmentBusyId]=useState(null);
  const [reconcilingOrderId, setReconcilingOrderId] = useState(null);
  const [buyerStops, setBuyerStops] = useState({});
  const [stopNotice, setStopNotice] = useState('');

  const reconcilePendingOrder = async (order) => {
    if (reconcilingOrderId === order.id) return;
    setReconcilingOrderId(order.id);
    setOrdersError('');
    try {
      const { data: res } = await apiClient.post(`/orders/${order.id}/reconcile`);
      await reloadOrders();
      const d = res?.data;
      if (d?.payment_status !== 'PAID' && d?.order_status !== 'PAID') {
        setOrdersError(d?.message || 'Payment is still awaiting confirmation from Safepay.');
      }
    } catch (e) {
      setOrdersError(e.response?.data?.error?.message || 'Unable to verify payment status with Safepay');
    } finally {
      setReconcilingOrderId(null);
    }
  };
  const isSupplier = user?.role === 'SUPPLIER';
  const regularOrders=isSupplier ? [] : realOrders.filter(order=>order.pool_id&&order.reservation_id);
  // Flash/B6 procurement orders can be legitimate without a legacy pool/reservation.
  // For suppliers, all assigned customer orders are displayed in their fulfillment queue.
  const procurementOrders=isSupplier ? realOrders : realOrders.filter(order=>!(order.pool_id&&order.reservation_id));
  const activeCommitmentCount=regularOrders.filter(o=>!['PAID','CANCELLED','REFUNDED'].includes(o.payment_status)).length+
    flashHolds.filter(h=>!['PAID','EXPIRED','RELEASED','FAILED'].includes(h.status)&&h.payment_status!=='PAID').length;
  const loadBuyerStops = async (ordersList) => {
    if (user?.role !== 'BUYER' || !Array.isArray(ordersList)) return;
    const paidDirect = ordersList.filter((o) => !(o.pool_id && o.reservation_id) && o.payment_status === 'PAID');
    if (!paidDirect.length) return;
    const entries = await Promise.all(
      paidDirect.map(async (o) => {
        try {
          const res = await apiClient.get(`/procurement/orders/${o.id}/delivery-stop`);
          return [o.id, res?.data?.data?.stop || null];
        } catch {
          return [o.id, null];
        }
      })
    );
    const next = {};
    for (const [oid, st] of entries) {
      if (st) next[oid] = st;
    }
    setBuyerStops(next);
  };

  const reloadOrders = async () => {
    try {
      const ordersRes = await apiClient.get('/orders', { params: { limit: 100 } });
      const list = ordersRes?.data?.data?.orders || ordersRes?.data?.orders || [];
      setRealOrders(list);
      await loadBuyerStops(list);
    } catch (_) {}
  };

  const confirmBuyerStopReceipt = async (order, stop) => {
    if (!stop || fulfillmentBusyId === order.id) return;
    setFulfillmentBusyId(order.id);
    setOrdersError('');
    setStopNotice('');
    try {
      const key = `stop-confirm-${stop.run_id}-${stop.stop_id}-${Date.now()}`;
      await apiClient.patch(
        `/procurement/delivery-runs/${stop.run_id}/stops/${stop.stop_id}/status`,
        { status: 'BUYER_CONFIRMED' },
        { headers: { 'X-Idempotency-Key': key } }
      );
      setStopNotice(`Delivery receipt confirmed for ${order.order_code}.`);
      await reloadOrders();
    } catch (e) {
      setOrdersError(e.response?.data?.error?.message || 'Unable to confirm grouped delivery receipt');
    } finally {
      setFulfillmentBusyId(null);
    }
  };
  const nextSupplierMilestone = (status) => {
    const map = {
      UNPAID: 'PREPARING',
      AWAITING_SUPPLIER_ACKNOWLEDGEMENT: 'PREPARING',
      PREPARING: 'READY_FOR_DISPATCH',
      READY_FOR_DISPATCH: 'DISPATCHED',
      DISPATCHED: 'SUPPLIER_DELIVERED'
    };
    return map[status] || null;
  };
  const advanceSupplierFulfillment = async (order) => {
    const nextStatus = nextSupplierMilestone(order.fulfillment_status);
    if (!nextStatus) return;
    setFulfillmentBusyId(order.id);
    try {
      const key = `fulfill-${order.id}-${nextStatus}-${Date.now()}`;
      const payload = { to_status: nextStatus };
      if (nextStatus === 'DISPATCHED') {
        payload.delivery_method = order.delivery_type === 'SUPPLIER_PICKUP' ? 'BUYER_PICKUP' : 'SUPPLIER_FLEET';
        payload.supplier_delivery_reference = `MJ-DSP-${order.order_code || order.id}`;
      }
      await apiClient.post(`/fulfillment/supplier/orders/${order.id}/transition`, payload, {
        headers: { 'X-Idempotency-Key': key }
      });
      await reloadOrders();
    } catch (e) {
      setOrdersError(e.response?.data?.error?.message || 'Unable to update delivery milestone');
    } finally {
      setFulfillmentBusyId(null);
    }
  };
  const reportSupplierDeliveryFailed = async (order) => {
    setFulfillmentBusyId(order.id);
    try {
      const key = `fulfill-exc-${order.id}-${Date.now()}`;
      await apiClient.post(`/fulfillment/supplier/orders/${order.id}/exception`, {
        reason: 'DELIVERY_FAILED',
        description: 'Supplier recorded delivery failure.'
      }, { headers: { 'X-Idempotency-Key': key } });
      await reloadOrders();
    } catch (e) {
      setOrdersError(e.response?.data?.error?.message || 'Unable to record delivery failure');
    } finally {
      setFulfillmentBusyId(null);
    }
  };
  const confirmBuyerDelivery = async (order) => {
    setFulfillmentBusyId(order.id);
    try {
      const key = `buyer-confirm-${order.id}-${Date.now()}`;
      await apiClient.post(`/fulfillment/buyer/orders/${order.id}/confirm-receipt`, {}, {
        headers: { 'X-Idempotency-Key': key }
      });
      await reloadOrders();
    } catch (e) {
      setOrdersError(e.response?.data?.error?.message || 'Unable to confirm delivery');
    } finally {
      setFulfillmentBusyId(null);
    }
  };
  const reportBuyerDeliveryFailed = async (order) => {
    setFulfillmentBusyId(order.id);
    try {
      const key = `buyer-dispute-${order.id}-${Date.now()}`;
      await apiClient.post('/disputes', {
        order_id: order.id,
        dispute_type: 'NON_DELIVERY',
        reason: 'Buyer reported delivery failed or undelivered.'
      }, { headers: { 'X-Idempotency-Key': key } });
      await reloadOrders();
    } catch (e) {
      setOrdersError(e.response?.data?.error?.message || 'Unable to report delivery failure');
    } finally {
      setFulfillmentBusyId(null);
    }
  };
  useEffect(()=>{
    if(!isAuthenticated) return;
    let mounted=true;
    setOrdersLoading(true);
    const promises = [apiClient.get('/orders',{params:{limit:100}})];
    if (user?.role === 'BUYER') {
      promises.push(apiClient.get('/flash-pools/holds/mine').catch(()=>({data:{data:{holds:[]}}})));
    }
    Promise.all(promises).then(([ordersRes, flashRes])=>{
      if(mounted){
        const list = ordersRes?.data?.data?.orders || ordersRes?.data?.orders || [];
        setRealOrders(list);
        loadBuyerStops(list);
        if (flashRes) setFlashHolds(flashRes?.data?.data?.holds || []);
      }
    }).catch(e=>{if(mounted)setOrdersError(e.response?.data?.error?.message||'Could not load orders');})
      .finally(()=>{if(mounted)setOrdersLoading(false)});
    return()=>{mounted=false};
  },[isAuthenticated,user?.role]);

  return (
    <AppShell>
      <div className="miljor-fade-up p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-8 transition-colors duration-200">
        {/* Page Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
          <div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-sans font-medium mb-2 border shadow-2xs"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--brand-accent)',
              }}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--brand-accent)]" />
              <span>{isAuthenticated ? (isSupplier ? `Supplier Account · ${user?.business_name || user?.full_name || 'Verified Supplier'}` : `Buyer Account · ${user?.business_name || user?.full_name || 'Verified Member'}`) : 'Guest Preview'}</span>
            </div>
            <h1 className="font-sans font-bold text-2xl sm:text-3xl tracking-tight" style={{ color: 'var(--text-primary)' }}>
              {isSupplier ? 'Orders & Fulfillment' : 'Orders & Commitments'}
            </h1>
            <p className="mt-1 text-xs sm:text-sm max-w-xl" style={{ color: 'var(--text-secondary)' }}>
              {isSupplier ? 'Manage funded buyer orders and coordinate dispatch.' : 'Track your active pool commitments, payments, and deliveries.'}
            </p>
          </div>

          <div className="flex items-center gap-3">
            <Link to="/pools">
              <button
                type="button"
                className="landing-gradient-cta px-4 py-2.5 rounded-full text-xs font-semibold flex items-center gap-2 shadow-xs transition cursor-pointer"
                style={{
                  color: 'var(--text-on-champagne)',
                }}
              >
                <Layers className="w-4 h-4" />
                <span>Explore Pools</span>
              </button>
            </Link>
          </div>
        </div>

        {/* Operational Overview Metric Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div
            className="p-4 sm:p-5 rounded-2xl border transition-all duration-200 hover:-translate-y-0.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>Active Commitments</span>
              <div className="w-8 h-8 rounded-lg flex items-center justify-center border"
                style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-subtle)' }}>
                <Clock className="w-4 h-4 text-[var(--brand-accent)]" />
              </div>
            </div>
            <div className="mt-3">
              <span className="text-2xl font-bold font-sans tabular-nums" style={{ color: 'var(--text-primary)' }}>
                {activeCommitmentCount}
              </span>
              <span className="ml-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>orders</span>
            </div>
          </div>

          <div
            className="p-4 sm:p-5 rounded-2xl border transition-all duration-200 hover:-translate-y-0.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>Confirmed Deliveries</span>
              <div className="w-8 h-8 rounded-lg flex items-center justify-center border"
                style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-subtle)' }}>
                <CheckCircle2 className="w-4 h-4 text-[var(--brand-accent)]" />
              </div>
            </div>
            <div className="mt-3">
              <span className="text-2xl font-bold font-sans tabular-nums" style={{ color: 'var(--text-primary)' }}>
                {realOrders.filter(o=>o.fulfillment_status==='BUYER_CONFIRMED').length}
              </span>
              <span className="ml-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>buyer-confirmed</span>
            </div>
          </div>

          <div
            className="p-4 sm:p-5 rounded-2xl border transition-all duration-200 hover:-translate-y-0.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>Escrow Protection</span>
              <div className="w-8 h-8 rounded-lg flex items-center justify-center border"
                style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-subtle)' }}>
                <ShieldCheck className="w-4 h-4 text-[var(--brand-accent)]" />
              </div>
            </div>
            <div className="mt-3">
              <span className="text-xs font-semibold text-[var(--brand-accent)]">
                Protected Checkout
              </span>
              <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                Held safely until delivery is confirmed
              </p>
            </div>
          </div>
        </div>

        {/* Filter Navigation Tabs */}
        <div className="flex flex-wrap items-center gap-2 border-b pb-3" style={{ borderColor: 'var(--border-subtle)' }}>
          {[
            { id: 'ALL', label: 'All Orders' },
            { id: 'PENDING', label: 'Pending Payment' },
            { id: 'PAID', label: 'Paid & Active' },
            { id: 'DELIVERED', label: 'Delivered' },
          ].map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                  isActive
                    ? 'bg-[var(--brand-accent)] text-[var(--text-on-champagne)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div key={activeTab} className="miljor-tab-panel space-y-6">
        {isAuthenticated&&user?.role==='BUYER'&& (activeTab === 'ALL' || activeTab === 'PENDING') && <BuyerRegularReservationsPanel/>}

        {/* Real B4 orders use authoritative payment hold status, not sample data. */}
        {ordersLoading && <p className="text-xs text-[var(--text-muted)]">Loading your orders...</p>}
        {ordersError && <p role="alert" className="text-xs text-red-600">{ordersError}</p>}
        {(() => {
          const matchesOrderTab = (o) => {
            if (activeTab === 'ALL') return true;
            const isPaid = o.payment_status === 'PAID' || o.order_status === 'PAID';
            const isDelivered = o.fulfillment_status === 'BUYER_CONFIRMED' || o.fulfillment_status === 'DELIVERED';
            if (activeTab === 'DELIVERED') return isDelivered;
            if (activeTab === 'PAID') return isPaid && !isDelivered;
            if (activeTab === 'PENDING') return !isPaid && !['CANCELLED', 'REFUNDED'].includes(o.payment_status);
            return true;
          };
          const filteredRegular = regularOrders.filter(matchesOrderTab);
          const filteredProcurement = procurementOrders.filter(matchesOrderTab);
          const filteredHolds = flashHolds.filter((h) => {
            if (activeTab === 'ALL') return true;
            const isPaid = h.payment_status === 'PAID' || h.status === 'PAID';
            if (activeTab === 'PENDING') return !isPaid && !['EXPIRED', 'RELEASED', 'FAILED'].includes(h.status);
            if (activeTab === 'PAID') return isPaid;
            return false;
          });
          const formatFriendlyStatus = (val) => {
            const map = {
              AWAITING_PAYMENT: 'Awaiting Payment',
              PAYMENT_INITIATED: 'Payment Pending Verification',
              PAID: 'Paid',
              PENDING: 'Pending',
              NOT_STARTED: 'Preparing',
              BUYER_CONFIRMED: 'Delivered',
              DELIVERED: 'Delivered',
              DISPATCHED: 'Dispatched',
            };
            return map[val] || String(val || '').replace(/_/g, ' ');
          };
          return (
            <>
              {!ordersLoading && filteredRegular.length > 0 && (
                <section className="space-y-3" aria-label="Your pool orders">
                  <h2 className="font-semibold text-base sm:text-lg text-[var(--text-primary)]">Pool Orders &amp; Payments</h2>
                  {filteredRegular.map((order) => (
                    <div key={order.id} className="space-y-2">
                      <RegularPaymentHoldCard order={order} />
                      {!isSupplier && (order.payment_status === 'PAID' || order.order_status === 'PAID') && (
                        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-[var(--text-primary)]">Delivery Status:</span>
                            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-semibold border miljor-badge-pending">
                              {formatFriendlyStatus(order.fulfillment_status || 'AWAITING_SUPPLIER_ACKNOWLEDGEMENT')}
                            </span>
                          </div>
                          {['DISPATCHED', 'SUPPLIER_DELIVERED'].includes(order.fulfillment_status) && (
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                disabled={fulfillmentBusyId === order.id}
                                onClick={() => confirmBuyerDelivery(order)}
                                className="landing-gradient-cta px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-[var(--brand-accent)] text-[#072a21] hover:opacity-90 transition cursor-pointer disabled:opacity-40"
                              >
                                {fulfillmentBusyId === order.id ? 'Confirming…' : 'Confirm Delivery'}
                              </button>
                              <button
                                type="button"
                                disabled={fulfillmentBusyId === order.id}
                                onClick={() => reportBuyerDeliveryFailed(order)}
                                className="px-3 py-1.5 rounded-xl text-xs font-medium border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:border-rose-400/50 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 transition cursor-pointer disabled:opacity-40"
                              >
                                Delivery Failed
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </section>
              )}

              {!ordersLoading && filteredProcurement.length > 0 && (
                <section className="space-y-3" aria-label="Orders queue">
                  <h2 className="font-semibold text-base sm:text-lg text-[var(--text-primary)]">
                    {isSupplier ? 'Assigned Orders & Delivery Fulfillment' : 'Direct & Sourcing Orders'}
                  </h2>
                  <div className="space-y-3">
                    {filteredProcurement.map((order) => {
                      const isPaid = order.payment_status === 'PAID' || order.order_status === 'PAID';
                      return (
                        <article
                          key={order.id}
                          className="rounded-2xl border p-4 sm:p-5 space-y-3 transition-colors"
                          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                        >
                          <div className="flex flex-wrap gap-2 justify-between items-center">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-sm text-[var(--text-primary)]">
                                {order.product_title || 'Wholesale Order'}
                              </span>
                              <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
                                {order.order_code}
                              </span>
                            </div>
                            <span
                              className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${
                                isPaid
                                  ? 'miljor-badge-active'
                                  : order.in_payment_grace
                                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                                    : 'miljor-badge-pending'
                              }`}
                            >
                              {!isPaid && order.in_payment_grace
                                ? 'Payment Grace Window (30m)'
                                : formatFriendlyStatus(order.payment_status || 'AWAITING_PAYMENT')}
                            </span>
                          </div>
                          {!isPaid && order.in_payment_grace && order.grace_expires_at && (
                            <div
                              data-testid={`payment-grace-banner-${order.id}`}
                              className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-[var(--text-secondary)]"
                            >
                              <strong className="text-[var(--text-primary)]">30-minute payment grace active:</strong>{' '}
                              Your stock reservation is still held. Complete payment by{' '}
                              <span className="font-medium text-[var(--text-primary)]">
                                {new Date(String(order.grace_expires_at).replace(' ', 'T') + (String(order.grace_expires_at).endsWith('Z') ? '' : 'Z')).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              </span>{' '}
                              before this order expires.
                            </div>
                          )}

                          <div className="flex flex-wrap gap-3 text-xs items-center justify-between pt-1 border-t border-[var(--border-subtle)]">
                            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[var(--text-secondary)]">
                              <span>
                                <strong>Delivery:</strong> {formatFriendlyStatus(order.fulfillment_status || 'NOT_STARTED')}
                              </span>
                              <span>
                                <strong>Total:</strong> PKR{' '}
                                {Number(order.total_amount || 0).toLocaleString('en-PK', {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                })}
                              </span>
                            </div>
                            {!isPaid && order.payment_status === 'PAYMENT_INITIATED' ? (
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  disabled={reconcilingOrderId === order.id}
                                  onClick={() => reconcilePendingOrder(order)}
                                  className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-[var(--brand-accent)] text-[#072a21] hover:opacity-90 transition inline-flex items-center gap-1.5 shadow-2xs cursor-pointer disabled:opacity-50"
                                >
                                  <span>{reconcilingOrderId === order.id ? 'Checking Safepay…' : 'Verify Payment Status'}</span>
                                </button>
                                <Link
                                  to={`/payment/return?order_id=${order.id}`}
                                  className="miljor-btn-outline px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                                >
                                  <span>Check Status Page</span>
                                </Link>
                              </div>
                            ) : !isPaid && !['CANCELLED', 'EXPIRED'].includes(order.order_status) && order.payment_status !== 'PAYMENT_FAILED' ? (
                              <Link
                                to={`/checkout/${order.id}`}
                                className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-[var(--brand-accent)] text-[var(--text-on-champagne)] hover:opacity-90 transition inline-flex items-center gap-1.5 shadow-2xs"
                              >
                                <span>Pay &amp; Confirm</span>
                                <ArrowRight className="w-3.5 h-3.5" />
                              </Link>
                            ) : !isPaid ? (
                              <span className="text-xs font-medium text-[var(--text-muted)]">
                                {order.order_status === 'CANCELLED' || order.payment_status === 'PAYMENT_FAILED' ? 'Expired / Cancelled' : formatFriendlyStatus(order.order_status)}
                              </span>
                            ) : (
                              <div className="flex flex-wrap items-center gap-2">
                                <Link
                                  to={`/payment/return?order_id=${order.id}`}
                                  className="miljor-btn-outline px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                                >
                                  <Receipt className="w-3.5 h-3.5" />
                                  <span>View Receipt</span>
                                </Link>
                                {isSupplier && nextSupplierMilestone(order.fulfillment_status) && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={fulfillmentBusyId === order.id}
                                      onClick={() => advanceSupplierFulfillment(order)}
                                      className="landing-gradient-cta px-3.5 py-2 rounded-xl text-xs font-semibold bg-[var(--brand-accent)] text-[#072a21] hover:opacity-90 transition cursor-pointer disabled:opacity-40"
                                    >
                                      {fulfillmentBusyId === order.id ? 'Updating…' : `Mark ${formatFriendlyStatus(nextSupplierMilestone(order.fulfillment_status))}`}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={fulfillmentBusyId === order.id}
                                      onClick={() => reportSupplierDeliveryFailed(order)}
                                      className="px-3 py-2 rounded-xl text-xs font-medium border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-rose-400/50 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 transition cursor-pointer disabled:opacity-40"
                                    >
                                      Delivery Failed
                                    </button>
                                  </>
                                )}
                                {!isSupplier && buyerStops[order.id] && (
                                  <div className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
                                    <div className="text-[var(--text-secondary)]">
                                      <strong>Grouped Delivery Stop #{buyerStops[order.id].stop_id}</strong> · Run #{buyerStops[order.id].run_id} · {String(buyerStops[order.id].delivery_day).slice(0, 10)} ({buyerStops[order.id].delivery_window}) · Status: <strong>{buyerStops[order.id].stop_status}</strong>
                                    </div>
                                    {buyerStops[order.id].stop_status === 'SUPPLIER_DELIVERED' && (
                                      <button
                                        type="button"
                                        disabled={fulfillmentBusyId === order.id}
                                        onClick={() => confirmBuyerStopReceipt(order, buyerStops[order.id])}
                                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--brand-accent)] text-[#072a21] hover:opacity-90 transition cursor-pointer disabled:opacity-40"
                                      >
                                        {fulfillmentBusyId === order.id ? 'Confirming…' : 'Confirm Stop Receipt'}
                                      </button>
                                    )}
                                  </div>
                                )}
                                {!isSupplier && ['DISPATCHED', 'SUPPLIER_DELIVERED'].includes(order.fulfillment_status) && !buyerStops[order.id] && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={fulfillmentBusyId === order.id}
                                      onClick={() => confirmBuyerDelivery(order)}
                                      className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-[var(--brand-accent)] text-[#072a21] hover:opacity-90 transition cursor-pointer disabled:opacity-40"
                                    >
                                      {fulfillmentBusyId === order.id ? 'Confirming…' : 'Confirm Delivery'}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={fulfillmentBusyId === order.id}
                                      onClick={() => reportBuyerDeliveryFailed(order)}
                                      className="px-3 py-2 rounded-xl text-xs font-medium border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-rose-400/50 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 transition cursor-pointer disabled:opacity-40"
                                    >
                                      Delivery Failed
                                    </button>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>
              )}

              {!ordersLoading && isSupplier && (
                <GroupedDeliveryRunsPanel onRunUpdated={reloadOrders} />
              )}

              {!ordersLoading && filteredHolds.length > 0 && (
                <FlashBuyerOrdersPanel
                  holds={filteredHolds}
                  onRefresh={async () => {
                    const res = await apiClient.get('/flash-pools/holds/mine');
                    if (res?.data?.success) setFlashHolds(res.data.data?.holds || []);
                  }}
                />
              )}
            </>
          );
        })()}
        </div>
        {!ordersLoading && !ordersError && regularOrders.length === 0 && procurementOrders.length===0 && flashHolds.length===0 && (
          <>
        {/* Empty State / Truthful Real Data Display */}
        <div
          className="p-8 sm:p-12 rounded-3xl border text-center flex flex-col items-center justify-center max-w-xl mx-auto shadow-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div
            className="w-14 h-14 rounded-2xl flex items-center justify-center mb-4 border"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <ClipboardList className="w-7 h-7" style={{ color: 'var(--brand-accent)' }} />
          </div>

          <h3 className="font-display font-semibold text-lg" style={{ color: 'var(--text-primary)' }}>
            No Pool Orders Yet
          </h3>

          <p className="text-xs text-stone-500 mt-2 max-w-sm leading-relaxed">
            {isAuthenticated
              ? 'You do not have any pool orders requiring payment right now. Browse the supplier marketplace to join an eligible offer.'
              : 'Sign in to reserve quantities and aggregate bulk volume for lower wholesale prices with verified payment status and tracked delivery.'}
          </p>

          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Link to="/pools">
              <button
                type="button"
                className="px-5 py-2.5 rounded-full text-xs font-semibold flex items-center justify-center shadow-xs transition-all cursor-pointer"
                style={{
                  backgroundColor: 'var(--brand-accent)',
                  color: '#072a21',
                }}
              >
                <span>Browse Active Commodity Pools</span>
              </button>
            </Link>

            {!isAuthenticated && (
              <Link to="/login">
                <button
                  type="button"
                  className="miljor-btn-primary px-4 py-2.5 rounded-full text-xs font-semibold cursor-pointer"
                >
                  Sign In to Account
                </button>
              </Link>
            )}
          </div>

          {/* Clean B2B Sample Order Flow (Strictly NO Emoji) */}
          {FLAGS.ordersSamplePreview && (
            <div className="mt-6 pt-4 border-t w-full" style={{ borderColor: 'var(--border-subtle)' }}>
              <button
                type="button"
                onClick={() => setShowSamplePreview(!showSamplePreview)}
                className="text-xs font-semibold underline transition cursor-pointer"
                style={{ color: 'var(--brand-accent)' }}
              >
                {showSamplePreview ? 'Hide Sample Order Lifecycle' : 'Preview Example B2B Order Flow'}
              </button>
            </div>
          )}
        </div>

        {/* Interactive Sample Order Card (Feature Flag Protected - STRICTLY NO EMOJI) */}
        {FLAGS.ordersSamplePreview && showSamplePreview && (
          <div
            className="p-6 sm:p-7 rounded-3xl border shadow-md space-y-6 max-w-4xl mx-auto animate-in fade-in slide-in-from-bottom-2 duration-200"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
            }}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
              <div>
                <span className="text-[10px] font-sans font-medium uppercase tracking-wider text-emerald-800 dark:text-champagne">
                  Simulated Active Batch · Order #MLJ-8421
                </span>
                <h3 className="font-display font-bold text-lg" style={{ color: 'var(--text-primary)' }}>
                  Super Kernel Basmati Rice (100 kg reserved)
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <span className="px-3 py-1 rounded-full text-xs font-semibold border miljor-badge-active">
                  Wholesale Tier 2 Locked · Rs. 295/kg
                </span>
              </div>
            </div>

            {/* 5-Stage Milestone Progress Tracker */}
            <div>
              <p className="text-xs font-medium mb-3 text-[var(--text-secondary)]">Live Batch Aggregation &amp; Delivery Pipeline</p>
              <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 text-center text-xs">
                <div className="p-3 rounded-xl border bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="w-4 h-4 mx-auto mb-1 text-emerald-600 dark:text-emerald-400" />
                  <span className="font-semibold block text-[11px]">1. Pooled</span>
                  <span className="text-[10px] opacity-80">5,000 kg Met</span>
                </div>
                <div className="p-3 rounded-xl border bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="w-4 h-4 mx-auto mb-1 text-emerald-600 dark:text-emerald-400" />
                  <span className="font-semibold block text-[11px]">2. Tier Locked</span>
                  <span className="text-[10px] opacity-80">Rs. 295 / kg</span>
                </div>
                <div className="p-3 rounded-xl border bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300">
                  <Clock className="w-4 h-4 mx-auto mb-1 text-amber-600 dark:text-amber-400" />
                  <span className="font-semibold block text-[11px]">3. QC Testing</span>
                  <span className="text-[10px] opacity-80">Moisture &lt; 12%</span>
                </div>
                <div className="p-3 rounded-xl border opacity-50" style={{ borderColor: 'var(--border-subtle)' }}>
                  <Truck className="w-4 h-4 mx-auto mb-1 text-stone-400" />
                  <span className="font-semibold block text-[11px]">4. Dispatched</span>
                  <span className="text-[10px] opacity-80">Pending QC</span>
                </div>
                <div className="p-3 rounded-xl border opacity-50" style={{ borderColor: 'var(--border-subtle)' }}>
                  <ShieldCheck className="w-4 h-4 mx-auto mb-1 text-stone-400" />
                  <span className="font-semibold block text-[11px]">5. Escrow Release</span>
                  <span className="text-[10px] opacity-80">On Inspection</span>
                </div>
              </div>
            </div>

            {/* Financial & Settlement Summary */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-4 rounded-2xl" style={{ backgroundColor: 'var(--bg-elevated)' }}>
              <div>
                <span className="text-[10px] text-stone-500 block">Total Pooled Value</span>
                <span className="font-bold text-sm tabular-nums" style={{ color: 'var(--text-primary)' }}>Rs. 29,500</span>
              </div>
              <div>
                <span className="text-[10px] text-stone-500 block">Escrow Deposit (20%)</span>
                <span className="font-bold text-sm text-emerald-700 dark:text-emerald-400 tabular-nums">Rs. 5,900 Paid</span>
              </div>
              <div>
                <span className="text-[10px] text-stone-500 block">Est. Delivery</span>
                <span className="font-bold text-sm tabular-nums" style={{ color: 'var(--text-primary)' }}>Tomorrow, 10:00 AM</span>
              </div>
            </div>
          </div>
        )}
          </>
        )}
      </div>
    </AppShell>
  );
};

export default OrdersPage;
