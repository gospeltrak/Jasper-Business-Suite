import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { createCameraBarcodePresentationGate, getBarcodeScanBox, findBarcodeProduct, fitsPosShopStock, getPosShopStock, posBarcodeMessage } from '../../shared/utils/barcodeScan';

// Exercise the actual event handlers with React painting deliberately deferred.
// This reproduces camera/HID callbacks arriving between two React renders.
const pos = readFileSync(new URL('./DashboardPOS.tsx', import.meta.url), 'utf8');
const scanner = readFileSync(new URL('../../shared/components/DashboardBarcodeScanner.tsx', import.meta.url), 'utf8');
function section(source: string, start: string, end: string): string {
  const a = source.indexOf(start), b = source.indexOf(end, a);
  if (a < 0 || b < 0) throw new Error(`Handler not found: ${start}`);
  return source.slice(a, b);
}

function mount(stock = 4, language = 'en') {
  const product = { id: 'p1', name: 'Lim Cleaner', barcode: '0012345678905', sku: 'SKU-A', shopStockQty: stock, stockQty: stock };
  const context: any = {
    products: [product], receiptLanguage: language, sellingChannel: 'retail',
    useState: (value: unknown) => [value, vi.fn()], useRef: (value: unknown) => ({ current: value }),
    useCallback: (fn: unknown) => fn, findBarcodeProduct, fitsPosShopStock, getPosShopStock, posBarcodeMessage,
    setPosWarning: vi.fn(), supportsFractionSale: () => false, usesPharmacyHierarchy: () => false,
    supportsMeasuredRetail: () => false, getCartStockWeight: () => 1,
    playErrorBeep: vi.fn(), playWarningBeep: vi.fn(), playCartSuccessBeepAfterPaint: vi.fn(), addScanToast: vi.fn(),
    closedRef: { current: false }, inline: true,
    setScanSuccessAnim: vi.fn(), playBeep: vi.fn(),
    setTimeout: () => { throw new Error('Inline POS must dispatch immediately, not queue a fake success'); },
  };
  vm.createContext(context);
  const code = section(pos, '  const [cart, setCartState]', '  const [deliveryCost,')
    + section(pos, '  const handleScanSuccess =', '  // Checkout Modal system')
    + section(pos, '  const addToCart = useCallback(', '  const updateCartQty = useCallback(')
    + '\nglobalThis.cartRef = cartRef; globalThis.latestProductsRef = latestProductsRef; globalThis.changeCart = setCart; globalThis.scan = handleScanSuccess;';
  vm.runInContext(stripTypeScriptTypes(code), context);
  context.scanHandlersRef = { current: { products: [product], onScanSuccess: context.scan } };
  vm.runInContext(stripTypeScriptTypes(section(scanner, '  const handleItemBarcodeTrigger =', '  // Camera Lifecycle')) + '\nglobalThis.acceptedScan = handleItemBarcodeTrigger;', context);
  return context;
}

// Call the actual scanner's start/stop code using a mock decoder; cart event
// dispatch still goes through the real barcode handler above.
async function mountDecoder(stock = 10) {
  const screen = mount(stock);
  let now = 0;
  const streams: any[] = [];
  class Decoder {
    isScanning = false;
    success!: (value: string) => void;
    miss!: () => void;
    stop = vi.fn(async () => { this.isScanning = false; });
    clear = vi.fn(async () => {});
    async start(_camera: any, _config: any, success: (value: string) => void, miss: () => void) {
      this.isScanning = true;
      this.success = success;
      this.miss = miss;
      streams.push(this);
    }
  }
  Object.assign(screen, {
    scannerRef: { current: null },
    Html5Qrcode: Decoder,
    queueCameraOp: (op: () => Promise<void>) => op(),
    createCameraBarcodePresentationGate,
    createBarcodeSceneSampler: () => () => null,
    getBarcodeScanBox,
    performance: { now: () => now },
    setCameraRetrying: vi.fn(),
    setCameraErrorCode: vi.fn(),
  });
  // handleItemBarcodeTrigger was defined in mount(); evaluate the camera
  // lifecycle in that same VM scope, preserving the real cart and callbacks.
  vm.runInContext(stripTypeScriptTypes(section(scanner, '  const startCamera =', '  // Hardware Scanner Listener'))
    + '\nglobalThis.openCamera = startCamera; globalThis.closeCamera = stopCamera;', screen);
  await screen.openCamera();
  return {
    screen,
    streams,
    read: (code: string, elapsed = 100) => { now += elapsed; streams.at(-1).success(code); },
    miss: (elapsed = 100) => { now += elapsed; streams.at(-1).miss(); },
  };
}

