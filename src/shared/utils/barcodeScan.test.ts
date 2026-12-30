import { describe, expect, it } from 'vitest';
import type { Product } from '../../types';
import { createCameraBarcodePresentationGate, findBarcodeProduct, fitsPosShopStock, getBarcodeScanBox, getPosShopStock, posBarcodeMessage } from './barcodeScan';

const item = (overrides: Partial<Product> = {}): Product => ({ id: 'p1', name: 'Registered product', barcode: '0012345678905', sku: 'SKU-A', stockQty: 4, shopStockQty: 4, ...overrides } as Product);

describe('POS barcode recognition and stock', () => {
  it('recognizes a registered product with zero stock and preserves leading zeroes', () => {
    const product = item({ shopStockQty: 0 });
    expect(findBarcodeProduct([product], ' 0012345678905 ')).toBe(product);
    expect(findBarcodeProduct([product], '12345678905')).toBeNull();
    expect(findBarcodeProduct([product], 'missing')).toBeNull();
  });
  it('matches trimmed SKUs without case sensitivity and prioritizes an exact barcode', () => {
    const product = item({ sku: ' SKU-A ' });
    expect(findBarcodeProduct([product], 'sku-a')).toBe(product);
    const collision = item({ id: 'p2', barcode: 'other', sku: product.barcode });
    expect(findBarcodeProduct([collision, product], product.barcode!)).toBe(product);
  });
  it('uses explicit shop stock rather than warehouse stock, with a legacy total fallback', () => {
    expect(getPosShopStock(item({ shopStockQty: 0, stockQty: 20 }))).toBe(0);
    expect(getPosShopStock(item({ shopStockQty: undefined, stockQty: 4 }))).toBe(4);
    expect(getPosShopStock(item({ shopStockQty: NaN }))).toBe(0);
  });
  it('allows four pieces and refuses the fifth, sixth and seventh', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(qty => fitsPosShopStock(item(), qty))).toEqual([true, true, true, true, false, false, false]);
  });
  it('checks the selected stock-unit weight even for the first package', () => {
    expect(fitsPosShopStock(item({ shopStockQty: 3 }), 1, 12)).toBe(false);
    expect(fitsPosShopStock(item({ shopStockQty: 24 }), 2, 12)).toBe(true);
    expect(fitsPosShopStock(item({ shopStockQty: 24 }), 3, 12)).toBe(false);
    expect(fitsPosShopStock(item({ shopStockQty: 0.3 }), 0.1 + 0.2)).toBe(true);
    expect(fitsPosShopStock(item(), NaN)).toBe(false);
    expect(fitsPosShopStock(item(), 1, 0)).toBe(false);
  });
});

describe('scanner geometry and supported languages', () => {
  it.each([[320, 240], [375, 280], [768, 576], [1280, 720]])('enlarges the real scan guide within a %sx%s feed', (width, height) => {
    const box = getBarcodeScanBox(width, height, true);
    expect(box.width).toBeGreaterThan(230);
    expect(box.height).toBeGreaterThan(110);
    expect(box.width).toBeLessThan(width);
    expect(box.height).toBeLessThan(height);
  });
  it('retains the standard product-form guide size', () => {
    expect(getBarcodeScanBox(640, 480)).toEqual({ width: 230, height: 110 });
  });
  it.each(['en', 'sw'] as const)('distinguishes unknown from sold out in %s without changing entered names/codes', language => {
    const name = 'Lim Cleaner 001';
    const stock = posBarcodeMessage('out-of-stock', language, name);
    const missing = posBarcodeMessage('not-found', language, '0012345678905');
    expect(stock).toContain(name);
    expect(missing).toContain('0012345678905');
    expect(stock).not.toBe(missing);
    expect(posBarcodeMessage('added', language, name)).toContain(name);
    expect(stock).toContain(language === 'sw' ? 'Stoki imeisha' : 'Out of stock');
    expect(missing).toContain(language === 'sw' ? 'Bidhaa haipo' : 'Product not found');
  });
});


