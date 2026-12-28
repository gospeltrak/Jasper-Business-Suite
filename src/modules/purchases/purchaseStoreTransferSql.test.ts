import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const tenant = '11111111-1111-1111-1111-111111111111';
const branch = '22222222-2222-2222-2222-222222222222';
const other = '33333333-3333-3333-3333-333333333333';
const actor = '44444444-4444-4444-4444-444444444444';
const purchase = { id:'pc-1', branchId:branch, tenantId:tenant, supplierName:'Supplier',
  destination:'store', deliveryStatus:'Full order delivered', totalAmount:9000, amountPaid:2000, amountDue:7000,
  timestamp:'2026-12-27T00:00:00Z', items:[
    {productId:'a',productName:'A',qty:5,baseQty:50,selectedLevel:'package',costPrice:1000},
    {productId:'b',productName:'B',qty:2,baseQty:2,costPrice:2000}
  ] };
const batch = (productId:string, q:number, purchaseId='pc-1') => ({
  id:productId+'-'+purchaseId, purchaseId, productId, quantityPurchased:q, quantityRemaining:q,
  quantityPurchasedBase:q, quantityRemainingBase:q, buyingPrice:100, status:'active', destination:'store',
  expiryDate:'2027-01-01', batchNumber:'batch-'+productId
});
const prod = (id:string,q:number) => ({id,name:id,branchId:branch,stockQty:q+12,shopStockQty:10,
  storeStockQty:q+2, costPrice:100, sellingPrice:200, batches:[batch(id,q),batch(id,2,'other-order')]});
const stock = (id:string,q:number) => ({id:'stock-'+id,productId:id,branchId:branch,tenantId:tenant,
  quantity:q+12,shopStockQty:10,storeStockQty:q+2,buyingPrice:100,sellingPrice:200});
const uuid = (n:number) => 'aaaaaaaa-aaaa-aaaa-aaaa-'+String(n).padStart(12,'0');
let db: PGlite;
const call = async () => (await db.query<{result:any}>("select public.send_current_branch_purchase_to_shop('pc-1') as result")).rows[0].result;
const snapshot = async () => (await db.query<{payload:any}>('select payload from public.tenant_workspaces')).rows[0].payload;

