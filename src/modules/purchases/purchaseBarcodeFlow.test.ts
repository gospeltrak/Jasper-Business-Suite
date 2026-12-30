import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { createCameraBarcodePresentationGate, findBarcodeProduct } from '../../shared/utils/barcodeScan';

const source = readFileSync(new URL('./DashboardPurchases.tsx', import.meta.url), 'utf8');
const start = source.indexOf('  const handleAddToCart =');
const end = source.indexOf('  const handleUpdateQty', start);
if (start < 0 || end < start) throw new Error('Purchase scanner handlers missing');
const handlers = stripTypeScriptTypes(source.slice(start, end));
function mount() {
  const products = [
    { id: 'parent', name: 'Variant parent', barcode: '001', isVariationParent: true, costPrice: 999 },
    { id: '1', name: 'Cleaner lemon', barcode: '001', sku: 'CLEAN-L', stockQty: 0, costPrice: 100 },
    { id: '2', name: 'Cleaner mint', barcode: '002', sku: 'CLEAN-M', stockQty: 4, costPrice: 200 },
  ];
  let cart: any[] = [];
  let feedback: any = null;
  let search = 'manual text';
  const pending: ((items: any[]) => any[])[] = [];
  const context = vm.createContext({
    products, findBarcodeProduct, purchaseSaveInFlightRef: { current: false }, quantityEditorProductId: null,
    setCart: (fn: (items: any[]) => any[]) => pending.push(fn),
    setPurchaseScanFeedback: (value: unknown) => { feedback = value; },
    setSearchTerm: (value: string) => { search = value; },
  });
  vm.runInContext(handlers + '\nglobalThis.scan = handlePurchaseScan; globalThis.add = handleAddToCart;', context);
  const gate = createCameraBarcodePresentationGate();
  let now=0;
  return { context, gate, scan: (code: string) => context.scan(code), frame: (code: string) => { now+=100; if (gate.read(code,now)) context.scan(code); },
    miss: () => { now+=100; gate.miss(now); },
    flush: () => { while (pending.length) cart = pending.shift()!(cart); return cart; },
    feedback: () => feedback, search: () => search };
}

describe('Purchases camera and cart', () => {
  it('adds zero-stock exact variation, not its parent, only once while held', () => {
    const s = mount();
    for (let i = 0; i < 200; i++) s.frame('001');
    expect(s.flush().map(item => [item.product.id, item.qty, item.costPrice])).toEqual([['1', 1, 100]]);
    expect(s.search()).toBe('');
    expect(s.feedback().type).toBe('success');
  });
  it('removes and re-presents the same item; distinct code and rapid scans count correctly', () => {
    const s = mount();
    for(let i=0; i<3; i++)s.frame('001');
    for(let i=0; i<10; i++){s.frame('002');s.frame('unknown');s.frame('001');}
    for (let i = 0; i < 13; i++) s.miss();
    for(let i=0; i<3; i++)s.frame('001');
    for (let i = 0; i < 13; i++) s.miss();
    for(let i=0; i<3; i++)s.frame('002');
    s.scan('clean-m');
    expect(s.flush().map(item => [item.product.id, item.qty])).toEqual([['1', 2], ['2', 2]]);
  });
  it('unknown or partial code never adds an item; no writes during save', () => {
    const s = mount();
    expect(s.scan('0')).toBe('not-found'); expect(s.feedback().type).toBe('error');
    expect(s.flush()).toHaveLength(0);
    s.context.purchaseSaveInFlightRef.current = true;
    expect(s.scan('001')).toBe('ignored'); expect(s.flush()).toHaveLength(0);
  });
  it('does not scan while a quantity dialog is open', () => {
    const s = mount();
    s.context.quantityEditorProductId = '1';
    expect(s.scan('001')).toBe('ignored'); expect(s.flush()).toHaveLength(0);
    s.context.quantityEditorProductId = null;
    s.scan('001'); expect(s.flush()[0].qty).toBe(1);
  });
  it('keeps scan inline, removes the product list, and makes cart search available at every width', () => {
    expect(source).not.toContain('Product List');
    expect(source.match(/placeholder="Search name, code or barcode\.\.\."/g)).toHaveLength(1);
    expect(source).toContain('onScanSuccess={handlePurchaseScan}');
    expect(source).toContain('products={products.filter(p => !p.isVariationParent)}');
    expect(source).toContain('md:flex-row gap-3 items-start');
    expect(source).toContain('className="w-full min-w-0 flex-1 space-y-3.5"');
    expect(source).not.toContain('sm:hidden space-y-1.5 border border-emerald-100');
    expect(source).toContain('closePurchaseScanner();\n    setIsSavingPurchase(true);');
  });
});
