import {useEffect,useState} from 'react';
import {getSecureDataBridgeClient} from '../../shared/dataBridge/secureDataBridge';
type DeletionRequest={id:string;scope:'own_account'|'business_closure';status:string;created_at:string;updated_at:string;review_code:string|null};
type RequestState={requesterId:string;tenantId:string;accountName:string;businessName:string;scope:DeletionRequest['scope'];recentVerification:boolean;request:DeletionRequest|null};
export async function deletionApi(path:string,method='GET',body?:unknown) {
 const client=await getSecureDataBridgeClient();
 const {data}=await client.auth.getSession();
 const token=data.session?.access_token;if(!token)throw Object.assign(new Error('Sign in first.'),{status:401});
 const response=await fetch(path,{method,cache:'no-store',headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 const parsed=await response.json().catch(()=>({}));
 if(!response.ok)throw Object.assign(new Error(parsed.error||'Request service unavailable. Please retry.'),{status:response.status});
 return parsed;
}
const labels:Record<string,string>={submitted:'Submitted — awaiting review',verifying:'Identity and scope review in progress',pending_execution:'Verified — awaiting safe deletion execution',needs_verification:'Further identity or ownership verification required'};
export default function AccountDeletionPage({onNavigate}:{onNavigate:(path:string)=>void}) {
 const [state,setState]=useState<RequestState|null>(null),[busy,setBusy]=useState(true),[error,setError]=useState(''),[signedOut,setSignedOut]=useState(false),[confirmed,setConfirmed]=useState(''),[exportChoice,setExportChoice]=useState(false);
 const load=async()=>{setBusy(true);setError('');setState(null);setSignedOut(false);try {setState(await deletionApi('/api/account-deletion'));}catch(e:any){setSignedOut(e.status===401);if(e.status!==401)setError(e.message);}finally{setBusy(false);}};
 useEffect(()=>{void load();},[]);
 const submit=async()=>{if(!state||busy)return;const warning=state.scope==='business_closure'?'Are you sure you want to request permanent closure of your business? Once deletion is completed, your account and business data in scope cannot be recovered. Records that must legally be retained are excluded.':'Are you sure you want to request permanent deletion of your staff account? Once completed, your personal account and data in scope cannot be recovered. Your employer’s business records are not deleted.';if(!window.confirm(warning))return;setBusy(true);setError('');try{const result=await deletionApi('/api/account-deletion','POST',{requesterId:state.requesterId,tenantId:state.tenantId,scope:state.scope,confirm:confirmed,exportChoiceAcknowledged:exportChoice});setState({...state,request:result.request});setConfirmed('');}catch(e:any){setError(e.message);}finally{setBusy(false);}};
 const phrase=state?.scope==='business_closure'?'CLOSE BUSINESS':'DELETE MY ACCOUNT';
 return <main className="mx-auto min-h-[100dvh] max-w-xl px-5 py-12 text-slate-800 dark:text-slate-100">
   <img src="/icon-512.png" alt="ORVIX" className="w-12 h-12 mb-5"/>
   <h1 className="text-2xl font-bold">Request account deletion</h1>
   <p className="mt-3 text-sm leading-relaxed">Sign in to your ORVIX account to submit and track a deletion request. Staff can request removal of their own account; a verified business owner may request closure of their own business. The request does not immediately delete or close anything.</p>
   <p className="mt-3 text-sm leading-relaxed">Save any records you need before submitting. Records may be retained only where required for an approved necessary purpose and period. Actual removal and any justified retention must be reviewed before execution; submitting a request is not confirmation that data has been removed.</p>
   {busy&&<p role="status" className="mt-4">Checking request…</p>}
   {error&&<p role="alert" className="mt-4 rounded-lg bg-rose-50 p-3 text-rose-900">{error}</p>}
   {signedOut&&<><button className="mt-5 rounded-lg bg-emerald-700 px-4 py-3 text-white" onClick={()=>onNavigate('/login?return=account-deletion')}>Sign in</button><p className="mt-2 text-sm">After signing in, return here to submit or track your request.</p></>}
   {state&&<p className="mt-4 text-sm break-words">Signed in as <strong>{state.accountName}</strong> · {state.businessName}</p>}
   {state?.request&&<section className="mt-6 rounded-xl border border-slate-300 p-4 space-y-2" aria-live="polite">
     <h2 className="font-semibold">Your request</h2><p>{labels[state.request.status]||'Review pending'}</p><p className="text-xs break-all">Reference: {state.request.id}</p><p className="text-xs">Submitted: {new Date(state.request.created_at).toLocaleString()}</p><p className="text-sm">Your account and data remain unchanged. No removal has been carried out.</p>
   </section>}
   {state&&!state.request&&<section className="mt-6 rounded-xl border border-slate-300 p-4 space-y-4">
     <h2 className="font-semibold">{state.scope==='business_closure'?'Request closure of your business':'Request deletion of your own staff account'}</h2>
     {state.scope==='business_closure'?<><p className="text-sm">Closure affects the business and its staff. Before sending this request you can return to your workspace and export available reports and documents. This does not provide a full business archive.</p><button onClick={()=>onNavigate('/dashboard')} className="text-emerald-700 underline">Return to workspace to export records</button></>:<p className="text-sm">Only your personal staff account is in scope. The business and its transaction records are not requested for closure.</p>}
     <div role="note" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900"><strong>Are you sure?</strong> Permanent deletion cannot be undone. {state.scope==='business_closure'?'Once completed, your account and business data in scope will be lost and cannot be recovered.':'Once completed, your own staff account and personal data in scope cannot be recovered. Your business records are not deleted.'} Records legally required to be retained are excluded. Save or export any records you need first.</div>
     {!state.recentVerification?<p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Sign out safely from the workspace after saving/syncing your work, sign in again, and reopen this page within ten minutes. <button className="underline" onClick={()=>onNavigate('/dashboard')}>Return to workspace</button>.</p>:<form className="space-y-3" onSubmit={e=>{e.preventDefault();void submit();}}>
       <label className="flex gap-2 items-start text-sm"><input type="checkbox" checked={exportChoice} onChange={e=>setExportChoice(e.target.checked)}/>I have had a chance to save or export the records I need and want to submit this request.</label>
       <label className="text-sm block">Type <strong>{phrase}</strong> to confirm.<input autoComplete="off" value={confirmed} onChange={e=>setConfirmed(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 p-3 bg-white text-slate-800"/></label>
       <button disabled={busy||!exportChoice||confirmed!==phrase} className="rounded-lg bg-rose-700 px-4 py-3 text-white disabled:opacity-50">Submit deletion request</button>
     </form>}
   </section>}
   <p className="mt-5 text-sm leading-relaxed">Unable to sign in or verify your ownership? Contact <a href="mailto:info@orvix.africa" className="underline">info@orvix.africa</a> to request an identity review. Never send your password.</p>
   <button className="mt-5 text-sm underline" disabled={busy} onClick={()=>void load()}>Check request status / retry</button>
   <button className="ml-4 text-sm underline" onClick={()=>onNavigate(signedOut?'/':'/dashboard')}>Back</button>
 </main>;
}
