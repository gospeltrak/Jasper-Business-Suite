import {describe,it,expect} from 'vitest';
import {deletionScope,recentlyVerified,validReview,mountAccountDeletionRoutes} from './accountDeletion';
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
const a='00000000-0000-4000-8000-000000000001', b='00000000-0000-4000-8000-000000000002', staff='00000000-0000-4000-8000-000000000003', admin='00000000-0000-4000-8000-000000000004', ta='00000000-0000-4000-8000-000000000010',tb='00000000-0000-4000-8000-000000000020';
const mockToken=(claims:object)=>'x.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.x';
describe('deletion authorization',()=>{
 it('requires verified owner anchor and never treats staff admin as owner',()=>{
   const p={id:a,tenant_id:ta,account_type:'business_user',role:'Admin',role_key:null,is_active:true};
   expect(deletionScope(p,true)).toBe('business_closure');expect(deletionScope(p,false)).toBeNull();
   expect(deletionScope({...p,account_type:'business_staff'},false)).toBe('own_account');
   expect(deletionScope({...p,account_type:'business_staff'},true)).toBeNull();
   expect(deletionScope({...p,is_active:false},true)).toBeNull();
   expect(deletionScope({...p,is_saas_staff:true},true)).toBeNull();
 });
 it('requires actual recent authentication, not token refresh or another user',()=>{
   const now=1_800_000_000_000;const base={sub:a,role:'authenticated',iat:now/1000};
   expect(recentlyVerified(mockToken({...base,amr:[{method:'password',timestamp:now/1000-20}]}),a,now)).toBe(true);
   for(const method of ['token_refresh','recovery','invite','anonymous'])expect(recentlyVerified(mockToken({...base,amr:[{method,timestamp:now/1000}]}),a,now)).toBe(false);
   expect(recentlyVerified(mockToken({...base,amr:[{method:'password',timestamp:now/1000-900}]}),a,now)).toBe(false);
   expect(recentlyVerified(mockToken({...base,amr:[{method:'password',timestamp:now/1000}]}),b,now)).toBe(false);
 });
 it('review transitions cannot delete or mark completed',()=>{
  expect(validReview('submitted','verifying','identity_review_started')).toBe(true);
  expect(validReview('verifying','pending_execution','identity_scope_verified')).toBe(true);
  expect(validReview('submitted','pending_execution','identity_scope_verified')).toBe(false);
  expect(validReview('verifying','completed','identity_scope_verified')).toBe(false);
 });
 it('runs the exact migration in isolated Postgres and checks RLS, tenant, role, uniqueness, transitions and audit',async()=>{
  const db=new PGlite();try{
   await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create table users(id uuid primary key,tenant_id uuid,active_tenant uuid,account_type text,role text,role_key text,is_active boolean,is_saas_staff boolean);
    create table subscriber_source_tracking(subscriber_user_id uuid,tenant_id uuid,registration_source text);
    grant select on users,subscriber_source_tracking to service_role;
    insert into users values ('${a}','${ta}','${ta}','business_user','Admin',null,true,false),('${b}','${tb}','${tb}','business_user','Admin',null,true,false),('${staff}','${ta}','${ta}','business_staff','Admin',null,true,false),('${admin}',null,null,'super_admin','SuperAdmin',null,true,true);
    insert into subscriber_source_tracking values ('${a}','${ta}','business_registration'),('${b}','${tb}','business_registration');`);
   await db.exec(readFileSync('supabase/migrations/20261230090000_orvix_account_deletion_requests.sql','utf8'));
   const insert=(u:string,t:string,scope:string)=>db.query('insert into orvix_account_deletion_requests(requester_user_id,tenant_id,scope,last_actor_user_id) values($1,$2,$3,$1) returning id',[u,t,scope]);
   await db.exec('set role authenticated');await expect(insert(a,ta,'business_closure')).rejects.toThrow();await expect(db.query('select * from orvix_account_deletion_requests')).rejects.toThrow();
   await db.exec('reset role; set role service_role');
   await expect(insert(a,tb,'business_closure')).rejects.toThrow();await expect(insert(staff,ta,'business_closure')).rejects.toThrow();await expect(insert(a,ta,'own_account')).rejects.toThrow();
   const row=(await insert(a,ta,'business_closure')).rows[0] as {id:string};
   await insert(staff,ta,'own_account');await insert(b,tb,'business_closure');await expect(insert(a,ta,'business_closure')).rejects.toThrow();
   await expect(db.query("update orvix_account_deletion_requests set status='verifying',review_code='identity_review_started',last_actor_user_id=$1 where id=$2",[staff,row.id])).rejects.toThrow();
   await db.query("update orvix_account_deletion_requests set status='verifying',review_code='identity_review_started',last_actor_user_id=$1 where id=$2",[admin,row.id]);
   await expect(db.query("update orvix_account_deletion_requests set tenant_id=$1 where id=$2",[tb,row.id])).rejects.toThrow();
   await db.query("update orvix_account_deletion_requests set status='pending_execution',review_code='identity_scope_verified',last_actor_user_id=$1 where id=$2",[admin,row.id]);
   await expect(db.query('delete from orvix_account_deletion_requests')).rejects.toThrow();
   expect((await db.query('select new_status from orvix_account_deletion_audit where request_id=$1 order by created_at',[row.id])).rows.map((r:any)=>r.new_status)).toEqual(['submitted','verifying','pending_execution']);
   expect((await db.query('select count(*)::int as n from users')).rows[0]).toEqual({n:4});
  }finally{await db.close();}
 },30000);
});

describe('request route guards with mocked Auth and distinct tenant data',()=>{
 it('does not accept client identity, stale session, or admin review without AAL2; idempotent own request',async()=>{
  const entries=new Map<string,any>(), stored:any[]=[];
  let caller=staff, token=mockToken({sub:staff,role:'authenticated',amr:[{method:'password',timestamp:Math.floor(Date.now()/1000)}]}), aal='aal1';
  const profiles:any={[a]:{id:a,name:'Owner A',tenant_id:ta,account_type:'business_user',role:'Admin',is_active:true},[staff]:{id:staff,name:'Staff A',tenant_id:ta,account_type:'business_staff',role:'Admin',is_active:true},[b]:{id:b,name:'Owner B',tenant_id:tb,account_type:'business_user',role:'Admin',is_active:true}};
  const rowsFor=(name:string)=>name==='users'?Object.values(profiles):name==='subscriber_source_tracking'?[{subscriber_user_id:a,tenant_id:ta,registration_source:'business_registration'},{subscriber_user_id:b,tenant_id:tb,registration_source:'business_registration'}]:name==='tenants'?[{id:ta,name:'A business'},{id:tb,name:'B business'}]:stored;
  const db={auth:{getUser:async(t:string)=>t===token?{data:{user:{id:caller}}}:{error:true}},from(name:string){
   const filters:any[]=[];let proposed:any;let changes:any;let limit=100;
   const query:any={select:()=>query,eq:(k:string,v:any)=>{filters.push([k,v]);return query;},limit:(n:number)=>{limit=n;return query;},order:()=>query,insert:(x:any)=>{proposed=x;return query;},update:(x:any)=>{changes=x;return query;},
    maybeSingle:async()=>{const match=rowsFor(name).find(r=>filters.every(([k,v])=>r[k]===v));if(match&&changes)Object.assign(match,changes);return {data:match||null};},
    single:async()=>{if(proposed){const row={...proposed,id:'00000000-0000-4000-8000-000000000050',status:'submitted'};stored.push(row);return {data:row};}return {data:null};},
    then:(resolve:any)=>resolve({data:rowsFor(name).filter(r=>filters.every(([k,v])=>r[k]===v)).slice(0,limit)})};return query;
  }};
  const app:any={get:(path:string,...handlers:any[])=>entries.set('GET '+path,handlers.at(-1)),post:(path:string,...handlers:any[])=>entries.set('POST '+path,handlers.at(-1)),patch:(path:string,...handlers:any[])=>entries.set('PATCH '+path,handlers.at(-1))};
  mountAccountDeletionRoutes(app,{db:()=>db,token:r=>(r as any).token,admin:async()=>{if(caller!==admin)throw Object.assign(new Error('Forbidden'),{status:403});return {id:admin};},aal:()=>aal,limit:()=>((_,__,next)=>next())});
  const invoke=async(method:string,path:string,body:any={},query:any={})=>{let status=200,data:any;const res:any={setHeader(){},status(n:number){status=n;return res;},json(obj:any){data=obj;return res;}};await entries.get(method+' '+path)({body,query,params:{id:'00000000-0000-4000-8000-000000000050'},token},res);return {status,data};};
  const body={scope:'own_account',requesterId:staff,tenantId:ta,confirm:'DELETE MY ACCOUNT',exportChoiceAcknowledged:true};
  expect((await invoke('POST','/api/account-deletion',{...body,scope:'business_closure'})).status).toBe(400);
  expect((await invoke('POST','/api/account-deletion',{...body,requesterId:a})).status).toBe(400);
  expect((await invoke('POST','/api/account-deletion',{...body,tenantId:tb})).status).toBe(400);
  expect((await invoke('POST','/api/account-deletion',body)).status).toBe(201);
  expect((await invoke('POST','/api/account-deletion',body)).status).toBe(200);expect(stored).toHaveLength(1);
  caller=b;token=mockToken({sub:b,role:'authenticated',amr:[{method:'password',timestamp:Math.floor(Date.now()/1000)-2000}]});
  const own=await invoke('GET','/api/account-deletion');expect(own.data.scope).toBe('business_closure');expect(own.data.request).toBeNull();
  expect((await invoke('POST','/api/account-deletion',{scope:'business_closure',requesterId:b,tenantId:tb,confirm:'CLOSE BUSINESS',exportChoiceAcknowledged:true})).status).toBe(403);
  expect((await invoke('GET','/api/super-admin/account-deletion')).status).toBe(403);
  caller=admin;expect((await invoke('GET','/api/super-admin/account-deletion')).status).toBe(403);aal='aal2';
  const reviewed=await invoke('PATCH','/api/super-admin/account-deletion/:id',{from:'submitted',to:'verifying',reason:'identity_review_started'});expect(reviewed.status).toBe(200);
  expect((await invoke('PATCH','/api/super-admin/account-deletion/:id',{from:'verifying',to:'completed',reason:'identity_scope_verified'})).status).toBe(400);
  expect(stored[0].status).toBe('verifying');
 });
});
