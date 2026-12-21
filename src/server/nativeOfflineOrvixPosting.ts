import { OfflineLedgerConflict, type OfflineCommand, type OfflineSqlClient, type OfflineSqlPool, type VerifiedOfflineCaller } from './nativeOfflineLedger.js';
import { enrollOfflineAndroid, syncEnrolledAndroid } from './nativeOfflineDevice.js';

type Json = Record<string, unknown>;
type Stock = Json & { id: string; branchId: string; productId: string; quantity: number; shopStockQty: number; storeStockQty: number };
const permissions = {sale:'pos.write', purchase:'purchases.write', expense:'expenses.write'} as const;
const collections = {sale:['sales','saleTombstones'], purchase:['purchases','purchaseTombstones'], expense:['expenses','expenseTombstones']} as const;
const reject = (message: string): never => { throw new OfflineLedgerConflict(message); };

function obj(x: unknown): Json {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return reject('Invalid ORVIX record.');
  return x as Json;
}

function textKey(x:unknown): string {
  if (typeof x !== 'string' || !x.trim() || x.length > 180 || x.trim() !== x) return reject('Invalid ORVIX reference.');
  return x;
}

function units(x: unknown, scale=1000): number {
  if ((typeof x !== 'number' && typeof x !== 'string') || !/^\d+(\.\d+)?$/.test(String(x))) return reject('Invalid number.');
  const [whole,fraction=''] = String(x).split('.');
  const decimals = Math.log10(scale);
  const significant = fraction.replace(/0+$/,'');
  if (significant.length > decimals) return reject('Value cannot be recorded at the supported precision.');
  const n = Number(whole)*scale + Number(significant.padEnd(decimals,'0'));
  if (!Number.isSafeInteger(n) || n<0) return reject('Number is out of range.');
  return n;
}

function inventoryDelta(op: OfflineCommand): Map<string,{shop:number;store:number}> {
  if (op.type==='expense') return new Map();
  const p=op.payload;
  if (!Array.isArray(p.items) || !p.items.length || p.items.length>500) return reject('At least one valid stock item is required.');
  if(op.type==='purchase' && (!['shop','store'].includes(String(p.destination)) || p.deliveryStatus!=='Full order delivered')) {
    return reject('Incomplete or unscheduled purchases must be reviewed online.');
  }
  const map=new Map<string,{shop:number;store:number}>();
  for(const raw of p.items){
    const i=obj(raw);
    const id=textKey(i.productId);
    const qty=units(i.qty);
    if(!qty || ((i.baseQuantityDeducted??i.baseQty)!=null && units(i.baseQuantityDeducted??i.baseQty)!==qty) || i.batchId || i.batchAllocations || i.batchItems || (Array.isArray(i.batchesUsed)&&i.batchesUsed.length) || i.sellMode==='scale' || i.prescriptionRequired) {
      return reject('This item requires an online stock review.');
    }
    const channel=i.channel??p.channel??'retail';
    if(op.type==='sale' && channel!=='retail' && channel!=='wholesale') return reject('Unknown sale channel.');
    const store=op.type==='purchase'?p.destination==='store':channel==='wholesale';
    const delta=op.type==='sale'?-qty:qty;
    const row=map.get(id)??{shop:0,store:0};
    if(store) row.store+=delta; else row.shop+=delta;
    if(!Number.isSafeInteger(row.shop)||!Number.isSafeInteger(row.store)) return reject('Quantity is out of range.');
    map.set(id,row);
  }
  return map;
}

function stocksFrom(value: unknown, branch: string): Stock[] {
  if(!Array.isArray(value)) return reject('Authoritative branch stock is unavailable.');
  return value.map(obj).filter(x=>x.branchId===branch) as Stock[];
}