describe('POS camera/barcode cart integration', () => {
  it('adds one item only while the camera continuously sees its barcode, including after 1.8 seconds', async () => {
    const { screen, streams, read } = await mountDecoder();
    for (let frame = 0; frame < 200; frame++) read('0012345678905');
    expect(screen.cartRef.current[0].qty).toBe(1);
    expect(screen.playCartSuccessBeepAfterPaint).toHaveBeenCalledTimes(1);
    expect(streams[0].isScanning).toBe(true);
    expect(streams[0].stop).not.toHaveBeenCalled();
  });

  it('does not rearm on camera noise, but removing and re-presenting adds one more item', async () => {
    const { screen, read, miss } = await mountDecoder();
    for (let i=0; i<3; i++) read('0012345678905');
    miss(100); miss(100);
    read('0012345678905');
    read('0012345678905', 10_000); // elapsed wall time is not removal
    expect(screen.cartRef.current[0].qty).toBe(1);
    for (let frame = 0; frame < 12; frame++) miss();
    for (let frame = 0; frame < 20; frame++) read('0012345678905');
    expect(screen.cartRef.current[0].qty).toBe(2);
    expect(screen.playCartSuccessBeepAfterPaint).toHaveBeenCalledTimes(2);
  });

  it('blocks a different barcode while held, accepts it after removal, ignores stale callbacks, and rearms a new stream', async () => {
    const { screen, streams, read, miss } = await mountDecoder();
    const second = { ...screen.products[0], id: 'p2', name: 'Second item', barcode: '9999999999999' };
    screen.products.push(second);
    screen.latestProductsRef.current = screen.products;
    for (let i=0; i<3; i++) read('0012345678905');
    for (let i=0; i<10; i++) read(second.barcode);
    expect(screen.cartRef.current.map((item: any) => item.qty)).toEqual([1]);
    for (let i=0; i<13; i++) miss();
    for (let i=0; i<3; i++) read(second.barcode);
    expect(screen.cartRef.current.map((item: any) => item.qty)).toEqual([1, 1]);
    const oldStream = streams[0];
    screen.closedRef.current = true;
    oldStream.success('0012345678905');
    await screen.closeCamera();
    screen.closedRef.current = false;
    await screen.openCamera();
    oldStream.success('0012345678905');
    for (let i = 0; i < 5; i++) oldStream.miss();
    expect(screen.cartRef.current.map((item: any) => item.qty)).toEqual([1, 1]);
    for (let i=0; i<3; i++) read(second.barcode);
    expect(screen.cartRef.current.find((item: any) => item.product.id === second.id).qty).toBe(2);
  });

  it.each(['5060036722029','9009530243056'])('replays screenshot A/unknown/A: %s never emits an error or increments twice', async wrong => {
    const { screen, read, miss } = await mountDecoder();
    read(wrong); // transient wrong read, before stable product
    for(let i=0; i<3; i++) read('0012345678905');
    for(let i=0; i<20; i++) {
      read(wrong); read('0012345678905'); miss();
    }
    expect(screen.cartRef.current[0].qty).toBe(1);
    expect(screen.playCartSuccessBeepAfterPaint).toHaveBeenCalledTimes(1);
    expect(screen.playErrorBeep).not.toHaveBeenCalled();
    expect(screen.addScanToast).toHaveBeenCalledTimes(1);
    for(let i=0;i<13;i++)miss();
    for(let i=0;i<3;i++)read(wrong);
    expect(screen.playErrorBeep).toHaveBeenCalledTimes(1);
    expect(screen.cartRef.current[0].qty).toBe(1);
    for(let i=0;i<20;i++)read(wrong);
    expect(screen.playErrorBeep).toHaveBeenCalledTimes(1);
  });

  it.each([3, 4])('accepts exactly %s dispatched scans and consistently reports sold out afterwards', stock => {
    const screen = mount(stock);
    for (let count = 0; count < 7; count++) screen.acceptedScan('0012345678905');
    expect(screen.cartRef.current[0].qty).toBe(stock);
    expect(screen.playCartSuccessBeepAfterPaint).toHaveBeenCalledTimes(stock);
    expect(screen.playWarningBeep).toHaveBeenCalledTimes(7 - stock);
    expect(screen.playErrorBeep).not.toHaveBeenCalled();
    expect(screen.setScanSuccessAnim).not.toHaveBeenCalled();
    expect(screen.addScanToast.mock.calls.at(-1)).toEqual(['warning', 'Out of stock — Lim Cleaner']);
  });

  it('reports an existing zero-stock product differently from a genuinely unknown barcode', () => {
    const screen = mount(0, 'sw');
    screen.acceptedScan('0012345678905');
    screen.acceptedScan('9999999999999');
    expect(screen.cartRef.current).toHaveLength(0);
    expect(screen.addScanToast.mock.calls).toEqual([
      ['warning', 'Stoki imeisha — Lim Cleaner'], ['error', 'Bidhaa haipo — 9999999999999'],
    ]);
    expect(screen.playCartSuccessBeepAfterPaint).not.toHaveBeenCalled();
  });

  it('uses the current catalogue and stock after the scanner has already opened', () => {
    const screen = mount(4);
    screen.acceptedScan('0012345678905');
    const product = { ...screen.products[0], shopStockQty: 1, stockQty: 1 };
    screen.latestProductsRef.current = [product];
    screen.scanHandlersRef.current = { products: [product], onScanSuccess: screen.scan };
    screen.acceptedScan('0012345678905');
    expect(screen.cartRef.current[0].qty).toBe(1);
    expect(screen.addScanToast.mock.calls.at(-1)[0]).toBe('warning');
    screen.latestProductsRef.current = [];
    screen.scanHandlersRef.current.products = [];
    screen.acceptedScan('0012345678905');
    expect(screen.addScanToast.mock.calls.at(-1)[0]).toBe('error');
  });

  it('handles seven actual HID Enter-terminated scans without false added/not-found signals', () => {
    const screen = mount(3);
    let now = 1000;
    let keydown: (event: { key: string }) => void;
    screen.Date = { now: () => now };
    screen.isOpen = true;
    screen.useEffect = (effect: () => unknown) => effect();
    screen.window = { addEventListener: (_event: string, handler: typeof keydown) => { keydown = handler; }, removeEventListener: vi.fn() };
    vm.runInContext(stripTypeScriptTypes(section(scanner, '  // Hardware Scanner Listener', '  if (!isOpen) return null;')), screen);
    for (let scan = 0; scan < 7; scan++) {
      for (const key of [...'0012345678905', 'Enter']) { now += 5; keydown!({ key }); }
    }
    expect(screen.cartRef.current[0].qty).toBe(3);
    expect(screen.playCartSuccessBeepAfterPaint).toHaveBeenCalledTimes(3);
    expect(screen.playWarningBeep).toHaveBeenCalledTimes(4);
    expect(screen.playErrorBeep).not.toHaveBeenCalled();
  });

  it('reserves cart edits before the next scan and ignores late reads after closing', () => {
    const screen = mount(4);
    screen.changeCart((cart: any[]) => [{ product: screen.products[0], qty: 3, discount: 0, discountType: 'percent' }, ...cart]);
    screen.acceptedScan('0012345678905');
    screen.acceptedScan('0012345678905');
    expect(screen.cartRef.current[0].qty).toBe(4);
    screen.closedRef.current = true;
    screen.acceptedScan('0012345678905');
    expect(screen.addScanToast).toHaveBeenCalledTimes(2);
  });
});


