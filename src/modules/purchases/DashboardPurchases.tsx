import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Product, Supplier, Purchase, PurchaseItem, Tenant, SystemSettings, PaymentChannel } from '../../types';
import { getMaskedAccountReference } from '../../shared/utils/paymentAccounts';
import PurchasePaymentModal, { type AddPurchasePayment } from './PurchasePaymentModal';
import ModernSelect from '../../shared/components/ModernSelect';
import CachedImage from '../../shared/components/CachedImage';
import { addBatchToProduct, createInventoryBatch, reversePurchaseInventory } from '../../shared/utils/inventoryCosting';
import { formatProductQuantity } from '../../shared/utils/unitFormatter';
import { calculateBaseCost, convertToBaseQuantity, getBaseUnitLabel, resolvePackageLevels } from '../../shared/utils/universalUnits';
import { calculateFractionPurchaseLine, isFractionSaleEnabled, resolveFractionSaleConfig } from '../sales/utils/fractionSale';
import { formatLocalDate, localDateToIso } from '../../shared/utils/localDate';
import { Truck, Package, Search, Plus, Minus, Trash2, Calendar, DollarSign, CheckCircle, AlertCircle, ArrowRight, ClipboardList, Store, Archive, FileSpreadsheet, ArrowUpDown, MoreVertical, Eye, Pencil, X, ChevronDown, ScanBarcode, Lock, Edit } from "lucide-react";

type PurchaseFundingRow = {
  id: string;
  fundingType: 'registered' | 'external';
  accountId: string;
  amount: number;
};

