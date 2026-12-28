import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { getBarcodeScanBox } from '../../shared/utils/barcodeScan';

const purchase = readFileSync(new URL('./DashboardPurchases.tsx', import.meta.url), 'utf8');
const pos = readFileSync(new URL('../pos/DashboardPOS.tsx', import.meta.url), 'utf8');
const scanner = readFileSync(new URL('../../shared/components/DashboardBarcodeScanner.tsx', import.meta.url), 'utf8');
const lazy = readFileSync(new URL('../../shared/components/LazyDashboardBarcodeScanner.tsx', import.meta.url), 'utf8');

describe('Compact purchase scanner', () => {
  it('uses the reduced inline height only for Purchases, keeping POS and modal sizes unchanged', () => {
    expect(purchase).toMatch(/onScanSuccess=\{handlePurchaseScan\}\s+inline\s+compact/);
    expect(pos).not.toMatch(/<DashboardBarcodeScanner[^>]*\bcompact\b/);
    expect(lazy).toContain('compact?: boolean;');
    expect(lazy).toContain('<Scanner {...props} />');
    expect(scanner).toContain('compact = false');
    expect(scanner).toContain("inline ? (compact ? 'h-40 sm:h-48 lg:h-52' : 'h-64 sm:h-72 lg:h-80') : 'h-40'");
    expect(scanner).toContain('getBarcodeScanBox(width, height, inline)');
  });

  it.each([[320, 160], [300, 192], [240, 208]])('keeps the inline decoder inside a %ipx × %ipx feed', (width, height) => {
    const box = getBarcodeScanBox(width, height, true);
    expect(box.width).toBeGreaterThanOrEqual(Math.floor(width * 0.9));
    expect(box.height).toBeGreaterThanOrEqual(Math.floor(height * 0.7));
    expect(box.width).toBeLessThan(width);
    expect(box.height).toBeLessThan(height);
  });
});
