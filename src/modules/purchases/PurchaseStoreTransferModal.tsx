import { useEffect, useRef, useState } from 'react';
import type { Purchase } from '../../types';
import { ArrowRight, Store } from 'lucide-react';

export default function PurchaseStoreTransferModal({ purchase, onConfirm, onClose }: {
  purchase: Purchase;
  onConfirm: () => Promise<Purchase>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  const submit = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      await onConfirm();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Transfer was not confirmed. Retry safely.');
      setBusy(false);
      inFlight.current = false;
    }
  };
  return (
    <dialog ref={dialog} aria-labelledby="purchase-transfer-title"
      onCancel={event => { event.preventDefault(); if (!inFlight.current) onClose(); }}
      className="fixed inset-0 m-auto w-[calc(100%_-_32px)] max-w-sm max-h-[calc(100dvh-24px)] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-4 text-slate-800 shadow-xl backdrop:bg-slate-950/50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
      <div className="space-y-3">
        <h2 id="purchase-transfer-title" className="flex items-center gap-2 text-sm font-bold"><Store className="w-4 h-4 text-emerald-600" /> Send to Shop</h2>
        <p translate="no" className="text-xs font-semibold break-words">{purchase.supplierName} · {purchase.id}</p>
        <div className="flex items-center justify-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm font-bold dark:bg-slate-800 dark:border-slate-700">
          <span>Store</span><ArrowRight className="w-4 h-4 text-emerald-600" /><span>Shop</span>
        </div>
        <p className="text-xs text-slate-600 dark:text-slate-300">Confirm that all products from this order are physically in Store. The whole order moves together without changing cost or total stock.</p>
        <div className="max-h-36 overflow-y-auto divide-y divide-slate-100 rounded-xl border border-slate-200 dark:border-slate-700 dark:divide-slate-700">
          {purchase.items.map((item, index) => <div key={index} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
            <span translate="no" className="min-w-0 break-words">{item.productName}</span>
            <span className="font-bold whitespace-nowrap tabular-nums">{item.qty} {item.packageLevelLabel || item.baseUnit || ''}</span>
          </div>)}
        </div>
        {error && <p role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-400">{error}</p>}
        <div className="grid grid-cols-2 gap-2">
          <button type="button" disabled={busy} onClick={onClose} className="rounded-xl border border-slate-200 px-3 py-2.5 text-xs font-semibold disabled:opacity-50 dark:border-slate-600">Cancel</button>
          <button type="button" disabled={busy} onClick={submit} className="rounded-xl bg-emerald-600 px-3 py-2.5 text-xs font-bold text-white disabled:opacity-50">{busy ? 'Sending…' : 'Send to Shop'}</button>
        </div>
      </div>
    </dialog>
  );
}
