import { useEffect, useState } from 'react';
import { useTranslation } from '../../shared/contexts/LanguageContext';
import { getSecureDataBridgeClient } from '../../shared/dataBridge/secureDataBridge';
import type { TreasuryReportPage } from '../reports/utils/useAuthoritativeReportData';
import { businessToday, hesabuRange, readHesabu } from './salesHesabu';

export default function SalesHesabu({ tenantId, branchId, branchLoading }: {
  tenantId: string; branchId: string | null; branchLoading: boolean;
}) {
  const { lang, t } = useTranslation();
  const today = businessToday();
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [period, setPeriod] = useState(() => ({ from: today, to: today, revision: 0 }));
  const [result, setResult] = useState<{ key: string; rows?: Awaited<ReturnType<typeof readHesabu>>; error?: string }>();
  const key = JSON.stringify([tenantId, branchId, period]);

  useEffect(() => {
    if (branchLoading) return;
    const range = hesabuRange(period.from, period.to);
    if (!range) return;
    let cancelled = false;
    void (async () => {
      try {
        const client = await getSecureDataBridgeClient();
        const rows = await readHesabu(async cursor => {
          const { data, error } = await client.rpc('get_current_tenant_treasury_report_page', {
            ...range, p_branch_id: branchId, p_limit: 100,
            ...(cursor ? { p_after_at: cursor.postedAt, p_after_line_id: cursor.lineId } : {}),
          });
          if (error) throw error;
          return data as TreasuryReportPage;
        }, () => cancelled);
        if (!cancelled) setResult({ key, rows });
      } catch (error) {
        if (!cancelled) setResult({
          key,
          error: error instanceof RangeError ? 'Choose a shorter date range.' : 'Could not load account movements.',
        });
      }
    })();
    return () => { cancelled = true; };
  }, [branchLoading, branchId, key, period]);

  const latest = !branchLoading && result?.key === key ? result : null;
  const dateClass = 'block min-w-0 w-full mt-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-white';
  const money = (amount: number, currency: string) =>
    new Intl.NumberFormat(lang === 'sw' ? 'sw-TZ' : 'en-TZ', { maximumFractionDigits: 2 }).format(amount) + ' ' + currency;
  const apply = (start: string, end: string) => setPeriod(prev => ({ from: start, to: end, revision: prev.revision + 1 }));

  return <section aria-label={t('Totals')} translate="no" className="space-y-3 text-slate-900 dark:text-white">
    <form className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4 dark:border-slate-700 dark:bg-slate-800" onSubmit={event => {
      event.preventDefault();
      if (hesabuRange(from, to)) apply(from, to);
    }}>
      <h2 className="mb-3 text-base font-bold">{t('Totals')}</h2>
      <div className="grid gap-2 sm:flex sm:flex-wrap sm:items-end" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
        <label className="min-w-0 text-xs font-semibold">{t('From')}<input className={dateClass} type="date" value={from} onChange={event => setFrom(event.target.value)} /></label>
        <label className="min-w-0 text-xs font-semibold">{t('To')}<input className={dateClass} type="date" value={to} onChange={event => setTo(event.target.value)} /></label>
        <button type="button" className="rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold dark:border-slate-600" onClick={() => {
          setFrom(today); setTo(today); apply(today, today);
        }}>{t('Today')}</button>
        <button type="submit" disabled={!hesabuRange(from, to)} className="rounded-xl bg-emerald-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">{t('Apply')}</button>
      </div>
    </form>
    {!latest ? <p role="status" className="px-2 text-sm text-slate-600 dark:text-slate-300">{t('Loading account movements…')}</p>
    : latest.error ? <p role="alert" className="px-2 text-sm text-rose-700 dark:text-rose-300">{t(latest.error)}</p>
    : !latest.rows?.length ? <p className="px-2 text-sm text-slate-600 dark:text-slate-300">{t('No account movements in this period.')}</p>
    : <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {latest.rows.map(({ account, incoming, outgoing, difference, opening, expected }) => (
        <article key={account.accountId} className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3 sm:p-4 dark:border-slate-700 dark:bg-slate-800">
          <h3 translate="no" className="mb-2 break-words text-sm font-bold">{account.name}{account.maskedReference ? ' · ' + account.maskedReference : ''}</h3>
          <dl className="divide-y divide-slate-100 text-sm dark:divide-slate-700">
            {([
              ['Recorded opening balance', opening], ['Money in', incoming], ['Money out', outgoing], ['Difference', difference], ['Expected closing balance', expected],
            ] as const).filter((line): line is readonly [typeof line[0], number] => line[1] !== null).map(([label, amount]) =>
              <div key={label} className="flex flex-wrap justify-between gap-x-2 py-1.5">
                <dt className="text-slate-600 dark:text-slate-300">{t(label)}</dt>
                <dd className="font-semibold tabular-nums">{money(amount, account.currency)}</dd>
              </div>
            )}
          </dl>
        </article>
      ))}
    </div>}
  </section>;
}
