import React,{useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import {toast} from 'react-toastify';
import {RefreshCw,Info} from 'lucide-react';
import apiClient from '../../api/client';
import {RegularReservationWorkflow} from '../RegularReservationWorkflow';

// B4 only: buyer-owned real reservations. Does NOT silently accept final supplier
// terms, convert orders, charge money, or pretend B6 requests are Regular Pools.
export function BuyerRegularReservationsPanel(){
  const [items,setItems]=useState([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(null);
  const cancellationKeys=useRef({});
  const [activeOffer,setActiveOffer]=useState(null);
  const load=async()=>{
    try{
      const res=await apiClient.get('/reservations/my');
      setItems(res?.data?.data?.reservations||[]);
      setError('');
    }catch(e){setError(e.response?.data?.error?.message||'Unable to load Regular Pool reservations');}
    finally{setLoading(false);}
  };
  useEffect(()=>{
    const params=new URLSearchParams(window.location.search);
    const depResId=params.get('deposit_reservation_id');
    if(depResId){
      apiClient.post(`/reservations/${depResId}/deposit/reconcile`,{})
        .then((res)=>{
          if(res?.data?.data?.verified){
            toast.success('20% commitment deposit verified. Reservation is now RESERVED.');
          }
        })
        .catch(()=>{})
        .finally(()=>load());
    }else{
      load();
    }
  },[]);
  const payDeposit=async(r)=>{
    setBusy(r.id);
    try{
      const key=`dep-pay-${r.id}-${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
      const res=await apiClient.post(`/reservations/${r.id}/deposit/checkout`,{},{headers:{'X-Idempotency-Key':key}});
      const url=res?.data?.data?.checkout_url;
      if(typeof url==='string'&&/^https:\/\//i.test(url)){
        window.location.assign(url);
        return;
      }
      toast.error('Safepay deposit checkout URL unavailable.');
    }catch(e){toast.error(e.response?.data?.error?.message||'Could not start 20% deposit checkout');}
    finally{setBusy(null);}
  };
  const reconcileDeposit=async(r)=>{
    setBusy(r.id);
    try{
      const res=await apiClient.post(`/reservations/${r.id}/deposit/reconcile`,{});
      if(res?.data?.data?.verified){
        toast.success('20% commitment deposit verified. Your reservation is now RESERVED.');
        await load();
      }else{
        toast.info(res?.data?.data?.message||'Deposit payment is still pending on Safepay.');
      }
    }catch(e){toast.error(e.response?.data?.error?.message||'Could not verify 20% deposit');}
    finally{setBusy(null);}
  };
  const cancel=async(r)=>{
    if(!r.permissions?.can_cancel)return;
    if(!window.confirm('Cancel this uncommitted Regular Pool reservation?'))return;
    setBusy(r.id);
    try{
      if(!cancellationKeys.current[r.id])
        cancellationKeys.current[r.id]='regular-cancel-'+r.id+'-'+Date.now()+'-'+Math.random().toString(36).slice(2);
      const idem=cancellationKeys.current[r.id];
      await apiClient.post(`/reservations/${r.id}/cancel`,{},
        {headers:{'X-Idempotency-Key':idem}});
      delete cancellationKeys.current[r.id];
      toast.success('Reservation cancelled.');
      await load();
    }catch(e){toast.error(e.response?.data?.error?.message||'Reservation cannot be cancelled');}
    finally{setBusy(null);}
  };
  return <section className="space-y-3" aria-label="Your Regular Pool reservations">
    <div className="flex items-center justify-between gap-2">
      <div><h2 className="font-semibold text-lg">Regular Pool Reservations</h2>
        <p className="text-xs text-[var(--text-muted)]">Buyer reservations are separate from confirmed paid orders.</p></div>
      <button type="button" onClick={load} className="miljor-btn-outline rounded-xl px-3 py-1.5 inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer"><RefreshCw size={13}/>Refresh</button>
    </div>
    {error&&<p role="alert" className="rounded-xl border border-rose-400/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-400">{error}</p>}
    {loading?<p className="text-xs text-[var(--text-muted)]">Loading reservations…</p>:
    !items.length?<p className="text-xs text-[var(--text-muted)]">You have no Regular Pool reservations yet. <Link className="underline text-[var(--brand-accent)]" to="/pools?type=REGULAR">Explore Regular Pools</Link>.</p>:
    <div className="grid gap-3.5 sm:grid-cols-2">{items.map(r=><article key={r.id}
      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-2.5 shadow-2xs">
      <div className="flex justify-between gap-2 items-center">
        <span className="text-xs font-mono font-semibold text-[var(--text-primary)]">{r.reservation_code||'Reservation #'+r.id}</span>
        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-semibold border miljor-badge-pending">{r.status}</span>
      </div>
      <h3 className="text-sm font-semibold text-[var(--text-primary)]">{r.specification?.product_title||r.product_title||'Supplier-owned commodity'}</h3>
      <p className="text-xs text-[var(--text-secondary)]">{r.quantity} {r.pool_unit||'listing units'} · {r.supplier?.business_name||'Supplier'}</p>
      {r.pool_progress&&<p className="text-xs text-[var(--text-secondary)]">Pool quantity: {r.pool_progress.current_aggregate_qty}. {r.pool_progress.supplier_min_met?'Minimum reached':'Awaiting minimum'} · {r.pool_progress.target_met?'Target reached':'Target pending'}</p>}
      {r.deposit_status==='PENDING'&&r.status==='PENDING_DEPOSIT'&&(
        <p className="text-xs font-medium text-[var(--brand-accent)]">
          20% Commitment Deposit Required: Rs. {Number(r.deposit_amount||0).toLocaleString('en-PK')} (slot activates after Safepay confirmation)
        </p>
      )}
      {r.deposit_status==='PAID'&&(
        <p className="text-xs font-medium text-[var(--brand-accent)]">
          20% Deposit Paid: Rs. {Number(r.deposit_amount||0).toLocaleString('en-PK')} · Held in Escrow
        </p>
      )}
      {r.in_freeze_window&&r.status==='RESERVED'&&(
        <p className="text-[11px] text-[var(--text-muted)]">Cancellation locked within 2 hours of pool cutoff.</p>
      )}
      {r.locked_unit_price!=null?<p className="text-xs font-medium text-[var(--brand-accent)]">Locked unit price: Rs. {Number(r.locked_unit_price).toLocaleString('en-PK')}</p>:
        <p className="text-xs text-[var(--text-muted)]">Final supplier-approved wholesale price is not locked yet.</p>}
      <div className="flex gap-2 items-center flex-wrap">
        {r.permissions?.can_pay_deposit&&(
          <>
            <button type="button" disabled={busy===r.id} onClick={()=>payDeposit(r)}
              className="landing-gradient-cta bg-[var(--brand-accent)] text-[#072a21] font-semibold px-3 py-1.5 rounded-xl text-xs cursor-pointer disabled:opacity-40">
              {busy===r.id?'Opening…':'Pay 20% Deposit (Safepay)'}
            </button>
            <button type="button" disabled={busy===r.id} onClick={()=>reconcileDeposit(r)}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--brand-accent)]/50 cursor-pointer disabled:opacity-40">
              Verify Deposit
            </button>
          </>
        )}
        {r.status!=='PENDING_DEPOSIT'&&(
          <button type="button" onClick={()=>setActiveOffer(current=>current===r.id?null:r.id)}
            className="text-xs px-3 py-1.5 border rounded-xl border-[var(--brand-accent)] text-[var(--brand-accent)] hover:bg-[var(--brand-accent)]/10 font-semibold transition cursor-pointer">
            {activeOffer===r.id?'Hide final offer':'Review final offer / commitment'}
          </button>
        )}
        {r.permissions?.can_cancel&&<button type="button" disabled={busy===r.id}
          onClick={()=>cancel(r)} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:border-rose-400/50 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 transition-all cursor-pointer disabled:opacity-40">
          {busy===r.id?'Cancelling…':'Cancel reservation'}
        </button>}
      </div>
      {activeOffer===r.id&&<RegularReservationWorkflow reservation={r} onRefresh={load}/>}
      <p className="text-[11px] text-[var(--text-muted)]"><Info size={12} className="inline mr-1"/>Final commercial decisions require buyer consent and backend eligibility. Payment remains a separate Safepay action.</p>
    </article>)}</div>}
  </section>;
}
export default BuyerRegularReservationsPanel;
