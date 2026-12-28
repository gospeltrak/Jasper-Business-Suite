import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPdfFromElement } from './pdfShare';

// Minimal DOM adapter for the renderer's actual vector export path. It keeps
// document order, visibility, ancestor selection and table cell text; no browser
// APIs are needed by the non-visual renderer.
class FixtureElement {
  nodeType = 1;
  readonly tagName: string;
  readonly className: string;
  parent: FixtureElement | null = null;
  readonly children: FixtureElement[];
  private readonly content: string;

  constructor(tag: string, content = '', children: FixtureElement[] = [], readonly flags: { ignore?: boolean; hidden?: boolean; className?: string } = {}) {
    this.tagName = tag.toUpperCase();
    this.content = content;
    this.children = children;
    this.className = flags.className || '';
    children.forEach(child => { child.parent = this; });
  }

  get childNodes() {
    return [...(this.content ? [{ nodeType: 3, textContent: this.content }] : []), ...this.children];
  }

  get textContent(): string {
    return this.content + this.children.map(child => child.textContent).join('');
  }

  private matches(selector: string): boolean {
    return selector.split(',').some(part => {
      const value = part.trim();
      return value === '*' || value.toUpperCase() === this.tagName
        || (value === '[data-pdf-vector-ignore]' && this.flags.ignore === true);
    });
  }

