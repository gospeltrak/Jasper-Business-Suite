import type { Request, Response, Express, RequestHandler } from 'express';
type Profile = {id:string; tenant_id:string|null; account_type:string; role:string|null; role_key:string|null; is_active:boolean; is_saas_staff?:boolean};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fields = 'id,scope,status,created_at,updated_at,review_code';
const adminFields = fields + ',requester_user_id,tenant_id';
const fail = (status:number, message:string) => Object.assign(new Error(message), {status});
export function deletionScope(p:Profile, registeredOwner:boolean) {
  if (!p.is_active || p.is_saas_staff || !p.tenant_id || !UUID.test(p.tenant_id)) return null;
  if (p.account_type === 'business_staff' && !registeredOwner) return 'own_account';
  if (p.account_type === 'business_user' && registeredOwner && [p.role,p.role_key].some(r => ['admin','owner','tenant_admin'].includes(String(r).toLowerCase()))) return 'business_closure';
  return null;
}
// Caller MUST validate this exact JWT with Auth.getUser first. Refreshing a JWT
// never counts as identity verification; use only provider-authenticated AMR.
export function recentlyVerified(token:string, userId:string, now = Date.now()) {
  try {
    const p = JSON.parse(Buffer.from(token.split('.')[1] || '', 'base64url').toString());
    if (p.sub !== userId || p.role !== 'authenticated' || p.is_anonymous || p.client_id) return false;
    return Array.isArray(p.amr) && p.amr.some((a:any) => ['password','oauth','otp','totp','magiclink','sso/saml'].includes(a?.method)
      && typeof a.timestamp === 'number' && a.timestamp * 1000 <= now + 5000 && now - a.timestamp * 1000 <= 10*60_000);
  } catch { return false; }
}
const expectedStatus:Record<string,string[]> = { verifying:['submitted','needs_verification'], pending_execution:['verifying'], needs_verification:['verifying'] };
export function validReview(from:string,to:string,reason:string) {
  return !!expectedStatus[to]?.includes(from) && (
    (to==='verifying' && reason==='identity_review_started') ||
    (to==='pending_execution' && reason==='identity_scope_verified') ||
    (to==='needs_verification' && reason==='identity_or_scope_unverified'));
}
type Options = { db:()=>any; token:(req:Request)=>string|null; admin:(req:Request)=>Promise<{id:string}>; aal:(token:string|null)=>string|null; limit:(prefix:string,max:number)=>RequestHandler };
export function mountAccountDeletionRoutes(app:Express, o:Options) {
  const route = (handler:(req:Request,res:Response)=>Promise<unknown>):RequestHandler => async(req,res)=>{
    res.setHeader('Cache-Control','private, no-store');
    try { await handler(req,res); }
    catch(e:any) { const status=e?.status && [400,401,403,409,429,503].includes(e.status) ? e.status : 503; res.status(status).json({error:status===503?'Request service is temporarily unavailable. Please retry. No deletion has been performed.':e.message}); }
  };
  const db = () => { const client=o.db(); if(!client)throw fail(503,'Unavailable'); return client; };
  const principal = async(req:Request) => {
    const token=o.token(req); if(!token)throw fail(401,'Sign in to your own account first.');
    const {data,error}=await db().auth.getUser(token);
    if(error || !data?.user?.id)throw fail(401,'Sign in again to verify your identity.');
    const user=data.user;
    const {data:p,error:pe}=await db().from('users').select('id,name,tenant_id,account_type,role,role_key,is_active,is_saas_staff').eq('id',user.id).maybeSingle();
    if(pe)throw pe; if(!p || p.id!==user.id || !p.is_active)throw fail(403,'Account eligibility could not be verified.');
    let owner=false;
    if(['business_user','business_staff'].includes(p.account_type) && p.tenant_id && UUID.test(p.tenant_id)) {
      const {data:r,error:re}=await db().from('subscriber_source_tracking').select('subscriber_user_id,tenant_id').eq('tenant_id',p.tenant_id).eq('registration_source','business_registration').limit(2);
      if(re)throw re;
      owner=Array.isArray(r)&&r.length===1&&r[0].subscriber_user_id===user.id&&r[0].tenant_id===p.tenant_id;
      if(p.account_type==='business_staff' && Array.isArray(r) && r.some((row:any)=>row.subscriber_user_id===user.id))throw fail(403,'Account ownership and staff scope disagree. No request was created.');
    }
    const scope=deletionScope(p,owner);
    if(!scope)throw fail(403,'We could not establish your account or business ownership. No closure request was created.');
    const {data:tenant,error:te}=await db().from('tenants').select('id,name').eq('id',p.tenant_id).maybeSingle();
    if(te)throw te; if(!tenant || tenant.id!==p.tenant_id)throw fail(403,'Business membership could not be verified.');
    return {user,token,p,scope,tenant};
  };
  const find = async(a:Awaited<ReturnType<typeof principal>>) => {
    const {data,error}=await db().from('orvix_account_deletion_requests').select(fields)
      .eq('requester_user_id',a.user.id).eq('tenant_id',a.p.tenant_id).eq('scope',a.scope).maybeSingle();
    if(error)throw error; return data;
  };
  app.get('/api/account-deletion',o.limit('deletion-read',30),route(async(req,res)=>{
    const a=await principal(req);
    res.json({scope:a.scope,requesterId:a.user.id,tenantId:a.p.tenant_id,accountName:a.p.name||'Your account',businessName:a.tenant.name||'Your business',recentVerification:recentlyVerified(a.token,a.user.id),request:await find(a)});
  }));
  app.post('/api/account-deletion',o.limit('deletion-submit',5),route(async(req,res)=>{
    const a=await principal(req);
    if(req.body?.requesterId!==a.user.id || req.body?.tenantId!==a.p.tenant_id || req.body?.scope!==a.scope || req.body?.confirm!== (a.scope==='business_closure'?'CLOSE BUSINESS':'DELETE MY ACCOUNT') || req.body?.exportChoiceAcknowledged!==true)
      throw fail(400,'Confirm the correct request and export choice.');
    if(!recentlyVerified(a.token,a.user.id))throw fail(403,'Recent identity verification required. Sign out safely, sign in again, and return here within ten minutes.');
    const saved=await find(a); if(saved){res.json({request:saved}); return;}
    const {data,error}=await db().from('orvix_account_deletion_requests').insert({
      requester_user_id:a.user.id,tenant_id:a.p.tenant_id,scope:a.scope,last_actor_user_id:a.user.id
    }).select(fields).single();
    if(error?.code==='23505'){const existing=await find(a);if(existing){res.json({request:existing});return;}}
    if(error)throw error; res.status(201).json({request:data});
  }));
  const requireAdmin=async(req:Request)=>{
    const admin=await o.admin(req); if(o.aal(o.token(req))!=='aal2')throw fail(403,'Super Admin authenticator verification required.');
    return admin;
  };
  app.get('/api/super-admin/account-deletion',o.limit('deletion-admin-read',30),route(async(req,res)=>{
    await requireAdmin(req);
    const status=String(req.query.status||'submitted');
    if(!['submitted','verifying','pending_execution','needs_verification'].includes(status))throw fail(400,'Invalid request status.');
    const {data,error}=await db().from('orvix_account_deletion_requests').select(adminFields).eq('status',status).order('created_at',{ascending:true}).limit(100);
    if(error)throw error; res.json({requests:data||[]});
  }));
  app.patch('/api/super-admin/account-deletion/:id',o.limit('deletion-admin-review',10),route(async(req,res)=>{
    const admin=await requireAdmin(req);
    const {from,to,reason}=req.body||{};
    if(!UUID.test(req.params.id)||!validReview(from,to,reason))throw fail(400,'Invalid review transition.');
    // No endpoint completes, deletes, deactivates, or closes an account.
    const {data,error}=await db().from('orvix_account_deletion_requests').update({status:to,review_code:reason,last_actor_user_id:admin.id})
      .eq('id',req.params.id).eq('status',from).select(adminFields).maybeSingle();
    if(error)throw error;if(!data)throw fail(409,'Request status changed. Reload and review again.');res.json({request:data});
  }));
}