export function computeOrvixOfflineStock(
  op:OfflineCommand, current:unknown,
): {changes:Stock[]; stockAfter:Stock[]} {
  const deltas=inventoryDelta(op);
  const branch=stocksFrom(current,op.branchId);
  const changes:Stock[]=[];
  for(const [id,delta] of deltas){
    const matches=branch.filter(x=>x.productId===id);
    if(matches.length!==1) return reject('Stock changed or the item is unavailable. Review this transaction before syncing.');
    const old=matches[0];
    textKey(old.id);
    const shop=units(old.shopStockQty), store=units(old.storeStockQty);
    if(units(old.quantity)!==shop+store) return reject('The stock totals do not agree. Review the product before syncing.');
    const a=shop+delta.shop, b=store+delta.store;
    if(a<0 || b<0 || !Number.isSafeInteger(a+b)) return reject('Stock changed online. The offline record needs review.');
    changes.push({...old,shopStockQty:a/1000,storeStockQty:b/1000,quantity:(a+b)/1000,updatedAt:new Date().toISOString()});
  }
  const mapped=new Map(changes.map(s=>[s.id,s]));
  return {changes,stockAfter:branch.map(x=>mapped.get(x.id)??x)};
}

export async function authorizeOrvixOfflineScope(tx:OfflineSqlClient, caller:VerifiedOfflineCaller, permission?:string){
  // These claims are set only from the upstream verified session identity,
  // never from request JSON. Settings are transaction-local in pooled PostgreSQL.
  await tx.query(`SELECT set_config('request.jwt.claim.sub',$1,true),
                         set_config('request.jwt.claims',jsonb_build_object('sub',$1::text,'role','authenticated')::text,true),
                         set_config('request.jwt.claim.role','authenticated',true)`,[caller.actorId]);
  const result=await tx.query(`SELECT private.current_tenant_id()::text AS tenant_id,
    public.get_current_branch_context() AS ctx,
    private.normalized_writes_enabled($1::uuid) AS normalized,
    CASE WHEN $3::text IS NULL THEN private.is_tenant_branch_administrator($1::uuid)
    WHEN $3::text='scope.read' THEN private.can_read_branch($1::uuid,$2::uuid)
    ELSE private.can_write_branch($1::uuid,$2::uuid,$3::text) END AS allowed`,
    [caller.tenantId,caller.branchId,permission??null]);
  const row=result.rows[0];
  if(!row || row.tenant_id!==caller.tenantId || row.ctx?.activeScope!=='branch' ||
     row.ctx?.activeBranchId!==caller.branchId || row.allowed!==true || row.normalized!==true) {
    return reject('Offline posting requires permission in the active ORVIX branch.');
  }
}
const authorize = {
  requireBranchOwner: (tx:OfflineSqlClient,c:VerifiedOfflineCaller)=>authorizeOrvixOfflineScope(tx,c),
  requireOperationAccess: (tx:OfflineSqlClient,c:VerifiedOfflineCaller,op:OfflineCommand)=>
    authorizeOrvixOfflineScope(tx,c,permissions[op.type]),
};

export const enrollOrvixOfflineAndroid=(pool:OfflineSqlPool,caller:VerifiedOfflineCaller,deviceId:string,durableProof?:string)=>
  enrollOfflineAndroid(pool,caller,deviceId,authorize,durableProof);

export const syncOrvixOfflineAndroid=(pool:OfflineSqlPool,caller:VerifiedOfflineCaller,op:OfflineCommand,deviceSecret:string)=>
  syncEnrolledAndroid(pool,caller,op,deviceSecret,authorize,applyOrvixOfflinePosting);

function ensureNew(op:OfflineCommand,snapshot:Json){
  const [records,tombstones]=collections[op.type];
  if(!Array.isArray(snapshot[records])) return reject('Cannot verify existing ORVIX documents.');
  const removed=snapshot[tombstones]??{};
  if(Object.hasOwn(obj(removed),op.operationId) ||
    snapshot[records].some(x=>obj(x).id===op.operationId)){
    return reject('An existing or deleted ORVIX record needs review before syncing.');
  }
}

async function snapshot(tx:OfflineSqlClient, op:OfflineCommand, keys:string[]):Promise<Json>{
  const result=await tx.query('SELECT private.normalized_business_snapshot($1::uuid,$2::text[]) AS value',[op.tenantId, keys]);
  return obj(result.rows[0]?.value);
}

