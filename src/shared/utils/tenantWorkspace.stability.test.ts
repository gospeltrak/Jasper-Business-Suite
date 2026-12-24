import { describe,it,expect,vi,beforeEach } from 'vitest';
const transport=vi.hoisted(()=>({rpc:vi.fn()}));
vi.mock('../dataBridge/secureDataBridge',()=>({getSecureDataBridgeClient:vi.fn(async()=>({supabaseUrl:'https://fake-project.supabase.co',rpc:transport.rpc}))}));
vi.mock('./onlineOnly',()=>({canWriteBusinessDataOnline:()=>true,isBrowserOnline:()=>true,warnOfflineWriteBlocked:()=>{}}));
import {sameNormalizedWorkspace,saveTenantWorkspace,loadTenantWorkspaceCore,waitForTenantWorkspaceLoad,hasIncompleteTenantWorkspace,readCachedWorkspace} from './tenantWorkspace';
const base:any={businessStorage:'normalized',branches:[],branchStocks:[],branchStaffAssignments:[],products:[{id:'p1',name:'Product',sellingPrice:100}],sales:[{id:'s1',total:100}],expenses:[],deliveries:[],purchases:[],pendingDeliveryNotes:[],settings:{business:{businessName:'Demo'}},productTombstones:{},saleTombstones:{}};
describe('normalized workspace stability',()=>{
  beforeEach(()=>{transport.rpc.mockReset();});
  it('exact equality ignores JSON field order but not a change or deletion',()=>{
    expect(sameNormalizedWorkspace({...base,products:[{sellingPrice:100,name:'Product',id:'p1'}]},base)).toBe(true);
    expect(sameNormalizedWorkspace({...base,products:[{...base.products[0],sellingPrice:101}]},base)).toBe(false);
    expect(sameNormalizedWorkspace({...base,sales:[]},base)).toBe(false);
  });
  it('does not issue a full write for the exact authoritative normalized snapshot',async()=>{
    transport.rpc.mockImplementation(async(fn:string)=>fn==='get_current_branch_workspace'?{data:{payload:base},error:null}:{data:null,error:{message:'Unexpected write'}});
    expect(await saveTenantWorkspace('no-op-tenant',structuredClone(base))).toBe(true);
    expect(transport.rpc.mock.calls.map(c=>c[0])).toEqual(['get_current_branch_workspace']);
  });
  it('retries a single failed page, limits concurrency, and does not request a full fallback',async()=>{
    let current=0,max=0,salesCalls=0;
    transport.rpc.mockImplementation(async(fn:string,args:any)=>{
      if(fn==='get_current_branch_workspace_bootstrap_v3')return {data:{payload:{...base,sales:[]},readSource:'normalized_paginated'},error:null};
      if(fn!=='get_current_branch_workspace_page')throw new Error('unexpected fallback');
      current++;max=Math.max(max,current);await new Promise(r=>setTimeout(r,10));current--;
      if(args.p_collection==='sales' && ++salesCalls===1)return {error:{code:'57014',message:'timeout'}};
      return {data:{collection:args.p_collection,records:args.p_collection==='sales'?base.sales:[],hasMore:false,readSource:'normalized',fallbackRequired:false},error:null};
    });
    expect((await loadTenantWorkspaceCore('page-retry'))?.products).toHaveLength(1);
    await waitForTenantWorkspaceLoad('page-retry');
    expect(max).toBeLessThanOrEqual(2);expect(salesCalls).toBe(2);expect(hasIncompleteTenantWorkspace('page-retry')).toBe(false);
    expect(readCachedWorkspace('page-retry')?.sales).toEqual(base.sales);
    expect(transport.rpc.mock.calls.every(c=>['get_current_branch_workspace_bootstrap_v3','get_current_branch_workspace_page'].includes(c[0]))).toBe(true);
  });
});
