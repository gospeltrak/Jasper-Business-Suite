import { useEffect, useRef, useState, type FormEvent } from 'react';

export function parseDirectPurchaseQuantity(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^(?:\d+(?:\.\d{0,3})?|\.\d{1,3})$/.test(trimmed)) return null;
  const value = Number(trimmed);
  // Inventory conversion stores quantities to three decimal places.
  return Number.isFinite(value) && value > 0 && value <= Number.MAX_SAFE_INTEGER / 1000
    ? value : null;
}

export default function PurchaseQuantityModal({ productName, quantity, unitPrice, currency, onConfirm, onClose }: {
  productName: string;
  quantity: number;
  unitPrice?: number;
  currency?: string;
  onConfirm: (quantity: number) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(String(quantity));
  const parsed = parseDirectPurchaseQuantity(value);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    input.current?.focus();
    input.current?.select();
    return () => element?.close();
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (parsed !== null) onConfirm(parsed);
  };

  return (
    <dialog ref={dialog} aria-labelledby="purchase-quantity-title"
      onCancel={event => { event.preventDefault(); onClose(); }}
      className="fixed inset-0 m-auto w-[calc(100%_-_32px)] max-w-xs max-h-[calc(100dvh-24px)] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-4 text-slate-800 shadow-xl backdrop:bg-slate-950/50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
      <form onSubmit={submit} className="space-y-3">
        <div>
          <h2 id="purchase-quantity-title" className="text-sm font-bold">Quantity</h2>
          <p className="mt-1 break-words text-xs text-slate-500 dark:text-slate-400" translate="no">{productName}</p>
        </div>
        <input ref={input} aria-label="Quantity" aria-invalid={parsed === null}
          type="text" inputMode="decimal" autoComplete="off" value={value}
          onChange={event => setValue(event.target.value)}
          className="w-full rounded-xl border border-slate-200 bg-transparent px-3 py-2.5 text-center text-base font-bold tabular-nums outline-none focus:border-emerald-500 dark:border-slate-600" />
        {parsed === null && <p role="status" className="text-xs text-red-600 dark:text-red-400">Enter a positive number (up to 3 decimal places).</p>}
        {unitPrice !== undefined && Number.isFinite(unitPrice) && parsed !== null && (
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs space-y-1">
            <div className="flex justify-between"><span>Unit price</span><span>{currency}{unitPrice.toLocaleString()}</span></div>
            <div className="flex justify-between font-bold"><span>Line total</span><span>{currency}{(unitPrice * parsed).toLocaleString()}</span></div>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={onClose} className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold dark:border-slate-600">Cancel</button>
          <button type="submit" disabled={parsed === null} className="rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">Confirm</button>
        </div>
      </form>
    </dialog>
  );
}
