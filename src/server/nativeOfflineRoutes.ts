import type {Request,Response,Router} from 'express';
import {randomUUID} from 'node:crypto';
import {
  OfflineLedgerConflict, withOfflineLedgerTransaction,
  type OfflineSqlClient,type OfflineSqlPool,type VerifiedOfflineCaller,type OfflineCommand,
} from './nativeOfflineLedger.js';
import {verifyAndroidDevice} from './nativeOfflineDevice.js';
import {authorizeOrvixOfflineScope,enrollOrvixOfflineAndroid,syncOrvixOfflineAndroid} from './nativeOfflineOrvixPosting.js';

export type NativeOfflinePilotScope = Readonly<{tenantId:string;branchId:string}>;
type Bindings={
  pool:OfflineSqlPool;
  pilotScope:NativeOfflinePilotScope;
  /** Actual server-side identity verification. Never read actorId from JSON. */
  verifyActor(req:Request):Promise<string|null>;
};
const id=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const deviceSecret=(req:Request)=>req.get('x-orvix-offline-device')??'';

/** A global flag alone cannot turn on offline for all customers. */
export function readNativeOfflinePilotScope(env:Record<string,string|undefined>):NativeOfflinePilotScope|null{
  if(env.ORVIX_NATIVE_OFFLINE_ENABLED!=='true')return null;
  const tenantId=env.ORVIX_NATIVE_OFFLINE_PILOT_TENANT_ID?.trim()??'';
  const branchId=env.ORVIX_NATIVE_OFFLINE_PILOT_BRANCH_ID?.trim()??'';
  return id.test(tenantId)&&id.test(branchId)?Object.freeze({tenantId,branchId}):null;
}