async function proveJournal(tx:OfflineSqlClient,op:OfflineCommand,journal:unknown, amount:number){
  const jid=textKey(journal);
  const proof=await tx.query(`
    SELECT j.id::text, count(l.id)::integer AS line_count, sum(l.signed_amount)::text AS amount
      FROM public.treasury_journals j JOIN public.treasury_journal_lines l
        ON l.journal_id=j.id AND l.tenant_id=j.tenant_id
     WHERE j.id=$1::uuid AND j.tenant_id=$2::uuid
       AND j.source_type=$4::text AND j.source_id=$5::text
     GROUP BY j.id
    HAVING bool_and(l.branch_id=$3::uuid AND l.currency=j.currency
      AND CASE WHEN $4::text='sale' THEN l.signed_amount>0 ELSE l.signed_amount<0 END)`,
    [jid,op.tenantId,op.branchId,op.type,op.operationId]);
  const row=proof.rows[0];
  if(proof.rows.length!==1 || !row?.line_count
     || Math.abs(units(String(row.amount).replace(/^-/,'') ,100))!==amount){
    return reject('Could not verify the ORVIX account posting.');
  }
  return jid;
}

async function paySale(tx:OfflineSqlClient, op:OfflineCommand, record:Json, amount:number) {
  const key=textKey(record.paidFromAccountId??record.sourceAccountKey);
  const lookup=await tx.query(`SELECT a.id::text FROM public.branch_payment_accounts a
    JOIN public.tenants t ON t.id=a.tenant_id AND t.currency_code=a.currency
    WHERE a.tenant_id=$1::uuid AND a.branch_id=$2::uuid AND a.source_key=$3::text
      AND a.status='active' AND NOT a.is_locked`,[op.tenantId,op.branchId,key]);
  if(lookup.rows.length!==1) return reject('Select an active ORVIX payment account in this branch.');
  const post=await tx.query('SELECT public.post_current_branch_pos_sale($1::jsonb,$2::jsonb) AS value',
    [JSON.stringify(record),JSON.stringify([{accountId:lookup.rows[0].id,amount:amount/100}])]);
  const value=obj(post.rows[0]?.value);
  if(value.status!=='posted'||value.branchId!==op.branchId) return reject('The new POS payment could not be verified.');
  return value.journalId;
}

async function postPurchase(tx:OfflineSqlClient, record:Json, stocks:Stock[],amount:number) {
  if(!Array.isArray(record.paymentAllocations) || record.paymentAllocations.length!==1) return reject('Use one registered ORVIX account for offline purchases.');
  const funding=obj(record.paymentAllocations[0]);
  if(funding.fundingType!=='registered' || units(funding.amount,100)!==amount) return reject('Offline purchases must be paid in full from a registered ORVIX account.');
  textKey(funding.sourceKey??funding.accountId);
  const posted=await tx.query('SELECT public.save_current_branch_funded_purchase($1::jsonb,NULL::jsonb,$2::jsonb) AS value',
    [JSON.stringify(record),JSON.stringify(stocks)]);
  const value=obj(posted.rows[0]?.value);
  if(value.status!=='recorded') return reject('The new ORVIX purchase could not be verified.');
  return obj(value.purchase).treasuryJournalId;
}

async function postExpense(tx:OfflineSqlClient,record:Json) {
  textKey(record.paidFromAccountId);
  if(record.payrollPaymentType) return reject('Payroll must be posted online.');
  const posted=await tx.query('SELECT public.save_current_branch_expense_payment($1::jsonb,NULL::text) AS value',[JSON.stringify(record)]);
  const value=obj(posted.rows[0]?.value);
  if(value.status!=='recorded') return reject('The new ORVIX expense could not be verified.');
  return obj(value.expense).treasuryJournalId;
}