const createPurchaseFundingRow = (): PurchaseFundingRow => ({
  id: `purchase-funding-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  fundingType: 'registered',
  accountId: '',
  amount: 0,
});

interface DashboardPurchasesProps {
  tourSection?: string;
  activeTenant: Tenant;
  products: Product[];
  suppliers: Supplier[];
  onUpdateStocks: (updatedProducts: Product[]) => void;
  purchases: Purchase[];
  onAddPurchase: (purchase: Purchase, updatedProducts?: Product[]) => void | boolean | Promise<void | boolean>;
  onAddPayment: AddPurchasePayment;
  onUpdatePurchases: (purchases: Purchase[], updatedProducts?: Product[]) => Promise<boolean> | boolean;
  onDeletePurchase: (purchaseId: string) => void | boolean | Promise<void | boolean>;
  systemSettings: SystemSettings;
}

// Defined at module scope (not inside DashboardPurchases) so their component
// identity stays stable across re-renders -- when they were declared inline,
// every keystroke in a form field re-created these as "new" component types,
// causing React to unmount and remount them (replaying the slide-up entrance
// animation and dropping focus, which looked like the sheet "closing").

function ViewPurchaseModal({ pc, currency, products, onClose }: {
  pc: Purchase;
  currency: string;
  products: Product[];
  onClose: () => void;
}) {
  const diff = pc.totalAmount - pc.amountPaid;
  return (
    <div className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center bg-slate-950/70 backdrop-blur-sm text-slate-800"
      style={{ padding: 'max(env(safe-area-inset-top), 12px) 12px max(env(safe-area-inset-bottom), 12px) 12px' }}
      onClick={onClose}
    >
      <div
        className="relative bg-white border border-slate-200 rounded-t-3xl sm:rounded-3xl shadow-2xl w-full max-w-xl font-sans overflow-hidden flex flex-col"
        onClick={e => e.stopPropagation()}
        style={{ animation: 'slideUp 0.28s cubic-bezier(.32,1.2,.6,1) both', maxHeight: 'calc(100dvh - 24px)' }}
      >
        {/* Header */}
        <div className="bg-slate-900 text-white px-4 sm:px-6 py-4 flex items-center justify-between border-b border-slate-800 select-none shrink-0">
          <div className="flex items-center space-x-2.5 min-w-0">
            <div className="p-1.5 bg-emerald-500/20 text-emerald-400 rounded-xl shrink-0">
              <Eye className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h4 className="text-sm font-black uppercase tracking-wider">View Purchase Details</h4>
              <p className="text-[10px] font-mono text-emerald-400 uppercase tracking-widest leading-none mt-0.5 truncate">
                Ref: {pc.id}
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white transition-colors p-1.5 hover:bg-slate-800 rounded-lg cursor-pointer bg-transparent border-none shrink-0 ml-2">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Read-only ribbon */}
        <div className="bg-slate-100 border-b border-slate-200 px-4 sm:px-6 py-2 flex items-center justify-between text-[11px] font-bold text-slate-600 select-none shrink-0">
          <div className="flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span>Read-Only Purchase Record</span>
          </div>
          <span className="bg-slate-200 text-slate-600 px-2 py-0.5 rounded text-[9px] uppercase font-mono tracking-wider font-extrabold shrink-0 ml-2">
            {pc.destination === 'shop' ? 'Shop' : 'Store'}
          </span>
        </div>

        {/* Body */}
        <div className="px-4 sm:px-6 py-4 space-y-4 overflow-y-auto">
          {/* Metadata key values */}
          <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3.5 rounded-2xl border border-slate-200 text-xs">
            <div className="space-y-1 min-w-0">
              <span className="block text-[8px] uppercase font-mono font-bold text-slate-400 tracking-wider">Date</span>
              <span className="font-semibold text-slate-800 text-[11px] break-words">
                {new Date(pc.timestamp).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}
              </span>
            </div>
            <div className="space-y-1 min-w-0">
              <span className="block text-[8px] uppercase font-mono font-bold text-slate-400 tracking-wider">Payment Method</span>
              <span className="inline-block px-2 py-0.5 bg-indigo-50 text-indigo-800 rounded-full font-bold text-[10px] mt-0.5">
                {pc.payments?.some(payment => !payment.reversedAt) ? 'Installments' : pc.paymentMethod || 'Credit'}
              </span>
            </div>
            <div className="space-y-1 min-w-0">
              <span className="block text-[8px] uppercase font-mono font-bold text-slate-400 tracking-wider">Supplier</span>
              <span translate="no" className="font-bold text-slate-700 text-[11px] break-words">{pc.supplierName}</span>
            </div>
            <div className="space-y-1 min-w-0">
              <span className="block text-[8px] uppercase font-mono font-bold text-slate-400 tracking-wider">Delivery Status</span>
              <span className="font-extrabold text-slate-900 text-[11px] break-words">{pc.deliveryStatus}</span>
            </div>
          </div>

          {/* Items */}
          <div className="space-y-2 text-left">
            <h5 className="text-[10px] uppercase font-mono font-bold text-slate-400 tracking-wider">Items Purchased</h5>
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-2xl overflow-hidden bg-white">
              {(pc.items || []).map((it, i) => {
                const matchingProduct = products?.find(p => p.id === it.productId);
                const unitLabel = it.packageLevelLabel || (it.selectedLevel === 'piece' ? (it.baseUnit || 'Piece') : it.baseUnit || '');
                return (
                  <div key={i} className="flex items-center gap-3 p-3">
                    <div className="w-10 h-10 bg-slate-50 border border-slate-200 rounded-xl overflow-hidden shrink-0 flex items-center justify-center">
                      {matchingProduct?.image ? (
                        <CachedImage src={matchingProduct.image} alt={it.productName} className="w-full h-full object-contain" />
                      ) : (
                        <Package className="w-4 h-4 text-slate-300" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p translate="no" className="font-bold text-slate-800 text-[12px] truncate">{it.productName}</p>
                      <p className="text-[10px] text-slate-400 font-mono mt-0.5">
                        {it.qty}{unitLabel ? ` ${unitLabel}` : ''} × {currency}{(it.costPrice || 0).toLocaleString()}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="font-mono font-black text-[12px] text-slate-900">
                        {currency}{Math.round(it.lineTotal ?? (it.costPrice || 0) * it.qty).toLocaleString()}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {!!pc.payments?.length && <div className="space-y-2">
            <h5 className="text-xs font-bold text-slate-600">Payment history</h5>
            {pc.payments.map(payment => <div key={payment.id} className="rounded-xl border border-slate-200 p-3 text-xs">
              <div className="flex justify-between gap-2 font-semibold"><span translate="no">{payment.accountName}</span><span>{currency}{payment.amount.toLocaleString()}</span></div>
              <p className="mt-1 text-slate-500">{new Date(payment.paidAt).toLocaleString()}{payment.reversedAt ? ' · Reversed' : ''}</p>
              {payment.treasuryJournalId && <p className="mt-1 break-all font-mono text-[10px] text-slate-400">Journal: {payment.treasuryJournalId}</p>}
            </div>)}
          </div>}

          {/* Balance tally */}
          <div className="border-t border-slate-100 pt-4 space-y-2 text-xs">
            <div className="flex justify-between items-center text-sm font-black text-slate-900">
              <span>Grand Total</span>
              <span className="font-mono text-emerald-700">{currency}{Math.round(pc.totalAmount).toLocaleString()}</span>
            </div>
            <div className="grid grid-cols-2 gap-2 pt-2 bg-slate-50 px-3.5 py-3 rounded-xl border border-slate-200">
              <div>
                <span className="text-[9px] uppercase font-mono font-bold text-slate-400 block">Paid</span>
                <span className="font-mono font-black text-emerald-700 text-xs">{currency}{Math.round(pc.amountPaid).toLocaleString()}</span>
              </div>
              <div className="text-right">
                <span className="text-[9px] uppercase font-mono font-bold text-slate-400 block">Balance Due</span>
                <span className={`font-mono font-black text-xs ${diff > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                  {diff > 0 ? `${currency}${Math.round(diff).toLocaleString()}` : 'Paid in Full'}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="bg-slate-50 border-t border-slate-200 px-4 sm:px-6 py-3.5 flex justify-end shrink-0">
          <button
            onClick={onClose}
            className="px-6 py-2.5 bg-slate-900 text-white text-[11px] tracking-wider uppercase font-extrabold rounded-xl hover:bg-slate-800 transition-colors cursor-pointer select-none border-none"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

function DeletePurchaseModal({ id, onClose, onDeletePurchase }: {
  id: string;
  onClose: () => void;
  onDeletePurchase: (id: string) => void | boolean | Promise<void | boolean>;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" />
      <div
        className="relative bg-white w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl shadow-2xl p-6"
        onClick={e => e.stopPropagation()}
        style={{ animation: 'slideUp 0.28s cubic-bezier(.32,1.2,.6,1) both' }}
      >
        <div className="flex justify-center pt-1 pb-3 sm:hidden">
          <div className="w-10 h-1 bg-slate-200 rounded-full" />
        </div>
        <div className="w-12 h-12 bg-red-50 rounded-2xl flex items-center justify-center mx-auto mb-4">
          <Trash2 className="w-6 h-6 text-red-500" />
        </div>
        <h3 className="font-black text-slate-800 text-lg text-center mb-1">Delete Purchase?</h3>
        <p className="text-slate-400 text-sm text-center mb-6 font-sans">This action cannot be undone. The purchase record <span className="font-bold text-slate-600">{id}</span> will be permanently removed.</p>
        <div className="flex gap-3">
          <button
            onClick={onClose}
            className="flex-1 py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-black rounded-2xl transition-all"
          >
            Cancel
          </button>
          <button
            onClick={async () => {
              const deleted = await onDeletePurchase(id);
              if (deleted !== false) onClose();
            }}
            className="flex-1 py-3 bg-red-600 hover:bg-red-500 text-white text-sm font-black rounded-2xl transition-all"
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}

function EditPurchaseModal({
  pc, currency, products, editDate, setEditDate, editItems, setEditItems,
  editAmountPaid, setEditAmountPaid, editDeliveryStatus, setEditDeliveryStatus,
  editPaidFromAccountId, setEditPaidFromAccountId,
  paymentAccounts, editPurchaseError, onClose, onSave,
}: {
  pc: Purchase;
  currency: string;
  products: Product[];
  editDate: string;
  setEditDate: (v: string) => void;
  editItems: PurchaseItem[];
  setEditItems: (v: PurchaseItem[]) => void;
  editAmountPaid: number;
  setEditAmountPaid: (v: number) => void;
  editDeliveryStatus: Purchase['deliveryStatus'];
  setEditDeliveryStatus: (v: Purchase['deliveryStatus']) => void;
  editPaidFromAccountId: string;
  setEditPaidFromAccountId: (v: string) => void;
  paymentAccounts: PaymentChannel[];
  editPurchaseError: string;
  onClose: () => void;
  onSave: () => void;
}) {
  const [itemSearch, setItemSearch] = useState('');
  const editTotalAmount = editItems.reduce((sum, item) => sum + (Number(item.costPrice) || 0) * item.qty, 0);
  const itemSearchResults = itemSearch.trim()
    ? products.filter(p =>
        !p.isVariationParent && !editItems.some(item => item.productId === p.id) &&
        p.name.toLowerCase().includes(itemSearch.trim().toLowerCase())
      ).slice(0, 6)
    : [];

  const updateItemQty = (productId: string, qty: number) => {
    if (qty <= 0) {
      setEditItems(editItems.filter(item => item.productId !== productId));
      return;
    }
    setEditItems(editItems.map(item => item.productId === productId
      ? { ...item, qty, baseQty: qty, lineTotal: Number((qty * (Number(item.costPrice) || 0)).toFixed(2)) }
      : item
    ));
  };

  const updateItemCost = (productId: string, costPrice: number) => {
    setEditItems(editItems.map(item => item.productId === productId
      ? { ...item, costPrice, selectedUnitCost: costPrice, lineTotal: Number((item.qty * costPrice).toFixed(2)) }
      : item
    ));
  };

  const addProductToItems = (product: Product) => {
    setEditItems([...editItems, {
      productId: product.id,
      productName: product.name,
      qty: 1,
      costPrice: product.costPrice,
      baseQty: 1,
      selectedLevel: 'base',
      selectedUnitCost: product.costPrice,
      lineTotal: product.costPrice,
      baseUnit: product.baseUnit || product.unit,
    }]);
    setItemSearch('');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" />
      <div
        className="relative bg-white w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col font-sans"
        onClick={e => e.stopPropagation()}
        style={{ animation: 'slideUp 0.28s cubic-bezier(.32,1.2,.6,1) both', maxHeight: 'calc(100dvh - 24px)' }}
      >
        <div className="bg-slate-900 text-white px-4 sm:px-6 py-4 flex items-center justify-between border-b border-slate-800 shrink-0 select-none">
          <div className="flex items-center space-x-2 min-w-0">
            <Edit className="w-5 h-5 text-amber-400 shrink-0" />
            <div className="min-w-0">
              <h4 className="text-sm font-black tracking-tight">Edit Purchase</h4>
              <p className="text-[10px] font-mono text-amber-400 uppercase tracking-widest leading-none mt-0.5 truncate">Ref: {pc.id}</p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 text-slate-400 hover:text-white rounded-lg transition-colors cursor-pointer bg-transparent border-none shrink-0 ml-2">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="px-6 py-5 space-y-4 overflow-y-auto">
          <div className="space-y-1">
            <label className="text-[9.5px] font-black text-slate-400 uppercase tracking-widest font-mono">Purchase Date</label>
            <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 focus-within:border-emerald-500 px-3 py-2.5 rounded-xl transition-all">
              <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <input
                type="date"
                value={editDate}
                onChange={(event) => setEditDate(event.target.value)}
                className="bg-transparent w-full text-sm text-slate-800 font-bold font-mono focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-[9.5px] font-black text-slate-400 uppercase tracking-widest font-mono">Items</label>
              <span className="text-[10.5px] font-black text-emerald-600 font-mono">{currency}{Math.round(editTotalAmount).toLocaleString()}</span>
            </div>
            <div className="space-y-1.5 max-h-[220px] overflow-y-auto pr-0.5">
              {editItems.map(item => {
                const isBaseLevel = !item.selectedLevel || item.selectedLevel === 'base';
                return (
                  <div key={item.productId} className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-2">
                    <div className="flex-1 min-w-0">
                      <p translate="no" className="text-xs font-bold text-slate-800 truncate">{item.productName}</p>
                      {!isBaseLevel && (
                        <p className="text-[9px] text-amber-600 font-semibold">{item.packageLevelLabel || 'Packaged unit'} — remove &amp; re-add to change qty</p>
                      )}
                    </div>
                    {isBaseLevel ? (
                      <div className="flex items-center bg-white border border-slate-200 rounded-lg px-1 py-0.5 shrink-0">
                        <button type="button" onClick={() => updateItemQty(item.productId, item.qty - 1)} className="p-1 text-slate-500 hover:text-slate-800">
                          <Minus className="w-3 h-3" />
                        </button>
                        <span className="w-7 text-center font-extrabold text-slate-800 text-xs">{item.qty}</span>
                        <button type="button" onClick={() => updateItemQty(item.productId, item.qty + 1)} className="p-1 text-slate-500 hover:text-slate-800">
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    ) : (
                      <span className="text-xs font-bold text-slate-700 shrink-0">×{item.qty}</span>
                    )}
                    {isBaseLevel && (
                      <div className="flex flex-col items-end bg-white border border-slate-200 rounded-lg px-2 py-1 shrink-0 w-[4.75rem]">
                        <span className="text-slate-400 text-[8px] font-bold uppercase tracking-wide leading-none">{currency}</span>
                        <input
                          type="number" min="0" value={item.costPrice}
                          onChange={(event) => updateItemCost(item.productId, Number(event.target.value) || 0)}
                          className="w-full bg-transparent text-slate-800 font-bold focus:outline-none text-right text-xs leading-tight"
                        />
                      </div>
                    )}
                    <button type="button" onClick={() => setEditItems(editItems.filter(i => i.productId !== item.productId))} className="text-slate-400 hover:text-red-500 shrink-0">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
              {editItems.length === 0 && (
                <p className="text-[11px] text-slate-400 text-center py-3">No items — add at least one product below.</p>
              )}
            </div>
            <div className="relative">
              <div className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-lg px-2.5 py-2">
                <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <input
                  type="text"
                  placeholder="Add another product..."
                  value={itemSearch}
                  onChange={(event) => setItemSearch(event.target.value)}
                  className="bg-transparent w-full text-xs text-slate-700 placeholder-slate-400 outline-none"
                />
              </div>
              {itemSearchResults.length > 0 && (
                <div className="absolute z-10 mt-1 w-full bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
                  {itemSearchResults.map(p => (
                    <button
                      type="button"
                      key={p.id}
                      onClick={() => addProductToItems(p)}
                      className="w-full flex items-center justify-between px-3 py-2 text-left hover:bg-slate-50"
                    >
                      <span translate="no" className="text-xs font-semibold text-slate-700 truncate">{p.name}</span>
                      <span className="text-[10px] font-bold text-emerald-600 shrink-0 ml-2">+ Add</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[9.5px] font-black text-slate-400 uppercase tracking-widest font-mono">Amount Paid</label>
            <div className="flex items-center bg-slate-50 border border-slate-200 focus-within:border-emerald-500 px-3 py-2.5 rounded-xl transition-all">
              <span className="text-slate-500 font-bold font-mono mr-1.5">{currency}</span>
              <input type="number" min="0" max={editTotalAmount} value={editAmountPaid} readOnly aria-describedby="purchase-edit-payment-help" className="bg-transparent w-full text-sm text-slate-800 font-black font-mono focus:outline-none text-right" />

            </div>
            <p id="purchase-edit-payment-help" className="text-[10px] text-slate-500">Use Add Payment in purchase actions to record a payment.</p>
            {editTotalAmount - editAmountPaid > 0 && (
              <p className="text-[10px] font-bold text-amber-600">
                Outstanding: {currency}{Math.round(Math.max(0, editTotalAmount - editAmountPaid)).toLocaleString()}
              </p>
            )}
          </div>
          <div className="space-y-1">
            <label className="text-[9.5px] font-black text-slate-400 uppercase tracking-widest font-mono">Delivery Status</label>
            <select value={editDeliveryStatus} onChange={(event) => setEditDeliveryStatus(event.target.value as Purchase['deliveryStatus'])} className="w-full bg-slate-50 border border-slate-200 focus:border-emerald-500 text-sm px-3 py-2.5 rounded-xl text-slate-800 font-bold outline-none cursor-pointer">
              <option value="Full order delivered">Full Order Delivered</option>
              <option value="Partial">Partial Delivery</option>
              <option value="Pending">Pending / Not Shipped</option>
            </select>
          </div>
          {editAmountPaid > 0 && (
            <div className="space-y-1">
              <label className="text-[9.5px] font-black text-slate-400 uppercase tracking-widest font-mono">Paid From Account</label>
              <select value={editPaidFromAccountId} disabled className="w-full bg-slate-50 border border-slate-200 focus:border-emerald-500 text-sm px-3 py-2.5 rounded-xl text-slate-800 font-bold outline-none cursor-pointer">
                <option value="">Select paid-from account</option>
                {paymentAccounts.map(account => (
                  <option key={account.id} value={account.id}>{account.name}{getMaskedAccountReference(account) ? ` — ${getMaskedAccountReference(account)}` : ''}</option>
                ))}
              </select>
              <p className="text-[9.5px] text-slate-400">Only your tenant's registered Money &amp; Bank accounts are listed here.</p>
            </div>
          )}
        </div>
        <div className="px-6 pb-6 pt-2 shrink-0">
          <button
            onClick={onSave}
            className="w-full py-3.5 bg-slate-900 hover:bg-slate-800 text-white text-sm font-black rounded-2xl flex items-center justify-center gap-2 transition-all"
          >
            <CheckCircle className="w-4 h-4 text-emerald-400" /> Save Changes
          </button>
          {editPurchaseError && (
            <p className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-700">
              {editPurchaseError}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

type PurchaseCartItem = { product: Product; qty: number; costPrice: number | ''; unitLevelId: string; expiryDate?: string };

const purchaseTourCart: PurchaseCartItem[] = [{
  product: {
    id: 'purchase-tour-example', name: 'Bidhaa ya mfano / Example product',
    sku: 'DEMO', barcode: '', category: '', unit: 'pcs',
    costPrice: 1000, sellingPrice: 1500, stockQty: 0, shopStockQty: 0, storeStockQty: 0, alertQty: 0,
  } satisfies Product,
  qty: 2, costPrice: 1000, unitLevelId: 'base',
}];

export default function DashboardPurchases({
  tourSection,
  activeTenant,
  products,
  suppliers,
  onUpdateStocks,
  purchases,
  onAddPurchase,
  onAddPayment,
  onUpdatePurchases,
  onDeletePurchase,
  systemSettings,
}: DashboardPurchasesProps) {
  const [activeSubTab, setActiveSubTab] = useState<'history' | 'till'>('history');
  useEffect(() => {
    if (tourSection === 'history') setActiveSubTab('history');
    if (tourSection === 'till' || tourSection === 'till-demo') setActiveSubTab('till');
  }, [tourSection]);


  // Recording Till Form States
  const defaultSupplierId = 'sup-walk-in';
  const availableSuppliers = suppliers.length > 0 ? suppliers : [{
    id: defaultSupplierId,
    name: 'One-time Vendor',
    contactPerson: 'N/A',
    phone: '',
    email: '',
    categories: [],
    tenantId: activeTenant.id
  } as any];

  const [selectedSupplierId, setSelectedSupplierId] = useState<string>(suppliers[0]?.id || defaultSupplierId);
  const [destination, setDestination] = useState<'shop' | 'store'>('store');
  const [deliveryStatus, setDeliveryStatus] = useState<'Pending' | 'Partial' | 'Full order delivered'>('Full order delivered');
  // Backdate picker for the purchase's recorded date -- mirrors DashboardPOS.tsx's
  // "Sale Entry Date" pattern exactly (same formatLocalDate/localDateToIso utils).
  const [purchaseDate, setPurchaseDate] = useState<string>(() => formatLocalDate());

  const [searchTerm, setSearchTerm] = useState('');
  const [purchaseCart, setCart] = useState<PurchaseCartItem[]>([]);
  // Show a fictional line only in the read-only guide, never in the actual cart.
  const isTourDemo = tourSection === 'till-demo';
  const cart = isTourDemo && purchaseCart.length === 0 ? purchaseTourCart : purchaseCart;
  // Drives a brief "added to cart" pop/checkmark on a catalog card's + badge
  // (see handleAddToCart) so clicking a product gives visible confirmation.
  const [justAddedProductId, setJustAddedProductId] = useState<string | null>(null);
  const justAddedTimeoutRef = useRef<number>(0);
  useEffect(() => () => window.clearTimeout(justAddedTimeoutRef.current), []);

  // Tablet/desktop split layout: the right panel (supplier/cart/payment) must
  // always show its full content with no internal scroll -- it drives the
  // row's height. The left panel (product catalog) is locked to match that
  // measured height and scrolls internally instead. This is done with a
  // ResizeObserver rather than pure CSS (e.g. relying on the grid's
  // automatic-minimum-size behavior) because this exact codebase has already
  // hit a real Safari/iPad-only CSS quirk once this session (a flex grid
  // item not stretching the way every desktop-browser check said it would);
  // a JS-measured pixel height has no such cross-browser ambiguity.
  const purchasesCartColRef = useRef<HTMLDivElement>(null);
  const [isPurchasesTabletUp, setIsPurchasesTabletUp] = useState(
    () => typeof window !== 'undefined' ? window.matchMedia('(min-width: 768px)').matches : false
  );
  const [purchasesCartHeight, setPurchasesCartHeight] = useState<number | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mql = window.matchMedia('(min-width: 768px)');
    const handleChange = () => setIsPurchasesTabletUp(mql.matches);
    handleChange();
    mql.addEventListener('change', handleChange);
    return () => mql.removeEventListener('change', handleChange);
  }, []);

  useEffect(() => {
    if (!isPurchasesTabletUp || !purchasesCartColRef.current || typeof ResizeObserver === 'undefined') {
      setPurchasesCartHeight(null);
      return;
    }
    const el = purchasesCartColRef.current;
    const observer = new ResizeObserver(() => {
      // getBoundingClientRect (not entry.contentRect) on purpose:
      // ResizeObserver's contentRect always reports the CONTENT box only,
      // excluding this column's own padding/border -- applying that
      // shorter number as the catalog column's CSS height (which, under
      // this app's global border-box sizing, includes ITS OWN padding/
      // border) made the catalog column render visibly shorter than the
      // cart column by roughly 2x the padding, instead of matching it
      // exactly. getBoundingClientRect returns the true rendered
      // border-box height, which is what a CSS height needs to match.
      setPurchasesCartHeight(el.getBoundingClientRect().height);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [isPurchasesTabletUp]);
  const [paymentMethod, setPaymentMethod] = useState<string>('Cash');
  const [fundingRows, setFundingRows] = useState<PurchaseFundingRow[]>([createPurchaseFundingRow()]);
  const [purchaseSuccess, setPurchaseSuccess] = useState(false);
  const [isSavingPurchase, setIsSavingPurchase] = useState(false);
  const purchaseSaveInFlightRef = useRef(false);
  const [purchaseError, setPurchaseError] = useState('');

  // Discount & Delivery Fee states
  const [purchaseDiscount, setPurchaseDiscount] = useState<number>(0);
  const [purchaseDiscountType, setPurchaseDiscountType] = useState<'percentage' | 'cash'>('percentage');
  const [deliveryFee, setDeliveryFee] = useState<number>(0);

  const currency = activeTenant.currency;

  // History search, filter and sort states
  const [historySearch, setHistorySearch] = useState('');
  const [historyDestination, setHistoryDestination] = useState<'all' | 'shop' | 'store'>('all');
  const [historyDeliveryStatus, setHistoryDeliveryStatus] = useState<string>('all');
  const [historyPaymentStatus, setHistoryPaymentStatus] = useState<'all' | 'paid' | 'due'>('all');
  const [historySortBy, setHistorySortBy] = useState<'date-desc' | 'date-asc' | 'amount-desc' | 'amount-asc' | 'supplier-asc'>('date-desc');
  const [historyDateFilter, setHistoryDateFilter] = useState<'all' | 'today' | '7d' | '30d' | 'this_month'>('all');

  // Row action menu & modal state
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [viewPurchase, setViewPurchase] = useState<Purchase | null>(null);
  const [editPurchase, setEditPurchase] = useState<Purchase | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editItems, setEditItems] = useState<PurchaseItem[]>([]);
  const [editAmountPaid, setEditAmountPaid] = useState(0);
  const [editDeliveryStatus, setEditDeliveryStatus] = useState<Purchase['deliveryStatus']>('Pending');
  const [editPaidFromAccountId, setEditPaidFromAccountId] = useState('');
  const [editPurchaseError, setEditPurchaseError] = useState('');
  const [deletePurchaseId, setDeletePurchaseId] = useState<string | null>(null);
  const [paymentPurchase, setPaymentPurchase] = useState<Purchase | null>(null);
  const [mobilePurchaseMenu, setMobilePurchaseMenu] = useState<Purchase | null>(null);

  const openEditPurchase = (purchase: Purchase) => {
    setEditPurchaseError('');
    setEditPurchase(purchase);
    setEditDate(formatLocalDate(purchase.timestamp));
    setEditItems((purchase.items || []).map(item => ({ ...item })));
    setEditAmountPaid(purchase.amountPaid || 0);
    setEditDeliveryStatus(purchase.deliveryStatus);
    setEditPaidFromAccountId(purchase.paidFromAccountId || '');
  };

  const saveEditedPurchase = async () => {
    if (!editPurchase) return;
    if (editItems.length === 0) {
      setEditPurchaseError('A purchase must have at least one item.');
      return;
    }
    const editTotalAmount = editItems.reduce((sum, item) => sum + (Number(item.costPrice) || 0) * item.qty, 0);
    const safePaid = Math.max(0, Math.min(editTotalAmount, Number(editAmountPaid) || 0));
    if (
      (
        safePaid !== Number(editPurchase.amountPaid || 0)
        || editPaidFromAccountId !== (editPurchase.paidFromAccountId || '')
      )
    ) {
      setEditPurchaseError('Use Add Payment to settle a purchase. Recorded payments cannot be changed through Edit Purchase.');
      return;
    }

    if (editTotalAmount < Number(editPurchase.amountPaid || 0)) {
      setEditPurchaseError('Purchase total cannot be less than its recorded payments.');
      return;
    }
    const nextTimestamp = localDateToIso(editDate, new Date(editPurchase.timestamp));
    const itemsChanged = JSON.stringify(editItems.map(i => [i.productId, i.qty, i.costPrice]))
      !== JSON.stringify((editPurchase.items || []).map(i => [i.productId, i.qty, i.costPrice]));

    let updatedProducts: Product[] | undefined;
    if (itemsChanged) {
      // Reverse this purchase's existing stock/batch impact, then re-apply
      // it fresh from the edited items -- reuses the exact same utilities
      // (and therefore the exact same correctness guarantees) already used
      // to delete a purchase and to record a new one, instead of
      // hand-computing a quantity delta that could drift from reality.
      const reversedProducts = reversePurchaseInventory(products, editPurchase);
      updatedProducts = reversedProducts.map(prod => {
        const editedItem = editItems.find(item => item.productId === prod.id);
        if (!editedItem) return prod;
        const addedQty = editedItem.baseQty ?? editedItem.qty;
        const baseCostPrice = Number(editedItem.costPrice) || 0;
        const newShopQty = editPurchase.destination === 'shop' ? (prod.shopStockQty || 0) + addedQty : (prod.shopStockQty || 0);
        const newStoreQty = editPurchase.destination === 'store' ? (prod.storeStockQty || 0) + addedQty : (prod.storeStockQty || 0);
        const batch = createInventoryBatch(prod, addedQty, baseCostPrice, {
          purchaseId: editPurchase.id,
          destination: editPurchase.destination,
          supplierName: editPurchase.supplierName,
          finalSellingPrice: prod.sellingPrice,
          purchaseDate: nextTimestamp,
        });
        const updatedWithBatch = addBatchToProduct(prod, batch, editPurchase.destination);
        return {
          ...updatedWithBatch,
          shopStockQty: Number(newShopQty.toFixed(3)),
          storeStockQty: Number(newStoreQty.toFixed(3)),
          stockQty: Number((newShopQty + newStoreQty).toFixed(3)),
        };
      });
    }

    const paidFromAccount = paymentAccounts.find(account => account.id === editPaidFromAccountId);
    const derivedPaymentMethod = safePaid > 0
      ? (paidFromAccount?.paymentMethod || paidFromAccount?.name || editPurchase.paymentMethod || 'Cash')
      : 'Credit';

    const saved = await onUpdatePurchases(
      purchases.map((purchase) => purchase.id === editPurchase.id
        ? {
            ...purchase,
            items: editItems,
            totalAmount: editTotalAmount,
            timestamp: nextTimestamp,
            amountPaid: safePaid,
            amountDue: Math.max(0, editTotalAmount - safePaid),
            deliveryStatus: editDeliveryStatus,
            paymentMethod: derivedPaymentMethod,
            paidFromAccountId: safePaid > 0 ? editPaidFromAccountId : undefined,
          }
        : purchase
      ),
      updatedProducts,
    );
    if (!saved) {
      setEditPurchaseError('Purchase changes could not be saved. Nothing was changed.');
      return;
    }
    setEditPurchase(null);
  };

  const resetFilters = () => {
    setHistorySearch('');
    setHistoryDestination('all');
    setHistoryDeliveryStatus('all');
    setHistoryPaymentStatus('all');
    setHistorySortBy('date-desc');
    setHistoryDateFilter('all');
  };

  // Filter and sort the purchases list
  const filteredAndSortedPurchases = purchases
    .filter(pc => {
      const searchLower = historySearch.toLowerCase();
      const matchesSearch = 
        pc.id.toLowerCase().includes(searchLower) ||
        pc.supplierName.toLowerCase().includes(searchLower) ||
        (pc.items || []).some(item => item.productName.toLowerCase().includes(searchLower));
      const matchesDestination = historyDestination === 'all' || pc.destination === historyDestination;
      const matchesDelivery = historyDeliveryStatus === 'all' || pc.deliveryStatus === historyDeliveryStatus;
      const matchesPayment = 
        historyPaymentStatus === 'all' ||
        (historyPaymentStatus === 'paid' && pc.amountDue <= 0) ||
        (historyPaymentStatus === 'due' && pc.amountDue > 0);
      const matchesDate = (() => {
        if (historyDateFilter === 'all') return true;
        const purchaseDate = new Date(pc.timestamp);
        if (Number.isNaN(purchaseDate.getTime())) return true;
        const now = new Date();
        if (historyDateFilter === 'today') {
          return purchaseDate.toDateString() === now.toDateString();
        }
        if (historyDateFilter === '7d') {
          return now.getTime() - purchaseDate.getTime() <= 7 * 24 * 60 * 60 * 1000;
        }
        if (historyDateFilter === '30d') {
          return now.getTime() - purchaseDate.getTime() <= 30 * 24 * 60 * 60 * 1000;
        }
        if (historyDateFilter === 'this_month') {
          return purchaseDate.getFullYear() === now.getFullYear() && purchaseDate.getMonth() === now.getMonth();
        }
        return true;
      })();
      return matchesSearch && matchesDestination && matchesDelivery && matchesPayment && matchesDate;
    })
    .sort((a, b) => {
      if (historySortBy === 'date-desc') return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
      if (historySortBy === 'date-asc') return new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime();
      if (historySortBy === 'amount-desc') return b.totalAmount - a.totalAmount;
      if (historySortBy === 'amount-asc') return a.totalAmount - b.totalAmount;
      if (historySortBy === 'supplier-asc') return a.supplierName.localeCompare(b.supplierName);
      return 0;
    });

  // Filtered products for till search
  const filteredProducts = products.filter(p =>
    !p.isVariationParent && (
    String(p.name || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
    String(p.sku || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
    String(p.barcode || '').includes(searchTerm))
  );

  // Add Product to Cart
  const handleAddToCart = (product: Product) => {
    if (product.isVariationParent) return;
    const existing = cart.find(item => item.product.id === product.id);
    if (existing) {
      setCart(cart.map(item =>
        item.product.id === product.id
          ? { ...item, qty: item.qty + 1 }
          : item
      ));
    } else {
      setCart([...cart, { product, qty: 1, costPrice: product.costPrice, unitLevelId: 'base' }]);
    }
    // Brief "added" confirmation on the card's + badge (see justAddedProductId
    // below) -- clicking previously gave no feedback that anything happened.
    setJustAddedProductId(product.id);
    window.clearTimeout(justAddedTimeoutRef.current);
    justAddedTimeoutRef.current = window.setTimeout(() => setJustAddedProductId(null), 700);
  };

  const handleUpdateQty = (productId: string, val: number) => {
    if (val <= 0) {
      setCart(cart.filter(item => item.product.id !== productId));
    } else {
      setCart(cart.map(item =>
        item.product.id === productId ? { ...item, qty: val } : item
      ));
    }
  };

  const handleUpdateCostPrice = (productId: string, cost: number | '') => {
    setCart(cart.map(item =>
      item.product.id === productId ? { ...item, costPrice: cost === '' ? '' : Math.max(0, cost) } : item
    ));
  };

  const getPurchaseUnitLevels = (product: Product) => {
    if (isFractionSaleEnabled(product, activeTenant.businessType)) {
      const config = resolveFractionSaleConfig(product, activeTenant.businessType);
      return [{ id: 'fraction-packet', label: config.packetUnit, quantityInBaseUnit: config.unitsPerPacket }];
    }
    if (activeTenant.businessType === 'pharmacy' && product.productType === 'medicine') {
      return resolvePackageLevels(product);
    }
    return [];
  };

  const getPurchaseBaseQuantity = (quantity: number, unitLevelId: string, product: Product) => {
    if (unitLevelId === 'fraction-packet') {
      return calculateFractionPurchaseLine('packet', quantity, 0, resolveFractionSaleConfig(product, activeTenant.businessType)).baseQty;
    }
    return convertToBaseQuantity(quantity, unitLevelId, product);
  };

  const getPurchaseBaseCost = (cost: number, unitLevelId: string, product: Product) => {
    if (unitLevelId === 'fraction-packet') {
      return calculateFractionPurchaseLine('packet', 1, cost, resolveFractionSaleConfig(product, activeTenant.businessType)).baseUnitCost;
    }
    return calculateBaseCost(cost, unitLevelId, product);
  };

  const handleUpdateUnitLevel = (productId: string, unitLevelId: string) => {
    setCart(cart.map(item => {
      if (item.product.id !== productId) return item;
      // Re-express the cost in the newly selected unit instead of silently
      // keeping the old unit's number under a different label -- switching
      // "Buying as" from Kg (e.g. 1,000/Kg) to Sack (50 Kg) should suggest
      // 50,000/Sack, not leave 1,000 sitting there misread as a Sack price.
      const costPerBase = getPurchaseBaseCost(Number(item.costPrice) || 0, item.unitLevelId, item.product);
      const newLevelBaseQty = getPurchaseBaseQuantity(1, unitLevelId, item.product);
      const nextCostPrice = Number((costPerBase * newLevelBaseQty).toFixed(2));
      return { ...item, unitLevelId, costPrice: nextCostPrice };
    }));
  };

  const handleUpdateExpiryDate = (productId: string, expiryDate: string) => {
    setCart(cart.map(item =>
      item.product.id === productId ? { ...item, expiryDate: expiryDate || undefined } : item
    ));
  };

  const subtotal = cart.reduce((sum, item) => sum + ((Number(item.costPrice) || 0) * item.qty), 0);
  const discountAmount = purchaseDiscountType === 'percentage'
    ? (subtotal * purchaseDiscount) / 100
    : purchaseDiscount;
  const totalAmount = Math.max(0, subtotal - discountAmount) + deliveryFee;
  const allocatedAmount = fundingRows.reduce((sum, row) => sum + Math.max(0, Number(row.amount) || 0), 0);
  const amountPaid = allocatedAmount;
  const allocationDifference = totalAmount - allocatedAmount;
  const amountDue = Math.max(0, allocationDifference);
  // Every displayed amount in this screen is rounded to whole currency
  // units (Math.round(...).toLocaleString(), no decimals shown anywhere).
  // Comparing the raw fractional allocationDifference against 0 meant a
  // purchase that looked fully paid on screen (e.g. totals of 45,678.37
  // vs funding of 45,678) could stay stuck on "REMAINING" / a disabled
  // Purchase & Restock button forever, since 0.37 is never exactly 0.
  // This rounds both sides the same way the UI already displays them
  // before comparing, for display/enablement decisions only -- the exact
  // allocationDifference/amountDue above are still saved on the purchase
  // record unrounded.
  const roundedAllocationDifference = Math.round(totalAmount) - Math.round(allocatedAmount);
  const paymentAccounts = (systemSettings.paymentChannels || [])
    .filter(account => account.category !== 'person' && account.status !== 'inactive' && account.status !== 'archived');

  useEffect(() => {
    setFundingRows(current => {
      const next = current.map(row => (
      row.fundingType === 'registered'
      && row.accountId
      && !paymentAccounts.some(account => account.id === row.accountId)
        ? { ...row, accountId: '' }
        : row
      ));
      if (next.every((row, index) => row.accountId === current[index]?.accountId)
        && next.some(row => row.fundingType === 'registered' && !row.accountId)
        && paymentAccounts.length > 0) {
        return next.map(row => row.fundingType === 'registered' && !row.accountId
          ? { ...row, accountId: paymentAccounts[0].id }
          : row);
      }
      return next.some((row, index) => row.accountId !== current[index]?.accountId) ? next : current;
    });
  }, [paymentAccounts]);

  const updateFundingRow = (rowId: string, patch: Partial<PurchaseFundingRow>) => {
    setFundingRows(current => current.map(row => row.id === rowId ? { ...row, ...patch } : row));
  };

  const removeFundingRow = (rowId: string) => {
    setFundingRows(current => {
      if (current.length <= 1) return current;
      return current.filter(row => row.id !== rowId);
    });
  };

  const handleCommitPurchase = async () => {
    if (isTourDemo || purchaseSaveInFlightRef.current || purchaseSuccess) return;
    purchaseSaveInFlightRef.current = true;
    setIsSavingPurchase(true);
    let completed = false;
    try {
      setPurchaseError('');
      if (cart.length === 0) return;
      if (!selectedSupplierId) {
        alert("Please select a valid supplier first!");
        return;
      }
      // Only over-allocated funding blocks the purchase -- allocating LESS
      // than the total is a legitimate "buy now, pay the rest later" credit
      // purchase (the same way Sales already allows an unpaid/partial sale).
      // The unpaid remainder is recorded as the purchase's amountDue below,
      // exactly like the existing "Due" filter in Purchases History expects.
      if (roundedAllocationDifference < 0) {
        setPurchaseError(`Funding cannot exceed the purchase total. Over by: ${currency}${Math.round(Math.abs(totalAmount - allocatedAmount)).toLocaleString()}`);
        return;
      }

      const supplier = availableSuppliers.find(s => s.id === selectedSupplierId) || availableSuppliers[0];
      const firstRegisteredFunding = fundingRows.find(row => row.fundingType === 'registered' && row.accountId);
      const firstRegisteredAccount = paymentAccounts.find(account => account.id === firstRegisteredFunding?.accountId);

      const purchaseItems: PurchaseItem[] = cart.map(item => {
        const level = item.unitLevelId !== 'base'
          ? getPurchaseUnitLevels(item.product).find(candidate => candidate.id === item.unitLevelId)
          : undefined;
        const baseQty = getPurchaseBaseQuantity(item.qty, item.unitLevelId, item.product);
        const isFractionPacket = item.unitLevelId === 'fraction-packet';
        const fractionLine = isFractionSaleEnabled(item.product, activeTenant.businessType)
          ? calculateFractionPurchaseLine(
            isFractionPacket ? 'packet' : 'piece',
            item.qty,
            Number(item.costPrice) || 0,
            resolveFractionSaleConfig(item.product, activeTenant.businessType),
          )
          : null;
        const resolvedCostPrice = Number(item.costPrice) || 0;
        return {
          productId: item.product.id,
          productName: item.product.name,
          variationParentId: item.product.variationParentId,
          variationLabel: item.product.variationLabel,
          qty: item.qty,
          costPrice: resolvedCostPrice,
          packageLevelId: level?.id,
          packageLevelLabel: level?.label,
          baseQty,
          selectedLevel: isFractionPacket ? 'packet' : level ? 'package' : (isFractionSaleEnabled(item.product, activeTenant.businessType) ? 'piece' : 'base'),
          selectedLevelQuantity: fractionLine?.selectedLevelQuantity ?? item.qty,
          unitsPerSelectedLevel: fractionLine?.unitsPerSelectedLevel ?? level?.quantityInBaseUnit ?? 1,
          selectedUnitCost: resolvedCostPrice,
          lineTotal: Number((resolvedCostPrice * item.qty).toFixed(2)),
          baseUnit: getBaseUnitLabel(item.product),
        };
      });

      const newPurchase: Purchase = {
        id: 'PC-' + Math.random().toString(36).substr(2, 9).toUpperCase(),
        supplierId: supplier.id,
        supplierName: supplier.name,
        items: purchaseItems,
        totalAmount,
        amountPaid,
        amountDue,
        paymentMethod: fundingRows.length > 1 || fundingRows.some(row => row.fundingType === 'external')
          ? 'Multi-Channel'
          : firstRegisteredAccount?.paymentMethod || firstRegisteredAccount?.name || paymentMethod,
        paidFromAccountId: firstRegisteredFunding?.accountId,
        paymentAllocations: fundingRows
          .filter(row => row.amount > 0)
          .map(row => {
            const account = paymentAccounts.find(candidate => candidate.id === row.accountId);
            return {
              fundingType: row.fundingType,
              accountId: row.fundingType === 'registered' ? row.accountId : undefined,
              accountName: row.fundingType === 'external' ? 'External Account' : (account?.name || row.accountId),
              sourceKey: row.fundingType === 'registered' ? row.accountId : undefined,
              amount: row.amount,
              currency: activeTenant.currencyCode,
            };
          }),
        destination,
        deliveryStatus,
        timestamp: localDateToIso(purchaseDate, new Date()),
        tenantId: activeTenant.id,
        discount: purchaseDiscount,
        discountType: purchaseDiscountType,
        deliveryFee: deliveryFee
      };

      const updatedProductsList = products.map(prod => {
        const cartItem = cart.find(item => item.product.id === prod.id);
        if (cartItem) {
          // Purchases can happen in a package unit (e.g. 2 Boxes) -- inventory
          // and batch costing always operate on base units (e.g. 200 Capsules),
          // never on the raw quantity the tenant typed.
          const addedQty = getPurchaseBaseQuantity(cartItem.qty, cartItem.unitLevelId, prod);
          const baseCostPrice = getPurchaseBaseCost(Number(cartItem.costPrice) || 0, cartItem.unitLevelId, prod);
          let newShopQty = prod.shopStockQty;
          let newStoreQty = prod.storeStockQty;
          if (destination === 'shop') {
            newShopQty += addedQty;
          } else {
            newStoreQty += addedQty;
          }
          const batch = createInventoryBatch(prod, addedQty, baseCostPrice, {
            purchaseId: newPurchase.id,
            destination,
            supplierName: supplier.name,
            finalSellingPrice: prod.sellingPrice,
            purchaseDate: newPurchase.timestamp,
            expiryDate: prod.trackExpiry ? cartItem.expiryDate : undefined,
          });
          const updatedWithBatch = addBatchToProduct(prod, batch, destination);
          return {
            ...updatedWithBatch,
            shopStockQty: Number(newShopQty.toFixed(3)),
            storeStockQty: Number(newStoreQty.toFixed(3)),
            stockQty: Number((newShopQty + newStoreQty).toFixed(3))
          };
        }
        return prod;
      });

      const saved = await onAddPurchase(newPurchase, updatedProductsList);
      if (saved === false) {
        setPurchaseError('Purchase was not saved. Check the error notification and Money & Bank payment history before retrying.');
        return;
      }
      completed = true;
      setPurchaseSuccess(true);
      setTimeout(() => {
        purchaseSaveInFlightRef.current = false;
        setCart([]);
        setFundingRows([createPurchaseFundingRow()]);
        setPurchaseDiscount(0);
        setPurchaseDiscountType('percentage');
        setDeliveryFee(0);
        setSearchTerm('');
        setPurchaseDate(formatLocalDate());
        setPurchaseSuccess(false);
        setActiveSubTab('history');
      }, 1500);
    } catch (error) {
      console.warn('[DashboardPurchases] Purchase save failed:', error);
      setPurchaseError('Purchase could not be confirmed. Check Money & Bank payment history before retrying.');
    } finally {
      if (!completed) purchaseSaveInFlightRef.current = false;
      setIsSavingPurchase(false);
    }
  };

  return (
    <>
      {/* Slide-up keyframe */}
      <style>{`@keyframes slideUp{from{transform:translateY(60px);opacity:0}to{transform:translateY(0);opacity:1}}`}</style>

      {/* pb-8 gives the History tab clearance above the fixed mobile bottom
          nav (on top of the app-wide safe-area padding every screen already
          gets). On the Add Purchase tab at tablet+, the cart column already
          drives this row's exact height with no internal scroll -- stacking
          this screen's own extra bottom padding on top of that measured
          height pushed the page's true bottom well past where the cart
          panel visibly ends, which read as unwanted trailing white space /
          extra scroll. Drop it there; History and mobile Add Purchase keep
          their normal clearance. */}
      <div id="purchases-view-container" className={`space-y-6 ${isPurchasesTabletUp && activeSubTab === 'till' ? '' : 'pb-8'}`}>
        
      {/* ── MOBILE HERO + TABS ── xl:hidden */}
      <div className="xl:hidden space-y-3">
        {/* Hero banner */}
        <div className="rounded-3xl overflow-hidden relative"
          style={{background: 'linear-gradient(135deg, #059669 0%, #047857 60%, #065f46 100%)'}}>
          <div className="absolute top-0 right-0 w-32 h-32 rounded-full opacity-10 -translate-y-6 translate-x-6" style={{background: 'white'}} />
          <div className="relative px-5 pt-5 pb-4">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-emerald-200 text-[11px] font-semibold uppercase tracking-widest mb-1">Purchase Orders</p>
                <p className="text-white font-black text-2xl leading-none">{purchases.length}</p>
                <p className="text-emerald-300 text-[11px] mt-1">total records</p>
              </div>
              <div className="w-12 h-12 rounded-2xl flex items-center justify-center" style={{background: 'rgba(255,255,255,0.15)'}}>
                <Truck className="w-6 h-6 text-white" />
              </div>
            </div>
            <div className="mobile-tablet-kpi-grid gap-2 mt-4">
              <div className="rounded-xl px-3 py-2" style={{background: 'rgba(255,255,255,0.12)'}}>
                <p className="text-emerald-300 text-[9px] font-bold uppercase tracking-wider">Delivered</p>
                <p className="text-white font-black text-[13px] mt-0.5">{purchases.filter(p => p.deliveryStatus === 'Full order delivered').length}</p>
              </div>
              <div className="rounded-xl px-3 py-2" style={{background: 'rgba(255,255,255,0.12)'}}>
                <p className="text-emerald-300 text-[9px] font-bold uppercase tracking-wider">Pending</p>
                <p className="text-white font-black text-[13px] mt-0.5">{purchases.filter(p => p.deliveryStatus === 'Pending').length}</p>
              </div>
              <div className="rounded-xl px-3 py-2" style={{background: 'rgba(255,255,255,0.12)'}}>
                <p className="text-emerald-300 text-[9px] font-bold uppercase tracking-wider">Unpaid</p>
                <p className="text-white font-black text-[13px] mt-0.5">{purchases.filter(p => p.totalAmount - p.amountPaid > 0).length}</p>
              </div>
            </div>
          </div>
        </div>

        {/* Native tab switcher */}
        <div className="flex bg-slate-100 p-1 rounded-2xl gap-1">
          <button
            data-orvix-tour-detail={activeSubTab === 'history' ? 'purchases-list:history' : undefined} onClick={() => setActiveSubTab('history')}
            className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl text-[12px] font-bold"
            style={{
              background: activeSubTab === 'history' ? '#059669' : 'transparent',
              color: activeSubTab === 'history' ? '#ffffff' : '#64748b',
              boxShadow: activeSubTab === 'history' ? '0 2px 8px rgba(5,150,105,0.3)' : 'none',
            }}
          >
            <ClipboardList className="w-4 h-4" />
            <span>History</span>
          </button>
          <button
            data-orvix-tour-point="purchases-list:add-purchase" data-orvix-tour-detail={activeSubTab === 'till' ? 'purchases-list:till' : undefined} onClick={() => setActiveSubTab('till')}
            className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl text-[12px] font-bold"
            style={{
              background: activeSubTab === 'till' ? '#059669' : 'transparent',
              color: activeSubTab === 'till' ? '#ffffff' : '#64748b',
              boxShadow: activeSubTab === 'till' ? '0 2px 8px rgba(5,150,105,0.3)' : 'none',
            }}
          >
            <Plus className="w-4 h-4" />
            <span>Add Purchase</span>
          </button>
        </div>
      </div>

      {/* ── DESKTOP HEADER — premium professional PC layout ── */}
      <div className="hidden xl:block space-y-5">

        {/* Top command bar */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-black text-slate-900 tracking-tight">
              {activeTenant.businessType === 'pharmacy' ? 'Pharmaceutical Procurement' : 'Purchase Orders'}
            </h1>
            <p className="text-sm text-slate-400 mt-0.5">
              {purchases.length} order{purchases.length !== 1 ? 's' : ''} · Supply Chain Management
            </p>
          </div>
          <button
            onClick={() => setActiveSubTab('till')}
            className="flex items-center gap-2 px-5 py-3 rounded-2xl text-sm font-bold text-white transition-all shadow-lg shadow-emerald-600/20"
            style={{background: 'linear-gradient(135deg, #059669 0%, #047857 100%)'}}
          >
            <Plus className="w-4 h-4" />
            <span>New Purchase</span>
          </button>
        </div>

        {/* KPI cards row — compact, horizontal, with accent bar */}
        <div className="mobile-tablet-kpi-grid gap-3" style={{ ['--desktop-kpi-columns' as any]: 'repeat(4, minmax(0, 1fr))' }}>
          {[
            {
              label: 'Total Purchased',
              value: `${currency}${Math.round(purchases.reduce((s,p) => s + p.totalAmount, 0)).toLocaleString()}`,
              sub: `${purchases.length} orders`,
              icon: <Package className="w-4 h-4" />,
              color: '#059669', iconBg: '#dcfce7', accent: '#059669',
            },
            {
              label: 'Amount Paid',
              value: `${currency}${Math.round(purchases.reduce((s,p) => s + p.amountPaid, 0)).toLocaleString()}`,
              sub: `${purchases.filter(p => p.totalAmount - p.amountPaid <= 0).length} fully paid`,
              icon: <CheckCircle className="w-4 h-4" />,
              color: '#2563eb', iconBg: '#dbeafe', accent: '#2563eb',
            },
            {
              label: 'Outstanding Due',
              value: `${currency}${Math.round(purchases.reduce((s,p) => s + Math.max(0, p.totalAmount - p.amountPaid), 0)).toLocaleString()}`,
              sub: `${purchases.filter(p => p.totalAmount - p.amountPaid > 0).length} unpaid`,
              icon: <AlertCircle className="w-4 h-4" />,
              color: '#d97706', iconBg: '#fef3c7', accent: '#d97706',
            },
            {
              label: 'Pending Delivery',
              value: `${purchases.filter(p => p.deliveryStatus !== 'Full order delivered').length}`,
              sub: `${purchases.filter(p => p.deliveryStatus === 'Full order delivered').length} delivered`,
              icon: <Truck className="w-4 h-4" />,
              color: '#7c3aed', iconBg: '#ede9fe', accent: '#7c3aed',
            },
          ].map((kpi, i) => (
            <div key={i} className="bg-white rounded-xl overflow-hidden flex items-stretch"
              style={{border: '1px solid #f1f5f9', boxShadow: '0 1px 6px rgba(0,0,0,0.05)'}}>
              {/* Left accent bar */}
              
              {/* Content */}
              <div className="flex items-center gap-3 px-3.5 py-3 flex-1 min-w-0">
                <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style={{background: kpi.iconBg, color: kpi.color}}>
                  {kpi.icon}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[9px] font-bold text-slate-400 uppercase tracking-wider truncate">{kpi.label}</p>
                  <p className="text-[15px] font-black text-slate-900 leading-tight truncate">{kpi.value}</p>
                  <p className="text-[9px] text-slate-400 truncate mt-0.5">{kpi.sub}</p>
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Tab navigation */}
        <div className="flex items-center gap-3">
          <div className="flex bg-white border border-slate-200 p-1 rounded-2xl gap-1 shadow-xs">
            <button data-orvix-tour-detail={activeSubTab === 'history' ? 'purchases-list:history' : undefined} onClick={() => setActiveSubTab('history')}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-bold transition-all"
              style={{
                background: activeSubTab === 'history' ? '#0f172a' : 'transparent',
                color: activeSubTab === 'history' ? '#ffffff' : '#64748b',
                boxShadow: activeSubTab === 'history' ? '0 2px 8px rgba(15,23,42,0.15)' : 'none',
              }}>
              <ClipboardList className="w-4 h-4" />
              <span>Purchase History</span>
              <span className="text-[9px] font-black px-1.5 py-0.5 rounded-full ml-1"
                style={{background: activeSubTab === 'history' ? 'rgba(255,255,255,0.2)' : '#f1f5f9', color: activeSubTab === 'history' ? '#fff' : '#64748b'}}>
                {purchases.length}
              </span>
            </button>
            <button data-orvix-tour-point="purchases-list:add-purchase" data-orvix-tour-detail={activeSubTab === 'till' ? 'purchases-list:till' : undefined} onClick={() => setActiveSubTab('till')}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-bold transition-all"
              style={{
                background: activeSubTab === 'till' ? '#059669' : 'transparent',
                color: activeSubTab === 'till' ? '#ffffff' : '#64748b',
                boxShadow: activeSubTab === 'till' ? '0 2px 8px rgba(5,150,105,0.25)' : 'none',
              }}>
              <Plus className="w-4 h-4" />
              <span>Add Purchase</span>
            </button>
          </div>
        </div>

      </div>
        {activeSubTab === 'history' ? (
          <div className="bg-white rounded-2xl overflow-hidden"
            style={{border: '1px solid #e2e8f0', boxShadow: '0 1px 8px rgba(0,0,0,0.06)'}}>
            
            {/* Table toolbar */}
            <div className="flex flex-col gap-3 px-4 py-4 border-b border-slate-100 bg-white sm:px-5 xl:flex-row xl:items-center xl:justify-between">
              {/* Row 1: title + count - own row on every breakpoint */}
              <div className="flex items-center gap-3 shrink-0">
                <h5 className="text-sm font-black text-slate-800 whitespace-nowrap">Purchase History</h5>
                <span className="text-[10px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full whitespace-nowrap">{filteredAndSortedPurchases.length} orders</span>
              </div>

              {/* Desktop (xl+): original single-row, inline native controls - unchanged. */}
              <div className="hidden xl:flex xl:items-center xl:gap-2">
                <div className="relative w-56">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input type="text" placeholder="Search supplier, item, ref..."
                    value={historySearch} onChange={e => setHistorySearch(e.target.value)}
                    className="bg-slate-50 border border-slate-200 rounded-xl text-xs pl-8 pr-3 py-2 text-slate-700 focus:outline-none focus:border-emerald-400 w-56" />
                </div>
                <div className="relative">
                  <select value={historyDestination} onChange={e => setHistoryDestination(e.target.value as any)}
                    className="appearance-none bg-slate-50 border border-slate-200 rounded-xl text-xs px-3 py-2 pr-7 text-slate-700 font-semibold focus:outline-none focus:border-emerald-400 cursor-pointer">
                    <option value="all">All Destinations</option>
                    <option value="shop">Shop</option>
                    <option value="store">Store</option>
                  </select>
                  <ChevronDown className="w-3 h-3 text-slate-400 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>
                <div className="relative">
                  <select value={historyPaymentStatus} onChange={e => setHistoryPaymentStatus(e.target.value as any)}
                    className="appearance-none bg-slate-50 border border-slate-200 rounded-xl text-xs px-3 py-2 pr-7 text-slate-700 font-semibold focus:outline-none focus:border-emerald-400 cursor-pointer">
                    <option value="all">All Payments</option>
                    <option value="paid">Paid in Full</option>
                    <option value="due">Credit Due</option>
                  </select>
                  <ChevronDown className="w-3 h-3 text-slate-400 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>
                <div className="relative">
                  <Calendar className="w-3 h-3 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <select value={historyDateFilter} onChange={e => setHistoryDateFilter(e.target.value as any)}
                    className="appearance-none bg-slate-50 border border-slate-200 rounded-xl text-xs pl-7 pr-7 py-2 text-slate-700 font-semibold focus:outline-none focus:border-emerald-400 cursor-pointer">
                    <option value="all">All Time</option>
                    <option value="today">Today</option>
                    <option value="7d">Last 7 Days</option>
                    <option value="30d">Last 30 Days</option>
                    <option value="this_month">This Month</option>
                  </select>
                  <ChevronDown className="w-3 h-3 text-slate-400 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>
                <div className="relative">
                  <ArrowUpDown className="w-3 h-3 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <select value={historySortBy} onChange={e => setHistorySortBy(e.target.value as any)}
                    className="appearance-none bg-slate-50 border border-slate-200 rounded-xl text-xs pl-7 pr-3 py-2 text-slate-700 font-semibold focus:outline-none focus:border-emerald-400 cursor-pointer">
                    <option value="date-desc">Newest First</option>
                    <option value="date-asc">Oldest First</option>
                    <option value="amount-desc">Highest Amount</option>
                    <option value="amount-asc">Lowest Amount</option>
                    <option value="supplier-asc">Supplier A–Z</option>
                  </select>
                </div>
              </div>

              {/* Mobile & tablet: search on its own full-width row, then all
                  four filters sharing one row via compact, truncating
                  ModernSelect pills (same portal-based sheet used by the
                  Branch Switcher) so long option text never breaks the row. */}
              <div className="flex flex-col gap-2 xl:hidden">
                <div className="relative w-full">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 z-10" />
                  <input type="text" data-orvix-tour-point="purchases-list:history" placeholder="Search purchases..."
                    value={historySearch} onChange={e => setHistorySearch(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl text-xs pl-8 pr-3 py-2.5 text-slate-700 focus:outline-none focus:border-emerald-400" />
                </div>
                <div className="flex flex-row flex-nowrap items-stretch gap-1.5 [&>*]:flex-1 [&>*]:basis-0 [&>*]:min-w-0">
                  <ModernSelect
                    title="Destination"
                    value={historyDestination}
                    onChange={value => setHistoryDestination(value as any)}
                    options={[
                      { value: 'all', label: 'All Destinations' },
                      { value: 'shop', label: 'Shop' },
                      { value: 'store', label: 'Store' },
                    ]}
                    buttonClassName="!min-h-[38px] !px-2 !text-[10.5px] !bg-slate-50"
                  />
                  <ModernSelect
                    title="Payment"
                    value={historyPaymentStatus}
                    onChange={value => setHistoryPaymentStatus(value as any)}
                    options={[
                      { value: 'all', label: 'All Payments' },
                      { value: 'paid', label: 'Paid in Full' },
                      { value: 'due', label: 'Credit Due' },
                    ]}
                    buttonClassName="!min-h-[38px] !px-2 !text-[10.5px] !bg-slate-50"
                  />
                  <ModernSelect
                    title="Sort By"
                    value={historySortBy}
                    onChange={value => setHistorySortBy(value as any)}
                    options={[
                      { value: 'date-desc', label: 'Newest First' },
                      { value: 'date-asc', label: 'Oldest First' },
                      { value: 'amount-desc', label: 'Highest Amount' },
                      { value: 'amount-asc', label: 'Lowest Amount' },
                      { value: 'supplier-asc', label: 'Supplier A-Z' },
                    ]}
                    buttonClassName="!min-h-[38px] !px-2 !text-[10.5px] !bg-slate-50"
                  />
                  <ModernSelect
                    title="Date Range"
                    value={historyDateFilter}
                    onChange={value => setHistoryDateFilter(value as any)}
                    options={[
                      { value: 'all', label: 'All Time' },
                      { value: 'today', label: 'Today' },
                      { value: '7d', label: 'Last 7 Days' },
                      { value: '30d', label: 'Last 30 Days' },
                      { value: 'this_month', label: 'This Month' },
                    ]}
                    buttonClassName="!min-h-[38px] !px-2 !text-[10.5px] !bg-slate-50"
                  />
                </div>
              </div>
            </div>

            {/* Table / Empty States */}
            {purchases.length === 0 ? (
              <div className="p-16 text-center space-y-3">
                <div className="w-12 h-12 bg-slate-100 rounded-2xl flex items-center justify-center mx-auto text-slate-400 border border-slate-200">
                  <FileSpreadsheet className="w-6 h-6" />
                </div>
                <h6 className="font-bold text-slate-700 text-sm">No Purchases Recorded Yet</h6>
                <p className="text-slate-400 max-w-sm mx-auto text-xs font-sans">
                  Record your first supplier purchase to start tracking inventory costs and stock restocking history.
                </p>
                <button
                  onClick={() => setActiveSubTab('till')}
                  className="inline-flex items-center space-x-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold uppercase cursor-pointer transition-all mt-2"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Purchase</span>
                </button>
              </div>
            ) : filteredAndSortedPurchases.length === 0 ? (
              <div className="p-16 text-center space-y-3">
                <div className="w-12 h-12 bg-slate-100 rounded-2xl flex items-center justify-center mx-auto border border-slate-200">
                  <Search className="w-6 h-6 text-slate-500" />
                </div>
                <h6 className="font-bold text-slate-700 text-sm">No Matches Found</h6>
                <p className="text-slate-455 max-w-sm mx-auto text-xs font-sans">
                  No purchases matched the active filters.
                </p>
                <button
                  onClick={resetFilters}
                  className="inline-flex items-center space-x-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold uppercase cursor-pointer transition-all mt-2"
                >
                  <span>Reset Filters</span>
                </button>
              </div>
            ) : (
              <>
                {/* Desktop Table */}
                <div className="hidden xl:block overflow-x-auto">
                  <table className="w-full text-left" id="purchases-table">
                    <thead>
                      <tr className="border-b border-slate-100">
                        <th className="py-3 px-4 text-[10px] font-black text-slate-400 uppercase tracking-wider">Date</th>
                        <th className="py-3 px-4 text-[10px] font-black text-slate-400 uppercase tracking-wider">Supplier</th>
                        <th className="py-3 px-4 text-[10px] font-black text-slate-400 uppercase tracking-wider">Items</th>
                        <th className="py-3 px-4 text-[10px] font-black text-slate-400 uppercase tracking-wider">Destination</th>
                        <th className="py-3 px-4 text-[10px] font-black text-slate-400 uppercase tracking-wider text-right">Total</th>
                        <th className="py-3 px-4 text-[10px] font-black text-slate-400 uppercase tracking-wider text-right">Paid</th>
                        <th className="py-3 px-4 text-[10px] font-black text-slate-400 uppercase tracking-wider text-right">Due</th>
                        <th className="py-3 px-4 text-[10px] font-black text-slate-400 uppercase tracking-wider text-center">Delivery</th>
                        <th className="py-3 px-4 text-[10px] font-black text-slate-400 uppercase tracking-wider text-center">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredAndSortedPurchases.map(pc => {
                        const diffSum = pc.totalAmount - pc.amountPaid;
                        const isPaid = diffSum <= 0;
                        const isDelivered = pc.deliveryStatus === 'Full order delivered';
                        const isPartial = pc.deliveryStatus === 'Partial';
                        return (
                          <tr key={pc.id} className="border-b border-slate-50 hover:bg-slate-50/60 transition-colors group">
                            {/* Date */}
                            <td className="py-3.5 px-4 whitespace-nowrap">
                              <p className="text-[11px] font-mono text-slate-600">{new Date(pc.timestamp).toLocaleDateString([], {day:'numeric',month:'short',year:'numeric'})}</p>
                              <p className="text-[10px] text-slate-400 font-mono mt-0.5">{new Date(pc.timestamp).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</p>
                            </td>
                            {/* Supplier */}
                            <td className="py-3.5 px-4">
                              <div className="flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-lg flex items-center justify-center text-white text-[11px] font-black shrink-0"
                                  style={{background: isPaid ? 'linear-gradient(135deg,#059669,#047857)' : 'linear-gradient(135deg,#d97706,#b45309)'}}>
                                  {pc.supplierName.charAt(0).toUpperCase()}
                                </div>
                                <div>
                                  <p translate="no" className="text-[12px] font-bold text-slate-800">{pc.supplierName}</p>
                                  <p translate="no" className="text-[10px] text-slate-400 font-mono">{pc.id}</p>
                                </div>
                              </div>
                            </td>
                            {/* Items */}
                            <td className="py-3.5 px-4 max-w-[160px]">
                              <p className="text-[11px] font-bold text-slate-700">{(pc.items || []).length} item{(pc.items || []).length !== 1 ? 's' : ''}</p>
                              <p className="text-[10px] text-slate-400 truncate">{(pc.items || []).slice(0,2).map(i => i.productName).join(', ')}{(pc.items || []).length > 2 ? ` +${(pc.items || []).length-2}` : ''}</p>
                            </td>
                            {/* Target */}
                            <td className="py-3.5 px-4">
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-1 rounded-lg"
                                style={{background: pc.destination === 'shop' ? '#eff6ff' : '#fef3c7', color: pc.destination === 'shop' ? '#1d4ed8' : '#d97706'}}>
                                {pc.destination === 'shop' ? <Store className="w-3 h-3" /> : <Archive className="w-3 h-3" />}
                                {pc.destination === 'shop' ? 'Shop' : 'Store'}
                              </span>
                            </td>
                            {/* Total */}
                            <td className="py-3.5 px-4 text-right whitespace-nowrap">
                              <p className="font-black text-[13px] text-slate-800 font-mono">{currency}{Math.round(pc.totalAmount).toLocaleString()}</p>
                              {(pc.discount && pc.discount > 0) && <p className="text-[9px] text-amber-600">-{pc.discountType === 'percentage' ? `${pc.discount}%` : `${currency}${pc.discount}`}</p>}
                            </td>
                            {/* Paid */}
                            <td className="py-3.5 px-4 text-right whitespace-nowrap">
                              <p className="font-bold text-[12px] text-emerald-600 font-mono">{currency}{Math.round(pc.amountPaid).toLocaleString()}</p>
                            </td>
                            {/* Due */}
                            <td className="py-3.5 px-4 text-right whitespace-nowrap">
                              {diffSum > 0
                                ? <span className="font-bold text-[12px] text-amber-600 font-mono">{currency}{Math.round(diffSum).toLocaleString()}</span>
                                : <span className="text-slate-300 text-[11px] font-mono">—</span>
                              }
                            </td>
                            {/* Delivery */}
                            <td className="py-3.5 px-4 text-center">
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2.5 py-1 rounded-full"
                                style={{
                                  background: isDelivered ? '#f0fdf4' : isPartial ? '#fffbeb' : '#f8fafc',
                                  color: isDelivered ? '#059669' : isPartial ? '#d97706' : '#64748b',
                                }}>
                                {isDelivered ? <CheckCircle className="w-3 h-3" /> : <AlertCircle className="w-3 h-3" />}
                                {isDelivered ? 'Delivered' : isPartial ? 'Partial' : 'Pending'}
                              </span>
                            </td>
                            {/* Actions */}
                            <td className="py-3.5 px-4 text-center relative">
                              <div className="relative inline-block">
                                <button
                                  onClick={() => setOpenMenuId(openMenuId === pc.id ? null : pc.id)}
                                  aria-label="Purchase actions"
                                  className="flex items-center justify-center w-8 h-8 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition-colors"
                                >
                                  <MoreVertical className="w-4 h-4" />
                                </button>
                                {openMenuId === pc.id && (
                                  <>
                                    <div className="fixed inset-0 z-[60]" onClick={() => setOpenMenuId(null)} />
                                    <div className="absolute right-0 top-full mt-1 z-[70] bg-white border border-slate-100 rounded-2xl shadow-2xl w-44 max-w-[calc(100vw-2rem)] py-1.5 overflow-hidden"
                                      style={{boxShadow:'0 8px 32px rgba(0,0,0,0.12),0 0 0 1px rgba(0,0,0,0.04)'}}>
                                      <button onClick={() => { setOpenMenuId(null); setViewPurchase(pc); }}
                                        className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">
                                        <Eye className="w-3.5 h-3.5 text-emerald-500 shrink-0" /> View Details
                                      </button>
                                      {pc.totalAmount > pc.amountPaid && <button onClick={() => { setOpenMenuId(null); setPaymentPurchase(pc); }}
                                        className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-50">
                                        <DollarSign className="w-3.5 h-3.5 shrink-0" /> Add Payment
                                      </button>}
                                      <button onClick={() => { setOpenMenuId(null); openEditPurchase(pc); }}
                                        className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">
                                        <Pencil className="w-3.5 h-3.5 text-blue-500 shrink-0" /> Edit Purchase
                                      </button>
                                      <div className="h-px bg-slate-100 mx-3 my-1" />
                                      <button onClick={() => { setOpenMenuId(null); setDeletePurchaseId(pc.id); }}
                                        className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-[11px] font-bold text-rose-600 hover:bg-rose-50">
                                        <Trash2 className="w-3.5 h-3.5 shrink-0" /> Delete
                                      </button>
                                    </div>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>

                  {filteredAndSortedPurchases.length === 0 && (
                    <div className="py-20 text-center">
                      <div className="w-14 h-14 bg-slate-50 rounded-2xl flex items-center justify-center mx-auto mb-3">
                        <FileSpreadsheet className="w-6 h-6 text-slate-300" />
                      </div>
                      <p className="font-bold text-slate-600 text-sm">No purchases found</p>
                      <p className="text-xs text-slate-400 mt-1">Try adjusting your filters or add a new purchase.</p>
                    </div>
                  )}
                </div>

                {/* ── MOBILE CARDS — premium redesign ── */}
                <div className="xl:hidden space-y-3 p-3 pb-[calc(80px+env(safe-area-inset-bottom))]">
                  {filteredAndSortedPurchases.map((pc) => {
                    const diff = pc.totalAmount - pc.amountPaid;
                    const isPaid = diff <= 0;
                    const isDelivered = pc.deliveryStatus === 'Full order delivered';
                    const isPartial = pc.deliveryStatus === 'Partial';
                    const gradientBar = isPaid && isDelivered
                      ? 'linear-gradient(90deg,#10b981,#34d399)'
                      : isPaid ? 'linear-gradient(90deg,#3b82f6,#60a5fa)'
                      : !isPaid ? 'linear-gradient(90deg,#f59e0b,#fbbf24)'
                      : 'linear-gradient(90deg,#e2e8f0,#cbd5e1)';
                    const avatarGrad = isPaid && isDelivered
                      ? 'linear-gradient(135deg,#10b981,#059669)'
                      : isPaid ? 'linear-gradient(135deg,#3b82f6,#2563eb)'
                      : !isPaid ? 'linear-gradient(135deg,#f59e0b,#d97706)'
                      : 'linear-gradient(135deg,#94a3b8,#64748b)';
                    return (
                      <div
                        key={pc.id}
                        className="relative overflow-hidden rounded-2xl active:scale-[0.98] cursor-pointer select-none"
                        style={{background:'#ffffff',border:'1px solid #e2e8f0',boxShadow:'0 2px 16px rgba(0,0,0,0.07),0 1px 4px rgba(0,0,0,0.04)'}}
                        onClick={() => setMobilePurchaseMenu(pc)}
                      >
                        {/* Status gradient top bar */}
                        <div className="h-[3px] w-full" style={{background: gradientBar}} />

                        <div className="p-4">
                          {/* Row 1: avatar + supplier + amount */}
                          <div className="flex items-center gap-3">
                            <div className="w-11 h-11 rounded-xl shrink-0 flex items-center justify-center font-black text-[15px] text-white shadow-sm"
                              style={{background: avatarGrad}}>
                              {pc.supplierName.charAt(0).toUpperCase()}
                            </div>
                            <div className="flex-1 min-w-0">
                              <p translate="no" className="font-extrabold text-slate-900 text-[14px] leading-tight truncate">{pc.supplierName}</p>
                              <p className="text-[10px] text-slate-400 font-mono mt-0.5">
                                {new Date(pc.timestamp).toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'})} · {(pc.items || []).length} item{(pc.items || []).length!==1?'s':''} · {pc.destination==='shop'?'🏪':'📦'}
                              </p>
                            </div>
                            <div className="text-right shrink-0">
                              <p className="font-black text-[16px] text-slate-900 font-mono leading-none">{currency}{Math.round(pc.totalAmount).toLocaleString()}</p>
                              {diff > 0
                                ? <p className="text-[10px] font-bold text-amber-500 mt-0.5">Due {currency}{Math.round(diff).toLocaleString()}</p>
                                : <p className="text-[10px] font-bold text-emerald-500 mt-0.5">✓ Paid</p>
                              }
                            </div>
                          </div>

                          {/* Item pills */}
                          {(pc.items || []).length > 0 && (
                            <div className="flex flex-wrap gap-1 mt-3">
                              {(pc.items || []).slice(0, 3).map((item, i) => (
                                <span key={i} className="text-[9px] font-semibold bg-slate-50 border border-slate-100 text-slate-500 px-2 py-0.5 rounded-full">
                                  {item.productName} ×{item.qty}
                                </span>
                              ))}
                              {(pc.items || []).length > 3 && <span className="text-[9px] text-slate-400 px-1 py-0.5">+{(pc.items || []).length-3} more</span>}
                            </div>
                          )}

                          {/* Status row */}
                          <div className="flex items-center justify-between mt-3 pt-3 border-t border-slate-50">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10px] font-bold px-2.5 py-1 rounded-full" style={{background:isPaid?'#f0fdf4':'#fffbeb',color:isPaid?'#059669':'#d97706'}}>
                                {isPaid ? '✓ Paid' : 'Credit Due'}
                              </span>
                              <span className="text-[10px] font-bold px-2.5 py-1 rounded-full" style={{background:isDelivered?'#f0fdf4':isPartial?'#fffbeb':'#f8fafc',color:isDelivered?'#059669':isPartial?'#d97706':'#64748b'}}>
                                {isDelivered ? '📦 Delivered' : isPartial ? '⚡ Partial' : '⏳ Pending'}
                              </span>
                            </div>
                            <span className="text-[9px] text-slate-300 font-medium">Tap ›</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* ── MOBILE PURCHASE ACTION SHEET ── */}
                <AnimatePresence>
                  {mobilePurchaseMenu && (
                    <>
                      <motion.div
                        initial={{opacity: 0}} animate={{opacity: 1}} exit={{opacity: 0}}
                        className="xl:hidden fixed inset-0 z-[200] bg-slate-900/40"
                        onClick={() => setMobilePurchaseMenu(null)}
                      />
                      <motion.div
                        initial={{y: '100%'}} animate={{y: 0}} exit={{y: '100%'}}
                        transition={{type: 'tween', duration: 0.22, ease: [0.32, 0.72, 0, 1]}}
                        className="xl:hidden fixed left-0 right-0 max-w-lg mx-auto bg-white rounded-t-[28px] z-[210] overflow-hidden"
                        style={{bottom: 'calc(56px + env(safe-area-inset-bottom))', maxHeight: '75dvh', boxShadow: 'none'}}
                        onClick={e => e.stopPropagation()}
                      >
                        {/* Handle */}
                        <div className="flex justify-center pt-3 pb-1">
                          <div className="w-10 h-1 bg-slate-200 rounded-full" />
                        </div>

                        {/* Header */}
                        <div className="px-5 pt-2 pb-4 border-b border-slate-100">
                          <div className="flex items-center justify-between">
                            <div>
                              <p translate="no" className="font-extrabold text-slate-900 text-[15px]">{mobilePurchaseMenu.supplierName}</p>
                              <p className="text-[11px] text-slate-400 font-mono mt-0.5">
                                {mobilePurchaseMenu.id} · {new Date(mobilePurchaseMenu.timestamp).toLocaleDateString([], {month:'short', day:'numeric', year:'numeric'})}
                              </p>
                            </div>
                            <div className="text-right">
                              <p className="font-black text-[16px] font-mono" style={{color: '#059669'}}>{currency}{Math.round(mobilePurchaseMenu.totalAmount).toLocaleString()}</p>
                              {mobilePurchaseMenu.totalAmount - mobilePurchaseMenu.amountPaid > 0 && (
                                <p className="text-[10px] font-bold text-amber-600">Due {currency}{Math.round(mobilePurchaseMenu.totalAmount - mobilePurchaseMenu.amountPaid).toLocaleString()}</p>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Actions */}
                        <div className="p-4 space-y-2.5">
                          {/* View */}
                          <button type="button"
                            onClick={() => { setViewPurchase(mobilePurchaseMenu); setMobilePurchaseMenu(null); }}
                            className="w-full h-14 flex items-center gap-4 px-4 rounded-2xl text-left active:bg-slate-50"
                            style={{border: '1px solid #f1f5f9', background: '#fff'}}
                          >
                            <div className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0" style={{background: '#f0fdf4'}}>
                              <Eye className="w-5 h-5" style={{color: '#059669'}} />
                            </div>
                            <div>
                              <p className="text-[14px] font-bold text-slate-800">View Details</p>
                              <p className="text-[10px] text-slate-400 mt-0.5">See full purchase information</p>
                            </div>
                          </button>

                          {mobilePurchaseMenu.totalAmount > mobilePurchaseMenu.amountPaid && <button type="button"
                            onClick={() => { setPaymentPurchase(mobilePurchaseMenu); setMobilePurchaseMenu(null); }}
                            className="w-full h-14 flex items-center gap-4 px-4 rounded-2xl text-left text-emerald-700 border border-emerald-100 bg-emerald-50">
                            <DollarSign className="w-5 h-5" /> <span className="text-sm font-bold">Add Payment</span>
                          </button>}

                          {/* Edit */}
                          <button type="button"
                            onClick={() => { openEditPurchase(mobilePurchaseMenu); setMobilePurchaseMenu(null); }}
                            className="w-full h-14 flex items-center gap-4 px-4 rounded-2xl text-left active:bg-slate-50"
                            style={{border: '1px solid #f1f5f9', background: '#fff'}}
                          >
                            <div className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0" style={{background: '#eff6ff'}}>
                              <Pencil className="w-5 h-5" style={{color: '#2563eb'}} />
                            </div>
                            <div>
                              <p className="text-[14px] font-bold text-slate-800">Edit Purchase</p>
                              <p className="text-[10px] text-slate-400 mt-0.5">Update purchase items or delivery status</p>
                            </div>
                          </button>

                          {/* Divider */}
                          <div className="h-px bg-slate-100 mx-1" />

                          {/* Delete */}
                          <button type="button"
                            onClick={() => { setDeletePurchaseId(mobilePurchaseMenu.id); setMobilePurchaseMenu(null); }}
                            className="w-full h-14 flex items-center gap-4 px-4 rounded-2xl text-left active:bg-red-50"
                            style={{border: '1px solid #fff1f2', background: '#fff'}}
                          >
                            <div className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0 bg-red-50">
                              <Trash2 className="w-5 h-5 text-red-500" />
                            </div>
                            <div>
                              <p className="text-[14px] font-bold text-red-600">Delete Purchase</p>
                              <p className="text-[10px] text-slate-400 mt-0.5">Remove this record permanently</p>
                            </div>
                          </button>
                        </div>
                      </motion.div>
                    </>
                  )}
                </AnimatePresence>
              </>
            )}
          </div>

        ) : (
          /* ── ADD PURCHASE TAB ─────────────────────────────────────────── */
          <div inert={isTourDemo || undefined} className={`gap-6 purchases-tablet-split-grid ${isPurchasesTabletUp ? '' : 'pb-4'}`}>

            {/* Left panel: Product List — hidden on mobile (use search in cart) */}
            <div
              className="block bg-white border border-slate-200 rounded-3xl p-4 sm:p-6 space-y-5 shadow-xs purchases-tablet-catalog-col"
              style={isPurchasesTabletUp && purchasesCartHeight ? { height: purchasesCartHeight } : undefined}
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 shrink-0">
                <div>
                  <h5 className="font-black text-slate-800 text-sm font-sans">Product List</h5>
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest font-mono">Select items to procure</p>
                </div>

                {/* Search bar */}
                <div className="relative w-full sm:max-w-xs">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input 
                    type="text"
                    data-orvix-tour-point="purchases-list:till" placeholder="Scan barcode, code, or name..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="w-full bg-slate-100 border border-slate-200 px-3 py-2.5 text-xs rounded-xl focus:outline-none focus:border-emerald-500 focus:bg-white pl-9 text-slate-800 font-sans"
                  />
                </div>
              </div>

              {/* Product cards */}
              <div className="gap-3 max-h-[950px] overflow-y-auto pr-1 purchases-product-grid">
                {filteredProducts.map(prod => (
                  <motion.div
                    key={prod.id}
                    onClick={() => handleAddToCart(prod)}
                    animate={justAddedProductId === prod.id ? { scale: [1, 1.045, 1] } : { scale: 1 }}
                    transition={{ duration: 0.32, ease: 'easeOut' }}
                    className={`border bg-slate-50/50 hover:bg-emerald-50/20 p-4 rounded-2xl xl:h-60 flex flex-col justify-between space-y-3 cursor-pointer transition-colors hover:shadow-sm group ${
                      justAddedProductId === prod.id ? 'border-emerald-400 shadow-sm' : 'border-slate-200 hover:border-emerald-400'
                    }`}
                  >
                    <div className="h-28 rounded-xl bg-white border border-slate-100 flex items-center justify-center overflow-hidden">
                      {prod.image ? (
                        <CachedImage src={prod.image} alt={prod.name} className="h-full w-full object-contain p-2" />
                      ) : (
                        <Package className="h-9 w-9 text-slate-200" />
                      )}
                    </div>
                    <div className="space-y-1">
                      <div className="flex flex-col gap-1">
                        <span translate="no" className="inline-block self-start max-w-full truncate text-[9px] font-mono tracking-wider font-extrabold bg-slate-200/60 px-2 py-0.5 rounded text-slate-500">
                          {prod.sku}
                        </span>
                        <span className="text-[9.5px] font-bold text-slate-400 font-mono">
                          Stock: {formatProductQuantity(prod.stockQty, prod)}
                        </span>
                      </div>
                      <h6 translate="no" className="text-xs font-bold text-slate-800 line-clamp-2 leading-tight group-hover:text-emerald-700">{prod.name}</h6>
                    </div>
                    <div className="flex justify-between items-center border-t border-slate-100 pt-2 text-[11px]">
                      <div>
                        <span className="text-slate-400">Cost: </span>
                        <span className="font-bold text-slate-700 font-mono">{currency}{prod.costPrice.toLocaleString()}</span>
                      </div>
                      <div className="relative text-emerald-600 bg-emerald-50 font-black p-1 rounded-lg overflow-hidden">
                        <AnimatePresence mode="wait" initial={false}>
                          {justAddedProductId === prod.id ? (
                            <motion.div
                              key="added"
                              initial={{ scale: 0.4, opacity: 0 }}
                              animate={{ scale: 1, opacity: 1 }}
                              exit={{ scale: 0.4, opacity: 0 }}
                              transition={{ duration: 0.22, ease: 'easeOut' }}
                            >
                              <CheckCircle className="w-3.5 h-3.5" />
                            </motion.div>
                          ) : (
                            <motion.div
                              key="plus"
                              initial={{ scale: 0.4, opacity: 0 }}
                              animate={{ scale: 1, opacity: 1 }}
                              exit={{ scale: 0.4, opacity: 0 }}
                              transition={{ duration: 0.18, ease: 'easeOut' }}
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>
                    </div>
                  </motion.div>
                ))}

                {filteredProducts.length === 0 && (
                  <div className="col-span-2 text-center p-12 space-y-2 text-slate-500 text-xs">
                    <Package className="w-8 h-8 mx-auto text-slate-300" />
                    <p className="font-bold">No products matched</p>
                  </div>
                )}
              </div>
            </div>

            {/* Right panel: Cart & Order Metadata — full width on mobile */}
            <div ref={purchasesCartColRef} className="bg-white border border-slate-200 rounded-3xl p-4 sm:p-6 space-y-5 shadow-xs purchases-tablet-cart-col">

              {/* Purchase Entry Date / backdate — same pattern as DashboardPOS.tsx's
                  Sale Entry Date picker, so a purchase can be recorded against the
                  day it actually happened instead of always "now". */}
              <div className="rounded-xl bg-amber-50/50 border border-amber-100 p-3 flex items-center justify-between text-xs gap-3 font-sans">
                <div className="flex items-center space-x-1.5 text-amber-800 font-medium">
                  <Calendar className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span className="font-bold text-slate-705">Purchase Entry Date:</span>
                </div>
                <input
                  type="date"
                  data-orvix-tour-point="purchases-list:date" value={purchaseDate}
                  onChange={(e) => setPurchaseDate(e.target.value)}
                  className="px-2 py-1 bg-white border border-slate-200 rounded-lg outline-none text-xs font-bold font-mono text-slate-800 focus:ring-1 focus:ring-emerald-500 cursor-pointer"
                />
              </div>

              {/* Supplier & Destination */}
              <div className="space-y-3 border-b border-slate-200 pb-4">
                <h5 className="font-extrabold text-slate-800 text-sm">Supplier & Destination</h5>
                
                <div className="space-y-3.5">
                  <div className="space-y-1">
                    <label className="text-[9.5px] font-black text-slate-400 uppercase tracking-widest block font-mono">Vendor / Supplier</label>
                    <select
                      data-orvix-tour-point="purchases-list:supplier" value={selectedSupplierId}
                      onChange={(e) => setSelectedSupplierId(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-200 focus:border-emerald-500 text-xs px-3 py-2.5 rounded-xl text-slate-800 font-bold outline-none cursor-pointer"
                    >
                      {availableSuppliers.map(sup => (
                        <option key={sup.id} value={sup.id}>
                          {sup.name} ({sup.contactPerson})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div id="restock-destination" data-orvix-tour-point="purchases-list:destination" className="space-y-1">
                    <label className="text-[9.5px] font-black text-slate-400 uppercase tracking-widest block font-mono">Stock Destination</label>
                    <div className="gap-2 purchases-destination-grid">
                      <button
                        type="button"
                        onClick={() => setDestination('shop')}
                        className={`py-2.5 rounded-xl text-xs font-bold font-mono uppercase border cursor-pointer flex items-center justify-center gap-1.5 transition-all ${
                          destination === 'shop'
                            ? 'border-sky-500 bg-sky-50 text-sky-700'
                            : 'border-slate-200 text-slate-550 hover:bg-slate-50'
                        }`}
                      >
                        <Store className="w-4 h-4" />
                        <span>Shop</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDestination('store')}
                        className={`py-2.5 rounded-xl text-xs font-bold font-mono uppercase border cursor-pointer flex items-center justify-center gap-1.5 transition-all ${
                          destination === 'store'
                            ? 'border-amber-500 bg-amber-50 text-amber-700'
                            : 'border-slate-200 text-slate-555 hover:bg-slate-50'
                        }`}
                      >
                        <Archive className="w-4 h-4" />
                        <span>Store Room</span>
                      </button>
                    </div>
                  </div>

                </div>
              </div>

              {/* Cart */}
              <div className="space-y-3.5">
                <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5">
                  <Search className="w-4 h-4 text-slate-400 shrink-0" />
                  <input
                    type="text"
                    data-orvix-tour-point="purchases-list:till" placeholder="Search & add product to cart..."
                    className="flex-1 bg-transparent border-none outline-none text-xs text-slate-700 placeholder-slate-400"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                  />
                  <button type="button" className="flex items-center gap-1 text-[10px] font-bold text-emerald-600 bg-emerald-50 border border-emerald-100 px-2 py-1 rounded-lg whitespace-nowrap">
                    <ScanBarcode className="w-3.5 h-3.5" /> Scan
                  </button>
                </div>
                {/* On mobile: show inline product search results */}
                {searchTerm && filteredProducts.length > 0 && (
                  <div className="sm:hidden space-y-1.5 border border-emerald-100 rounded-xl bg-emerald-50/30 p-2">
                    <p className="text-[10px] font-black text-emerald-700 uppercase tracking-widest px-1">Tap to add</p>
                    {filteredProducts.slice(0, 5).map(prod => (
                      <button
                        key={prod.id}
                        type="button"
                        onClick={() => { handleAddToCart(prod); setSearchTerm(''); }}
                        className="w-full flex items-center justify-between px-3 py-2 bg-white rounded-lg border border-slate-100 text-left"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="h-9 w-9 shrink-0 rounded-lg bg-slate-50 border border-slate-100 flex items-center justify-center overflow-hidden">
                            {prod.image ? (
                              <CachedImage src={prod.image} alt={prod.name} className="h-full w-full object-contain" />
                            ) : (
                              <Package className="h-4 w-4 text-slate-300" />
                            )}
                          </span>
                          <span translate="no" className="text-xs font-semibold text-slate-800 truncate">{prod.name}</span>
                        </span>
                        <span className="text-[10px] font-bold text-emerald-600 ml-2 shrink-0">+ Add</span>
                      </button>
                    ))}
                  </div>
                )}

                <h6 data-orvix-tour-point="purchases-list:items" className="text-[10.5px] font-black uppercase tracking-wider text-slate-500 font-mono flex items-center justify-between">
                  <span>Purchased Items ({cart.length})</span>
                  {cart.length > 0 && <span className="text-emerald-600">{currency}{cart.reduce((s,i) => s + (Number(i.costPrice) || 0) * i.qty, 0).toLocaleString()}</span>}
                </h6>
                
                {cart.length === 0 ? (
                  <div className="py-10 border-2 border-dashed border-slate-200 rounded-2xl text-center text-xs text-slate-400 space-y-1">
                    <ClipboardList className="w-7 h-7 mx-auto text-slate-300" />
                    <p className="font-bold">Cart is empty</p>
                    <p className="text-[10px] text-slate-400 font-sans sm:hidden">Search a product above to add it</p>
                    <p className="text-[10px] text-slate-400 font-sans hidden sm:block">Click products on the left to add them</p>
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[320px] sm:max-h-[220px] overflow-y-auto pr-1">
                    {cart.map(item => (
                      <div key={item.product.id} className="p-2.5 bg-slate-50 border border-slate-200/80 rounded-xl space-y-1.5">
                        <div className="flex justify-between items-start gap-2">
                          <span translate="no" className="font-bold text-xs text-slate-800 line-clamp-1">{item.product.name}</span>
                          <button
                            type="button"
                            onClick={() => handleUpdateQty(item.product.id, 0)}
                            className="text-slate-400 hover:text-red-500 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        {(() => {
                          const levels = getPurchaseUnitLevels(item.product);
                          if (levels.length === 0) return null;
                          return (
                            <div className="flex items-center gap-1.5">
                              <span className="text-slate-400 text-[10px] font-black font-mono">BUYING AS:</span>
                              <ModernSelect
                                title="Buying as"
                                value={item.unitLevelId}
                                onChange={(value) => handleUpdateUnitLevel(item.product.id, value)}
                                options={[
                                  { value: 'base', label: getBaseUnitLabel(item.product) },
                                  ...levels.map(level => ({ value: level.id, label: level.label })),
                                ]}
                                buttonClassName="!min-h-[24px] !px-2 !text-[10px] !bg-white"
                              />
                            </div>
                          );
                        })()}
                        {item.product.trackExpiry && (
                          <div className="flex items-center gap-1.5">
                            <span className="text-slate-400 text-[10px] font-black font-mono">EXPIRY DATE:</span>
                            <input
                              type="date"
                              value={item.expiryDate || ''}
                              onChange={(e) => handleUpdateExpiryDate(item.product.id, e.target.value)}
                              className="bg-white border border-slate-250 rounded-lg px-2 py-0.5 text-[10px] font-mono text-slate-800 focus:outline-none focus:border-emerald-400"
                            />
                          </div>
                        )}
                        <div className="flex items-center justify-between gap-4 pt-1 border-t border-slate-200/60 font-mono text-xs">
                          <div className="flex items-center space-x-1">
                            <span className="text-slate-400 text-[10px] font-black">
                              COST/{item.unitLevelId === 'base' ? getBaseUnitLabel(item.product) : (getPurchaseUnitLevels(item.product).find(level => level.id === item.unitLevelId)?.label || getBaseUnitLabel(item.product))}:
                            </span>
                            <div className="flex items-center bg-white border border-slate-250 rounded-lg px-2 py-0.5">
                              <span className="text-slate-500 font-bold text-[10px]">{currency}</span>
                              <input
                                type="number" min="0" value={item.costPrice}
                                onChange={(e) => handleUpdateCostPrice(item.product.id, e.target.value === '' ? '' : Number(e.target.value))}
                                className="w-16 bg-transparent text-slate-800 font-black focus:outline-none focus:ring-0 text-right border-0 text-xs py-0.5"
                                placeholder="Cost"
                              />
                            </div>
                          </div>
                          <div className="flex items-center space-x-1 bg-white border border-slate-200 rounded-lg px-1 py-0.5 shadow-2xs">
                            <button type="button" onClick={() => handleUpdateQty(item.product.id, item.qty - 1)} className="p-1 text-slate-500 hover:text-slate-800 cursor-pointer">
                              <Minus className="w-3 h-3" />
                            </button>
                            <span className="w-6 text-center font-extrabold text-slate-800 text-xs">{item.qty}</span>
                            <button type="button" onClick={() => handleUpdateQty(item.product.id, item.qty + 1)} className="p-1 text-slate-550 hover:text-slate-800 cursor-pointer">
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                        <div className="text-right text-[10.5px] font-mono text-slate-505 pt-0.5">
                          <span>Total: </span>
                          <span className="font-black text-slate-705">{currency}{((Number(item.costPrice) || 0) * item.qty).toLocaleString()}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Purchase adjustments follow the cart so the form reads in
                  the same order as the purchase being assembled. */}
              <div className="purchases-discount-delivery-grid gap-3 border-t border-slate-200 pt-4">
                <div className="space-y-1.5">
                  <label className="text-[9.5px] font-black text-slate-400 uppercase tracking-widest block font-mono">Supplier Discount</label>
                  <div className="flex items-stretch rounded-2xl bg-slate-50 border border-slate-200 shadow-xs overflow-hidden focus-within:border-emerald-400 transition-colors">
                    <div className="relative shrink-0">
                      <select
                        value={purchaseDiscountType}
                        onChange={(e) => { setPurchaseDiscountType(e.target.value as any); setPurchaseDiscount(0); }}
                        className="appearance-none h-full bg-slate-100 border-r border-slate-200 pl-2.5 pr-6 text-xs font-bold cursor-pointer focus:outline-none"
                      >
                        <option value="percentage">%</option>
                        <option value="cash">{currency}</option>
                      </select>
                      <ChevronDown className="w-3 h-3 text-slate-400 absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>
                    <input
                      type="number" min="0" value={purchaseDiscount || ''}
                      onChange={(e) => setPurchaseDiscount(Math.max(0, parseFloat(e.target.value) || 0))}
                      placeholder="0"
                      className="w-full min-w-0 bg-transparent px-2.5 py-2.5 text-right text-xs font-bold font-mono focus:outline-none"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[9.5px] font-black text-slate-400 uppercase tracking-widest block font-mono">Transport Fee</label>
                  <div className="flex items-stretch rounded-2xl bg-slate-50 border border-slate-200 shadow-xs overflow-hidden text-slate-800 focus-within:border-emerald-400 transition-colors">
                    <span className="flex items-center bg-slate-100 border-r border-slate-200 px-2.5 text-xs font-mono font-bold">{currency}</span>
                    <input
                      type="number" min="0" value={deliveryFee || ''}
                      onChange={(e) => setDeliveryFee(Math.max(0, parseFloat(e.target.value) || 0))}
                      placeholder="0"
                      className="w-full min-w-0 bg-transparent px-2.5 py-2.5 text-right text-xs font-bold font-mono focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* Payment section */}
              {cart.length > 0 && (
                <div className="border-t border-slate-200 pt-4 space-y-4 font-sans text-xs">
                  
                  <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2 font-mono text-[11px] text-slate-600">
                    <div className="flex justify-between font-bold text-slate-700">
                      <span>ITEMS GROSS COST</span>
                      <span>{currency}{Math.round(subtotal).toLocaleString()}</span>
                    </div>
                    {purchaseDiscount > 0 && (
                      <div className="flex justify-between text-amber-600 text-[10.5px]">
                        <span>DISCOUNT ({purchaseDiscountType === 'percentage' ? `${purchaseDiscount}%` : currency + purchaseDiscount})</span>
                        <span>-{currency}{Math.round(discountAmount).toLocaleString()}</span>
                      </div>
                    )}
                    {deliveryFee > 0 && (
                      <div className="flex justify-between text-sky-600 text-[10.5px]">
                        <span>TRANSPORT FEE</span>
                        <span>+{currency}{Math.round(deliveryFee).toLocaleString()}</span>
                      </div>
                    )}
                    <div className="flex justify-between font-black text-slate-900 border-t border-slate-200 pt-2 text-xs">
                      <span>GRAND TOTAL</span>
                      <span className="text-emerald-600">{currency}{Math.round(totalAmount).toLocaleString()}</span>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <label data-orvix-tour-point="purchases-list:payment" className="text-[10px] font-black text-slate-505 uppercase tracking-wider block font-mono">Paid From</label>
                      <button
                        type="button"
                        onClick={() => setFundingRows(current => [...current, createPurchaseFundingRow()])}
                        className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[9px] font-black uppercase text-emerald-700 shadow-sm hover:bg-emerald-100 hover:border-emerald-300 hover:shadow transition-all active:scale-95"
                      >
                        <Plus className="h-3 w-3" /> Add Payment Method
                      </button>
                    </div>
                    {fundingRows.map((row, index) => (
                      <div key={row.id} className="grid grid-cols-[minmax(0,1fr)_7rem_auto] items-center gap-2">
                        <select
                          value={row.fundingType === 'external' ? 'external' : row.accountId}
                          onChange={(event) => {
                            const value = event.target.value;
                            if (value === 'external') {
                              updateFundingRow(row.id, { fundingType: 'external', accountId: '' });
                              return;
                            }
                            const account = paymentAccounts.find(candidate => candidate.id === value);
                            updateFundingRow(row.id, {
                              fundingType: 'registered',
                              accountId: value,
                            });
                            if (index === 0 && account) setPaymentMethod(account.paymentMethod || account.name);
                          }}
                          className="w-full min-w-0 bg-white border border-slate-200 shadow-xs focus:border-emerald-500 px-2.5 py-2.5 rounded-2xl text-xs font-bold font-sans transition-all cursor-pointer outline-none"
                        >
                          <option value="">Select account</option>
                          {paymentAccounts.map(account => (
                            <option key={account.id} value={account.id}>{account.name}{getMaskedAccountReference(account) ? ` — ${getMaskedAccountReference(account)}` : ''}</option>
                          ))}
                          <option value="external">External Account</option>
                        </select>
                        <input
                          type="number"
                          min="0"
                          value={row.amount || ''}
                          onChange={(event) => updateFundingRow(row.id, { amount: Math.max(0, Number(event.target.value) || 0) })}
                          className="w-full bg-white border border-slate-200 shadow-xs focus:border-emerald-500 px-2 py-2.5 rounded-2xl text-xs font-black font-mono text-right outline-none"
                          placeholder="Amount"
                        />
                        <button
                          type="button"
                          title="Remove payment source"
                          aria-label="Remove payment source"
                          disabled={fundingRows.length <= 1}
                          onClick={() => removeFundingRow(row.id)}
                          className="rounded-xl border border-slate-200 bg-white shadow-xs p-2 text-slate-400 hover:bg-red-50 hover:text-red-600 hover:border-red-200 disabled:opacity-30 transition-colors"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    ))}
                    <div className="rounded-2xl border border-slate-200 bg-white shadow-xs px-3.5 py-2.5 font-mono text-[10px]">
                      <div className="flex justify-between text-slate-600"><span>ALLOCATED</span><span className="font-black">{currency}{Math.round(allocatedAmount).toLocaleString()}</span></div>
                      <div className="flex justify-between text-slate-600"><span>{roundedAllocationDifference < 0 ? 'OVER ALLOCATED' : 'REMAINING'}</span><span className={`font-black ${roundedAllocationDifference === 0 ? 'text-emerald-600' : 'text-amber-600'}`}>{currency}{Math.round(Math.abs(allocationDifference)).toLocaleString()}</span></div>
                    </div>
                  </div>
                  {purchaseError && (
                    <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-700">
                      {purchaseError}
                    </div>
                  )}

                  <div className="flex justify-between items-center text-xs font-mono font-bold text-slate-600 border-t border-dashed border-slate-250 pt-2.5">
                    <span>OUTSTANDING BALANCE</span>
                    {roundedAllocationDifference > 0 ? (
                      <span className="text-amber-600 font-black">{currency}{Math.round(amountDue).toLocaleString()}</span>
                    ) : roundedAllocationDifference < 0 ? (
                      <span className="text-red-600 font-black">Over {currency}{Math.round(Math.abs(allocationDifference)).toLocaleString()}</span>
                    ) : (
                      <span className="text-emerald-600 font-black">Paid in Full</span>
                    )}
                  </div>

                  {/* Modern CTA button. Only blocks on over-allocated funding
                      or a registered funding row missing its account -- an
                      outstanding (under-allocated) balance is a valid credit
                      purchase and must not disable this button. */}
                  <button
                    type="button"
                    disabled={isSavingPurchase || purchaseSuccess || roundedAllocationDifference < 0 || fundingRows.some(row => row.amount > 0 && row.fundingType === 'registered' && !row.accountId)}
                    data-orvix-tour-point="purchases-list:save" onClick={handleCommitPurchase}
                    className="w-full relative overflow-hidden bg-gradient-to-br from-slate-800 to-slate-950 hover:from-slate-700 hover:to-slate-900 disabled:from-slate-200 disabled:to-slate-100 text-white disabled:text-slate-400 font-black py-4 px-4 rounded-2xl text-xs uppercase tracking-wider cursor-pointer disabled:cursor-not-allowed flex items-center justify-center gap-2 transition-all shadow-lg active:scale-[0.98]"
                  >
                    {isSavingPurchase ? (
                      <span>Saving…</span>
                    ) : purchaseSuccess ? (
                      <div className="flex items-center gap-2">
                        <CheckCircle className="w-4 h-4 text-emerald-400" />
                        <span className="text-emerald-400 font-bold">Purchase Saved & Restocked!</span>
                      </div>
                    ) : (
                      <>
                        <span>Purchase & Restock ({cart.length} items)</span>
                        <ArrowRight className="w-4 h-4 text-emerald-400" />
                      </>
                    )}
                  </button>

                </div>
              )}

              <div className="space-y-1 border-t border-slate-200 pt-4">
                <label className="text-[9.5px] font-black text-slate-400 uppercase tracking-widest block font-mono">Order Delivery State</label>
                <select
                  data-orvix-tour-point="purchases-list:delivery" value={deliveryStatus}
                  onChange={(e) => setDeliveryStatus(e.target.value as any)}
                  className="w-full bg-slate-50 border border-slate-200 focus:border-emerald-500 text-xs px-3 py-2 rounded-xl text-slate-800 font-bold outline-none cursor-pointer"
                >
                  <option value="Full order delivered">Full Order Delivered</option>
                  <option value="Partial">Partial Order Delivered</option>
                  <option value="Pending">Pending / Not Shipped Yet</option>
                </select>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ── MODALS ── */}
      {paymentPurchase && <PurchasePaymentModal key={paymentPurchase.id}
        purchase={purchases.find(item => item.id === paymentPurchase.id) || paymentPurchase}
        accounts={paymentAccounts} currency={currency} onSave={onAddPayment}
        onClose={() => setPaymentPurchase(null)}
        onComplete={saved => { setPaymentPurchase(null); setViewPurchase(saved); }}
      />}
      {viewPurchase && (
        <ViewPurchaseModal
          pc={viewPurchase}
          currency={currency}
          products={products}
          onClose={() => setViewPurchase(null)}
        />
      )}
      {editPurchase && (
        <EditPurchaseModal
          pc={editPurchase}
          currency={currency}
          products={products}
          editDate={editDate}
          setEditDate={setEditDate}
          editItems={editItems}
          setEditItems={setEditItems}
          editAmountPaid={editAmountPaid}
          setEditAmountPaid={setEditAmountPaid}
          editDeliveryStatus={editDeliveryStatus}
          setEditDeliveryStatus={setEditDeliveryStatus}
          editPaidFromAccountId={editPaidFromAccountId}
          setEditPaidFromAccountId={setEditPaidFromAccountId}
          paymentAccounts={paymentAccounts}
          editPurchaseError={editPurchaseError}
          onClose={() => setEditPurchase(null)}
          onSave={saveEditedPurchase}
        />
      )}
      {deletePurchaseId && (
        <DeletePurchaseModal
          id={deletePurchaseId}
          onClose={() => setDeletePurchaseId(null)}
          onDeletePurchase={onDeletePurchase}
        />
      )}
    </>
  );
}


