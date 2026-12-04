import React,{useEffect,useRef,useState} from 'react';
import apiClient from '../../api/client';
import {deliveryApi} from '../../api/delivery';
import {useAuth} from '../../context/AuthContext';

// Preferences are requests only. Existing quote/award delivery gates set real fees.
export function RecurringCycleControls({contractId,cycle,onChanged}){
 const {user}=useAuth();
 const [showInfo,setShowInfo]=useState(false);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 const intent=useRef(new Map()),alive=useRef(true);
 const base=`/procurement/recurring/${contractId}/cycles/${cycle.id}`;
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const skipCycle=async()=>{
  if(busy)return;setBusy(true);setError('');setMessage('');
  const signature=JSON.stringify([user?.id,contractId,cycle.id,'skip']);
  if(!intent.current.has(signature))intent.current.set(signature,'cycle-'+crypto.randomUUID());
  try{
   const response=await apiClient.request({url:base+'/skip',method:'POST',data:{},headers:{'X-Idempotency-Key':intent.current.get(signature)}});
   if(!response.data?.success)throw Error('Cycle skip was not confirmed');
   if(alive.current){
    setMessage('Cycle skip confirmed.');
    await onChanged();
   }
  }catch(err){if(alive.current)setError(err.response?.data?.error?.message||'Action could not be confirmed. Refresh before retrying.');}
  finally{if(alive.current)setBusy(false);}
 };
 return <div role="group" className="basis-full space-y-2 text-xs" aria-label={`Cycle ${cycle.cycle_key} controls`}>
  <div className="flex flex-wrap items-center gap-4">
   {cycle.status==='SCHEDULED'&&<button type="button" disabled={busy} onClick={skipCycle} className="underline cursor-pointer">Skip this cycle</button>}
   <button type="button" disabled={busy} onClick={()=>setShowInfo(v=>!v)} className="underline text-[var(--text-muted)] cursor-pointer">{showInfo?'Hide cycle input note':'Cycle quantities & delivery note'}</button>
  </div>
  {error&&<p role="alert" className="text-red-600 dark:text-red-400">{error}</p>}{message&&<p role="status">{message}</p>}
  {showInfo&&<p className="p-2.5 border rounded-xl border-[var(--border-subtle)] text-[var(--text-muted)]">Per-cycle quantity and delivery editing is not yet supported by the backend API; this occurrence uses the standing recurring template when prepared.</p>}
 </div>;
}
