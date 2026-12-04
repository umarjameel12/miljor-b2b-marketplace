import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import {toast} from 'react-toastify';
import {Clock,ShoppingCart,Truck,ShieldCheck,X} from 'lucide-react';
import {useAuth} from '../../context/AuthContext';
import {CountdownTimer} from '../ui/CountdownTimer';
import {UnifiedPoolCard} from './UnifiedPoolCard';
import {getPoolImage} from '../../utils/poolImages';
import unifiedPoolsApi from '../../api/unifiedPools';
import apiClient from '../../api/client';

const fmt=value=>value==null?'Not quoted':'Rs. '+Number(value).toLocaleString('en-PK',{
  minimumFractionDigits:2,maximumFractionDigits:2
});
const key=(prefix)=>prefix+'-'+Date.now()+'-'+Math.random().toString(36).slice(2,14);
const errorMessage=e=>e.response?.data?.error?.message||e.message||'Request failed';
const positive=value=>Number.isFinite(Number(value))&&Number(value)>0;
export function BuyerPoolCard({pool,serverTime,clusterId,onChange}){
  const {user,isAuthenticated}=useAuth();
  const flash=pool.type==='FLASH';
  const [open,setOpen]=useState(false);
  const [quantity,setQuantity]=useState(String(flash?
    (pool.selling_mode==='WHOLE_LOT'?pool.total_stock:pool.min_quantity):pool.buyer_min_qty));
  const [savedAddresses,setSavedAddresses]=useState([]);
  const [selectedAddress,setSelectedAddress]=useState('');
  const [deliveryMode,setDeliveryMode]=useState('STANDARD_CLUSTERED');
  const [pickupPointId,setPickupPointId]=useState('');
  const [pickupPoints,setPickupPoints]=useState([]);
  const [deliveryPreview,setDeliveryPreview]=useState(null);
  const [deliveryPreviewLoading,setDeliveryPreviewLoading]=useState(false);
  const [deliveryPreviewError,setDeliveryPreviewError]=useState('');
  const [loadingAddresses,setLoadingAddresses]=useState(false);
  const [saving,setSaving]=useState(false);
  const [hold,setHold]=useState(null);
  const [holdState,setHoldState]=useState(null);
  const [holdClockExpired,setHoldClockExpired]=useState(false);
  const [quoteNotice,setQuoteNotice]=useState('');
  const purchaseKey=useRef(null);
  const purchaseIntent=useRef(null);
  const [uncertainPurchase,setUncertainPurchase]=useState(false);
  const checkoutKey=useRef(null);
  useEffect(()=>{
    setQuantity(String(flash?
      (pool.selling_mode==='WHOLE_LOT'?pool.total_stock:pool.min_quantity):pool.buyer_min_qty));
    setDeliveryMode('STANDARD_CLUSTERED');setPickupPointId('');setPickupPoints([]);
    setDeliveryPreview(null);setDeliveryPreviewError('');
    setHold(null);setHoldState(null);setHoldClockExpired(false);purchaseKey.current=null;purchaseIntent.current=null;setUncertainPurchase(false);checkoutKey.current=null;setOpen(false);
  },[pool.id,pool.type]);
  useEffect(()=>{
    if(!open||!flash||!isAuthenticated||user?.role!=='BUYER')return;
    let active=true;
    setLoadingAddresses(true);
    apiClient.get('/buyer/addresses').then(({data})=>{
      const addresses=Array.isArray(data?.data)?data.data:(data?.data?.addresses||[]);
      const verified=addresses.filter(a=>String(a.city||'').toLowerCase()==='lahore' &&
        a.geographic_match_status==='VERIFIED'&&a.user_confirmation_status==='CONFIRMED' &&
        !a.manual_review_required);
      if(active){
        setSavedAddresses(verified);
        setSelectedAddress(prev=>verified.some(a=>String(a.id)===prev)?prev:
          String(verified.find(a=>a.is_default)?.id||verified[0]?.id||''));
      }
    }).catch(e=>{
      if(active)setQuoteNotice(errorMessage(e));
    }).finally(()=>{if(active)setLoadingAddresses(false)});
    return()=>{active=false};
  },[open,flash,isAuthenticated,user?.role]);
  useEffect(()=>{
    if(!flash||!open||hold)return;
    let active=true;
    setDeliveryPreview(null);setDeliveryPreviewError('');
    if(deliveryMode!=='PICKUP'&&!selectedAddress)return;
    setDeliveryPreviewLoading(true);
    const params=deliveryMode==='PICKUP'
      ?{mode:'PICKUP',...(pickupPointId?{pickup_point_id:Number(pickupPointId)}:{})}
      :{mode:deliveryMode,address_id:Number(selectedAddress)};
    apiClient.get(`/flash-pools/${pool.id}/delivery-preview`,{params})
      .then(({data})=>{
        if(!active)return;
        const preview=data?.data||null;
        if(preview?.pickup_points){
          setPickupPoints(preview.pickup_points);
          setPickupPointId(prev=>preview.pickup_points.some(p=>String(p.id)===prev)?prev:'');
        }else setDeliveryPreview(preview);
      })
      .catch(e=>{if(active)setDeliveryPreviewError(errorMessage(e));})
      .finally(()=>{if(active)setDeliveryPreviewLoading(false);});
    return()=>{active=false};
  },[flash,open,selectedAddress,deliveryMode,pickupPointId,pool.id,hold]);
  const refreshHold=useCallback(async()=>{
    if(!hold?.id)return;
    try {
      const res=await apiClient.get(`/flash-pools/holds/${hold.id}`);
      if(res?.data?.success)setHoldState(res.data.data?.hold||null);
    }catch(e){setQuoteNotice(errorMessage(e));}
  },[hold?.id]);
  useEffect(()=>{
    if(!hold?.id)return;
    refreshHold();
    const timer=setInterval(refreshHold,20000);
    return()=>clearInterval(timer);
  },[refreshHold,hold?.id]);
  const submit=async()=>{
    if(!isAuthenticated||user?.role!=='BUYER'){toast.error('Verified business buyer login required.');return;}
    if(!positive(quantity)){toast.error('Enter a positive quantity.');return;}
    setSaving(true);setQuoteNotice('');
    try{
      if(flash){
        if(!deliveryPreview||deliveryPreview.mode!==deliveryMode)
          throw Error('Verify the selected delivery option and fee before reserving stock.');
        const payload={quantity:String(quantity),fulfillment_mode:deliveryMode};
        if(deliveryMode==='PICKUP'){
          if(!pickupPointId||Number(deliveryPreview.pickup_point_id)!==Number(pickupPointId))
            throw Error('Choose an eligible supplier pickup point.');
          payload.pickup_point_id=Number(pickupPointId);
        }else{
          const saved=savedAddresses.find(a=>String(a.id)===selectedAddress);
          if(!saved||Number(deliveryPreview.address_id)!==Number(saved.id))
            throw Error('Choose a verified Lahore delivery address and matching supplier coverage.');
          payload.delivery_address_id=Number(saved.id);
          payload.delivery_cluster_id=Number(saved.cluster_id);
        }
        const fingerprint=JSON.stringify(payload);
        if(purchaseIntent.current && purchaseIntent.current.fingerprint!==fingerprint)
          throw Error('Previous stock-hold outcome is uncertain. Review My Orders before changing quantity or delivery address.');
        if(!purchaseKey.current)purchaseKey.current=key('flash-hold');
        if(!purchaseIntent.current)purchaseIntent.current={fingerprint};
        const result=await unifiedPoolsApi.holdFlash(pool.id,payload,purchaseKey.current);
        const next=result.data?.hold;
        if(!next?.order_id||!next.id)throw Error('The server did not provide a valid Flash purchase hold.');
        setHold(next);setUncertainPurchase(false);
        // Do NOT refresh the discover list here: a whole-lot hold can remove
        // the offer and unmount this live checkout modal before Safepay starts.
        toast.success('Stock hold created. Pay within the displayed 15-minute window.');
      }else{
        const payload={pool_id:pool.id,quantity:String(quantity)};
        const fingerprint=JSON.stringify(payload);
        if(purchaseIntent.current&&purchaseIntent.current.fingerprint!==fingerprint)
          throw Error('An earlier pool reservation could have succeeded. Review My Orders before changing quantity.');
        if(!purchaseKey.current)purchaseKey.current=key('regular-reserve');
        if(!purchaseIntent.current)purchaseIntent.current={fingerprint};
        const result=await apiClient.post('/reservations',payload,
          {headers:{'X-Idempotency-Key':purchaseKey.current}});
        if(!result?.data?.success)throw Error('Unable to reserve quantity.');
        const createdRes=result.data?.data?.reservation;
        const depositAmt=result.data?.data?.deposit_amount;
        purchaseKey.current=null;purchaseIntent.current=null;setUncertainPurchase(false);
        if(result.data?.data?.deposit_required&&createdRes?.id){
          try{
            const depRes=await apiClient.post(`/reservations/${createdRes.id}/deposit/checkout`,{},{headers:{'X-Idempotency-Key':key('res-dep')}});
            const depUrl=depRes?.data?.data?.checkout_url;
            if(typeof depUrl==='string'&&/^https:\/\//i.test(depUrl)){
              toast.success(`20% commitment deposit (Rs. ${Number(depositAmt||0).toLocaleString('en-PK')}) required. Opening Safepay…`);
              window.location.assign(depUrl);
              return;
            }
          }catch(depErr){
            toast.info(`Reservation created. Pay your 20% deposit (Rs. ${Number(depositAmt||0).toLocaleString('en-PK')}) from Your Regular Pool Reservations below.`);
          }
        }else{
          toast.success('Pool quantity reserved. Final tier and payment require separate buyer confirmation.');
        }
        setOpen(false);onChange?.();
      }
    }catch(e){if(!e.response&&purchaseIntent.current)setUncertainPurchase(true);toast.error(errorMessage(e));}
    finally{setSaving(false);}
  };
  const checkout=async()=>{
    if(!hold?.order_id||saving)return;
    setSaving(true);
    try{
      if(!checkoutKey.current)checkoutKey.current=key('flash-pay');
      const response=await unifiedPoolsApi.initiateCheckout(hold.order_id,checkoutKey.current);
      const url=response.data?.checkout_url;
      if(typeof url!=='string'||!/^https:\/\//i.test(url))throw Error('Safepay checkout is unavailable. Payment remains unconfirmed.');
      window.location.assign(url);
    }catch(e){toast.error(errorMessage(e));setSaving(false);refreshHold();}
  };
  const openForBuyer=()=>{
    if(!isAuthenticated||user?.role!=='BUYER'){toast.error('Sign in as a verified B2B buyer to purchase.');return;}
    setOpen(true);
  };
  const holdExpired=['EXPIRED','RELEASED','FAILED'].includes(holdState?.status) ||
    (holdClockExpired && !['PAID','PAYMENT_PENDING'].includes(holdState?.status));
  const pending=holdState?.status==='PAYMENT_PENDING';
  const paid=holdState?.status==='PAID';
  const ends = pool.pool_close_at;
  const priceVal = flash ? pool.discounted_unit_price : pool.estimated_unit_price;
  const progressPct = flash
    ? (Number(pool.total_stock) > 0
      ? Math.round(((Number(pool.total_stock) - Number(pool.remaining_stock ?? 0)) / Number(pool.total_stock)) * 100)
      : 0)
    : (Number(pool.target_qty) > 0
      ? Math.round((Number(pool.current_qty ?? 0) / Number(pool.target_qty)) * 100)
      : 0);
  const volumeText = flash
    ? `${pool.remaining_stock ?? 0} / ${pool.total_stock ?? 0} ${pool.unit || ''} left`
    : `${pool.current_qty ?? 0} / ${pool.target_qty ?? 0} ${pool.unit || ''} pledged`;

  return (
    <>
      <UnifiedPoolCard
        pool={pool}
        title={pool.product_title || 'Published Supplier SKU'}
        subtitle={pool.supplier_name ? `By ${pool.supplier_name}` : 'Verified supplier'}
        poolType={pool.type || 'REGULAR'}
        statusLabel={pool.can_join ? 'Live' : 'Unavailable'}
        statusTone={pool.can_join ? 'live' : 'closed'}
        priceLabel={priceVal != null ? `Rs. ${Number(priceVal).toLocaleString('en-PK')}` : 'Tiered'}
        priceUnit={pool.unit || null}
        progressPct={progressPct}
        volumeText={volumeText}
        deadline={ends}
        serverTime={serverTime}
        onClick={openForBuyer}
        disabled={!pool.can_join}
        footer={
          <button
            type="button"
            onClick={openForBuyer}
            disabled={!pool.can_join}
            className="landing-gradient-cta w-full py-2.5 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            <ShoppingCart size={14} />
            <span>{pool.can_join ? (flash ? 'Reserve Stock' : 'Join Pool') : 'Unavailable'}</span>
          </button>
        }
      />

      {open && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Pool details and participation">
          <div className="rounded-2xl bg-[var(--bg-card)] border border-[var(--border-subtle)] max-w-xl w-full max-h-[90vh] overflow-y-auto shadow-xl">
            {/* Clean Detail Modal Header */}
            <div className="p-5 border-b border-[var(--border-subtle)] flex items-start justify-between gap-4">
              <div className="flex items-start gap-3.5 min-w-0">
                <img
                  src={getPoolImage(pool)}
                  alt={pool.product_title || 'Pool'}
                  className="w-16 h-16 rounded-xl object-cover shrink-0 border border-[var(--border-subtle)]"
                />
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold border miljor-badge-pending">
                      {flash ? 'Flash Pool' : 'Regular Pool'}
                    </span>
                    <span className="text-[11px] font-mono text-[var(--text-muted)]">{pool.code}</span>
                  </div>
                  <h3 className="font-semibold text-base text-[var(--text-primary)] leading-snug">
                    {pool.product_title || 'Published Supplier SKU'}
                  </h3>
                  <p className="text-xs text-[var(--text-secondary)]">
                    {pool.supplier_name ? `By ${pool.supplier_name}` : 'Verified supplier'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                aria-label="Close pool details"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-5">
              {/* Clean Pool Terms Grid */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <span className="text-[11px] text-[var(--text-muted)] block">
                      {flash ? 'Clearance Price' : 'Estimated Tier Price'}
                    </span>
                    <span className="text-lg font-semibold tabular-nums text-[var(--text-primary)]">
                      {fmt(priceVal)} <span className="text-xs font-normal text-[var(--text-muted)]">/ {pool.unit}</span>
                    </span>
                    {flash && pool.original_unit_price && Number(pool.original_unit_price) > Number(pool.discounted_unit_price) && (
                      <span className="ml-2 text-[11px] text-[var(--text-muted)]"><s>{fmt(pool.original_unit_price)}</s></span>
                    )}
                  </div>
                  <div className="text-right">
                    <span className="text-[11px] text-[var(--text-muted)] block">Closing</span>
                    {ends ? <CountdownTimer deadline={ends} serverTime={serverTime} compact label="" /> : <span>Open</span>}
                  </div>
                </div>

                <div className="grid sm:grid-cols-2 gap-2.5 border-t border-[var(--border-subtle)] pt-3 text-xs">
                  <div>
                    <span className="text-[var(--text-muted)] block">{flash ? 'Stock Available' : 'Pool Progress'}</span>
                    <span className="font-semibold text-[var(--text-primary)] tabular-nums">{volumeText}</span>
                  </div>
                  <div>
                    <span className="text-[var(--text-muted)] block">Order Limits</span>
                    <span className="font-semibold text-[var(--text-primary)]">
                      {flash
                        ? (pool.selling_mode === 'WHOLE_LOT' ? 'Whole lot only' : `${pool.min_quantity}–${pool.max_quantity_per_buyer} ${pool.unit}`)
                        : `Min ${pool.buyer_min_qty || pool.minimum_qty || 1} ${pool.unit}${Number(pool.purchase_increment) > 1 ? ` · Step ${pool.purchase_increment}` : ''}`}
                    </span>
                  </div>
                  {(pool.brand || pool.variety || pool.quality_grade || pool.pack_size) && (
                    <div className="sm:col-span-2">
                      <span className="text-[var(--text-muted)] block">Specifications</span>
                      <span className="font-medium text-[var(--text-primary)]">
                        {[
                          pool.brand || (pool.is_unbranded ? 'Unbranded' : null),
                          pool.variety,
                          pool.quality_grade,
                          pool.pack_size ? `${pool.pack_size}${pool.pack_unit || ''}` : null,
                        ].filter(Boolean).join(' · ')}
                      </span>
                    </div>
                  )}
                  {!flash && (pool.tier1_price || pool.tier2_price) && (
                    <div className="sm:col-span-2 flex flex-wrap gap-2 pt-0.5">
                      {pool.tier1_price && (
                        <span className="px-2.5 py-1 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-primary)] tabular-nums">
                          Tier 1: {fmt(pool.tier1_price)} / {pool.unit}
                        </span>
                      )}
                      {pool.tier2_price && (
                        <span className="px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[11px] font-medium text-emerald-600 dark:text-emerald-400 tabular-nums">
                          Tier 2: {fmt(pool.tier2_price)} / {pool.unit}
                          {pool.tier2_min_qty ? ` (at ${pool.tier2_min_qty}+ ${pool.unit})` : ''}
                        </span>
                      )}
                    </div>
                  )}
                  {pool.promised_delivery_at && (
                    <div className="sm:col-span-2">
                      <span className="text-[var(--text-muted)] block">Promised Delivery</span>
                      <span className="font-medium text-[var(--text-primary)]">
                        {new Date(pool.promised_delivery_at).toLocaleString('en-PK', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short' })}
                      </span>
                    </div>
                  )}
                  {flash ? (
                    <>
                      {pool.clearance_reason && (
                        <div>
                          <span className="text-[var(--text-muted)] block">Clearance Reason</span>
                          <span className="font-medium text-[var(--text-primary)]">{pool.clearance_reason}</span>
                        </div>
                      )}
                      {pool.best_before_date && (
                        <div>
                          <span className="text-[var(--text-muted)] block">Best Before</span>
                          <span className="font-medium text-[var(--text-primary)]">{String(pool.best_before_date).slice(0, 10)}</span>
                        </div>
                      )}
                      {pool.condition_notes && (
                        <div className="sm:col-span-2">
                          <span className="text-[var(--text-muted)] block">Condition</span>
                          <span className="font-medium text-[var(--text-primary)]">{pool.condition_notes}</span>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="sm:col-span-2">
                      <span className="text-[var(--text-muted)] block">Delivery Options</span>
                      <span className="font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5">
                        <Truck className="w-3.5 h-3.5 text-[var(--brand-accent)]" />
                        {pool.delivery_modes?.join(', ') || 'Verified at confirmation'}
                      </span>
                    </div>
                  )}
                </div>
                {!flash && pool.additional_quantity_for_next_tier != null && Number(pool.additional_quantity_for_next_tier) > 0 && (
                  <p className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                    {pool.additional_quantity_for_next_tier} {pool.unit} more to reach next tier
                  </p>
                )}
              </div>

              {!hold ? (
                <div className="space-y-3.5">
                  <label className="text-xs font-medium text-[var(--text-secondary)] block space-y-1">
                    <span>Quantity ({pool.unit})</span>
                    <input
                      type="number"
                      step={flash ? '0.01' : '0.0001'}
                      min={flash ? pool.min_quantity : pool.buyer_min_qty}
                      max={flash ? pool.remaining_stock : undefined}
                      disabled={flash && pool.selling_mode === 'WHOLE_LOT'}
                      value={quantity}
                      onChange={e => setQuantity(e.target.value)}
                      className="block w-full border rounded-xl p-2.5 border-[var(--border-subtle)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] tabular-nums"
                    />
                  </label>
                  {flash && (
                    <div className="space-y-2.5">
                      <label className="text-xs font-medium text-[var(--text-secondary)] block space-y-1">
                        <span>Delivery option</span>
                        <select
                          value={deliveryMode}
                          onChange={e => { setDeliveryMode(e.target.value); setPickupPointId(''); setPickupPoints([]); }}
                          className="block w-full border rounded-xl p-2.5 border-[var(--border-subtle)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                        >
                          <option value="STANDARD_CLUSTERED">Standard clustered doorstep</option>
                          <option value="PICKUP">Supplier pickup</option>
                          <option value="EXPRESS">Express delivery</option>
                        </select>
                      </label>
                      {deliveryMode === 'PICKUP' ? (
                        <label className="text-xs font-medium text-[var(--text-secondary)] block space-y-1">
                          <span>Supplier pickup point</span>
                          <select
                            value={pickupPointId}
                            onChange={e => setPickupPointId(e.target.value)}
                            className="block w-full border rounded-xl p-2.5 border-[var(--border-subtle)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                          >
                            <option value="">Choose pickup point</option>
                            {pickupPoints.map(p => <option key={p.id} value={p.id}>{p.name} — {p.address}</option>)}
                          </select>
                        </label>
                      ) : (
                        <label className="text-xs font-medium text-[var(--text-secondary)] block space-y-1">
                          <span>Verified Lahore delivery address</span>
                          <select
                            required
                            disabled={loadingAddresses}
                            value={selectedAddress}
                            onChange={e => setSelectedAddress(e.target.value)}
                            className="block w-full border rounded-xl p-2.5 border-[var(--border-subtle)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                          >
                            <option value="">Select verified address</option>
                            {savedAddresses.map(a => <option value={a.id} key={a.id}>{a.society_area} · {a.full_address}</option>)}
                          </select>
                        </label>
                      )}
                      {uncertainPurchase && (
                        <p role="alert" className="text-xs text-amber-600">
                          A previous reservation may already exist. Check My Orders before retrying.
                        </p>
                      )}
                      {loadingAddresses && <p className="text-xs text-[var(--text-muted)]">Loading delivery addresses…</p>}
                      {deliveryMode !== 'PICKUP' && !loadingAddresses && savedAddresses.length === 0 && (
                        <p className="text-xs text-amber-600">
                          No verified Lahore address found. <Link className="underline" to="/profile">Verify an address in your profile</Link>.
                        </p>
                      )}
                      {deliveryPreviewLoading && <p className="text-xs text-[var(--text-muted)]">Checking delivery rate…</p>}
                      {deliveryPreviewError && <p role="alert" className="text-xs text-amber-600">{deliveryPreviewError}</p>}
                      {deliveryPreview && !deliveryPreviewLoading && (
                        <p role="status" className="text-xs font-medium text-[var(--text-primary)]">
                          Delivery fee ({deliveryPreview.mode}): {fmt(deliveryPreview.delivery_fee_pkr)}
                        </p>
                      )}
                    </div>
                  )}
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {flash
                      ? 'Starts a 15-minute stock hold. Safepay payment is completed separately.'
                      : 'Reserving does not charge you; final offer and payment require separate confirmation.'}
                  </p>
                  <div className="flex justify-end gap-2 pt-1">
                    <button type="button" onClick={() => setOpen(false)} className="miljor-btn-outline rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer">
                      Close
                    </button>
                    <button
                      disabled={saving || (flash && (!deliveryPreview || deliveryPreviewLoading || deliveryPreview.mode !== deliveryMode || (deliveryMode === 'PICKUP' ? Number(deliveryPreview.pickup_point_id) !== Number(pickupPointId) : Number(deliveryPreview.address_id) !== Number(selectedAddress))))}
                      type="button"
                      onClick={submit}
                      className="landing-gradient-cta rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {saving ? 'Submitting…' : flash ? 'Reserve for 15 Minutes' : 'Confirm Reservation'}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="text-sm flex gap-2 items-center font-semibold text-[var(--text-primary)]">
                    <ShieldCheck size={16} className="text-emerald-600" />
                    Order {hold.order_code || '#' + hold.order_id} · Hold #{hold.id}
                  </div>
                  {holdState?.hold_expires_at || hold.hold_expires_at ? (
                    <CountdownTimer deadline={holdState?.hold_expires_at || hold.hold_expires_at} serverTime={serverTime} compact label="Pay within" onExpire={() => { setHoldClockExpired(true); refreshHold(); }} />
                  ) : (
                    <p className="text-xs text-[var(--text-muted)]">Confirm the deadline from your payment status.</p>
                  )}
                  <p className="text-sm font-medium text-[var(--text-primary)]">Amount: {fmt(hold.total_amount)}</p>
                  {paid ? (
                    <p className="text-emerald-600 text-sm font-semibold">Payment verified.</p>
                  ) : pending ? (
                    <p className="text-amber-600 text-xs">Awaiting Safepay verification; do not create a duplicate order.</p>
                  ) : holdExpired ? (
                    <p className="text-amber-600 text-xs">Stock hold expired. Refresh order status or contact support.</p>
                  ) : (
                    <button disabled={saving} onClick={checkout} type="button" className="landing-gradient-cta w-full rounded-xl p-3 text-xs font-semibold cursor-pointer">
                      {saving ? 'Opening…' : 'Continue to Safepay'}
                    </button>
                  )}
                  <div className="flex justify-between gap-2 pt-1">
                    <button type="button" onClick={refreshHold} className="miljor-btn-outline rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer">Refresh status</button>
                    <button type="button" onClick={() => { setOpen(false); onChange?.(); }} className="miljor-btn-outline rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer">Close</button>
                  </div>
                </div>
              )}
              {quoteNotice && <p role="alert" className="text-xs text-amber-600">{quoteNotice}</p>}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
export default BuyerPoolCard;
