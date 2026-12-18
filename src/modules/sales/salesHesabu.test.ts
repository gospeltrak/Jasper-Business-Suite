import { describe, expect, it } from 'vitest';
import type { TreasuryReportAccount, TreasuryReportEntry, TreasuryReportPage } from '../reports/utils/useAuthoritativeReportData';
import { businessToday, hesabuRange, readHesabu, summarizeHesabu } from './salesHesabu';

const account = (id: string) => ({ accountId: id, name: id, branchId: 'branch', currency: 'TZS' } as TreasuryReportAccount);
const line = (id: string, accountId: string, amount: number, sourceType = 'sale', postedAt = '2026-12-18T08:00:00Z') =>
  ({ id, accountId, amount, sourceType, branchId: 'branch', currency: 'TZS', postedAt } as TreasuryReportEntry);
const accounts = ['Cash', 'Mixx', 'Bank', 'Inactive'].map(account);
const lines = [
  line('s', 'Cash', 200000), line('e', 'Cash', -30000, 'expense'),
  line('to', 'Cash', -20000, 'transfer'), line('from', 'Bank', 20000, 'transfer'),
  line('r', 'Mixx', 50000, 'sale_payment'), line('m', 'Mixx', -5000, 'expense'),
];

describe('Hesabu', () => {
  it('uses Tanzania dates and rejects impossible ranges', () => {
    expect(businessToday(new Date('2026-12-17T21:00:00Z'))).toBe('2026-12-18');
    expect(hesabuRange('2026-12-18', '2026-12-18')).toEqual({
      p_from: '2026-12-17T21:00:00.000Z', p_to: '2026-12-18T20:59:59.999Z',
    });
    expect(hesabuRange('2026-02-30', '2026-03-01')).toBeNull();
    expect(hesabuRange('2026-12-19', '2026-12-18')).toBeNull();
  });
  it('applies expenses and both transfer legs only to their own accounts, deduping lines', () => {
    expect(summarizeHesabu(accounts, [...lines, lines[0]]).map(x => [x.account.name,x.incoming,x.outgoing,x.difference,x.expected])).toEqual([
      ['Cash',200000,50000,150000,null], ['Mixx',50000,5000,45000,null], ['Bank',20000,0,20000,null],
    ]);
  });
  it('uses an explicit opening only if it precedes activity and excludes it from inflows', () => {
    const early = line('o','Cash',10000,'opening_balance','2026-12-18T06:00:00Z');
    expect(summarizeHesabu(accounts, [...lines, early])[0]).toMatchObject({ opening: 10000, expected: 160000, incoming: 200000 });
    expect(summarizeHesabu(accounts, [...lines, {...early, postedAt:'2026-12-18T10:00:00Z'}])[0].expected).toBeNull();
  });
  it('fails closed for mismatched account scope', () => {
    expect(() => summarizeHesabu(accounts, [{ ...lines[0], branchId:'other' }])).toThrow();
  });
  it('reads all pages before returning totals', async () => {
    const cursor = { lineId: 'cursor', postedAt: '2026-12-18T08:00:00Z' };
    const make = (entries: TreasuryReportEntry[], hasMore = false) =>
      ({ accounts, entries, hasMore, nextCursor: hasMore ? cursor : null } as TreasuryReportPage);
    const rows = await readHesabu(async after => after ? make(lines.slice(2)) : make(lines.slice(0, 2), true), () => false);
    expect(rows[0].difference).toBe(150000);
    await expect(readHesabu(async () => make([], true), () => false)).rejects.toThrow('Invalid treasury cursor');
  });
});
