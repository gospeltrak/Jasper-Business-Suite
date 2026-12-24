import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
const mocks = vi.hoisted(() => ({loadBranchWorkspace:vi.fn()}));
vi.mock('./branchApi',()=>({loadBranchWorkspace:mocks.loadBranchWorkspace,activatePrimaryBranch:vi.fn(),createBranch:vi.fn(),selectBranch:vi.fn(),updateBranchLogo:vi.fn()}));
import { loadSharedBranchBootstrap } from './BranchContext';
describe('branch startup request sharing',()=>{
  beforeEach(()=>mocks.loadBranchWorkspace.mockReset());
  afterEach(()=>vi.useRealTimers());
  it('shares one outstanding read per tenant and not across tenants',async()=>{
    let release!: (v:any)=>void;
    mocks.loadBranchWorkspace.mockImplementationOnce(()=>new Promise(resolve=>release=resolve)).mockResolvedValueOnce({context:{activeBranchId:'other'}});
    const one=loadSharedBranchBootstrap('tenant-A'), two=loadSharedBranchBootstrap('tenant-A');
    const other=loadSharedBranchBootstrap('tenant-B');
    expect(one).toBe(two);expect(mocks.loadBranchWorkspace).toHaveBeenCalledTimes(2);
    release({context:{activeBranchId:'first'}});
    expect(await one).toEqual(await two);expect(await other).not.toEqual(await one);
  });
  it('a hung bootstrap times out and can be retried',async()=>{
    vi.useFakeTimers();mocks.loadBranchWorkspace.mockImplementationOnce(()=>new Promise(()=>{})).mockResolvedValueOnce({context:{activeBranchId:'retry'}});
    const first=loadSharedBranchBootstrap('timeout-tenant');const assertion=expect(first).rejects.toThrow('taking longer');
    await vi.advanceTimersByTimeAsync(12000);await assertion;
    expect(await loadSharedBranchBootstrap('timeout-tenant')).toEqual({context:{activeBranchId:'retry'}});
    expect(mocks.loadBranchWorkspace).toHaveBeenCalledTimes(2);
  });
});
