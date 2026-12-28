import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Purchase } from '../../types';

const transport = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../dataBridge/secureDataBridge', () => ({
  getSecureDataBridgeClient: vi.fn(async () => ({ supabaseUrl:'https://example.supabase.co',rpc:transport.rpc })),
}));
vi.mock('./onlineOnly',()=>({canWriteBusinessDataOnline:()=>true,warnOfflineWriteBlocked:vi.fn()}));
import { sendTenantPurchaseToShop, readCachedWorkspace, saveTenantPurchasesOnly } from './tenantWorkspace';

const original = {id:'pc-1',destination:'store',totalAmount:1000,amountPaid:100,amountDue:900} as Purchase;
const moved = {...original,destination:'shop' as const,storeToShopTransferredAt:'2026-12-28T09:00:00Z',updatedAt:'2026-12-28T09:00:00Z'};
const result={status:'transferred',purchase:moved,products:[{id:'p1',shopStockQty:5,storeStockQty:0,stockQty:5,updatedAt:'2026-12-28T09:00:00Z'}],branchStocks:[{id:'s1',shopStockQty:5,storeStockQty:0,quantity:5,updatedAt:'2026-12-28T09:00:00Z'}]};

describe('Send to Shop client',()=>{
  beforeEach(()=>transport.rpc.mockReset());
  it('sends only purchase ID, merges affected rows and leaves other records intact',async()=>{
    const other={...original,id:'pc-2'};
    transport.rpc.mockResolvedValueOnce({data:{purchases:[original,other],products:[{id:'p2',stockQty:8}],branchStocks:[{id:'s2',quantity:8}]},error:null});
    await saveTenantPurchasesOnly('transfer-cache',[original,other]);
    transport.rpc.mockReset();
    transport.rpc.mockResolvedValueOnce({data:result,error:null});
    expect(await sendTenantPurchaseToShop('transfer-cache',original.id)).toEqual(result);
    expect(transport.rpc).toHaveBeenCalledTimes(1);
    expect(transport.rpc).toHaveBeenCalledWith('send_current_branch_purchase_to_shop',{p_purchase_id:'pc-1'});
    const cache=readCachedWorkspace('transfer-cache');
    expect(cache?.purchases).toEqual(expect.arrayContaining([moved,other]));
    expect(cache?.products.map(p=>p.id).sort()).toEqual(['p1','p2']);
    expect(cache?.branchStocks?.map(s=>s.id).sort()).toEqual(['s1','s2']);
  });
  it('rejects insufficient stock, no cache or extra calls',async()=>{
    transport.rpc.mockResolvedValueOnce({data:null,error:{code:'23514',message:'Insufficient or unverified Store stock. No items were moved.'}});
    await expect(sendTenantPurchaseToShop('transfer-reject',original.id)).rejects.toThrow('No items were moved');
    expect(transport.rpc).toHaveBeenCalledTimes(1);
    expect(readCachedWorkspace('transfer-reject')).toBeNull();
  });
  it('does not use a legacy fallback if the RPC is missing; retry uses same ID',async()=>{
    transport.rpc.mockResolvedValueOnce({data:null,error:{code:'PGRST202'}});
    await expect(sendTenantPurchaseToShop('transfer-retry',original.id)).rejects.toThrow('not confirmed');
    expect(transport.rpc).toHaveBeenCalledTimes(1);
    transport.rpc.mockResolvedValueOnce({data:{...result,status:'already_transferred'},error:null});
    expect((await sendTenantPurchaseToShop('transfer-retry',original.id)).status).toBe('already_transferred');
    expect(transport.rpc.mock.calls[0][1]).toEqual(transport.rpc.mock.calls[1][1]);
  });
  it('refuses a malformed success response instead of showing success',async()=>{
    transport.rpc.mockResolvedValueOnce({data:{...result,purchase:original},error:null});
    await expect(sendTenantPurchaseToShop('transfer-malformed',original.id)).rejects.toThrow('not confirmed');
  });
  it('wires the compact desktop and mobile Purchase History action and blocks repeats',()=>{
    const source=readFileSync(new URL('../../modules/purchases/DashboardPurchases.tsx',import.meta.url),'utf8');
    expect(source).toContain('purchase.destination === \'store\'');
    expect(source).toContain('!purchase.storeToShopTransferredAt');
    expect(source).toContain('maySendToShop(pc)');
    expect(source).toContain('maySendToShop(mobilePurchaseMenu)');
    expect(source).toContain('onConfirm={() => onSendToShop(sendToShopPurchase.id)}');
    expect(source).toContain('Sent to Shop');
  });
});