describe('camera barcode presentation (not a timed debounce)', () => {
  const A = '0012345678905', wrong = '5060036722029', B = '9009530243056';
  const barcodeScene = new Uint8Array(Array.from({length:384}, (_, i) => i % 8 < 4 ? 40 : 210));
  const clearScene = new Uint8Array(384).fill(125);
  function confirm(gate: ReturnType<typeof createCameraBarcodePresentationGate>, code: string, at: number) {
    expect(gate.read(code, at)).toBe(false);
    expect(gate.read(code, at + 100)).toBe(false);
    expect(gate.read(code, at + 200)).toBe(true);
  }
  it('requires three distinct matching frames; a transient valid but wrong decode never dispatches', () => {
    const gate = createCameraBarcodePresentationGate();
    expect(gate.read(wrong, 0)).toBe(false);
    expect(gate.read(wrong, 1)).toBe(false);
    confirm(gate, A, 100);
    expect(gate.read(wrong, 500)).toBe(false);
  });
  it('suppresses A-B-A, even when the alternate code persists, until the presentation ends', () => {
    const gate = createCameraBarcodePresentationGate();
    confirm(gate, A, 0);
    for (let time = 300; time < 60_000; time += 100) {
      expect(gate.read(time % 400 === 0 ? A : B, time)).toBe(false);
    }
  });
  it('ignores short misses, duplicate mirrored errors, and long time without frames', () => {
    const gate = createCameraBarcodePresentationGate();
    confirm(gate, A, 0);
    gate.miss(300); gate.miss(400);
    expect(gate.read(wrong, 500)).toBe(false);
    for (let i = 0; i < 100; i++) gate.miss(20_000 + i % 50);
    expect(gate.read(A, 20_100)).toBe(false);
    for(let now=21_000;now<=21_400;now+=100)gate.miss(now);
    expect(gate.read(A, 22_000)).toBe(false);
  });
  it('accepts the same barcode after sustained removal and a fresh confirmation', () => {
    const gate = createCameraBarcodePresentationGate();
    confirm(gate, A, 0);
    for (let now = 300; now <= 1500; now += 100) gate.miss(now);
    confirm(gate, A, 1600);
    expect(gate.read(A, 1900)).toBe(false);
  });
  it('accepts a different product only after removal; a new stream also starts unlatched', () => {
    const gate = createCameraBarcodePresentationGate();
    confirm(gate, A, 0);
    expect(gate.read(B, 300)).toBe(false);
    for (let now = 400; now <= 1600; now += 100) gate.miss(now);
    confirm(gate, B, 1700);
    confirm(createCameraBarcodePresentationGate(), B, 0);
    expect(gate.read('', 2000)).toBe(false);
  });
  it('does not confirm candidates separated by a long pause', () => {
    const gate=createCameraBarcodePresentationGate();
    expect(gate.read(A, 0)).toBe(false);
    expect(gate.read(A, 100)).toBe(false);
    confirm(gate, A, 1000);
  });
  it('does not rearm while physical scene remains despite prolonged autofocus misses or exposure changes', () => {
    let scene = barcodeScene;
    const gate = createCameraBarcodePresentationGate(() => scene);
    confirm(gate, A, 0);
    for (let now=300; now <= 5000; now+=100) { gate.miss(now); gate.miss(now+1); }
    expect(gate.read(A, 5100)).toBe(false);
    scene = new Uint8Array(barcodeScene.map(n => n+20));
    for (let now=6000; now <= 10000; now+=100) gate.miss(now);
    expect(gate.read(B, 10100)).toBe(false);
    expect(gate.read(A, 10200)).toBe(false);
  });
  it('requires sustained visual clearance and accepts the same item once', () => {
    let scene = barcodeScene;
    const gate = createCameraBarcodePresentationGate(() => scene);
    confirm(gate, A, 0);
    scene = clearScene;
    for(let now=300; now<=600; now+=100) gate.miss(now);
    scene = barcodeScene;
    expect(gate.read(wrong, 700)).toBe(false);
    expect(gate.read(A, 800)).toBe(false);
    scene = clearScene;
    for(let now=1000; now<=2000; now+=100) gate.miss(now);
    scene = barcodeScene;
    confirm(gate, A, 2100);
    expect(gate.read(A, 2400)).toBe(false);
  });
});