describe('calm camera feedback across scan contexts', () => {
  it('keeps POS as the only owner of its success sound', () => {
    const screen = mount();
    screen.acceptedScan('0012345678905');
    expect(screen.playCartSuccessBeepAfterPaint).toHaveBeenCalledTimes(1);
    expect(screen.playBeep).not.toHaveBeenCalled();
  });
  it('plays a single outcome sound for other inline carts, never for ignored scans', () => {
    const screen = mount();
    screen.scanHandlersRef.current.onScanSuccess = vi.fn()
      .mockReturnValueOnce('added').mockReturnValueOnce('not-found').mockReturnValueOnce('ignored');
    screen.acceptedScan('0012345678905');
    screen.acceptedScan('unknown');
    screen.acceptedScan('ignored');
    expect(screen.playBeep.mock.calls).toEqual([['added'],['not-found']]);
  });
  it('captures a product-form barcode immediately without flashing or a delayed callback', () => {
    const screen = mount();
    screen.inline = false;
    screen.scanHandlersRef.current.onScanSuccess = vi.fn();
    screen.acceptedScan('0012345678905');
    expect(screen.scanHandlersRef.current.onScanSuccess).toHaveBeenCalledTimes(1);
    expect(screen.playBeep).toHaveBeenCalledExactlyOnceWith('added');
    expect(scanner).not.toMatch(/scanSuccessAnim|animate-bounce|bg-emerald-500\/90/);
    expect(scanner).toContain('#qr-shaded-region > div { background-color: #fff !important');
  });
  it('retains the same running camera stream when start is requested again', async () => {
    const {screen, streams} = await mountDecoder();
    await screen.openCamera();
    expect(streams).toHaveLength(1);
    expect(streams[0].stop).not.toHaveBeenCalled();
  });
});