async function setup(normalized:boolean, opts:{insufficient?:boolean; movedBatch?:boolean; denied?:boolean; branchMismatch?:boolean; pending?:boolean}={}) {
  const products = [prod('a',50),prod('b',2)];
  const stocks = [stock('a',50),stock('b',2)];
  const order = {...purchase, ...(opts.branchMismatch ? {branchId:other}:{}), ...(opts.pending?{deliveryStatus:'Pending'}:{})};
  if(opts.insufficient){stocks[1].storeStockQty=1;stocks[1].shopStockQty=13;}
  if(opts.movedBatch) products[1].batches[0].destination='shop';
  const payload = { purchases:[order,{...purchase,id:'unrelated'}], products, branchStocks:stocks, preserved:'keep' };
  await db.exec('truncate public.purchases,public.products,public.branch_stock,public.tenant_workspaces');
  await db.query("select set_config('test.normalized',$1,false), set_config('test.allowed',$2,false)",[String(normalized),String(!opts.denied)]);
  await db.query('insert into public.tenant_workspaces values($1,$2,now(),$3)',[tenant,payload,actor]);
  if(normalized){
    await db.query('insert into public.purchases values($1,$2,$3,$4,true,$5,$6,null,now())',[uuid(1),tenant,order.branchId,order.id,order,order.destination]);
    await db.query('insert into public.purchases values($1,$2,$3,$4,true,$5,$6,null,now())',[uuid(2),tenant,branch,'unrelated',payload.purchases[1],'store']);
    for(let i=0;i<products.length;i++){
      const p=products[i],s=stocks[i];
      await db.query('insert into public.products values($1,$2,$3,true,$4,$5,$6,now(),now(),null,$7)',[uuid(10+i),tenant,p.id,p,p.shopStockQty,p.storeStockQty,p.stockQty]);
      await db.query('insert into public.branch_stock values($1,$2,$3,$4,true,$5,$6,$7,$8,now(),now())',[uuid(20+i),tenant,branch,p.id,s,s.shopStockQty,s.storeStockQty,s.quantity]);
    }
  }
}
describe('whole order transfer: real PostgreSQL via PGlite', () => {
  beforeAll(async () => {
    db=new PGlite();
    await db.exec(`
      create schema auth; create schema private; create role anon; create role authenticated;
      create function auth.uid() returns uuid language sql as 'select ''${actor}''::uuid';
      create function private.current_tenant_id() returns uuid language sql as 'select ''${tenant}''::uuid';
      create function public.get_current_branch_context() returns jsonb language sql as
      $$ select '{"activeScope":"branch","activeBranchId":"${branch}","selectedBranch":{"includesUnassignedHistoricalRecords":true}}'::jsonb $$;
      create function private.can_write_branch(uuid,uuid,text) returns boolean language sql as
      $$ select current_setting('test.allowed',true)='true' $$;
      create function private.normalized_writes_enabled(uuid) returns boolean language sql as
      $$ select current_setting('test.normalized',true)='true' $$;
      create table public.tenant_workspaces(tenant_id uuid primary key,payload jsonb,updated_at timestamptz,updated_by uuid);
      create table public.purchases(id uuid primary key,tenant_id uuid,branch_id uuid,legacy_id text,source_active boolean,source_record jsonb,destination text,source_payload_hash text,source_updated_at timestamptz);
      create table public.products(id uuid primary key,tenant_id uuid,legacy_id text,source_active boolean,source_record jsonb,shop_stock_qty numeric,store_stock_qty numeric,source_updated_at timestamptz,updated_at timestamptz,source_payload_hash text,stock_qty numeric);
      create table public.branch_stock(id uuid primary key,tenant_id uuid,branch_id uuid,product_id text,source_active boolean,source_record jsonb,shop_stock_qty numeric,store_stock_qty numeric,quantity numeric,source_updated_at timestamptz,updated_at timestamptz);
    `);
    await db.exec(readFileSync(new URL('../../../supabase/migrations/20261228094500_purchase_store_to_shop.sql',import.meta.url),'utf8'));
  },30000);
  afterAll(async()=>{await db?.close();});
  for(const normalized of [false,true]){
    it(`moves every ordered unit exactly once; preserves cost, total and other batch (${normalized?'normalized':'legacy'})`,async()=>{
      await setup(normalized);
      const moved=await call();
      expect(moved.status).toBe('transferred');
      expect(moved.purchase).toMatchObject({destination:'shop',totalAmount:9000,amountPaid:2000,amountDue:7000,storeToShopTransferredBy:actor});
      expect(moved.products[0].batches[0]).toMatchObject({destination:'shop',quantityRemaining:50,buyingPrice:100,expiryDate:'2027-01-01'});
      expect(moved.products[0].batches[1].destination).toBe('store');
      expect(moved.branchStocks.map((s:any)=>[s.shopStockQty,s.storeStockQty,s.quantity])).toEqual([[60,2,62],[12,2,14]]);
      const retry=await call();
      expect(retry.status).toBe('already_transferred');
      expect(retry.branchStocks.map((s:any)=>[s.shopStockQty,s.storeStockQty,s.quantity])).toEqual([[60,2,62],[12,2,14]]);
      expect(retry.purchase.storeToShopTransferredAt).toBe(moved.purchase.storeToShopTransferredAt);
      if(normalized){
        const {rows}=await db.query<{n:number}>("select count(*)::int as n from public.purchases where destination='shop'");
        expect(rows[0].n).toBe(1);
      } else expect((await snapshot()).preserved).toBe('keep');
    });
    it(`rolls back first SKU when the second lacks stock (${normalized?'normalized':'legacy'})`,async()=>{
      await setup(normalized,{insufficient:true});
      await expect(call()).rejects.toThrow('Insufficient');
      if(normalized){
        const rows=(await db.query<{shop_stock_qty:string,store_stock_qty:string}>("select shop_stock_qty,store_stock_qty from public.branch_stock where product_id='a'")).rows;
        expect(Number(rows[0].shop_stock_qty)).toBe(10);
        expect(Number(rows[0].store_stock_qty)).toBe(52);
      } else expect((await snapshot()).branchStocks[0]).toMatchObject({shopStockQty:10,storeStockQty:52});
    });
    it(`rejects modified batch, wrong branch, unauthorized and pending purchase (${normalized?'normalized':'legacy'})`,async()=>{
      await setup(normalized,{movedBatch:true});await expect(call()).rejects.toThrow('batch has changed');
      await setup(normalized,{branchMismatch:true});await expect(call()).rejects.toThrow('not found');
      await setup(normalized,{denied:true});await expect(call()).rejects.toThrow('permissions');
      await setup(normalized,{pending:true});await expect(call()).rejects.toThrow('fully delivered');
    });
  }
  it('denies function execution to anon and grants authenticated only',async()=>{
    const rows=(await db.query<{anon:boolean,authenticated:boolean}>(`select
      has_function_privilege('anon','public.send_current_branch_purchase_to_shop(text)','execute') as anon,
      has_function_privilege('authenticated','public.send_current_branch_purchase_to_shop(text)','execute') as authenticated`)).rows;
    expect(rows[0]).toEqual({anon:false,authenticated:true});
  });
});
