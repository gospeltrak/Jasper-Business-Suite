import type { TreasuryReportAccount, TreasuryReportEntry, TreasuryReportPage } from '../reports/utils/useAuthoritativeReportData';

export function businessToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Dar_es_Salaam', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function hesabuRange(from: string, to: string) {
  const valid = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date)
    && Number.isFinite(Date.parse(date))
    && new Date(date).toISOString().slice(0, 10) === date;
  if (!valid(from) || !valid(to) || from > to) return null;
  return {
    p_from: new Date(from + 'T00:00:00+03:00').toISOString(),
    p_to: new Date(to + 'T23:59:59.999+03:00').toISOString(),
  };
}

export function summarizeHesabu(accounts: TreasuryReportAccount[], lines: TreasuryReportEntry[]) {
  const seen = new Set<string>();
  const totals = new Map<string, { incoming: number; outgoing: number; opening: number | null; unanchored: boolean }>();
  const registered = new Map(accounts.map(account => [account.accountId, account]));
  // Dates are sorted only to decide whether an explicit opening precedes activity.
  const sorted = [...lines].sort((a, b) => Date.parse(a.postedAt) - Date.parse(b.postedAt));
  for (const line of sorted) {
    if (seen.has(line.id)) continue;
    seen.add(line.id);
    const account = registered.get(line.accountId);
    if (!account || account.branchId !== line.branchId || account.currency !== line.currency) {
      throw new Error('Inconsistent treasury account');
    }
    const cents = Math.round(Number(line.amount) * 100);
    if (line.amount == null || !Number.isSafeInteger(cents) || !Number.isFinite(Date.parse(line.postedAt))) {
      throw new Error('Invalid treasury amount or date');
    }
    const row = totals.get(line.accountId) ?? { incoming: 0, outgoing: 0, opening: null, unanchored: false };
    if (line.sourceType === 'opening_balance') {
      if (!row.unanchored && row.opening === null) row.opening = cents;
      else { row.opening = null; row.unanchored = true; }
    } else {
      row.unanchored = true;
      if (cents > 0) row.incoming += cents;
      if (cents < 0) row.outgoing -= cents;
    }
    totals.set(line.accountId, row);
  }

  return accounts.flatMap(account => {
    const row = totals.get(account.accountId);
    if (!row) return [];
    const difference = row.incoming - row.outgoing;
    return [{
      account, incoming: row.incoming / 100, outgoing: row.outgoing / 100, difference: difference / 100,
      opening: row.opening === null ? null : row.opening / 100,
      expected: row.opening === null ? null : (row.opening + difference) / 100,
    }];
  });
}

export async function readHesabu(
  readPage: (cursor: TreasuryReportPage['nextCursor']) => Promise<TreasuryReportPage>,
  expired: () => boolean,
) {
  let cursor: TreasuryReportPage['nextCursor'] = null;
  const accounts = new Map<string, TreasuryReportAccount>();
  const lines: TreasuryReportEntry[] = [];
  // Do not display partial totals on high-volume periods.
  for (let i = 0; i < 30; i++) {
    if (expired()) return [];
    const page = await readPage(cursor);
    if (!page || !Array.isArray(page.accounts) || !Array.isArray(page.entries)) throw new Error('Invalid treasury response');
    for (const account of page.accounts) accounts.set(account.accountId, account);
    lines.push(...page.entries);
    if (!page.hasMore) return summarizeHesabu([...accounts.values()], lines);
    if (!page.nextCursor || (cursor?.lineId === page.nextCursor.lineId)) throw new Error('Invalid treasury cursor');
    cursor = page.nextCursor;
  }
  throw new RangeError('Treasury range too large');
}
