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
  it('accepts the first read and suppresses continuous reads indefinitely', () => {
    const gate = createCameraBarcodePresentationGate();
    expect(gate.read(' 0012345678905 ')).toBe(true);
    for (let time = 100; time < 60_000; time += 100) {
      expect(gate.read('0012345678905')).toBe(false);
    }
  });

  it('ignores isolated or short decoding misses, and a pause without failed frames', () => {
    const gate = createCameraBarcodePresentationGate();
    expect(gate.read('123')).toBe(true);
    gate.miss(100);
    gate.miss(200);
    expect(gate.read('123')).toBe(false);
    // The old miss sequence cannot carry over after a good read, even much later.
    gate.miss(10_000);
    gate.miss(10_100);
    gate.miss(10_200);
    gate.miss(10_300);
    expect(gate.read('123')).toBe(false);
    gate.miss(20_000);
    gate.miss(20_005);
    gate.miss(20_010);
    gate.miss(20_015);
    gate.miss(20_020);
    expect(gate.read('123')).toBe(false);
  });

  it('accepts the same barcode again only after evidence of leaving the camera', () => {
    const gate = createCameraBarcodePresentationGate();
    expect(gate.read('123')).toBe(true);
    for (let time = 100; time <= 1200; time += 100) gate.miss(time);
    expect(gate.read('123')).toBe(true);
    expect(gate.read('123')).toBe(false);
  });

  it('allows a different item immediately and starts a new camera stream unlatched', () => {
    const gate = createCameraBarcodePresentationGate();
    expect(gate.read('123')).toBe(true);
    expect(gate.read('456')).toBe(true);
    expect(gate.read('456')).toBe(false);
    expect(createCameraBarcodePresentationGate().read('456')).toBe(true);
    expect(gate.read('')).toBe(false);
  });
});


describe('steady barcode camera presentation', () => {
  const barcodeScene = new Uint8Array(Array.from({length:384}, (_, i) => i % 8 < 4 ? 40 : 210));
  const clearScene = new Uint8Array(384).fill(125);
  it('does not rearm while the same physical scene remains, despite prolonged autofocus misses', () => {
    let scene = barcodeScene;
    const gate = createCameraBarcodePresentationGate(() => scene);
    expect(gate.read('123')).toBe(true);
    for (let now=100; now <= 5000; now+=100) { gate.miss(now); gate.miss(now+1); }
    expect(gate.read('123')).toBe(false);
    // Camera auto exposure alone is not a new physical presentation.
    scene = new Uint8Array(barcodeScene.map(n => n+20));
    for (let now=6000; now <= 10000; now+=100) gate.miss(now);
    expect(gate.read('123')).toBe(false);
  });
  it('requires sustained scene change and then accepts the same item once', () => {
    let scene = barcodeScene;
    const gate = createCameraBarcodePresentationGate(() => scene);
    expect(gate.read('123')).toBe(true);
    scene = clearScene;
    for(let now=100; now<=400; now+=100) gate.miss(now);
    scene = barcodeScene;
    expect(gate.read('123')).toBe(false);
    scene = clearScene;
    for(let now=1000; now<=2000; now+=100) gate.miss(now);
    scene = barcodeScene;
    expect(gate.read('123')).toBe(true);
    expect(gate.read('123')).toBe(false);
  });
  it('does not count duplicate mirrored decoder errors as new frames', () => {
    const gate = createCameraBarcodePresentationGate();
    expect(gate.read('123')).toBe(true);
    for(let now=100; now<=500; now+=100) { for(let j=0;j<20;j++) gate.miss(now+j); }
    expect(gate.read('123')).toBe(false);
  });
});