  querySelectorAll(selector: string): FixtureElement[] {
    return this.children.flatMap(child => [
      ...(child.matches(selector) ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }

  querySelector(selector: string) {
    return this.querySelectorAll(selector)[0] || null;
  }

  closest(selector: string): FixtureElement | null {
    return this.matches(selector) ? this : this.parent?.closest(selector) ?? null;
  }

  contains(other: FixtureElement): boolean {
    return this === other || this.children.some(child => child.contains(other));
  }
}

const el = (tag: string, content = '', children: FixtureElement[] = [], flags: ConstructorParameters<typeof FixtureElement>[3] = {}) =>
  new FixtureElement(tag, content, children, flags);
const row = (values: string[], header = false) => el('tr', '', values.map((value, index) => el(header ? 'th' : 'td', value, [], { className: values.length === 6 && index >= 2 ? 'text-right' : '' })));
const summary = (label: string, value: string) => el('div', '', [el('div', '', [el('h6', label)]), el('div', '', [el('p', value)])], { className: 'flex justify-between' });
const fixture = (products = 2) => el('div', '', [
  summary('Units On Hand', '579'),
  summary('Stock Valuation (Cost)', 'TSh7,777,777'),
  summary('Low Stock Items', '12'),
  el('p', 'Store vs Shop', [], { className: 'uppercase font-extrabold' }),
  el('div', '', [
    el('h6', 'In Shop'),
    el('p', 'Units'), el('p', '123'), el('p', 'Cost of Goods'), el('p', 'TSh1,234,567'), el('p', 'If Sold Profit'), el('p', 'TSh222,222'),
    el('h6', 'In Store'),
    el('p', 'Units'), el('p', '456'), el('p', 'Cost of Goods'), el('p', 'TSh6,543,210'), el('p', 'If Sold Profit'), el('p', 'TSh333,333'),
  ], { ignore: true }),
  el('table', '', [
    row(['In Shop', 'In Store'], true),
    row(['Units: 123', 'Units: 456']),
    row(['Cost of Goods: TSh1,234,567', 'Cost of Goods: TSh6,543,210']),
    row(['If Sold Profit: TSh222,222', 'If Sold Profit: TSh333,333']),
  ], { hidden: true }),
  el('table', '', [
    row(['Product', 'Category', 'On Hand', 'Cost Price', 'Selling Price', 'Valuation'], true),
    ...Array.from({ length: products }, (_, i) => row([`Sample product ${i + 1}`, 'Fixture', '2 Pcs', 'TSh2,000', 'TSh3,000', 'TSh4,000'])),
  ]),
]);

const generate = async (products: number) => {
  const root = fixture(products);
  vi.stubGlobal('document', { getElementById: () => root });
  vi.stubGlobal('Node', class { static TEXT_NODE = 3; });
  vi.stubGlobal('window', {
    getComputedStyle: (value: FixtureElement) => ({
      display: value.flags.hidden ? 'none' : value.className.includes('flex') ? 'flex' : 'block',
      justifyContent: value.className.includes('justify-between') ? 'space-between' : 'normal',
      visibility: 'visible',
      opacity: '1',
    }),
  });
  return createPdfFromElement({
    elementId: 'reports-a4-pdf-template',
    fileName: 'inventory-valuation-fixture.pdf',
    format: 'a4',
    visual: false,
    includeHidden: true,
    branding: {
      businessName: 'ORVIX Sample Business',
      documentTitle: 'Inventory Valuation Report',
      dateRange: '2026-12-28',
    },
  });
};

const textPosition = (contents: string, text: string) => {
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(-?[\\d.]+) (-?[\\d.]+) Td\\n\\(${escaped}\\) Tj`);
  const match = contents.match(pattern);
  if (!match) throw new Error(`PDF text coordinates missing: ${text}`);
  return { x: Number(match[1]), y: Number(match[2]) };
};

afterEach(() => vi.unstubAllGlobals());

describe('inventory valuation vector PDF', () => {
  it('uses the existing shop/store totals in an explicit two-column export-only table', () => {
    const reports = readFileSync(new URL('../../modules/reports/DashboardReports.tsx', import.meta.url), 'utf8');
    expect(reports).toContain('className="reports-split-grid gap-3" data-pdf-vector-ignore');
    const table = reports.match(/<table[^>]*data-inventory-location-pdf[^>]*>([\s\S]*?)<\/table>/)?.[0];
    expect(table).toBeDefined();
    expect(table).toContain('hidden aria-hidden="true"');
    expect(table).toContain('<th>In Shop</th><th>In Store</th>');
    for (const metric of ['units', 'valuation', 'potentialProfit']) {
      expect(table).toContain(`inventoryLocationTotals.shop.${metric}`);
      expect(table).toContain(`inventoryLocationTotals.store.${metric}`);
    }
  });

  it('draws shop left, store right, preserves numbers, and does not duplicate the screen cards', async () => {
    const file = await generate(2);
    expect(file.type).toBe('application/pdf');
    const contents = await file.text();
    for (const pair of [
      ['In Shop', 'In Store'],
      ['Units: 123', 'Units: 456'],
      ['Cost of Goods: TSh1,234,567', 'Cost of Goods: TSh6,543,210'],
      ['If Sold Profit: TSh222,222', 'If Sold Profit: TSh333,333'],
    ]) {
      const left = textPosition(contents, pair[0]);
      const right = textPosition(contents, pair[1]);
      expect(left.y).toBe(right.y);
      expect(right.x - left.x).toBeGreaterThan(200);
      for (const value of pair) expect(contents.split(value).length - 1).toBe(1);
    }
    expect(contents).not.toContain('(Units) Tj');
    expect(contents).not.toContain('(Cost of Goods) Tj');
    expect(contents).not.toContain('(If Sold Profit) Tj');
    expect(textPosition(contents, 'Product').y).toBeLessThan(textPosition(contents, 'If Sold Profit: TSh222,222').y);
    expect(contents).toContain('Sample product 2');
    if (process.env.STOCK_PDF_FIXTURE) {
      writeFileSync(process.env.STOCK_PDF_FIXTURE, Buffer.from(await file.arrayBuffer()));
    }
  });

  it('keeps the normal product table pagination and branded header/footer', async () => {
    const contents = await (await generate(65)).text();
    expect(contents.match(/\/Type \/Page\b/g)?.length).toBeGreaterThan(1);
    expect(contents.split('(Product) Tj').length - 1).toBeGreaterThan(1);
    expect(contents.split('(In Shop) Tj').length - 1).toBe(1);
    // Last row is retained; no broken page boundary or dropped inventory items.
    expect(contents).toContain('Sample product 65');
    expect(contents).toContain('CONFIDENTIAL BUSINESS REPORT');
  });
});
