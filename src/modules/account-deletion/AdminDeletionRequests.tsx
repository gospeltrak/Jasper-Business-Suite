import {useEffect,useState} from 'react';
import {deletionApi} from './AccountDeletionPage';
const statuses=['submitted','verifying','pending_execution','needs_verification'];
export default function AdminDeletionRequests(){
 const [status,setStatus]=useState('submitted'),[rows,setRows]=useState<any[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const load=async()=>{setBusy(true);setRows([]);setError('');try{const result=await deletionApi('/api/super-admin/account-deletion?status='+status);setRows(result.requests);}catch(e:any){setError(e.message);}finally{setBusy(false);}};
 useEffect(()=>{void load();},[status]);
 const review=async(id:string,to:string,reason:string)=>{if(busy)return;setBusy(true);setError('');try{await deletionApi('/api/super-admin/account-deletion/'+id,'PATCH',{from:status,to,reason});setRows(items=>items.filter(r=>r.id!==id));}catch(e:any){setError(e.message);}finally{setBusy(false);}};
 return <section className="space-y-3 text-sm"><h2 className="font-bold">Account deletion requests</h2><p>Review identity, tenant ownership and export opportunity. Verification does not authorize executing deletion; a separate approved retention and cleanup plan is required. This page never deletes accounts or records.</p>
 <div className="flex flex-wrap gap-2">{statuses.map(s=><button disabled={busy} key={s} className={'px-3 py-2 rounded border '+(s===status?'bg-emerald-700 text-white':'border-slate-600')} onClick={()=>setStatus(s)}>{s.replaceAll('_',' ')}</button>)}<button disabled={busy} onClick={()=>void load()} className="underline">Refresh</button></div>
 {error&&<p role="alert" className="text-rose-400">{error}</p>}{busy&&<p role="status">Loading…</p>}{!busy&&!error&&!rows.length&&<p>No requests in this state.</p>}
 {rows.map(r=><article key={r.id} className="border border-slate-600 rounded-lg p-3 space-y-2"><p className="font-semibold">{r.scope.replaceAll('_',' ')} · {new Date(r.created_at).toLocaleString()}</p><p className="text-xs break-all">Request: {r.id}<br/>Requester: {r.requester_user_id}<br/>Business: {r.tenant_id}</p>
 {(status==='submitted'||status==='needs_verification')&&<button disabled={busy} className="underline" onClick={()=>void review(r.id,'verifying','identity_review_started')}>Start review</button>}
 {status==='verifying'&&<div className="flex flex-wrap gap-4"><button disabled={busy} className="underline" onClick={()=>{if(window.confirm('Confirm you verified the requester identity, ownership/scope, and that they were offered export. This does not execute deletion.'))void review(r.id,'pending_execution','identity_scope_verified');}}>Mark identity and scope verified</button><button disabled={busy} className="underline" onClick={()=>void review(r.id,'needs_verification','identity_or_scope_unverified')}>Needs more verification</button></div>}
 </article>)}
 </section>;
}