export async function applyOrvixOfflinePosting(tx:OfflineSqlClient,op:OfflineCommand){
  const [collection,tombstones]=collections[op.type];
  const order=await tx.query(`SELECT 1 AS ahead FROM private.native_offline_operation_ledger
    WHERE tenant_id=$1::uuid AND branch_id=$2::uuid AND device_id=$3::text AND actor_id=$4::uuid
      AND status='committed' AND client_sequence>$5::bigint LIMIT 1`,
    [op.tenantId,op.branchId,op.deviceId,op.actorId,op.clientSequence]);
  if(order.rows.length) return reject('This offline record is out of order and needs review.');
  // The ledger already holds ORVIX's workspace lock. No reserving stock and
  // no stale client stock arrays. Recalculate against the live branch row.
  const before=await snapshot(tx,op,[collection,tombstones,...(op.type==='expense'?[]:['branchStocks'])]);
  ensureNew(op,before);
  const p=op.payload;
  if(p.treasuryJournalId || p.paymentJournalId || p.cancelled || p.deleted ||
     (Array.isArray(p.payments) && p.payments.length>0)) return reject('This document needs an online accounting review.');
  const record:Json={...p,branchId:op.branchId,tenantId:op.tenantId};
  record.timestamp=p.timestamp??op.createdAt;
  if(typeof record.timestamp!=='string'||!Number.isFinite(Date.parse(record.timestamp))) return reject('Invalid transaction date.');
  let amount:number, journal:unknown;
  let changes:Stock[]=[];
  if(op.type==='expense'){
    amount=units(p.amount,100);
    if(!amount) return reject('Expense amount must be positive.');
    journal=await postExpense(tx,record);
  }else{
    const computed=computeOrvixOfflineStock(op,before.branchStocks);
    changes=computed.changes;
    const products=changes.map(s=>s.productId);
    const valid=await tx.query(`SELECT legacy_id FROM public.products
      WHERE tenant_id=$1::uuid AND legacy_id=ANY($2::text[]) AND source_active
        AND NOT coalesce(allows_dosage_dividing,false)
        AND NOT EXISTS (SELECT 1 FROM public.jasper_inventory_batches b
          WHERE b.tenant_id=products.tenant_id::text AND b.product_id=products.legacy_id
            AND coalesce(b.quantity_remaining,0)>0)
        AND NOT EXISTS (SELECT 1 FROM public.jasper_product_inventory_settings s
          WHERE s.tenant_id=products.tenant_id::text AND s.product_id=products.legacy_id)`,[op.tenantId,products]);
    if(valid.rows.length!==products.length || new Set(valid.rows.map(x=>x.legacy_id)).size!==products.length) {
      return reject('A product was removed or requires online inventory handling.');
    }
    amount=units(op.type==='sale'?p.total:p.totalAmount,100);
    if(!amount || units(p.amountPaid,100)!==amount || units(p.amountDue??0,100)!==0) return reject('Only fully paid sales and purchases are supported offline.');
    if(op.type==='sale'){
      if(units(p.deliveryCost??0,100)!==0 || p.deliveryId) return reject('Sales with delivery must go online.');
      record.actualTimestamp=op.createdAt;
      journal=await paySale(tx,op,record,amount);
      await tx.query('SELECT private.persist_normalized_business_snapshot($1::uuid,$2::jsonb)',[op.tenantId,JSON.stringify({branchStocks:changes})]);
    }else{
      journal=await postPurchase(tx,record,computed.stockAfter,amount);
    }
  }
  const journalId=await proveJournal(tx,op,journal,amount);
  const after=await snapshot(tx,op,[collection,...(changes.length?['branchStocks']:[])]);
  const saved=Array.isArray(after[collection])?after[collection].filter(x=>obj(x).id===op.operationId):[];
  if(saved.length!==1 || obj(saved[0]).branchId!==op.branchId || obj(saved[0]).treasuryJournalId!==journalId){
    return reject('ORVIX did not save the record with its verified journal.');
  }
  if(changes.length){
    const actual=stocksFrom(after.branchStocks,op.branchId);
    for(const want of changes){
      const found=actual.filter(a=>a.id===want.id && a.productId===want.productId);
      if(found.length!==1 || units(found[0].quantity)!==units(want.quantity)
        || units(found[0].shopStockQty)!==units(want.shopStockQty)
        || units(found[0].storeStockQty)!==units(want.storeStockQty)){
        return reject('ORVIX could not confirm the exact stock movement.');
      }
    }
  }
  return {inventoryCommitted:changes.length>0,treasuryCommitted:true};
}