async function buildSnapshot(tx:OfflineSqlClient,caller:VerifiedOfflineCaller,through:number){
  const found=await tx.query(`SELECT private.normalized_business_snapshot($1::uuid,ARRAY['branchStocks','products']::text[]) AS data`,[caller.tenantId]);
  const data=found.rows[0]?.data;
  if(!Array.isArray(data?.branchStocks)||!Array.isArray(data?.products)) throw Error('Workspace projection not ready');
  const rows=data.branchStocks.filter((r:any)=>r.branchId===caller.branchId).map((r:any)=>{
    const milli=(x:unknown)=>{
      if((typeof x!=='string'&&typeof x!=='number')||!/^\d+(\.\d+)?$/.test(String(x)))throw Error('Invalid stock');
      const n=Number(x)*1000,rounded=Math.round(n);
      if(!Number.isSafeInteger(rounded)||rounded<0||Math.abs(rounded-n)>1e-7)throw Error('Unsupported stock precision');
      return rounded;
    };
    const shopMilli=milli(r.shopStockQty),storeMilli=milli(r.storeStockQty);
    if(typeof r.productId!=='string'||milli(r.quantity)!==shopMilli+storeMilli)throw Error('Invalid stock totals');
    return {productId:r.productId,shopMilli,storeMilli};
  });
  const keys=new Set(rows.map((r:any)=>r.productId));
  // Only products associated with this branch's explicit normalized stock.
  const products=data.products.filter((p:any)=>keys.has(p.id)).map((p:any)=>{
    const {image,photo,attachments,...rest}=p;
    return {...rest,image:typeof image==='string'&&image.startsWith('https://')?image:undefined};
  });
  if(new Set(products.map((p:any)=>p.id)).size!==keys.size || rows.length!==keys.size)throw Error('Stock snapshot has missing or duplicate items');
  return {revision:randomUUID(),highestIncludedSequence:through,rows,products};
}
function whole(value:unknown){return Number.isSafeInteger(value)&&Number(value)>=0;}
function declared(op:any){
  return ['sale','purchase','expense'].includes(op.type)&&id.test(op.operationId??'')&&id.test(op.deviceId??'')
    && whole(op.clientSequence)&&op.clientSequence>0&&typeof op.payloadDigest==='string'
    && /^sha256:[a-f0-9]{64}$/.test(op.payloadDigest)&&typeof op.idempotencyKey==='string'
    &&typeof op.createdAt==='string'&&typeof op.baseSnapshotRevision==='string'&&!!op.baseSnapshotRevision;
}
export function mountNativeOfflineRoutes(router:Router,b:Bindings){
  // Defense in depth: invalid/missing scope registers no routes.
  const scope=b.pilotScope;
  if(!scope||!id.test(scope.tenantId)||!id.test(scope.branchId))return;
  const allowedTenant=scope.tenantId,allowedBranch=scope.branchId;
  function mount(path:string,work:(req:Request,c:VerifiedOfflineCaller)=>Promise<object>){
    router.post('/api/native-offline/'+path,async(req:Request,res:Response)=>{
      res.set('Cache-Control','no-store');
      try{
        const actorId=await b.verifyActor(req);
        if(!actorId||!id.test(actorId))return res.status(401).json({code:'sign_in_required'});
        const input=req.body??{};
        if(!id.test(input.tenantId??'')||!id.test(input.branchId??''))return res.status(400).json({code:'invalid_workspace'});
        // Enforce rollout scope for all endpoints before touching a database.
        if(input.tenantId!==allowedTenant||input.branchId!==allowedBranch)return res.status(403).json({code:'offline_access_denied'});
        return res.json(await work(req,{actorId,tenantId:input.tenantId,branchId:input.branchId}));
      }catch(e){
        // Never expose database errors, payloads, account balances or credentials.
        if(e instanceof OfflineLedgerConflict){
          const message=e.message;
          if(/not authorized|requires permission/i.test(message))return res.status(403).json({code:'offline_access_denied'});
          return res.status(409).json({code:'offline_needs_review'});
        }
        return res.status(503).json({code:'offline_service_unavailable'});
      }
    });
  }
  mount('session',async(_req,c)=>withOfflineLedgerTransaction(b.pool,async tx=>{
    await authorizeOrvixOfflineScope(tx,c,'scope.read');
    return {actorId:c.actorId};
  }));
  mount('enroll',async(req,c)=>{
    const d=req.body.deviceId, proof=deviceSecret(req);
    if(req.body.actorId!==c.actorId || typeof d!=='string' || !id.test(d) || !/^[A-Za-z0-9_-]{43}$/.test(proof)){
      throw new OfflineLedgerConflict('This Android device is not authorized for this branch.');
    }
    // Validate a readable stock snapshot before granting a permanent slot.
    const snapshot=await withOfflineLedgerTransaction(b.pool,async tx=>{
      await authorizeOrvixOfflineScope(tx,c);
      return buildSnapshot(tx,c,0);
    });
    const {deviceId}=await enrollOrvixOfflineAndroid(b.pool,c,d,proof);
    return {deviceId,snapshot};
  });
  mount('sync',async(req,c)=>{
    if(!declared(req.body)||req.body.actorId!==c.actorId)throw new OfflineLedgerConflict('Invalid record; review the offline journal.');
    const receipt=await syncOrvixOfflineAndroid(b.pool,c,req.body as OfflineCommand,deviceSecret(req));
    return {receipt};
  });
  mount('snapshot',async(req,c)=>{
    const {deviceId,throughSequence}=req.body;
    if(!whole(throughSequence))throw new OfflineLedgerConflict('Invalid receipt watermark.');
    return withOfflineLedgerTransaction(b.pool,async tx=>{
      await tx.query('SELECT tenant_id FROM public.tenant_workspaces WHERE tenant_id=$1::uuid FOR UPDATE',[c.tenantId]);
      await authorizeOrvixOfflineScope(tx,c,'scope.read');
      await verifyAndroidDevice(tx,c,{deviceId},deviceSecret(req));
      const {rows}=await tx.query(`SELECT coalesce(max(client_sequence),0)::text AS last FROM private.native_offline_operation_ledger
        WHERE tenant_id=$1::uuid AND branch_id=$2::uuid AND actor_id=$3::uuid AND device_id=$4::text AND status='committed'`,
        [c.tenantId,c.branchId,c.actorId,deviceId]);
      if(Number(rows[0]?.last)!==throughSequence)throw new OfflineLedgerConflict('Receipt watermark differs; synchronize before refreshing.');
      return {snapshot:await buildSnapshot(tx,c,throughSequence)};
    });
  });
}
