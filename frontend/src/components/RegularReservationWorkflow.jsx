import React,{useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import apiClient from '../api/client';
import {CountdownTimer} from './ui/CountdownTimer';
// B4-only explicit buyer commercial decision and order conversion.
// All pricing, commitment, quorum, deadline and money rules stay server-authoritative.
const key=(action,id)=>`ucp-b4-${action}-${id}-${Date.now()}-${Math.random().toString(36).slice(2,10)}`;
export function RegularReservationWorkflow({reservation,onRefresh}){
 const [offer,setOffer]=useState(null),[readiness,setReadiness]=useState(null);
 const [loading,setLoading]=useState(false),[busy,setBusy]=useState(false);
 const [error,setError]=useState(''),[confirmation,setConfirmation]=useState('');
 const [savedAddresses,setSavedAddresses]=useState([]);
 const [selectedAddressId,setSelectedAddressId]=useState('');
 const [address,setAddress]=useState(''),[createdOrder,setCreatedOrder]=useState(null);
 const [declineReason,setDeclineReason]=useState('NO_LONGER_NEEDED');
 const decisionIntent=useRef(null),orderIntent=useRef(null);
 const [uncertain,setUncertain]=useState(false);
 const fetchState=async()=>{
   setLoading(true);setError('');
   try{
     const [a,b]=await Promise.all([
       apiClient.get(`/reservations/${reservation.id}/final-offer`),
       apiClient.get(`/reservations/${reservation.id}/order-readiness`)
     ]);
     setOffer(a.data?.data||null);setReadiness(b.data?.data||null);
   }catch(e){setError(e.response?.data?.error?.message||'Commercial offer status is not yet available.');}
   finally{setLoading(false);}
 };
 useEffect(()=>{
   fetchState();
   apiClient.get('/buyer/addresses').then((res)=>{
     const rows=res?.data?.data?.addresses||res?.data?.addresses||[];
     setSavedAddresses(rows);
     const def=rows.find((x)=>x.is_default)||rows[0];
     if(def){
       setSelectedAddressId(String(def.id));
       const formatted=[def.label,def.address_line,def.society_area,def.city].filter(Boolean).join(', ');
       if(formatted)setAddress(formatted);
     }
   }).catch(()=>{});
 },[reservation.id]);
 const decide=async(action)=>{
   if(busy||confirmation!==action)return;
   setBusy(true);setError('');
   try{
     const payload={decision:action,...(action==='DECLINE'?{decline_reason_code:declineReason}:{})};
     if(!decisionIntent.current){
       decisionIntent.current={payload,idempotencyKey:key('decision',reservation.id)};
     }else if(JSON.stringify(decisionIntent.current.payload)!==JSON.stringify(payload)){
       throw Error('Prior buyer decision outcome is uncertain. Refresh final offer before changing your decision.');
     }
     await apiClient.post(`/reservations/${reservation.id}/final-decision`,
       decisionIntent.current.payload,
       {headers:{'X-Idempotency-Key':decisionIntent.current.idempotencyKey}});
     setConfirmation('');setUncertain(false);await fetchState();onRefresh?.();
   }catch(e){setUncertain(!e.response);setError(e.response?.data?.error?.message||e.message||'Commercial decision may be pending. Check final offer before another attempt.');}
   finally{setBusy(false);}
 };
 const convert=async()=>{
   if(busy||!readiness?.eligible_for_order)return;
   if(address.trim().length<8){setError('Provide the complete business delivery address.');return;}
   setBusy(true);setError('');
   try{
     if(!orderIntent.current){
       orderIntent.current={delivery_address:address.trim(),idempotencyKey:key('order',reservation.id)};
     }else if(orderIntent.current.delivery_address!==address.trim()){
       throw Error('Order creation may already be in progress. Check My Orders before changing delivery address.');
     }
     const r=await apiClient.post(`/reservations/${reservation.id}/order`,
       {delivery_address:orderIntent.current.delivery_address},
       {headers:{'X-Idempotency-Key':orderIntent.current.idempotencyKey}});
     const order=r.data?.data?.order;
     if(!order?.id)throw Error('Order status uncertain. Refresh payment history before retrying.');
     setCreatedOrder(order);setUncertain(false);onRefresh?.();
   }catch(e){setUncertain(!e.response);setError(e.response?.data?.error?.message||e.message||'B4 order conversion status is uncertain; check your Orders before retrying.');}
   finally{setBusy(false);}
 };
 return <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
   <div className="flex items-center justify-between gap-2">
     <div className="flex flex-wrap items-center gap-2">
       <span className="text-xs font-semibold text-[var(--text-primary)]">Final Commercial Offer</span>
       <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold border miljor-badge-pending">{reservation.status}</span>
     </div>
     <button type="button" onClick={fetchState} disabled={loading} className="text-xs font-medium text-[var(--brand-accent)] hover:underline cursor-pointer">{loading?'Refreshing…':'Refresh status'}</button>
   </div>
   {offer?.offer_available===false&&<p className="text-xs text-amber-600 dark:text-amber-400">{offer.message||'Awaiting pool qualification or supplier acceptance.'}</p>}
   {offer?.offer_available===true&&<div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 space-y-2.5">
     <div className="flex flex-wrap items-center justify-between gap-2">
       <p className="text-xs font-semibold text-[var(--text-primary)]">Confirmed Supplier Offer</p>
       <span className="text-xs font-semibold tabular-nums text-[var(--text-primary)]">Rs. {Number(offer.pricing.candidate_unit_price).toLocaleString('en-PK',{minimumFractionDigits:2})} / {offer.reservation.unit}</span>
     </div>
     <p className="text-xs text-[var(--text-secondary)] tabular-nums">
       Quantity: <strong>{offer.reservation.quantity} {offer.reservation.unit}</strong> · Merchandise Subtotal: <strong>Rs. {Number(offer.pricing.estimated_subtotal).toLocaleString('en-PK',{minimumFractionDigits:2})}</strong>
     </p>
     {offer.deadlines?.buyer_commitment_deadline&&<CountdownTimer deadline={offer.deadlines.buyer_commitment_deadline} label="Commitment closes" compact/>}
     {offer.buyer_decision_status?.can_accept&&<div className="space-y-2 pt-1">
       {confirmation?<div className="text-xs space-y-2"><p className="text-[var(--text-secondary)]">Confirm your {confirmation.toLowerCase()} decision:</p>
         {confirmation==='DECLINE'&&<select value={declineReason} onChange={e=>setDeclineReason(e.target.value)}
           className="block w-full border border-[var(--border-subtle)] rounded-xl p-2 bg-[var(--bg-elevated)] text-xs text-[var(--text-primary)]">
           {['PRICE_HIGH','FOUND_ALTERNATIVE','NO_LONGER_NEEDED','DELIVERY_WINDOW_UNSUITABLE','TERMS_UNACCEPTABLE','OTHER']
             .map(code=><option key={code} value={code}>{code.replaceAll('_',' ')}</option>)}
         </select>}
         <div className="flex items-center gap-2">
           <button type="button" onClick={()=>decide(confirmation)} disabled={busy} className="landing-gradient-cta bg-[var(--brand-accent)] text-[#072a21] font-semibold rounded-xl px-3.5 py-2 text-xs cursor-pointer">Confirm {confirmation}</button>
           <button type="button" onClick={()=>setConfirmation('')} className="text-xs underline text-[var(--text-muted)] cursor-pointer">Back</button>
         </div>
       </div>:<div className="flex gap-2"><button type="button" onClick={()=>setConfirmation('ACCEPT')} className="landing-gradient-cta bg-[var(--brand-accent)] text-[#072a21] font-semibold rounded-xl px-3.5 py-2 text-xs cursor-pointer">Accept Offer</button>
          <button type="button" onClick={()=>setConfirmation('DECLINE')} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium text-[var(--text-secondary)] hover:border-rose-400/50 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer">Decline</button></div>}
     </div>}
     {offer.buyer_decision_status?.has_decision&&<p className="text-xs font-semibold text-[var(--brand-accent)]">Your decision: {offer.buyer_decision_status.decision}</p>}
   </div>}
   {readiness&&!readiness.eligible_for_order&&(()=>{
     const existingOrderId=readiness.existing_order?.id||readiness.existing_order_id;
     return (
     <div className="flex flex-wrap items-center justify-between gap-2">
       <p className="text-xs text-[var(--text-muted)]">
         Order readiness: {readiness.message||(readiness.reason_codes||[]).join(', ')||'Waiting for acceptance, quorum or deadline'}
       </p>
       {(existingOrderId||(readiness.message||'').toLowerCase().includes('already been created'))&&(
         <Link
           to={existingOrderId?`/checkout/${existingOrderId}`:'/orders'}
           className="landing-gradient-cta bg-[var(--brand-accent)] text-[#072a21] font-semibold rounded-xl px-3.5 py-1.5 text-xs"
         >
           Go to Payment
         </Link>
       )}
     </div>
     );
   })()}
   {readiness?.eligible_for_order&&!createdOrder&&<div className="space-y-2.5 pt-1">
     {savedAddresses.length>0&&(
       <label className="block text-xs font-medium text-[var(--text-secondary)] space-y-1">
         <span>Saved delivery address</span>
         <select
           value={selectedAddressId}
           onChange={(e)=>{
             const val=e.target.value;
             setSelectedAddressId(val);
             const found=savedAddresses.find((x)=>String(x.id)===val);
             if(found){
               setAddress([found.label,found.address_line,found.society_area,found.city].filter(Boolean).join(', '));
             }
           }}
           className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2.5 text-xs text-[var(--text-primary)]"
         >
           {savedAddresses.map((a)=>(
             <option key={a.id} value={String(a.id)}>
               {[a.label,a.society_area,a.address_line].filter(Boolean).join(' — ')}
             </option>
           ))}
         </select>
       </label>
     )}
     <label className="block text-xs font-medium text-[var(--text-secondary)] space-y-1">
       <span>Delivery address details</span>
       <textarea rows={2} value={address} maxLength={1000} onChange={e=>setAddress(e.target.value)}
         placeholder="Enter or adjust complete business delivery address in Lahore"
         className="w-full border rounded-xl p-2.5 bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"/>
     </label>
     <button type="button" onClick={convert} disabled={busy} className="landing-gradient-cta bg-[var(--brand-accent)] text-[#072a21] font-semibold rounded-xl px-4 py-2 text-xs shadow-xs hover:opacity-95 transition cursor-pointer">
       {busy?'Creating Order…':'Create Order & Proceed to Payment'}
     </button>
   </div>}
   {createdOrder&&(
     <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-card)] p-3 flex flex-wrap items-center justify-between gap-2">
       <p className="text-xs font-medium text-[var(--text-primary)]">
         Order <span className="font-mono font-semibold">{createdOrder.order_code}</span> created. Complete remaining balance via Safepay checkout.
       </p>
       <Link to={`/checkout/${createdOrder.id}`} className="landing-gradient-cta bg-[var(--brand-accent)] text-[#072a21] font-semibold rounded-xl px-3.5 py-1.5 text-xs">
         Pay Now (Safepay)
       </Link>
     </div>
   )}
   {error&&<p role="alert" className="rounded-xl border border-rose-400/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-400">{error}</p>}
   {uncertain&&<p className="text-xs text-amber-600">A network error occurred. Refresh your status before repeating any action.</p>}
 </div>;
}
export default RegularReservationWorkflow;
