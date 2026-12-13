import { useState, useEffect, useMemo, useRef } from "react";
import { Product, Sale, Tenant, Expense, CustomRole, Supplier, LedgerEntry, PaymentChannel } from '../../types';
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, Legend } from "recharts";
import { BarChart3, TrendingUp, Calendar, DollarSign, Package, ArrowUpDown, Receipt, Tag, ArrowUpRight, ArrowDownRight, ShoppingBag, Search, AlertCircle, FileText, Truck, ChevronDown, ChevronRight, MinusCircle, ShoppingCart, Landmark } from "lucide-react";
import { formatProductQuantity } from "../../shared/utils/unitFormatter";

// PDF engine is loaded only when a PDF action is requested.

import ModernSelect from '../../shared/components/ModernSelect';
import { getActiveBranchAddress, getActiveBranchDisplayName, getActiveBranchEmail, getActiveBranchPhone } from '../../shared/utils/businessBranding';
import type { BranchSummary } from '../branches/branchTypes';
import { formatLocalDate, parseLocalDate, timestampToLocalDate } from '../../shared/utils/localDate';
import { getSaleItemGrossTotal, getSaleItemLineTotal } from '../sales/utils/saleItemTotals';
import { useAuthoritativeReportData } from './utils/useAuthoritativeReportData';
import DeliveryTreasuryPanel from './components/DeliveryTreasuryPanel';
import { getProductSalesDue } from '../sales/utils/salePaymentTotals';

const saleProductRevenue = (s: any): number =>
  s.productTotal !== undefined ? s.productTotal : (s.total - (s.deliveryCost || 0));

interface DashboardReportsProps {
  tourSection?: string;
  activeTenant: Tenant;
  products: Product[];
  sales: Sale[];
  expenses: Expense[];
  onAddExpense: (expense: Expense) => void;
  userName: string;
  defaultTab?: 'p&l' | 'sales-report' | 'payments' | 'inventory' | 'velocity' | 'users' | 'expenses' | 'product-monitoring' | 'deliveries' | 'purchases-report' | 'money-bank';
  rolePermissions?: CustomRole['permissions'];
  suppliers?: Supplier[];
  purchases?: any[];
  deliveries?: any[];
  systemSettings?: any;
  headerSearchQuery?: string;
  activeBranch?: BranchSummary | null;
}

const REPORT_DOCUMENT_TITLES: Record<string, string> = {
  'p&l': 'Profit & Loss Report',
  'sales-report': 'Sales Performance Report',
  payments: 'Payments & Collections Report',
  inventory: 'Inventory Valuation Report',
  velocity: 'Product Velocity Report',
  users: 'Customer & User Report',
  expenses: 'Operating Expenses Report',
  'product-monitoring': 'Product Monitoring Report',
  'dual-channel': 'Retail & Wholesale Report',
  deliveries: 'Delivery Operations Report',
  'bulk-products': 'Bulk Products Report',
  'stock-adjustment': 'Stock Adjustment Report',
  'purchases-report': 'Purchases Ledger Report',
  'money-bank': 'Money & Bank Report',
};

export default function DashboardReports({
  activeTenant,
  products,
  sales,
  expenses,
  onAddExpense,
  userName,
  defaultTab,
  rolePermissions,
  suppliers = [],
  purchases = [],
  deliveries = [],
  systemSettings,
  headerSearchQuery = '',
  activeBranch,
  tourSection,
}: DashboardReportsProps) {
  const currency = activeTenant.currency;

  const [reportTab, setReportTab] = useState<'p&l' | 'sales-report' | 'payments' | 'inventory' | 'velocity' | 'users' | 'expenses' | 'product-monitoring' | 'dual-channel' | 'deliveries' | 'bulk-products' | 'stock-adjustment' | 'purchases-report' | 'money-bank'>(
    (defaultTab as any) || (rolePermissions?.reportsProfitCogs?.read !== false ? 'p&l' : 'sales-report')
  );

  useEffect(() => {
    if (defaultTab) {
      setReportTab(defaultTab);
    } else if (rolePermissions?.reportsProfitCogs?.read === false && reportTab === 'p&l') {
      setReportTab('sales-report');
    }
  }, [defaultTab, rolePermissions]);

  useEffect(() => {
    switch (tourSection) {
      case 'p&l': if (rolePermissions?.reportsProfitCogs?.read !== false) setReportTab(tourSection); break;
      case 'sales-report': case 'inventory': case 'expenses': case 'money-bank':
      case 'product-monitoring': case 'deliveries': case 'purchases-report': case 'stock-adjustment':
        setReportTab(tourSection);
    }
  }, [tourSection, rolePermissions?.reportsProfitCogs?.read]);

  const [startDateStr, setStartDateStr] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return formatLocalDate(d);
  });
  const [endDateStr, setEndDateStr] = useState(() => {
    return formatLocalDate();
  });

  // Export status/progress is scoped to whichever tab started it -- without
  // this, switching to a different report mid-generation left the old
  // "Generating..." message (and its disabled export button) stuck on the
  // new tab, and the eventual success/error toast for the OLD report popped
  // up confusingly while the person was already looking at a different one.
  const [reportPdfStatus, setReportPdfStatus] = useState<string | null>(null);
  const reportTabRef = useRef(reportTab);
  useEffect(() => {
    reportTabRef.current = reportTab;
    setReportPdfStatus(null);
  }, [reportTab]);

  const printActiveReportPdf = async () => {
    const tabAtStart = reportTab;
    setReportPdfStatus('📄 Generating PDF...');
    try {
      const { downloadPdfFromElement } = await import('../../shared/utils/pdfShare');
      await downloadPdfFromElement({
        elementId: 'reports-a4-pdf-template',
        fileName: `${(REPORT_DOCUMENT_TITLES[reportTab] || 'Business-Report').replace(/\\s+/g, '-')}-${startDateStr}-${endDateStr}.pdf`,
        format: 'a4',
        includeHidden: true,
        visual: false,
        branding: {
          businessName: getActiveBranchDisplayName(activeTenant, systemSettings, userName, activeBranch),
          // Reports under the Reports menu are internal ledgers for the
          // owner's own analysis, not customer-facing documents -- unlike
          // receipts/invoices, they deliberately carry no logo.
          address: getActiveBranchAddress(systemSettings, activeBranch) || activeTenant.city,
          phone: getActiveBranchPhone(systemSettings, activeBranch),
          email: getActiveBranchEmail(systemSettings, activeBranch),
          documentTitle: REPORT_DOCUMENT_TITLES[reportTab] || 'Business Report',
          dateRange: `${startDateStr} to ${endDateStr}`,
        }
      });
      if (reportTabRef.current === tabAtStart) {
        setReportPdfStatus('✅ Report downloaded.');
        setTimeout(() => setReportPdfStatus(null), 4000);
      }
    } catch (err: any) {
      console.error('Report PDF export failed', err);
      if (reportTabRef.current === tabAtStart) {
        setReportPdfStatus(err?.message || 'Could not generate the PDF report. Please try again.');
        setTimeout(() => setReportPdfStatus(null), 4000);
      }
    }
  };

  const [selectedMonitoredProductId, setSelectedMonitoredProductId] = useState<string>('all');

  useEffect(() => {
    if (!selectedMonitoredProductId) {
      setSelectedMonitoredProductId('all');
      return;
    }
    if (selectedMonitoredProductId !== 'all' && !products.some(p => p.id === selectedMonitoredProductId)) {
      setSelectedMonitoredProductId('all');
    }
  }, [selectedMonitoredProductId, products]);

  const ALL_TIME_START = '2000-01-01';

  const setPresetDateRange = (preset: 'today' | 'this-week' | 'this-month' | 'all-time') => {
    const today = new Date();
    const endStr = formatLocalDate(today);
    let startStr = '';

    if (preset === 'today') {
      startStr = endStr;
    } else if (preset === 'this-week') {
      const dayOfWeek = today.getDay();
      const diff = today.getDate() - dayOfWeek + (dayOfWeek === 0 ? -6 : 1);
      const monday = new Date(today.setDate(diff));
      startStr = formatLocalDate(monday);
    } else if (preset === 'this-month') {
      const firstDay = new Date(today.getFullYear(), today.getMonth(), 1);
      startStr = formatLocalDate(firstDay);
    } else if (preset === 'all-time') {
      startStr = ALL_TIME_START;
    }

    setStartDateStr(startStr);
    setEndDateStr(endStr);
  };

  const [selectedPaymentMode, setSelectedPaymentMode] = useState<string>('All');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [velocitySortOrder, setVelocitySortOrder] = useState<'desc' | 'asc'>('desc');
  const [searchTerm, setSearchTerm] = useState('');
  const [auditView, setAuditView] = useState<'overview' | 'drilldown' | 'velocity'>('overview');
  const [inventoryLocationFilter, setInventoryLocationFilter] = useState<'all' | 'shop' | 'store'>('all');
  const [showDateRangePicker, setShowDateRangePicker] = useState(false);
  const tabScrollRef = useRef<HTMLDivElement>(null);
  const [showTabScrollHint, setShowTabScrollHint] = useState(false);


  useEffect(() => {
    if (headerSearchQuery !== undefined) {
      setSearchTerm(headerSearchQuery);
    }
  }, [headerSearchQuery, reportTab]);


  const [selectedInspectSale, setSelectedInspectSale] = useState<Sale | null>(null);


  // Mirrors POS's own visibility rule (DashboardPOS.tsx hasAnyWholesaleProduct)
  // -- only show the Retail/Wholesale report filter for tenants who actually
  // sell wholesale, instead of cluttering the report for everyone else.
  const hasAnyWholesaleProduct = useMemo(() => products.some(p => p.sellInWholesale === true), [products]);

  const filteredSales = useMemo(() => {
    return sales.filter(s => {
      const date = new Date(s.timestamp);
      const start = new Date(startDateStr);
      const end = new Date(endDateStr);
      end.setHours(23, 59, 59, 999);
      const dateMatch = date >= start && date <= end;
      const searchMatch = !searchTerm || s.customerName?.toLowerCase().includes(searchTerm.toLowerCase()) || s.id.toLowerCase().includes(searchTerm.toLowerCase());
      return dateMatch && searchMatch;
    });
  }, [sales, startDateStr, endDateStr, searchTerm]);

  // Scoped to the Sales Report tab only -- filteredSales above is shared by
  // P&L, Product Monitoring, Velocity and the Payments breakdown, none of
  // which have a Payment Mode control of their own, so this filter must not
  // leak into them. Payment Mode matches the sale's exact registered payment
  // method name (e.g. "M-Pesa", "CRDB"), not a generic bucket -- see
  // salesPaymentModeOptions. The Retail/Wholesale split itself is not a
  // filter here -- retailReportRows/wholesaleReportRows below each read from
  // this same payment-filtered base and render as two separate report
  // sections instead of one list the tenant has to flip a toggle to see.
  const salesReportSales = useMemo(() => {
    let rows = filteredSales;
    if (selectedPaymentMode !== 'All') {
      rows = rows.filter(s => (s.paymentMethod || '') === selectedPaymentMode);
    }
    return rows;
  }, [filteredSales, selectedPaymentMode]);

  // Sales recorded before the channel field existed have no s.channel at all
  // -- they were always retail, so a missing value defaults to 'retail'
  // rather than being excluded from the Retail report.
  const retailReportRows = useMemo(
    () => salesReportSales.filter(s => (s.channel || 'retail') !== 'wholesale'),
    [salesReportSales]
  );
  const wholesaleReportRows = useMemo(
    () => salesReportSales.filter(s => (s.channel || 'retail') === 'wholesale'),
    [salesReportSales]
  );

  const computeChannelSalesStats = (rows: Sale[]) => {
    const totalRevenue = rows.reduce((sum, s) => sum + saleProductRevenue(s), 0);
    const count = rows.length;
    let cost = 0;
    rows.forEach(s => {
      (s.items || []).forEach(item => {
        const matchingProd = products.find(p => p.id === item.productId);
        cost += (item.costPriceAtSale ?? matchingProd?.costPrice ?? 0) * item.qty;
      });
    });
    return { totalRevenue, count, avg: count > 0 ? totalRevenue / count : 0, profit: totalRevenue - cost };
  };

  const retailSalesStats = useMemo(() => computeChannelSalesStats(retailReportRows), [retailReportRows, products]);
  const wholesaleSalesStats = useMemo(() => computeChannelSalesStats(wholesaleReportRows), [wholesaleReportRows, products]);

  const filteredExpenses = useMemo(() => {
    return expenses.filter(e => {
      const date = new Date(e.timestamp);
      const start = new Date(startDateStr);
      const end = new Date(endDateStr);
      end.setHours(23, 59, 59, 999);
      const dateMatch = date >= start && date <= end;
      const searchMatch = !searchTerm || e.description?.toLowerCase().includes(searchTerm.toLowerCase()) || e.category.toLowerCase().includes(searchTerm.toLowerCase());
      const categoryMatch = selectedCategory === 'All' || e.category === selectedCategory;
      return dateMatch && searchMatch && categoryMatch;
    });
  }, [expenses, startDateStr, endDateStr, searchTerm, selectedCategory]);

  // The real, tenant-authorized Supabase treasury and stock-audit records.
  const [selectedMoneyBankAccountId, setSelectedMoneyBankAccountId] = useState('all');
  const { treasury, treasuryLoading, treasuryMoreLoading, treasuryError, loadMoreTreasury, refreshTreasury, stockRows, stockLoading, stockError } = useAuthoritativeReportData({
    tenantId: activeTenant.id, branchId: activeBranch?.id || null, tab: reportTab,
    accountId: selectedMoneyBankAccountId === 'all' ? null : selectedMoneyBankAccountId,
    startDate: startDateStr, endDate: endDateStr,
  });
  useEffect(() => { setSelectedMoneyBankAccountId('all'); }, [activeTenant.id, activeBranch?.id]);
  const moneyBankChannels = useMemo<PaymentChannel[]>(() => (treasury?.accounts || []).map(a => ({
    id: a.accountId, name: a.name || a.sourceKey || 'Unnamed account',
    category: a.accountType === 'mobile_money' ? 'telco' as const : a.accountType === 'cash' ? 'physical' as const : 'bank' as const,
    provider: a.provider || undefined, maskedReference: a.maskedReference || undefined,
    currency: a.currency, branchId: a.branchId, status: (a.status || 'active') as PaymentChannel['status'],
  })), [treasury]);
  const moneyBankLedger = useMemo<LedgerEntry[]>(() => (treasury?.entries || []).map(e => ({
    id: e.id, tenantId: activeTenant.id, channelId: e.accountId,
    amount: Number(e.amount || 0), entryType: Number(e.amount || 0) >= 0 ? 'credit' as const : 'debit' as const,
    sourceType: 'SETTLE_TILL_DEPOSIT' as const, description: e.description || e.sourceType || 'Money movement',
    timestamp: e.postedAt, referenceId: e.referenceId || e.journalId,
    journalId: e.journalId, journalType: e.journalType, journalSourceType: e.sourceType,
    branchId: e.branchId, balanceAfter: Number(e.balanceAfter),
    currency: e.currency, externalCashFlow: e.externalCashFlow === true,
  })), [treasury, activeTenant.id]);
  const filteredMoneyBankLedger = useMemo(() => {
    const start = new Date(startDateStr + 'T00:00:00.000');
    const end = new Date(endDateStr + 'T23:59:59.999');
    return moneyBankLedger
      .filter(entry => {
        const date = new Date(entry.timestamp);
        const dateMatch = date >= start && date <= end;
        const accountMatch = selectedMoneyBankAccountId === 'all' || entry.channelId === selectedMoneyBankAccountId;
        return dateMatch && accountMatch;
      })
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }, [moneyBankLedger, startDateStr, endDateStr, selectedMoneyBankAccountId]);

  // Figures are computed for the FULL date range by PostgreSQL; never
  // sum only the first 50 visible journal lines.
  const moneyBankTotals = useMemo(() => {
    const moneyIn = Number(treasury?.summary?.moneyIn || 0);
    const moneyOut = Number(treasury?.summary?.moneyOut || 0);
    return { moneyIn, moneyOut, net: moneyIn - moneyOut,
      count: Number(treasury?.summary?.count || 0),
      inCount: Number(treasury?.summary?.inCount || 0),
      outCount: Number(treasury?.summary?.outCount || 0) };
  }, [treasury?.summary]);

  const getMoneyBankChannelName = (channelId?: string) =>
    (channelId && moneyBankChannels.find(c => c.id === channelId)?.name) || channelId || 'Unknown account';

  const [moneyBankSubTab, setMoneyBankSubTab] = useState<'summary' | 'in' | 'out' | 'debts'>('summary');

  const moneyBankInEntries = useMemo(
    () => filteredMoneyBankLedger.filter(entry => entry.amount >= 0 && entry.externalCashFlow !== false),
    [filteredMoneyBankLedger],
  );
  const moneyBankOutEntries = useMemo(
    () => filteredMoneyBankLedger.filter(entry => entry.amount < 0 && entry.externalCashFlow !== false),
    [filteredMoneyBankLedger],
  );
  const moneyBankReceivables = useMemo(() => {
    const start = new Date(startDateStr);
    const end = new Date(endDateStr);
    end.setHours(23, 59, 59, 999);
    const byCustomer = new Map<string, { name: string; phone: string; amountDue: number; count: number }>();
    sales.forEach(sale => {
      if (sale.tenantId !== activeTenant.id) return;
      // sale.amountDue is set once at checkout and never decremented by later
      // installment payments (only amountPaid is) -- total - amountPaid is
      // the only figure that reflects what the customer still actually owes.
      const due = getProductSalesDue(sale);
      if (due <= 0) return;
      const date = new Date(sale.timestamp);
      if (date < start || date > end) return;
      const key = `${sale.customerName || 'Unknown'}__${sale.customerPhone || ''}`;
      const existing = byCustomer.get(key) || { name: sale.customerName || 'Unknown Customer', phone: sale.customerPhone || '', amountDue: 0, count: 0 };
      existing.amountDue += due;
      existing.count += 1;
      byCustomer.set(key, existing);
    });
    return Array.from(byCustomer.values()).sort((a, b) => b.amountDue - a.amountDue);
  }, [sales, startDateStr, endDateStr, activeTenant.id]);

  const moneyBankPayables = useMemo(() => {
    const start = new Date(startDateStr);
    const end = new Date(endDateStr);
    end.setHours(23, 59, 59, 999);
    const bySupplier = new Map<string, { name: string; amountDue: number; count: number }>();
    purchases.forEach(purchase => {
      if (purchase.tenantId !== activeTenant.id) return;
      const due = purchase.amountDue || 0;
      if (due <= 0) return;
      const date = new Date(purchase.timestamp);
      if (date < start || date > end) return;
      const key = purchase.supplierId || purchase.supplierName;
      const existing = bySupplier.get(key) || { name: purchase.supplierName || 'Unknown Supplier', amountDue: 0, count: 0 };
      existing.amountDue += due;
      existing.count += 1;
      bySupplier.set(key, existing);
    });
    return Array.from(bySupplier.values()).sort((a, b) => b.amountDue - a.amountDue);
  }, [purchases, startDateStr, endDateStr, activeTenant.id]);

  const moneyBankDebtTotals = useMemo(() => ({
    totalReceivable: moneyBankReceivables.reduce((sum, r) => sum + r.amountDue, 0),
    totalPayable: moneyBankPayables.reduce((sum, p) => sum + p.amountDue, 0),
  }), [moneyBankReceivables, moneyBankPayables]);

  const moneyBankChannelInBreakdown = useMemo(() => {
    const rows = (treasury?.accountBreakdown || []).map(row => ({
      channelId: row.accountId, name: getMoneyBankChannelName(row.accountId),
      amount: Number(row.moneyIn || 0), percent: 0,
    }));
    const total = rows.reduce((sum, row) => sum + row.amount, 0);
    return rows.map(row => ({ ...row, percent: total > 0 ? row.amount / total * 100 : 0 }))
      .filter(row => row.amount > 0).sort((a, b) => b.amount - a.amount);
  }, [treasury?.accountBreakdown, moneyBankChannels]);

  const renderMoneyBankEntryList = (entries: LedgerEntry[], emptyText: string) => (
    <>
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-50 border-b border-slate-200">
            <tr>
              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Date</th>
              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Account</th>
              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Reference</th>
              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Type</th>
              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Reason</th>
              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Amount</th>
              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Balance After</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {entries.map(entry => (
              <tr key={entry.id} className="hover:bg-slate-50 transition-colors">
                <td className="p-3 text-slate-500 whitespace-nowrap">{formatLocalDate(new Date(entry.timestamp))}</td>
                <td className="p-3 font-medium text-slate-800">{getMoneyBankChannelName(entry.channelId)}</td>
                <td className="p-3 text-slate-500 font-mono">{entry.referenceId || '—'}</td>
                <td className="p-3 text-slate-500">{entry.journalSourceType || entry.journalType || '—'}</td>
                <td className="p-3 text-slate-600">
                  {entry.description}
                  {entry.counterPartyChannelId && (
                    <span className="text-slate-400"> · {entry.amount >= 0 ? 'from' : 'to'} {getMoneyBankChannelName(entry.counterPartyChannelId)}</span>
                  )}
                </td>
                <td className={`p-3 text-right font-mono font-black ${entry.amount >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                  {entry.amount >= 0 ? '+' : '-'}{entry.currency || currency}{Math.round(Math.abs(entry.amount)).toLocaleString()}
                </td>
                <td className="p-3 text-right font-mono">{entry.balanceAfter === undefined ? '—' : (entry.currency || currency) + Number(entry.balanceAfter).toLocaleString()}</td>
              </tr>
            ))}
            {entries.length === 0 && (
              <tr>
                <td colSpan={7} className="p-10 text-center text-slate-400">
                  <div className="flex flex-col items-center gap-2">
                    <Landmark className="w-8 h-8 text-slate-200" />
                    <span>{emptyText}</span>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="md:hidden space-y-2.5">
        {entries.map(entry => (
          <div key={entry.id} className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-xs flex items-center gap-3">
            <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${entry.amount >= 0 ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'}`}>
              {entry.amount >= 0 ? <ArrowDownRight className="w-5 h-5" /> : <ArrowUpRight className="w-5 h-5" />}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-xs font-bold text-slate-800 truncate">{entry.description}</p>
              <p className="text-[10px] text-slate-400 mt-0.5">
                {getMoneyBankChannelName(entry.channelId)}
                {entry.counterPartyChannelId ? ` · ${entry.amount >= 0 ? 'from' : 'to'} ${getMoneyBankChannelName(entry.counterPartyChannelId)}` : ''}
                {' · '}{formatLocalDate(new Date(entry.timestamp))}
                {entry.referenceId ? ' · Ref: ' + entry.referenceId : ''}
              </p>
            </div>
            <p className={`text-xs font-mono font-black shrink-0 ${entry.amount >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
              {entry.amount >= 0 ? '+' : '-'}{currency}{Math.round(Math.abs(entry.amount)).toLocaleString()}
            </p>
          </div>
        ))}
        {entries.length === 0 && (
          <div className="py-10 text-center text-slate-400 flex flex-col items-center gap-2">
            <Landmark className="w-8 h-8 text-slate-200" />
            <span className="text-xs">{emptyText}</span>
          </div>
        )}
      </div>
    </>
  );

  const pnlStats = useMemo(() => {
    const totalSalesRevenue = filteredSales.reduce((sum, s) => sum + saleProductRevenue(s), 0);
    const totalExpensesCharged = filteredExpenses.reduce((sum, e) => sum + e.amount, 0);
    let totalCOGS = 0;
    filteredSales.forEach(s => {
      (s.items || []).forEach(item => {
        const matchingProd = products.find(p => p.id === item.productId);
        totalCOGS += (matchingProd ? (item.costPriceAtSale ?? matchingProd.costPrice) : (getSaleItemGrossTotal(item) * 0.75)) * item.qty;
      });
    });
    const grossProfit = totalSalesRevenue - totalCOGS;
    const netProfit = grossProfit - totalExpensesCharged;
    return { totalSalesRevenue, totalCOGS, grossProfit, netProfit, totalExpensesCharged };
  }, [filteredSales, filteredExpenses, products]);

  // Revenue/COGS/gross-profit split by channel -- Operating Expenses aren't
  // recorded per sale, so they (and therefore Net Profit) can't be
  // meaningfully split and stay combined-only, same as pnlStats above.
  const pnlChannelBreakdown = useMemo(() => {
    const compute = (channel: 'retail' | 'wholesale') => {
      let revenue = 0;
      let cogs = 0;
      filteredSales.forEach(s => {
        if ((s.channel || 'retail') !== channel) return;
        revenue += saleProductRevenue(s);
        (s.items || []).forEach(item => {
          const matchingProd = products.find(p => p.id === item.productId);
          cogs += (matchingProd ? (item.costPriceAtSale ?? matchingProd.costPrice) : (getSaleItemGrossTotal(item) * 0.75)) * item.qty;
        });
      });
      return { revenue, cogs, grossProfit: revenue - cogs };
    };
    return { retail: compute('retail'), wholesale: compute('wholesale') };
  }, [filteredSales, products]);

  // Daily P&L trend for the chart at the bottom of the P&L tab. Capped at
  // 100 day-buckets so this can never iterate unboundedly -- relevant now
  // that "All Time" exists as a preset. Anchored from the END of the range
  // and built backward: a forward-from-start cap would, for a wide range
  // like All Time (starting year 2000), fill its 100 buckets with ancient
  // empty days and silently drop every real, recent transaction from the
  // chart instead of just showing fewer days of a still-relevant window.
  const pAndLGraphData = useMemo(() => {
    const start = new Date(startDateStr);
    const end = new Date(endDateStr);
    const dateMap: Record<string, { salesRevenue: number; cogs: number; expenses: number }> = {};
    const current = new Date(end);
    let daysCount = 0;
    while (current >= start && daysCount < 100) {
      dateMap[formatLocalDate(current)] = { salesRevenue: 0, cogs: 0, expenses: 0 };
      current.setDate(current.getDate() - 1);
      daysCount++;
    }
    if (Object.keys(dateMap).length === 0) {
      dateMap[formatLocalDate()] = { salesRevenue: 0, cogs: 0, expenses: 0 };
    }
    filteredSales.forEach(s => {
      if (!s.timestamp) return;
      const dStr = timestampToLocalDate(s.timestamp);
      const bucket = dateMap[dStr];
      if (!bucket) return;
      bucket.salesRevenue += saleProductRevenue(s);
      (s.items || []).forEach(item => {
        const matchingProd = products.find(p => p.id === item.productId);
        bucket.cogs += (matchingProd ? (item.costPriceAtSale ?? matchingProd.costPrice) : (getSaleItemGrossTotal(item) * 0.75)) * item.qty;
      });
    });
    filteredExpenses.forEach(e => {
      if (!e.timestamp) return;
      const bucket = dateMap[timestampToLocalDate(e.timestamp)];
      if (bucket) bucket.expenses += e.amount;
    });
    return Object.keys(dateMap).sort().map(dStr => {
      const day = dateMap[dStr];
      return {
        label: new Date(dStr).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
        salesRevenue: Math.round(day.salesRevenue),
        cogs: Math.round(day.cogs),
        expenses: Math.round(day.expenses),
        profit: Math.round(day.salesRevenue - day.cogs - day.expenses),
      };
    });
  }, [filteredSales, filteredExpenses, products, startDateStr, endDateStr]);

  // Product Audit report: profit ranking per product, computed once from
  // filteredSales (respecting the same date range as every other report on
  // this screen, unlike the CSV export switch above which uses raw `sales`)
  // instead of iterating products.forEach + sales.filter per product.
  const productAuditRows = useMemo(() => {
    // Cost is accumulated per sale item using that item's own costPriceAtSale
    // (falling back to the product's current cost only when a historical
    // snapshot wasn't recorded), matching pnlStats/productDrilldownStats
    // elsewhere on this screen. Applying today's current cost price to every
    // historical unit sold (the previous approach) produced wrong -- even
    // negative -- profit whenever a product's cost price had since changed,
    // since a price increase would retroactively inflate the cost of units
    // that were actually bought and sold at the old, lower price.
    const perfById = new Map<string, { qty: number; revenue: number; cost: number }>();
    filteredSales.forEach(s => {
      (s.items || []).forEach(item => {
        const matchingProd = products.find(p => p.id === item.productId);
        const existing = perfById.get(item.productId) || { qty: 0, revenue: 0, cost: 0 };
        // item.qty counts the selected dosage/package LEVEL sold (e.g. "3
        // packets"), not base units -- baseQuantityDeducted is the real
        // number of base units (tablets, pieces) that left stock, which is
        // what a unit-count report must sum so mixed-level sales of the same
        // product (a packet here, a loose tab there) add up meaningfully.
        existing.qty += (item.baseQuantityDeducted ?? item.qty);
        // getSaleItemLineTotal (not the raw item.lineTotal field, which is
        // absent on some real sale records) derives the line's real value
        // from price/qty/discount when no snapshot was persisted -- a raw
        // "?? 0" fallback showed real revenue as zero for those records.
        existing.revenue += getSaleItemLineTotal(item);
        existing.cost += (item.costPriceAtSale ?? matchingProd?.costPrice ?? 0) * item.qty;
        perfById.set(item.productId, existing);
      });
    });
    return products
      .map(p => {
        const perf = perfById.get(p.id) || { qty: 0, revenue: 0, cost: 0 };
        const profit = perf.revenue - perf.cost;
        const margin = perf.revenue > 0 ? (profit / perf.revenue) * 100 : 0;
        return { product: p, qty: perf.qty, revenue: perf.revenue, cost: perf.cost, profit, margin };
      })
      .filter(row => row.qty > 0)
      .sort((a, b) => b.profit - a.profit);
  }, [filteredSales, products]);

  // Product Audit "look up one product" tracker: search/select a single
  // product (or 'all') and see its own qty/revenue/COGS/profit/margin plus
  // a day-by-day trend, instead of only the ranked list above.
  const productDrilldownOptions = useMemo(() => [
    { value: 'all', label: 'All Products', description: `${products.length} tracked` },
    ...products.map(p => ({ value: p.id, label: p.name, description: p.sku || p.category || undefined })),
  ], [products]);

  const productDrilldownStats = useMemo(() => {
    const isAll = selectedMonitoredProductId === 'all';
    const product = isAll ? undefined : products.find(p => p.id === selectedMonitoredProductId);
    // Parent audit groups child variation sales; legacy parent sales remain.
    const includedProductIds = new Set([
      selectedMonitoredProductId,
      ...(product?.isVariationParent
        ? products.filter(p => p.variationParentId === product.id).map(p => p.id)
        : []),
    ]);
    const dailyMap = new Map<string, { date: string; qty: number; revenue: number }>();
    let qty = 0;
    let revenue = 0;
    let cogs = 0;

    filteredSales.forEach(s => {
      const dayKey = timestampToLocalDate(s.timestamp);
      let dayQty = 0;
      let dayRevenue = 0;
      (s.items || []).forEach(item => {
        if (!isAll && !includedProductIds.has(item.productId)) return;
        const matchingProd = products.find(p => p.id === item.productId);
        const lineRevenue = getSaleItemLineTotal(item);
        const baseQty = item.baseQuantityDeducted ?? item.qty;
        qty += baseQty;
        revenue += lineRevenue;
        cogs += (item.costPriceAtSale ?? matchingProd?.costPrice ?? 0) * item.qty;
        dayQty += baseQty;
        dayRevenue += lineRevenue;
      });
      if (dayQty > 0 || dayRevenue > 0) {
        const existing = dailyMap.get(dayKey) || { date: dayKey, qty: 0, revenue: 0 };
        existing.qty += dayQty;
        existing.revenue += dayRevenue;
        dailyMap.set(dayKey, existing);
      }
    });

    const profit = revenue - cogs;
    const margin = revenue > 0 ? (profit / revenue) * 100 : 0;
    const dailyTrend = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));
    return { isAll, product, qty, revenue, cogs, profit, margin, dailyTrend };
  }, [filteredSales, products, selectedMonitoredProductId]);

  // Velocity (fast/slow movers): units sold per product within the current
  // date range, ranked and expressed as units/day over that same range.
  const velocityRows = useMemo(() => {
    const qtyById = new Map<string, number>();
    filteredSales.forEach(s => {
      (s.items || []).forEach(item => {
        qtyById.set(item.productId, (qtyById.get(item.productId) || 0) + (item.baseQuantityDeducted ?? item.qty));
      });
    });
    const start = parseLocalDate(startDateStr);
    const end = parseLocalDate(endDateStr);
    const periodDays = Number.isFinite(start.getTime()) && Number.isFinite(end.getTime())
      ? Math.max(1, Math.round((end.getTime() - start.getTime()) / 86400000) + 1)
      : 1;
    const rows = products.map(p => {
      const qty = qtyById.get(p.id) || 0;
      return { product: p, qty, perDay: qty / periodDays };
    });
    return rows.sort((a, b) => velocitySortOrder === 'desc' ? b.qty - a.qty : a.qty - b.qty);
  }, [filteredSales, products, velocitySortOrder, startDateStr, endDateStr]);

  // Deliveries: deliberately NOT scoped to the Date range picker above.
  // A real tenant check found every one of a business's logged deliveries
  // older than the default 30-day window, which made the report look
  // permanently empty/disconnected from real data for any business that
  // logs deliveries infrequently. Reverted to the pre-deletion behavior of
  // always showing the full delivery log.
  const deliveryReportStats = useMemo(() => {
    const validDeliveries = deliveries.filter(d => d.status !== 'Cancelled');
    const quotedFees = validDeliveries.reduce((sum, d) => sum + (Number(d.deliveryCost) || 0), 0);
    return {
      validDeliveries: validDeliveries.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()),
      quotedFees,
      pendingCount: validDeliveries.filter(d => d.status === 'Pending Dispatch' || d.status === 'Dispatched').length,
      deliveredCount: validDeliveries.filter(d => d.status === 'Delivered').length,
    };
  }, [deliveries]);

  // Purchases ledger: did not exist as a report before this restoration --
  // built new, matching the Sales report's shape (date-scoped list +
  // summary tiles) rather than porting anything from the old file.
  const filteredPurchases = useMemo(() => {
    return purchases.filter((p: any) => {
      const date = new Date(p.timestamp);
      const start = new Date(startDateStr);
      const end = new Date(endDateStr);
      end.setHours(23, 59, 59, 999);
      return date >= start && date <= end;
    });
  }, [purchases, startDateStr, endDateStr]);

  const purchaseReportStats = useMemo(() => {
    const sorted = [...filteredPurchases].sort((a: any, b: any) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    const totalPurchased = filteredPurchases.reduce((sum: number, p: any) => sum + (Number(p.totalAmount) || 0), 0);
    const totalPaid = filteredPurchases.reduce((sum: number, p: any) => sum + (Number(p.amountPaid) || 0), 0);
    const totalOutstanding = filteredPurchases.reduce((sum: number, p: any) => sum + (Number(p.amountDue) || 0), 0);
    return { sorted, totalPurchased, totalPaid, totalOutstanding };
  }, [filteredPurchases]);

  const stockAdjustmentRows = stockRows;

  const stockAdjustmentTotals = useMemo(() => {
    const totalAdded = stockAdjustmentRows.filter((a: any) => a.type === 'add').reduce((s: number, a: any) => s + Number(a.qty || 0), 0);
    const totalDeducted = stockAdjustmentRows.filter((a: any) => a.type === 'deduct').reduce((s: number, a: any) => s + Number(a.qty || 0), 0);
    return { totalAdded, totalDeducted };
  }, [stockAdjustmentRows]);

  const filteredInventoryProducts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const stockRows = products.filter(p => !p.isVariationParent);
    if (!q) return stockRows;
    return stockRows.filter(p =>
      String(p.name || '').toLowerCase().includes(q) ||
      String(p.sku || '').toLowerCase().includes(q) ||
      String(p.category || '').toLowerCase().includes(q)
    );
  }, [products, searchTerm]);

  const inventoryTotals = useMemo(() => {
    return filteredInventoryProducts.reduce((acc, p) => {
      const onHand = (p.shopStockQty || 0) + (p.storeStockQty || 0);
      acc.totalUnits += onHand;
      acc.totalValuation += onHand * (p.costPrice || 0);
      if (onHand <= (p.alertQty || 0)) acc.lowStockCount += 1;
      return acc;
    }, { totalUnits: 0, totalValuation: 0, lowStockCount: 0 });
  }, [filteredInventoryProducts]);

  // Store vs Shop breakdown: units, cost valuation, potential revenue and
  // potential profit if everything currently sitting at that location sold
  // at its listed price.
  const inventoryLocationTotals = useMemo(() => {
    const compute = (qtyKey: 'shopStockQty' | 'storeStockQty') => {
      const totals = filteredInventoryProducts.reduce((acc, p) => {
        const qty = p[qtyKey] || 0;
        acc.units += qty;
        acc.valuation += qty * (p.costPrice || 0);
        acc.potentialRevenue += qty * (p.sellingPrice || 0);
        return acc;
      }, { units: 0, valuation: 0, potentialRevenue: 0 });
      return { ...totals, potentialProfit: totals.potentialRevenue - totals.valuation };
    };
    return { shop: compute('shopStockQty'), store: compute('storeStockQty') };
  }, [filteredInventoryProducts]);

  // Same physical stock as inventoryTotals/inventoryLocationTotals above --
  // not a separate stock pool -- valued at wholesale price instead of retail
  // for whichever products are actually sold wholesale, so a tenant can see
  // what that stock is worth if moved through the wholesale channel instead.
  const inventoryWholesaleTotals = useMemo(() => {
    const totals = filteredInventoryProducts.reduce((acc, p) => {
      if (!p.sellInWholesale) return acc;
      const onHand = (p.shopStockQty || 0) + (p.storeStockQty || 0);
      acc.valuation += onHand * (p.costPrice || 0);
      acc.potentialRevenue += onHand * (p.wholesalePrice || 0);
      return acc;
    }, { valuation: 0, potentialRevenue: 0 });
    return { ...totals, potentialProfit: totals.potentialRevenue - totals.valuation };
  }, [filteredInventoryProducts]);

  const inventoryDisplayRows = useMemo(() => {
    return filteredInventoryProducts
      .map(p => {
        const onHand = inventoryLocationFilter === 'shop' ? (p.shopStockQty || 0)
          : inventoryLocationFilter === 'store' ? (p.storeStockQty || 0)
          : (p.shopStockQty || 0) + (p.storeStockQty || 0);
        return { p, onHand };
      })
      .filter(({ onHand }) => inventoryLocationFilter === 'all' || onHand > 0);
  }, [filteredInventoryProducts, inventoryLocationFilter]);

  const expenseCategoryOptions = useMemo(() => {
    const unique = Array.from(new Set(expenses.map(e => e.category).filter(Boolean)));
    return [{ value: 'All', label: 'All Categories' }, ...unique.map(c => ({ value: c, label: c }))];
  }, [expenses]);

  // Sales report's Payment Mode filter lists each payment mode exactly as
  // the tenant registered it (e.g. "M-Pesa", "CRDB"), not grouped into
  // generic buckets -- matching is an exact comparison against the sale's
  // own s.paymentMethod (see salesReportSales), not the Cash/Card/Mobile
  // Money/Bank/Credit classification classifyPaymentMethod() still uses
  // for the separate Payments tab breakdown.
  const salesPaymentModeOptions = useMemo(() => {
    const configuredChannels: any[] = systemSettings?.paymentChannels || [];
    const seen = new Map<string, string>();
    configuredChannels
      .filter((ch: any) => (ch.status || 'active') === 'active')
      .forEach((ch: any) => {
        const value = String(ch.paymentMethod || ch.name || '').trim();
        if (!value || seen.has(value)) return;
        seen.set(value, String(ch.name || value).trim());
      });
    if (seen.size === 0) {
      // No registered payment channels yet -- fall back to whichever
      // payment method names already appear on recorded sales, so the
      // filter still has real options instead of staying empty.
      sales.forEach(s => {
        const value = String(s.paymentMethod || '').trim();
        if (value && !seen.has(value)) seen.set(value, value);
      });
    }
    return [{ value: 'All', label: 'All' }, ...Array.from(seen, ([value, label]) => ({ value, label }))];
  }, [systemSettings, sales]);

  const expenseTotals = useMemo(() => {
    const total = filteredExpenses.reduce((sum, e) => sum + e.amount, 0);
    const count = filteredExpenses.length;
    return { total, count, avg: count > 0 ? total / count : 0 };
  }, [filteredExpenses]);

  // Which category dominates spending, using the tenant's own recorded
  // category names (never a hardcoded list) so a tenant sees where their
  // actual money went and can decide whether to cut back or not.
  const expenseCategoryBreakdown = useMemo(() => {
    const byCategory = new Map<string, number>();
    filteredExpenses.forEach(e => {
      const cat = e.category || 'Uncategorized';
      byCategory.set(cat, (byCategory.get(cat) || 0) + e.amount);
    });
    const total = expenseTotals.total;
    return Array.from(byCategory.entries())
      .map(([category, amount]) => ({ category, amount, percent: total > 0 ? (amount / total) * 100 : 0 }))
      .sort((a, b) => b.amount - a.amount);
  }, [filteredExpenses, expenseTotals.total]);

  const { totalSalesRevenue, totalCOGS, grossProfit, netProfit, totalExpensesCharged } = pnlStats;

  // Exact expected start date for each preset, computed with the same math
  // setPresetDateRange uses, so a preset button only shows as active when
  // startDateStr/endDateStr are an exact match -- not a loose "ends today"
  // check, which previously made Week and Month highlight together.
  const todayStr = formatLocalDate();
  const weekPresetStart = (() => {
    const d = new Date();
    const dayOfWeek = d.getDay();
    const diff = d.getDate() - dayOfWeek + (dayOfWeek === 0 ? -6 : 1);
    return formatLocalDate(new Date(d.setDate(diff)));
  })();
  const monthPresetStart = formatLocalDate(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const activePreset = startDateStr === todayStr && endDateStr === todayStr ? 'today'
    : startDateStr === weekPresetStart && endDateStr === todayStr ? 'this-week'
    : startDateStr === monthPresetStart && endDateStr === todayStr ? 'this-month'
    : startDateStr === ALL_TIME_START && endDateStr === todayStr ? 'all-time'
    : null;

  useEffect(() => {
    const el = tabScrollRef.current;
    if (!el) return;
    const updateHint = () => {
      setShowTabScrollHint(el.scrollWidth > el.clientWidth + 4 && el.scrollLeft < el.scrollWidth - el.clientWidth - 4);
    };
    updateHint();
    el.addEventListener('scroll', updateHint, { passive: true });
    window.addEventListener('resize', updateHint);
    return () => {
      el.removeEventListener('scroll', updateHint);
      window.removeEventListener('resize', updateHint);
    };
  }, []);

  // Shared by the Sales Report tab's Retail and Wholesale sections (and the
  // single combined section shown instead for tenants with no wholesale
  // products) -- same metric-tile-grid + table shape, scoped to whichever
  // row set/stats are passed in.
  const renderSalesLedgerSection = (stats: { totalRevenue: number; count: number; profit: number }, rows: Sale[]) => (
    <>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[
          { label: 'Total Revenue', value: `${currency}${Math.round(stats.totalRevenue).toLocaleString()}`, icon: DollarSign, color: 'text-slate-900' },
          { label: 'Transactions', value: stats.count.toLocaleString(), icon: ShoppingBag, color: 'text-slate-900' },
          { label: 'Profit', value: `${currency}${Math.round(stats.profit).toLocaleString()}`, icon: TrendingUp, color: stats.profit >= 0 ? 'text-emerald-700' : 'text-rose-600' },
        ].map((metric, i) => (
          <div key={i} className="bg-slate-50 p-4 rounded-2xl border border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-500 shadow-sm">
                <metric.icon className="w-5 h-5" />
              </div>
              <div className="text-left">
                <h6 className="text-sm font-bold text-slate-900">{metric.label}</h6>
              </div>
            </div>
            <div className="text-right">
              <p className={`text-sm font-black ${metric.color}`}>{metric.value}</p>
            </div>
          </div>
        ))}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-50 border-b border-slate-200">
            <tr>
              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Date</th>
              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Receipt</th>
              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Customer</th>
              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Total Paid</th>
              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-center">Mode</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map(s => (
              <tr key={s.id} className="hover:bg-slate-50 cursor-pointer transition-colors" onClick={() => setSelectedInspectSale(s)}>
                <td className="p-3 text-slate-500 whitespace-nowrap">{formatLocalDate(new Date(s.timestamp))}</td>
                <td translate="no" className="p-3 font-mono font-bold text-slate-600">{s.id}</td>
                <td className="p-3 font-medium text-slate-800">{s.customerName || 'Walk-in'}</td>
                <td className="p-3 text-right font-black text-slate-900">{currency}{saleProductRevenue(s).toLocaleString()}</td>
                <td className="p-3 text-center">
                  <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-bold uppercase">{s.paymentMethod}</span>
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="p-10 text-center text-slate-400">
                  <div className="flex flex-col items-center gap-2">
                    <ShoppingBag className="w-8 h-8 text-slate-200" />
                    <span>No sales recorded for this period.</span>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );

  return (
    <div id="reports-view" className="space-y-6 p-2 md:p-0">
      {reportPdfStatus && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[9999] bg-slate-900 text-white text-xs font-bold px-4 py-2 rounded-xl shadow-lg border border-slate-700 whitespace-nowrap">
          {reportPdfStatus}
        </div>
      )}
      {/* HEADER & TOOLBAR */}
      <div className="flex flex-col lg:flex-row items-center gap-4 bg-white border border-slate-200 p-4 md:p-6 rounded-3xl shadow-sm">
        <div className="relative w-full lg:w-auto">
          <div ref={tabScrollRef} className="reports-tab-grid gap-2 w-full lg:w-auto">
            {[
              { id: 'p&l', label: 'Profit & Loss', icon: BarChart3 },
              { id: 'sales-report', label: 'Sales', icon: ShoppingBag },
              { id: 'inventory', label: 'Inventory', icon: Package },
              { id: 'expenses', label: 'Expenses', icon: Receipt },
              { id: 'money-bank', label: 'Money & Bank', icon: Landmark },
              { id: 'product-monitoring', label: 'Product Audit', icon: Tag },
              { id: 'deliveries', label: 'Deliveries', icon: Truck },
              { id: 'purchases-report', label: 'Purchases', icon: ShoppingCart },
              { id: 'stock-adjustment', label: 'Stock Adjustment', icon: ArrowUpDown },
            ].map((tab, i) => (
              <button
                key={tab.id}
                data-orvix-tour-detail={reportTab === tab.id ? `reports:${tab.id}` : undefined}
                onClick={() => setReportTab(tab.id as any)}
                className={`px-3 py-2.5 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-2 whitespace-nowrap ${
                  reportTab === tab.id
                    ? 'bg-emerald-600 text-white shadow-md'
                    : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                }`}
              >
                <tab.icon className={`w-3 h-3 shrink-0 ${reportTab === tab.id ? 'text-white' : 'text-slate-400'}`} />
                <span>{tab.label}</span>
              </button>
            ))}
          </div>
          {showTabScrollHint && (
            <div className="lg:hidden pointer-events-none absolute right-0 top-0 bottom-0 w-10 flex items-center justify-end bg-gradient-to-l from-white via-white/90 to-transparent rounded-r-xl">
              <ChevronRight className="w-4 h-4 text-slate-400" />
            </div>
          )}
        </div>
      </div>

      {/* FILTERS BAR: search first, then date-range select, then quick presets
          -- in that order, each on its own row, so this stays compact and
          doesn't feel scattered on tablet the way one wide packed row did. */}
      <div className="bg-white border border-slate-200 p-4 md:p-6 rounded-3xl shadow-sm space-y-3">
        <div className="relative w-full">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            data-orvix-tour-detail="reports:filters"
            placeholder="Search reports..."
            className="w-full bg-slate-50 border border-slate-200 pl-9 pr-4 py-2 rounded-xl text-xs focus:outline-none focus:border-emerald-500"
          />
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-orvix-tour-point="reports:dates" onClick={() => setShowDateRangePicker(v => !v)}
            aria-expanded={showDateRangePicker}
            className={`h-9 px-3 flex items-center gap-1 rounded-xl border shrink-0 transition-colors ${
              showDateRangePicker ? 'bg-slate-900 border-slate-900 text-white' : 'bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100'
            }`}
          >
            <Calendar className="w-4 h-4" />
            <ChevronDown className={`w-3 h-3 transition-transform ${showDateRangePicker ? 'rotate-180' : ''}`} />
          </button>
          {/* Short labels (Today/Week/Month/All Time) keep all four in one
              row at every width instead of wrapping or clipping. */}
          <div className="flex bg-slate-100 p-1 rounded-xl border border-slate-200 flex-1">
            {([
              { id: 'today', label: 'Today' },
              { id: 'this-week', label: 'Week' },
              { id: 'this-month', label: 'Month' },
              { id: 'all-time', label: 'All Time' },
            ] as const).map(preset => (
              <button
                key={preset.id}
                onClick={() => setPresetDateRange(preset.id as any)}
                className={`flex-1 px-1 py-1.5 rounded-lg text-[10px] font-bold uppercase whitespace-nowrap transition-all ${
                  activePreset === preset.id ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-500 hover:bg-white hover:text-slate-900'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {showDateRangePicker && (
          <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5">
            <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <input
              type="date"
              value={startDateStr}
              max={endDateStr}
              onChange={e => e.target.value && setStartDateStr(e.target.value)}
              className="flex-1 bg-transparent text-xs font-semibold text-slate-700 outline-none min-w-0"
            />
            <span className="text-slate-300 text-xs shrink-0">→</span>
            <input
              type="date"
              value={endDateStr}
              min={startDateStr}
              onChange={e => e.target.value && setEndDateStr(e.target.value)}
              className="flex-1 bg-transparent text-xs font-semibold text-slate-700 outline-none min-w-0"
            />
          </div>
        )}
      </div>

      {/* CONTENT AREA */}
      <div className="min-h-[400px]">
        {reportTab === 'p&l' && (
          <div className="space-y-6">
            <div className="flex justify-end">
              <button
                data-orvix-tour-point="reports:pdf" onClick={printActiveReportPdf}
                disabled={!!reportPdfStatus}
                className="bg-slate-900 text-white px-3 py-1.5 sm:px-4 sm:py-2 rounded-xl text-[11px] sm:text-xs font-bold uppercase flex items-center justify-center gap-2 transition-all active:scale-95 shadow-sm disabled:opacity-60 disabled:cursor-wait"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Export PDF</span>
              </button>
            </div>
            {/* Only this mobile card list is captured for the PDF (includeHidden
                bypasses its md:hidden CSS) -- its flex "label ... value" rows are
                what renderVectorDocumentBody's row detector is built for, unlike
                the separate, differently-structured desktop block below, which
                would otherwise duplicate every figure in the exported PDF. */}
            <div id="reports-a4-pdf-template" className="md:hidden space-y-4">
              <div className="grid grid-cols-1 gap-4">
                <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 flex items-center justify-between hover:bg-white hover:shadow-sm transition-all group cursor-pointer">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-white border border-slate-200 text-emerald-600 flex items-center justify-center font-bold shadow-sm">
                      <DollarSign className="w-5 h-5" />
                    </div>
                    <div className="text-left">
                      <h6 className="text-sm font-bold text-slate-900">Net Operating Profit</h6>
                      <p className="text-xs text-slate-500">{netProfit >= 0 ? 'Surplus recorded' : 'Deficit recorded'}</p>
                    </div>
                  </div>
                  <div className="text-right">
                    <p className={`text-sm font-black ${netProfit >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                      {currency}{Math.abs(Math.round(netProfit)).toLocaleString()}
                    </p>
                    <p className="text-[10px] text-slate-400 uppercase font-bold">{totalSalesRevenue > 0 ? (netProfit / totalSalesRevenue * 100).toFixed(1) : '0.0'}% margin</p>
                  </div>
                </div>

                {[
                  { label: 'Gross Revenue', value: totalSalesRevenue, icon: TrendingUp, color: 'text-slate-900' },
                  { label: 'COGS Cost', value: totalCOGS, icon: Package, color: 'text-amber-600' },
                  { label: 'Op. Expenses', value: totalExpensesCharged, icon: Receipt, color: 'text-rose-600' },
                  { label: 'Gross Profit', value: grossProfit, icon: BarChart3, color: 'text-emerald-600' },
                  ...(hasAnyWholesaleProduct ? [
                    { label: 'Retail Revenue', value: pnlChannelBreakdown.retail.revenue, icon: TrendingUp, color: 'text-emerald-600' },
                    { label: 'Retail Gross Profit', value: pnlChannelBreakdown.retail.grossProfit, icon: BarChart3, color: 'text-emerald-600' },
                    { label: 'Wholesale Revenue', value: pnlChannelBreakdown.wholesale.revenue, icon: TrendingUp, color: 'text-teal-650' },
                    { label: 'Wholesale Gross Profit', value: pnlChannelBreakdown.wholesale.grossProfit, icon: BarChart3, color: 'text-teal-650' },
                  ] : []),
                ].map((metric, i) => (
                  <div key={i} className="bg-slate-50 p-4 rounded-2xl border border-slate-200 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-500 shadow-sm">
                        <metric.icon className="w-5 h-5" />
                      </div>
                      <div className="text-left">
                        <h6 className="text-sm font-bold text-slate-900">{metric.label}</h6>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className={`text-sm font-black ${metric.color}`}>{currency}{Math.round(metric.value).toLocaleString()}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="hidden md:block bg-white border border-slate-200 rounded-3xl p-6 shadow-sm">
               <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
                 <div className="lg:col-span-3 space-y-6">
                    <div className="flex items-center justify-between border-b border-slate-100 pb-4">
                      <h3 data-orvix-tour-point="reports:body-p&l" className="font-black text-slate-800 uppercase tracking-wider">Commercial Profit & Loss Account</h3>
                      <div className="flex gap-2">
                        <span className="px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 text-xs font-bold border border-emerald-100">Period: {startDateStr} to {endDateStr}</span>
                      </div>
                    </div>
                    
                    <div className="space-y-3">
                      <div className="flex justify-between items-center p-4 rounded-2xl bg-slate-50 border border-slate-100">
                        <div className="flex items-center gap-3">
                          <TrendingUp className="w-4 h-4 text-slate-400" />
                          <span className="text-sm font-bold text-slate-700">Total Gross Revenue</span>
                        </div>
                        <span className="font-mono font-black text-slate-900">{currency}{Math.round(totalSalesRevenue).toLocaleString()}</span>
                      </div>
                      <div className="flex justify-between items-center p-4 rounded-2xl bg-slate-50 border border-slate-100">
                        <div className="flex items-center gap-3">
                          <Package className="w-4 h-4 text-slate-400" />
                          <span className="text-sm font-bold text-slate-700">Estimated Cost of Goods (COGS)</span>
                        </div>
                        <span className="font-mono font-black text-rose-600">-{currency}{Math.round(totalCOGS).toLocaleString()}</span>
                      </div>
                      <div className="flex justify-between items-center p-4 rounded-2xl bg-emerald-50 border border-emerald-100">
                        <div className="flex items-center gap-3">
                          <BarChart3 className="w-4 h-4 text-emerald-600" />
                          <span className="text-sm font-bold text-emerald-900">Gross Profit Margin</span>
                        </div>
                        <span className="font-mono font-black text-emerald-700">{currency}{Math.round(grossProfit).toLocaleString()}</span>
                      </div>
                      <div className="flex justify-between items-center p-4 rounded-2xl bg-slate-50 border border-slate-100">
                        <div className="flex items-center gap-3">
                          <Receipt className="w-4 h-4 text-slate-400" />
                          <span className="text-sm font-bold text-slate-700">Operating Expenses</span>
                        </div>
                        <span className="font-mono font-black text-rose-600">-{currency}{Math.round(totalExpensesCharged).toLocaleString()}</span>
                      </div>
                      <div className={`flex justify-between items-center p-5 rounded-2xl border-2 font-black ${netProfit >= 0 ? 'bg-emerald-600 text-white border-emerald-700 shadow-lg shadow-emerald-100' : 'bg-rose-600 text-white border-rose-700 shadow-lg shadow-rose-100'}`}>
                        <div className="flex items-center gap-3">
                          <DollarSign className="w-5 h-5" />
                          <span className="text-base uppercase tracking-widest">Net Operating Profit</span>
                        </div>
                        <span className="text-xl font-mono">{netProfit < 0 ? '-' : ''}{currency}{Math.abs(Math.round(netProfit)).toLocaleString()}</span>
                      </div>
                    </div>
                 </div>

                 <div className="space-y-4">
                    <div className="bg-slate-900 text-white rounded-3xl p-6 shadow-xl relative overflow-hidden">
                      <div className="absolute top-0 right-0 p-4 opacity-10">
                        <BarChart3 className="w-24 h-24" />
                      </div>
                      <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1">Profitability Ratio</p>
                      <h4 className="text-3xl font-black font-mono mb-4">{totalSalesRevenue > 0 ? (netProfit / totalSalesRevenue * 100).toFixed(1) : '0.0'}%</h4>
                      <div className="space-y-3">
                        <div className="flex justify-between text-xs">
                          <span className="text-slate-400">Status:</span>
                          <span className={`font-bold ${netProfit >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>{netProfit >= 0 ? 'SURPLUS' : 'DEFICIT'}</span>
                        </div>
                        <div className="flex justify-between text-xs">
                          <span className="text-slate-400">Period:</span>
                          <span className="font-bold">30 Days</span>
                        </div>
                      </div>
                    </div>
                 </div>
               </div>
            </div>

            {hasAnyWholesaleProduct && (
              <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-4">
                <div>
                  <h3 className="font-black text-slate-800 uppercase tracking-wider text-sm">Revenue & Profit by Channel</h3>
                  <p className="text-xs text-slate-500 mt-1">Operating Expenses aren't recorded per channel, so Net Profit stays combined above.</p>
                </div>
                <div className="reports-split-grid gap-2 sm:gap-3">
                  {[
                    { key: 'retail' as const, label: '🛒 Retail', data: pnlChannelBreakdown.retail },
                    { key: 'wholesale' as const, label: '📦 Wholesale', data: pnlChannelBreakdown.wholesale },
                  ].map(ch => (
                    <div key={ch.key} className="relative bg-slate-50 rounded-2xl border border-slate-200 pl-4 pr-2 py-3 sm:p-4 space-y-2 sm:space-y-3 overflow-hidden">
                      <span className="absolute left-0 top-0 bottom-0 w-1 bg-emerald-500" />
                      <h6 className="text-xs sm:text-sm font-bold text-slate-900 truncate">{ch.label}</h6>
                      <div className="grid grid-cols-3 gap-1 sm:gap-2">
                        <div className="min-w-0">
                          <p className="text-[8px] sm:text-[9px] font-bold text-slate-400 uppercase tracking-wider truncate">Revenue</p>
                          <p className="text-xs sm:text-sm font-black text-slate-900 font-mono truncate">{currency}{Math.round(ch.data.revenue).toLocaleString()}</p>
                        </div>
                        <div className="min-w-0">
                          <p className="text-[8px] sm:text-[9px] font-bold text-slate-400 uppercase tracking-wider truncate">COGS</p>
                          <p className="text-xs sm:text-sm font-black text-slate-900 font-mono truncate">{currency}{Math.round(ch.data.cogs).toLocaleString()}</p>
                        </div>
                        <div className="min-w-0">
                          <p className="text-[8px] sm:text-[9px] font-bold text-slate-400 uppercase tracking-wider truncate">Gross Profit</p>
                          <p className={`text-xs sm:text-sm font-black font-mono truncate ${ch.data.grossProfit >= 0 ? 'text-emerald-700' : 'text-rose-600'}`}>{currency}{Math.round(ch.data.grossProfit).toLocaleString()}</p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-4">
              <div>
                <h3 className="font-black text-slate-800 uppercase tracking-wider text-sm">Daily Performance Trend</h3>
                <p className="text-xs text-slate-500 mt-1">Revenue, COGS, expenses and profit over the selected period.</p>
              </div>
              <div className="w-full h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={pAndLGraphData} margin={{ top: 4, right: 8, left: -16, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                    <YAxis
                      tick={{ fontSize: 10, fill: '#94a3b8' }}
                      axisLine={false}
                      tickLine={false}
                      tickFormatter={v => v >= 1000000 ? `${(v / 1000000).toFixed(1)}M` : v >= 1000 ? `${(v / 1000).toFixed(0)}k` : v}
                    />
                    <Tooltip
                      contentStyle={{ borderRadius: 12, fontSize: 11, border: '1px solid #e2e8f0' }}
                      formatter={(value: any, name: string) => [`${currency}${Number(value).toLocaleString()}`, name]}
                    />
                    <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 10, fontWeight: 700 }} />
                    <Line type="monotone" dataKey="salesRevenue" name="Revenue" stroke="#059669" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="cogs" name="COGS" stroke="#f59e0b" strokeWidth={2} strokeDasharray="4 4" dot={false} />
                    <Line type="monotone" dataKey="expenses" name="Expenses" stroke="#e11d48" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="profit" name="Net Profit" stroke="#0891b2" strokeWidth={2.5} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        )}

        {reportTab === 'sales-report' && (
          <div className="space-y-6">
            <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <h3 data-orvix-tour-point="reports:body-sales-report" className="order-2 sm:order-1 font-black text-slate-800 uppercase tracking-wider">Sales Performance Ledger</h3>
                <div className="order-1 sm:order-2 flex flex-wrap gap-2">
                  <ModernSelect
                    title="Payment Mode"
                    value={selectedPaymentMode}
                    options={salesPaymentModeOptions}
                    onChange={setSelectedPaymentMode}
                  />
                  <button
                    data-orvix-tour-point="reports:pdf" onClick={printActiveReportPdf}
                    disabled={!!reportPdfStatus}
                    className="bg-slate-900 text-white px-3 py-1.5 sm:px-4 sm:py-2 rounded-xl text-[11px] sm:text-xs font-bold uppercase flex items-center justify-center gap-2 transition-all active:scale-95 shadow-sm shrink-0 disabled:opacity-60 disabled:cursor-wait"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>Export PDF</span>
                  </button>
                </div>
              </div>

              <div id="reports-a4-pdf-template" className="space-y-6">
              {hasAnyWholesaleProduct ? (
                <>
                  <div className="space-y-3">
                    <p className="text-[10px] font-bold text-emerald-600 uppercase tracking-widest">🛒 Retail Report</p>
                    {renderSalesLedgerSection(retailSalesStats, retailReportRows)}
                  </div>
                  <div className="space-y-3 pt-4 border-t border-slate-100">
                    <p className="text-[10px] font-bold text-teal-650 uppercase tracking-widest">📦 Wholesale Report</p>
                    {renderSalesLedgerSection(wholesaleSalesStats, wholesaleReportRows)}
                  </div>
                </>
              ) : (
                renderSalesLedgerSection(retailSalesStats, retailReportRows)
              )}
              </div>
            </div>
          </div>
        )}

        {reportTab === 'inventory' && (
          <div className="space-y-6">
            <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <h3 data-orvix-tour-point="reports:body-inventory" className="order-2 sm:order-1 font-black text-slate-800 uppercase tracking-wider">Inventory Valuation</h3>
                <button
                  data-orvix-tour-point="reports:pdf" onClick={printActiveReportPdf}
                  disabled={!!reportPdfStatus}
                  className="order-1 sm:order-2 bg-slate-900 text-white px-3 py-1.5 sm:px-4 sm:py-2 rounded-xl text-[11px] sm:text-xs font-bold uppercase flex items-center justify-center gap-2 transition-all active:scale-95 shadow-sm shrink-0 disabled:opacity-60 disabled:cursor-wait"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Export PDF</span>
                </button>
              </div>

              <div id="reports-a4-pdf-template" className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[
                  { label: 'Units On Hand', value: inventoryTotals.totalUnits.toLocaleString(), icon: Package, color: 'text-slate-900' },
                  { label: 'Stock Valuation (Cost)', value: `${currency}${Math.round(inventoryTotals.totalValuation).toLocaleString()}`, icon: DollarSign, color: 'text-slate-900' },
                  { label: 'Low Stock Items', value: inventoryTotals.lowStockCount.toLocaleString(), icon: AlertCircle, color: inventoryTotals.lowStockCount > 0 ? 'text-amber-600' : 'text-slate-900' },
                ].map((metric, i) => (
                  <div key={i} className="bg-slate-50 p-4 rounded-2xl border border-slate-200 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-500 shadow-sm">
                        <metric.icon className="w-5 h-5" />
                      </div>
                      <div className="text-left">
                        <h6 className="text-sm font-bold text-slate-900">{metric.label}</h6>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className={`text-sm font-black ${metric.color}`}>{metric.value}</p>
                    </div>
                  </div>
                ))}
              </div>

              <div className="relative overflow-hidden rounded-[28px] p-5 sm:p-6 shadow-xl shadow-emerald-900/30 bg-gradient-to-br from-teal-600 via-emerald-600 to-emerald-800">
                <div className="absolute -top-16 -right-10 w-44 h-44 rounded-full bg-white/15 blur-3xl pointer-events-none" />
                <div className="absolute -bottom-16 -left-12 w-48 h-48 rounded-full bg-teal-400/30 blur-3xl pointer-events-none" />

                <div className="relative z-10 space-y-5">
                  <div>
                    <p className="text-[10px] font-extrabold text-white/70 uppercase tracking-widest mb-2.5">Store vs Shop</p>
                    <div className="reports-split-grid gap-3">
                      {[
                        { key: 'shop' as const, label: 'In Shop', icon: ShoppingBag, data: inventoryLocationTotals.shop },
                        { key: 'store' as const, label: 'In Store', icon: Package, data: inventoryLocationTotals.store },
                      ].map(loc => (
                        <div key={loc.key} className="bg-white/15 backdrop-blur-md border border-white/25 rounded-2xl p-4">
                          <div className="flex items-center gap-2.5 mb-3">
                            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-white/20 flex items-center justify-center shrink-0 text-white">
                              <loc.icon className="w-4 h-4" />
                            </div>
                            <h6 className="text-sm font-extrabold text-white truncate">{loc.label}</h6>
                          </div>
                          <div className="space-y-2.5">
                            <div>
                              <p className="text-[8.5px] font-bold text-white/60 uppercase tracking-wider">Units</p>
                              <p className="text-sm sm:text-base font-black text-white font-mono mt-0.5">{loc.data.units.toLocaleString()}</p>
                            </div>
                            <div>
                              <p className="text-[8.5px] font-bold text-white/60 uppercase tracking-wider">Cost of Goods</p>
                              <p className="text-sm sm:text-base font-black text-white font-mono mt-0.5">{currency}{Math.round(loc.data.valuation).toLocaleString()}</p>
                            </div>
                            <div className="border-t border-white/20 pt-2.5">
                              <p className="text-[8.5px] font-bold text-white/60 uppercase tracking-wider">If Sold Profit</p>
                              <p className={`text-sm sm:text-base font-black font-mono mt-0.5 ${loc.data.potentialProfit >= 0 ? 'text-lime-200' : 'text-rose-300'}`}>{currency}{Math.round(loc.data.potentialProfit).toLocaleString()}</p>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {hasAnyWholesaleProduct && (
                    <div>
                      <p className="text-[10px] font-extrabold text-white/70 uppercase tracking-widest mb-2.5">Wholesale Valuation</p>
                      <div className="bg-white/15 backdrop-blur-md border border-white/25 rounded-2xl p-4 sm:p-5">
                        <div className="flex items-center gap-2.5 mb-3.5">
                          <div className="w-9 h-9 rounded-xl bg-white/20 flex items-center justify-center shrink-0 text-white">
                            <Package className="w-4 h-4" />
                          </div>
                          <h6 className="text-sm font-extrabold text-white truncate">Wholesale-Eligible Stock</h6>
                        </div>
                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <p className="text-[8.5px] font-bold text-white/60 uppercase tracking-wider">Potential Revenue</p>
                            <p className="text-sm sm:text-base font-black text-white font-mono mt-0.5">{currency}{Math.round(inventoryWholesaleTotals.potentialRevenue).toLocaleString()}</p>
                          </div>
                          <div>
                            <p className="text-[8.5px] font-bold text-white/60 uppercase tracking-wider">Potential Profit</p>
                            <p className={`text-sm sm:text-base font-black font-mono mt-0.5 ${inventoryWholesaleTotals.potentialProfit >= 0 ? 'text-lime-200' : 'text-rose-300'}`}>{currency}{Math.round(inventoryWholesaleTotals.potentialProfit).toLocaleString()}</p>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex bg-slate-100 p-1 rounded-xl border border-slate-200 w-full sm:w-auto sm:inline-flex">
                {([
                  { id: 'all', label: 'All' },
                  { id: 'shop', label: 'Shop' },
                  { id: 'store', label: 'Store' },
                ] as const).map(loc => (
                  <button
                    key={loc.id}
                    onClick={() => setInventoryLocationFilter(loc.id)}
                    className={`flex-1 sm:flex-none px-4 py-2 rounded-lg text-[11px] font-bold uppercase transition-colors ${
                      inventoryLocationFilter === loc.id ? 'bg-white text-emerald-700 shadow-sm' : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {loc.label}
                  </button>
                ))}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Product</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Category</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">
                        {inventoryLocationFilter === 'shop' ? 'In Shop' : inventoryLocationFilter === 'store' ? 'In Store' : 'On Hand'}
                      </th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Cost Price</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Selling Price</th>
                      {hasAnyWholesaleProduct && (
                        <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Wholesale Price</th>
                      )}
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Valuation</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {inventoryDisplayRows.map(({ p, onHand }) => {
                      const isLow = onHand <= (p.alertQty || 0);
                      return (
                        <tr key={p.id} className="hover:bg-slate-50 transition-colors">
                          <td className="p-3">
                            <p translate="no" className="font-bold text-slate-800">{p.name}</p>
                            <p translate="no" className="text-[10px] text-slate-400 font-mono">{p.sku}</p>
                          </td>
                          <td className="p-3 text-slate-600">{p.category || 'General'}</td>
                          <td className="p-3 text-right">
                            <span className={`font-mono font-bold ${isLow ? 'text-amber-600' : 'text-slate-800'}`}>
                              {formatProductQuantity(onHand, p)}
                            </span>
                          </td>
                          <td className="p-3 text-right font-mono text-slate-600">{currency}{Math.round(p.costPrice || 0).toLocaleString()}</td>
                          <td className="p-3 text-right font-mono text-slate-600">{currency}{Math.round(p.sellingPrice || 0).toLocaleString()}</td>
                          {hasAnyWholesaleProduct && (
                            <td className="p-3 text-right font-mono text-slate-600">{p.sellInWholesale ? `${currency}${Math.round(p.wholesalePrice || 0).toLocaleString()}` : '—'}</td>
                          )}
                          <td className="p-3 text-right font-mono font-black text-slate-900">{currency}{Math.round(onHand * (p.costPrice || 0)).toLocaleString()}</td>
                        </tr>
                      );
                    })}
                    {inventoryDisplayRows.length === 0 && (
                      <tr>
                        <td colSpan={hasAnyWholesaleProduct ? 7 : 6} className="p-10 text-center text-slate-400">
                          <div className="flex flex-col items-center gap-2">
                            <Package className="w-8 h-8 text-slate-200" />
                            <span>{inventoryLocationFilter === 'all' ? 'No products matched.' : `No stock in ${inventoryLocationFilter} for these products.`}</span>
                          </div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              </div>
            </div>
          </div>
        )}

        {reportTab === 'expenses' && (
          <div className="space-y-6">
            <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <h3 data-orvix-tour-point="reports:body-expenses" className="order-2 sm:order-1 font-black text-slate-800 uppercase tracking-wider">Operating Expenses</h3>
                <div className="order-1 sm:order-2 flex flex-wrap gap-2">
                  <ModernSelect
                    title="Expense Category"
                    value={selectedCategory}
                    options={expenseCategoryOptions}
                    onChange={setSelectedCategory}
                  />
                  <button
                    data-orvix-tour-point="reports:pdf" onClick={printActiveReportPdf}
                    disabled={!!reportPdfStatus}
                    className="bg-slate-900 text-white px-3 py-1.5 sm:px-4 sm:py-2 rounded-xl text-[11px] sm:text-xs font-bold uppercase flex items-center justify-center gap-2 transition-all active:scale-95 shadow-sm shrink-0 disabled:opacity-60 disabled:cursor-wait"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>Export PDF</span>
                  </button>
                </div>
              </div>

              <div id="reports-a4-pdf-template" className="space-y-6">
              <div className="reports-split-grid gap-2 sm:gap-3">
                {[
                  { label: 'Total Charged', value: `${currency}${Math.round(expenseTotals.total).toLocaleString()}`, icon: Receipt, color: 'text-rose-600' },
                  { label: 'Entries Logged', value: expenseTotals.count.toLocaleString(), icon: FileText, color: 'text-slate-900' },
                ].map((metric, i) => (
                  <div key={i} className="bg-slate-50 p-3 rounded-2xl border border-slate-200 overflow-hidden">
                    <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                      <div className="w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-500 shadow-sm shrink-0">
                        <metric.icon className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                      </div>
                      <h6 className="text-[10px] sm:text-xs font-bold text-slate-500 uppercase tracking-wide leading-tight min-w-0 flex-1">{metric.label}</h6>
                    </div>
                    <p className={`text-base sm:text-lg font-black mt-1.5 truncate ${metric.color}`}>{metric.value}</p>
                  </div>
                ))}
              </div>

              <div>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-2">Spending by Category</p>
                <div className="space-y-2">
                  {expenseCategoryBreakdown.map(row => (
                    <div key={row.category} className="bg-slate-50 rounded-xl border border-slate-200 p-3">
                      <div className="flex items-center justify-between text-xs mb-1.5 gap-2">
                        <span className="font-bold text-slate-700 truncate">{row.category}</span>
                        <span className="font-mono font-black text-slate-900 shrink-0">{currency}{Math.round(row.amount).toLocaleString()} · {row.percent.toFixed(0)}%</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden">
                        <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${Math.min(100, row.percent)}%` }} />
                      </div>
                    </div>
                  ))}
                  {expenseCategoryBreakdown.length === 0 && (
                    <p className="text-xs text-slate-400 text-center py-4">No expenses to break down for this period.</p>
                  )}
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Date</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Category</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Description</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredExpenses.map(e => (
                      <tr key={e.id} className="hover:bg-slate-50 transition-colors">
                        <td className="p-3 text-slate-500 whitespace-nowrap">{formatLocalDate(new Date(e.timestamp))}</td>
                        <td className="p-3">
                          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-bold uppercase">{e.category}</span>
                        </td>
                        <td className="p-3 font-medium text-slate-800">{e.description || '—'}</td>
                        <td className="p-3 text-right font-mono font-black text-slate-900">{currency}{Math.round(e.amount).toLocaleString()}</td>
                      </tr>
                    ))}
                    {filteredExpenses.length === 0 && (
                      <tr>
                        <td colSpan={4} className="p-10 text-center text-slate-400">
                          <div className="flex flex-col items-center gap-2">
                            <Receipt className="w-8 h-8 text-slate-200" />
                            <span>No expenses matched.</span>
                          </div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              </div>
            </div>
          </div>
        )}

        {reportTab === 'money-bank' && (
          <div className="space-y-6">
            <div className="bg-white border border-slate-200 rounded-3xl p-4 sm:p-6 shadow-sm space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <h3 data-orvix-tour-point="reports:body-money-bank" className="order-2 sm:order-1 font-black text-slate-800 uppercase tracking-wider">Money & Bank</h3>
                {treasuryLoading && <p className="text-xs text-slate-500">Loading verified treasury accounts and journals…</p>}
                {treasuryError && <p role="alert" className="text-xs text-rose-700">Money & Bank report unavailable: {treasuryError}</p>}
                <div className="order-1 sm:order-2 flex flex-wrap gap-2">
                  <ModernSelect
                    title="Account"
                    value={selectedMoneyBankAccountId}
                    options={[
                      { value: 'all', label: 'All Accounts' },
                      ...moneyBankChannels.map(chan => ({ value: chan.id, label: chan.name })),
                    ]}
                    onChange={setSelectedMoneyBankAccountId}
                  />
                  <button type="button" onClick={refreshTreasury}
                    disabled={treasuryLoading || treasuryMoreLoading}
                    className="px-3 py-2 text-xs font-semibold rounded-xl border border-slate-200 disabled:opacity-50">
                    Refresh
                  </button>
                  <button
                    data-orvix-tour-point="reports:pdf" onClick={printActiveReportPdf}
                    disabled={!!reportPdfStatus || treasuryLoading || !!treasuryError || !treasury}
                    className="bg-slate-900 text-white px-3 py-1.5 sm:px-4 sm:py-2 rounded-xl text-[11px] sm:text-xs font-bold uppercase flex items-center justify-center gap-2 transition-all active:scale-95 shadow-sm shrink-0 disabled:opacity-60 disabled:cursor-wait"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>PDF</span>
                  </button>
                </div>
              </div>

              {/* Money & Bank sub-sections */}
              <div className="flex bg-slate-100 p-1 rounded-xl border border-slate-200 text-[11px] font-bold w-full sm:w-auto sm:inline-flex overflow-x-auto no-scrollbar gap-1">
                {([
                  { id: 'summary', label: 'Zote' },
                  { id: 'in', label: 'Iliyoingia' },
                  { id: 'out', label: 'Iliyotoka' },
                  { id: 'debts', label: 'Madeni' },
                ] as const).map(tab => (
                  <button
                    key={tab.id}
                    onClick={() => setMoneyBankSubTab(tab.id)}
                    className={`flex-1 sm:flex-none px-4 py-2 rounded-lg transition-colors whitespace-nowrap ${
                      moneyBankSubTab === tab.id ? 'bg-white text-emerald-700 shadow-sm' : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div id="reports-a4-pdf-template" className="space-y-6">
                {treasury && moneyBankSubTab === 'summary' && (
                  <div className="space-y-2">
                    <h4 className="text-xs font-extrabold text-slate-600 uppercase tracking-wider">Current account balances (all time)</h4>
                    {treasury.accounts.filter(a => selectedMoneyBankAccountId === 'all' || a.accountId === selectedMoneyBankAccountId).map(account => (
                      <div key={account.accountId} className="flex items-center justify-between gap-2 border border-slate-200 rounded-xl p-3 text-xs">
                        <span className="font-semibold text-slate-800">{account.name} <span className="text-slate-400">{account.maskedReference || ''}</span></span>
                        <span className="font-black tabular-nums">{account.currentBalance === null || account.currentBalance === undefined ? 'Balance unavailable' : (account.currency || currency) + ' ' + Number(account.currentBalance).toLocaleString()}</span>
                      </div>
                    ))}
                    {treasury.accounts.length === 0 && <p className="text-xs text-slate-500">No accessible bank or cash accounts.</p>}
                  </div>
                )}
                {treasury && moneyBankSubTab === 'summary' && (
                  <>
                    <div className="reports-split-grid gap-2 sm:gap-3">
                      {[
                        { label: 'Money In', value: `${currency}${Math.round(moneyBankTotals.moneyIn).toLocaleString()}`, icon: ArrowDownRight, color: 'text-emerald-700' },
                        { label: 'Money Out', value: `${currency}${Math.round(moneyBankTotals.moneyOut).toLocaleString()}`, icon: ArrowUpRight, color: 'text-rose-600' },
                      ].map((metric, i) => (
                        <div key={i} className="bg-slate-50 p-3 rounded-2xl border border-slate-200 overflow-hidden">
                          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                            <div className="w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-500 shadow-sm shrink-0">
                              <metric.icon className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                            </div>
                            <h6 className="text-[10px] sm:text-xs font-bold text-slate-500 uppercase tracking-wide leading-tight min-w-0 flex-1">{metric.label}</h6>
                          </div>
                          <p className={`text-base sm:text-lg font-black mt-1.5 truncate ${metric.color}`}>{metric.value}</p>
                        </div>
                      ))}
                    </div>

                    <div className="flex items-center justify-between bg-slate-900 rounded-2xl px-4 py-3">
                      <span className="text-[10px] sm:text-xs font-bold text-white/60 uppercase tracking-wide">Net Movement · {moneyBankTotals.count} transactions</span>
                      <span className={`text-sm sm:text-base font-black ${moneyBankTotals.net >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {moneyBankTotals.net >= 0 ? '+' : ''}{currency}{Math.round(moneyBankTotals.net).toLocaleString()}
                      </span>
                    </div>

                    <div>
                      <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-2">Kila Payment Channel Imeingiza Shilingi Ngapi</p>
                      <div className="space-y-2">
                        {moneyBankChannelInBreakdown.map(row => (
                          <div key={row.channelId} className="bg-slate-50 rounded-xl border border-slate-200 p-3">
                            <div className="flex items-center justify-between text-xs mb-1.5 gap-2">
                              <span translate="no" className="font-bold text-slate-700 truncate">{row.name}</span>
                              <span className="font-mono font-black text-slate-900 shrink-0">{currency}{Math.round(row.amount).toLocaleString()} · {row.percent.toFixed(0)}%</span>
                            </div>
                            <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden">
                              <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${Math.min(100, row.percent)}%` }} />
                            </div>
                          </div>
                        ))}
                        {moneyBankChannelInBreakdown.length === 0 && (
                          <p className="text-xs text-slate-400 text-center py-4">No money-in transactions for this period.</p>
                        )}
                      </div>
                    </div>

                    {renderMoneyBankEntryList(filteredMoneyBankLedger, 'No transactions matched.')}
                  </>
                )}

                {treasury && moneyBankSubTab === 'in' && (
                  <>
                    <div className="reports-split-grid gap-2 sm:gap-3">
                      {[
                        { label: 'Iliyoingia', value: `${currency}${Math.round(moneyBankTotals.moneyIn).toLocaleString()}`, icon: ArrowDownRight, color: 'text-emerald-700' },
                        { label: 'Miamala', value: moneyBankTotals.inCount.toLocaleString(), icon: FileText, color: 'text-slate-900' },
                      ].map((metric, i) => (
                        <div key={i} className="bg-slate-50 p-3 rounded-2xl border border-slate-200 overflow-hidden">
                          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                            <div className="w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-500 shadow-sm shrink-0">
                              <metric.icon className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                            </div>
                            <h6 className="text-[10px] sm:text-xs font-bold text-slate-500 uppercase tracking-wide leading-tight min-w-0 flex-1">{metric.label}</h6>
                          </div>
                          <p className={`text-base sm:text-lg font-black mt-1.5 truncate ${metric.color}`}>{metric.value}</p>
                        </div>
                      ))}
                    </div>
                    {renderMoneyBankEntryList(moneyBankInEntries, 'No money-in transactions matched.')}
                  </>
                )}

                {treasury && moneyBankSubTab === 'out' && (
                  <>
                    <div className="reports-split-grid gap-2 sm:gap-3">
                      {[
                        { label: 'Iliyotoka', value: `${currency}${Math.round(moneyBankTotals.moneyOut).toLocaleString()}`, icon: ArrowUpRight, color: 'text-rose-600' },
                        { label: 'Miamala', value: moneyBankTotals.outCount.toLocaleString(), icon: FileText, color: 'text-slate-900' },
                      ].map((metric, i) => (
                        <div key={i} className="bg-slate-50 p-3 rounded-2xl border border-slate-200 overflow-hidden">
                          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                            <div className="w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-500 shadow-sm shrink-0">
                              <metric.icon className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                            </div>
                            <h6 className="text-[10px] sm:text-xs font-bold text-slate-500 uppercase tracking-wide leading-tight min-w-0 flex-1">{metric.label}</h6>
                          </div>
                          <p className={`text-base sm:text-lg font-black mt-1.5 truncate ${metric.color}`}>{metric.value}</p>
                        </div>
                      ))}
                    </div>
                    {renderMoneyBankEntryList(moneyBankOutEntries, 'No money-out transactions matched.')}
                  </>
                )}

                {moneyBankSubTab === 'debts' && (
                  <>
                    <div className="reports-split-grid gap-2 sm:gap-3">
                      {[
                        { label: 'Unaodai (Wateja)', value: `${currency}${Math.round(moneyBankDebtTotals.totalReceivable).toLocaleString()}`, icon: ArrowDownRight, color: 'text-emerald-700', sub: `${moneyBankReceivables.length} wateja` },
                        { label: 'Unadaiwa (Wasambazaji)', value: `${currency}${Math.round(moneyBankDebtTotals.totalPayable).toLocaleString()}`, icon: ArrowUpRight, color: 'text-rose-600', sub: `${moneyBankPayables.length} wasambazaji` },
                      ].map((metric, i) => (
                        <div key={i} className="bg-slate-50 p-3 rounded-2xl border border-slate-200 overflow-hidden">
                          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                            <div className="w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-500 shadow-sm shrink-0">
                              <metric.icon className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                            </div>
                            <h6 className="text-[10px] sm:text-xs font-bold text-slate-500 uppercase tracking-wide leading-tight min-w-0 flex-1">{metric.label}</h6>
                          </div>
                          <p className={`text-base sm:text-lg font-black mt-1.5 truncate ${metric.color}`}>{metric.value}</p>
                          <p className="text-[10px] text-slate-400 mt-0.5">{metric.sub}</p>
                        </div>
                      ))}
                    </div>

                    <div className="space-y-2">
                      <h4 className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Wateja wanaodaiwa</h4>
                      <div className="hidden md:block overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-50 border-b border-slate-200">
                            <tr>
                              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Customer</th>
                              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Phone</th>
                              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Unpaid Sales</th>
                              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Amount Due</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {moneyBankReceivables.map(r => (
                              <tr key={`${r.name}-${r.phone}`} className="hover:bg-slate-50 transition-colors">
                                <td translate="no" className="p-3 font-medium text-slate-800">{r.name}</td>
                                <td className="p-3 text-slate-500 font-mono">{r.phone || '—'}</td>
                                <td className="p-3 text-right text-slate-600">{r.count}</td>
                                <td className="p-3 text-right font-mono font-black text-emerald-700">{currency}{Math.round(r.amountDue).toLocaleString()}</td>
                              </tr>
                            ))}
                            {moneyBankReceivables.length === 0 && (
                              <tr><td colSpan={4} className="p-8 text-center text-slate-400">Hakuna deni la mteja lililobaki kwa kipindi hiki.</td></tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                      <div className="md:hidden space-y-2.5">
                        {moneyBankReceivables.map(r => (
                          <div key={`${r.name}-${r.phone}`} className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-xs flex items-center gap-3">
                            <div className="flex-1 min-w-0">
                              <p translate="no" className="text-xs font-bold text-slate-800 truncate">{r.name}</p>
                              <p className="text-[10px] text-slate-400 mt-0.5">{r.phone || '—'} · {r.count} unpaid sales</p>
                            </div>
                            <p className="text-xs font-mono font-black shrink-0 text-emerald-700">{currency}{Math.round(r.amountDue).toLocaleString()}</p>
                          </div>
                        ))}
                        {moneyBankReceivables.length === 0 && (
                          <div className="py-8 text-center text-slate-400 text-xs">Hakuna deni la mteja lililobaki kwa kipindi hiki.</div>
                        )}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <h4 className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Wasambazaji tunaowadai</h4>
                      <div className="hidden md:block overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-50 border-b border-slate-200">
                            <tr>
                              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Supplier</th>
                              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Unpaid Purchases</th>
                              <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Amount Due</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {moneyBankPayables.map(p => (
                              <tr key={p.name} className="hover:bg-slate-50 transition-colors">
                                <td translate="no" className="p-3 font-medium text-slate-800">{p.name}</td>
                                <td className="p-3 text-right text-slate-600">{p.count}</td>
                                <td className="p-3 text-right font-mono font-black text-rose-600">{currency}{Math.round(p.amountDue).toLocaleString()}</td>
                              </tr>
                            ))}
                            {moneyBankPayables.length === 0 && (
                              <tr><td colSpan={3} className="p-8 text-center text-slate-400">Hakuna deni la msambazaji lililobaki kwa kipindi hiki.</td></tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                      <div className="md:hidden space-y-2.5">
                        {moneyBankPayables.map(p => (
                          <div key={p.name} className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-xs flex items-center gap-3">
                            <div className="flex-1 min-w-0">
                              <p translate="no" className="text-xs font-bold text-slate-800 truncate">{p.name}</p>
                              <p className="text-[10px] text-slate-400 mt-0.5">{p.count} unpaid purchases</p>
                            </div>
                            <p className="text-xs font-mono font-black shrink-0 text-rose-600">{currency}{Math.round(p.amountDue).toLocaleString()}</p>
                          </div>
                        ))}
                        {moneyBankPayables.length === 0 && (
                          <div className="py-8 text-center text-slate-400 text-xs">Hakuna deni la msambazaji lililobaki kwa kipindi hiki.</div>
                        )}
                      </div>
                    </div>
                  </>
                )}
                {treasury && treasury.hasMore && moneyBankSubTab !== 'debts' && (
                  <div className="flex justify-center pt-3">
                    <button type="button" onClick={() => void loadMoreTreasury()}
                      disabled={treasuryMoreLoading}
                      className="rounded-xl border border-emerald-200 px-4 py-2 text-xs font-bold text-emerald-700 disabled:opacity-50">
                      {treasuryMoreLoading ? 'Loading…' : 'Load older transactions (50)'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {reportTab === 'product-monitoring' && (
          <div className="space-y-6">
            <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <h3 data-orvix-tour-point="reports:body-product-monitoring" className="order-2 sm:order-1 font-black text-slate-800 uppercase tracking-wider">Product Profit Audit</h3>
                <button
                  data-orvix-tour-point="reports:pdf" onClick={printActiveReportPdf}
                  disabled={!!reportPdfStatus}
                  className="order-1 sm:order-2 bg-slate-900 text-white px-3 py-1.5 sm:px-4 sm:py-2 rounded-xl text-[11px] sm:text-xs font-bold uppercase flex items-center justify-center gap-2 transition-all active:scale-95 shadow-sm shrink-0 disabled:opacity-60 disabled:cursor-wait"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Export PDF</span>
                </button>
              </div>

              <div className="flex bg-slate-100 p-1 rounded-xl border border-slate-200 text-[11px] font-bold w-full sm:w-auto sm:inline-flex overflow-x-auto no-scrollbar">
                {([
                  { id: 'overview', label: 'Overview' },
                  { id: 'drilldown', label: 'Product Lookup' },
                  { id: 'velocity', label: 'Velocity' },
                ] as const).map(v => (
                  <button
                    key={v.id}
                    onClick={() => setAuditView(v.id)}
                    className={`flex-1 sm:flex-none px-4 py-2 rounded-lg transition-colors whitespace-nowrap ${
                      auditView === v.id ? 'bg-white text-emerald-700 shadow-sm' : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {v.label}
                  </button>
                ))}
              </div>

              <div id="reports-a4-pdf-template">
              {auditView === 'overview' && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200">
                      <tr>
                        <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">#</th>
                        <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Product</th>
                        <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Units Sold</th>
                        <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Revenue</th>
                        <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Profit</th>
                        <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Margin</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {productAuditRows.map((row, idx) => (
                        <tr key={row.product.id} className="hover:bg-slate-50 transition-colors">
                          <td className="p-3">
                            <span className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-[10px] font-black font-mono ${
                              idx === 0 ? 'bg-amber-100 text-amber-700'
                                : idx === 1 ? 'bg-slate-200 text-slate-600'
                                : idx === 2 ? 'bg-orange-100 text-orange-700'
                                : 'text-slate-400'
                            }`}>{idx + 1}</span>
                          </td>
                          <td className="p-3">
                            <p translate="no" className="font-bold text-slate-800">{row.product.name}</p>
                            <p translate="no" className="text-[10px] text-slate-400 font-mono">{row.product.sku}</p>
                          </td>
                          <td className="p-3 text-right font-mono text-slate-700">{formatProductQuantity(row.qty, row.product)}</td>
                          <td className="p-3 text-right font-mono text-slate-700">{currency}{Math.round(row.revenue).toLocaleString()}</td>
                          <td className={`p-3 text-right font-mono font-black ${row.profit >= 0 ? 'text-emerald-700' : 'text-rose-600'}`}>{currency}{Math.round(row.profit).toLocaleString()}</td>
                          <td className="p-3 text-right font-mono text-slate-600">{row.margin.toFixed(1)}%</td>
                        </tr>
                      ))}
                      {productAuditRows.length === 0 && (
                        <tr>
                          <td colSpan={6} className="p-10 text-center text-slate-400">
                            <div className="flex flex-col items-center gap-2">
                              <Tag className="w-8 h-8 text-slate-200" />
                              <span>No sales recorded for this period.</span>
                            </div>
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {auditView === 'drilldown' && (
                <div className="space-y-6">
                  <div className="max-w-md">
                    <ModernSelect
                      title="Select a Product"
                      searchable
                      searchPlaceholder="Search by name, SKU or barcode"
                      value={selectedMonitoredProductId}
                      options={productDrilldownOptions}
                      onChange={setSelectedMonitoredProductId}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {[
                      { label: 'Units Sold', value: productDrilldownStats.product ? formatProductQuantity(productDrilldownStats.qty, productDrilldownStats.product) : productDrilldownStats.qty.toLocaleString(), icon: Package, color: 'text-slate-900' },
                      { label: 'Revenue Generated', value: `${currency}${Math.round(productDrilldownStats.revenue).toLocaleString()}`, icon: DollarSign, color: 'text-slate-900' },
                      { label: 'Profit Generated', value: `${currency}${Math.round(productDrilldownStats.profit).toLocaleString()}`, icon: TrendingUp, color: productDrilldownStats.profit >= 0 ? 'text-emerald-700' : 'text-rose-600' },
                    ].map((metric, i) => (
                      <div key={i} className="bg-slate-50 p-4 rounded-2xl border border-slate-200 flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-500 shadow-sm">
                            <metric.icon className="w-5 h-5" />
                          </div>
                          <div className="text-left">
                            <h6 className="text-sm font-bold text-slate-900">{metric.label}</h6>
                            <p className="text-xs text-slate-500">{productDrilldownStats.product ? productDrilldownStats.product.name : 'All products, period total'}</p>
                          </div>
                        </div>
                        <div className="text-right">
                          <p className={`text-sm font-black ${metric.color}`}>{metric.value}</p>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex items-center justify-between">
                    <span className="text-sm font-bold text-slate-700">Margin</span>
                    <span className="text-sm font-black text-slate-900 font-mono">{productDrilldownStats.margin.toFixed(1)}%</span>
                  </div>

                  <div>
                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-2">Daily Units Sold</p>
                    {productDrilldownStats.dailyTrend.length === 0 ? (
                      <div className="p-10 text-center text-slate-400 bg-slate-50 rounded-2xl border border-slate-200">
                        <Package className="w-8 h-8 text-slate-200 mx-auto mb-2" />
                        <span>No sales recorded for this period.</span>
                      </div>
                    ) : (
                      <div className="h-56 bg-slate-50 rounded-2xl border border-slate-200 p-3">
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart data={productDrilldownStats.dailyTrend}>
                            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                            <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                            <YAxis tick={{ fontSize: 10, fill: '#94a3b8' }} axisLine={false} tickLine={false} allowDecimals={false} />
                            <Tooltip contentStyle={{ borderRadius: 12, fontSize: 11, border: '1px solid #e2e8f0' }} />
                            <Line type="monotone" dataKey="qty" name="Units Sold" stroke="#059669" strokeWidth={2} dot={{ r: 3, fill: '#059669' }} activeDot={{ r: 5 }} />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {auditView === 'velocity' && (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-2xl p-1 max-w-md">
                    <button
                      type="button"
                      onClick={() => setVelocitySortOrder('desc')}
                      className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl text-xs font-black transition-all cursor-pointer border-none ${velocitySortOrder === 'desc' ? 'bg-emerald-600 text-white shadow-sm' : 'text-slate-500 bg-transparent hover:bg-slate-100'}`}
                    >
                      <TrendingUp className="w-3.5 h-3.5" /> Fast Movers
                    </button>
                    <button
                      type="button"
                      onClick={() => setVelocitySortOrder('asc')}
                      className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl text-xs font-black transition-all cursor-pointer border-none ${velocitySortOrder === 'asc' ? 'bg-rose-600 text-white shadow-sm' : 'text-slate-500 bg-transparent hover:bg-slate-100'}`}
                    >
                      <MinusCircle className="w-3.5 h-3.5" /> Slow Movers
                    </button>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 border-b border-slate-200">
                        <tr>
                          <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">#</th>
                          <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Product</th>
                          <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Category</th>
                          <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Units Sold</th>
                          <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Velocity / Day</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {velocityRows.slice(0, 50).map((row, idx) => (
                          <tr key={row.product.id} className="hover:bg-slate-50 transition-colors">
                            <td className="p-3 text-slate-400 font-mono">{idx + 1}</td>
                            <td className="p-3">
                              <p translate="no" className="font-bold text-slate-800">{row.product.name}</p>
                              <p translate="no" className="text-[10px] text-slate-400 font-mono">{row.product.sku}</p>
                            </td>
                            <td className="p-3 text-slate-600">{row.product.category || 'General'}</td>
                            <td className="p-3 text-right font-mono text-slate-700">{formatProductQuantity(row.qty, row.product)}</td>
                            <td className={`p-3 text-right font-mono font-black ${velocitySortOrder === 'desc' ? 'text-emerald-700' : 'text-rose-600'}`}>{row.perDay.toFixed(2)}/day</td>
                          </tr>
                        ))}
                        {velocityRows.length === 0 && (
                          <tr>
                            <td colSpan={5} className="p-10 text-center text-slate-400">
                              <div className="flex flex-col items-center gap-2">
                                <ArrowUpDown className="w-8 h-8 text-slate-200" />
                                <span>No products to rank yet.</span>
                              </div>
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              </div>
            </div>
          </div>
        )}

        {reportTab === 'deliveries' && (
          <div className="space-y-6">
            <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="order-2 sm:order-1">
                  <h3 data-orvix-tour-point="reports:body-deliveries" className="font-black text-slate-800 uppercase tracking-wider">Delivery Operations</h3>
                  <p className="text-xs text-slate-500 mt-1">Full delivery history (not limited by the Date range above).</p>
                </div>
                <button
                  data-orvix-tour-point="reports:pdf" onClick={printActiveReportPdf}
                  disabled={!!reportPdfStatus}
                  className="order-1 sm:order-2 bg-slate-900 text-white px-3 py-1.5 sm:px-4 sm:py-2 rounded-xl text-[11px] sm:text-xs font-bold uppercase flex items-center justify-center gap-2 transition-all active:scale-95 shadow-sm shrink-0 disabled:opacity-60 disabled:cursor-wait"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Export PDF</span>
                </button>
              </div>

              <div id="reports-a4-pdf-template" className="space-y-6">
                <DeliveryTreasuryPanel
                  tenantId={activeTenant.id}
                  branchId={activeBranch?.id || null}
                  startDate={startDateStr}
                  endDate={endDateStr}
                  currency={currency}
                />
                <p className="text-[11px] text-slate-500">Operational delivery history below is all-time; quoted fees are not necessarily collected money.</p>
              <div className="reports-split-grid gap-2 sm:gap-3">
                {[
                  { label: 'Fulfillments', value: deliveryReportStats.validDeliveries.length.toLocaleString(), icon: Truck, color: 'text-slate-900' },
                  { label: 'Quoted Delivery Fees', value: `${currency}${Math.round(deliveryReportStats.quotedFees).toLocaleString()}`, icon: DollarSign, color: 'text-slate-900' },
                  { label: 'Pending / Dispatched', value: deliveryReportStats.pendingCount.toLocaleString(), icon: Truck, color: 'text-amber-700' },
                  { label: 'Delivered', value: deliveryReportStats.deliveredCount.toLocaleString(), icon: Truck, color: 'text-emerald-700' },
                ].map((metric, i) => (
                  <div key={i} className="bg-slate-50 p-3 rounded-2xl border border-slate-200 overflow-hidden">
                    <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                      <div className="w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-500 shadow-sm shrink-0">
                        <metric.icon className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                      </div>
                      <h6 className="text-[10px] sm:text-xs font-bold text-slate-500 uppercase tracking-wide leading-tight min-w-0 flex-1">{metric.label}</h6>
                    </div>
                    <p className={`text-base sm:text-lg font-black mt-1.5 truncate ${metric.color}`}>{metric.value}</p>
                  </div>
                ))}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Date</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Customer</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Rider / Driver</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Destination</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-center">Status</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Fee</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {deliveryReportStats.validDeliveries.map(d => (
                      <tr key={d.id} className="hover:bg-slate-50 transition-colors">
                        <td className="p-3 text-slate-500 whitespace-nowrap">{formatLocalDate(new Date(d.timestamp))}</td>
                        <td translate="no" className="p-3 font-medium text-slate-800">{d.customerName}</td>
                        <td className="p-3 text-slate-600">{d.riderDetails?.name || d.riderId || 'Unassigned'}</td>
                        <td className="p-3 text-slate-600 max-w-[180px] truncate">{d.customerAddress || '—'}</td>
                        <td className="p-3 text-center">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            d.status === 'Delivered' ? 'bg-emerald-100 text-emerald-700'
                              : d.status === 'Dispatched' ? 'bg-amber-100 text-amber-700'
                              : 'bg-slate-100 text-slate-600'
                          }`}>{d.status}</span>
                        </td>
                        <td className="p-3 text-right font-mono font-black text-slate-900">{currency}{Math.round(d.deliveryCost || 0).toLocaleString()}</td>
                      </tr>
                    ))}
                    {deliveryReportStats.validDeliveries.length === 0 && (
                      <tr>
                        <td colSpan={6} className="p-10 text-center text-slate-400">
                          <div className="flex flex-col items-center gap-2">
                            <Truck className="w-8 h-8 text-slate-200" />
                            <span>No deliveries logged for this period.</span>
                          </div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              </div>
            </div>
          </div>
        )}

        {reportTab === 'purchases-report' && (
          <div className="space-y-6">
            <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <h3 data-orvix-tour-point="reports:body-purchases-report" className="order-2 sm:order-1 font-black text-slate-800 uppercase tracking-wider">Purchases Ledger</h3>
                <button
                  data-orvix-tour-point="reports:pdf" onClick={printActiveReportPdf}
                  disabled={!!reportPdfStatus}
                  className="order-1 sm:order-2 bg-slate-900 text-white px-3 py-1.5 sm:px-4 sm:py-2 rounded-xl text-[11px] sm:text-xs font-bold uppercase flex items-center justify-center gap-2 transition-all active:scale-95 shadow-sm shrink-0 disabled:opacity-60 disabled:cursor-wait"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Export PDF</span>
                </button>
              </div>

              <div id="reports-a4-pdf-template" className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[
                  { label: 'Total Purchased', value: `${currency}${Math.round(purchaseReportStats.totalPurchased).toLocaleString()}`, icon: ShoppingCart, color: 'text-slate-900' },
                  { label: 'Amount Paid', value: `${currency}${Math.round(purchaseReportStats.totalPaid).toLocaleString()}`, icon: DollarSign, color: 'text-emerald-700' },
                  { label: 'Outstanding Balance', value: `${currency}${Math.round(purchaseReportStats.totalOutstanding).toLocaleString()}`, icon: Receipt, color: purchaseReportStats.totalOutstanding > 0 ? 'text-amber-600' : 'text-slate-900' },
                ].map((metric, i) => (
                  <div key={i} className="bg-slate-50 p-4 rounded-2xl border border-slate-200 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-500 shadow-sm">
                        <metric.icon className="w-5 h-5" />
                      </div>
                      <div className="text-left">
                        <h6 className="text-sm font-bold text-slate-900">{metric.label}</h6>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className={`text-sm font-black ${metric.color}`}>{metric.value}</p>
                    </div>
                  </div>
                ))}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Date</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Supplier</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Total</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Paid</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Due</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-center">Destination</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-center">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {purchaseReportStats.sorted.map((p: any) => (
                      <tr key={p.id} className="hover:bg-slate-50 transition-colors">
                        <td className="p-3 text-slate-500 whitespace-nowrap">{formatLocalDate(new Date(p.timestamp))}</td>
                        <td translate="no" className="p-3 font-medium text-slate-800">{p.supplierName}</td>
                        <td className="p-3 text-right font-mono font-black text-slate-900">{currency}{Math.round(p.totalAmount || 0).toLocaleString()}</td>
                        <td className="p-3 text-right font-mono text-emerald-700">{currency}{Math.round(p.amountPaid || 0).toLocaleString()}</td>
                        <td className={`p-3 text-right font-mono ${(p.amountDue || 0) > 0 ? 'text-amber-600 font-bold' : 'text-slate-500'}`}>{currency}{Math.round(p.amountDue || 0).toLocaleString()}</td>
                        <td className="p-3 text-center">
                          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-bold uppercase">{p.destination}</span>
                        </td>
                        <td className="p-3 text-center">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            p.deliveryStatus === 'Full order delivered' ? 'bg-emerald-100 text-emerald-700'
                              : p.deliveryStatus === 'Partial' ? 'bg-amber-100 text-amber-700'
                              : 'bg-slate-100 text-slate-600'
                          }`}>{p.deliveryStatus}</span>
                        </td>
                      </tr>
                    ))}
                    {purchaseReportStats.sorted.length === 0 && (
                      <tr>
                        <td colSpan={7} className="p-10 text-center text-slate-400">
                          <div className="flex flex-col items-center gap-2">
                            <ShoppingCart className="w-8 h-8 text-slate-200" />
                            <span>No purchases recorded for this period.</span>
                          </div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              </div>
            </div>
          </div>
        )}

        {reportTab === 'stock-adjustment' && (
          <div className="space-y-6">
            <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="order-2 sm:order-1">
                  <h3 data-orvix-tour-point="reports:body-stock-adjustment" className="font-black text-slate-800 uppercase tracking-wider">Stock Adjustment Log</h3>
                  {stockLoading && <p className="text-xs text-slate-500">Loading stock adjustment history…</p>}
                  {stockError && <p role="alert" className="text-xs text-rose-700">Stock Adjustment report unavailable: {stockError}</p>}
                  <p className="text-xs text-slate-500 mt-1">Manual stock additions and deductions from Products → Adjust Stock.</p>
                </div>
                <button
                  data-orvix-tour-point="reports:pdf" onClick={printActiveReportPdf}
                  disabled={!!reportPdfStatus || stockLoading || !!stockError}
                  className="order-1 sm:order-2 bg-slate-900 text-white px-3 py-1.5 sm:px-4 sm:py-2 rounded-xl text-[11px] sm:text-xs font-bold uppercase flex items-center justify-center gap-2 transition-all active:scale-95 shadow-sm shrink-0 disabled:opacity-60 disabled:cursor-wait"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Export PDF</span>
                </button>
              </div>

              <div id="reports-a4-pdf-template" className={stockLoading || stockError ? 'hidden' : 'space-y-6'}>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[
                  { label: 'Total Events', value: stockAdjustmentRows.length.toLocaleString(), icon: ArrowUpDown, color: 'text-slate-900' },
                  { label: 'Units Added', value: `+${stockAdjustmentTotals.totalAdded.toLocaleString()}`, icon: TrendingUp, color: 'text-emerald-700' },
                  { label: 'Units Deducted', value: `-${stockAdjustmentTotals.totalDeducted.toLocaleString()}`, icon: MinusCircle, color: 'text-rose-600' },
                ].map((metric, i) => (
                  <div key={i} className="bg-slate-50 p-4 rounded-2xl border border-slate-200 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-500 shadow-sm">
                        <metric.icon className="w-5 h-5" />
                      </div>
                      <div className="text-left">
                        <h6 className="text-sm font-bold text-slate-900">{metric.label}</h6>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className={`text-sm font-black ${metric.color}`}>{metric.value}</p>
                    </div>
                  </div>
                ))}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Date &amp; Time</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Product</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-center">Type</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Qty</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">Before</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider text-right">After</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Reason</th>
                      <th className="p-3 font-bold text-slate-500 uppercase tracking-wider">Staff</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {stockAdjustmentRows.map((a: any, i: number) => (
                      <tr key={a.id || i} className="hover:bg-slate-50 transition-colors">
                        <td className="p-3 text-slate-500 whitespace-nowrap">{new Date(a.adjustedAt).toLocaleDateString()} {new Date(a.adjustedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
                        <td className="p-3">
                          <p translate="no" className="font-bold text-slate-800">{a.productName}</p>
                          <p className="text-[10px] text-slate-400 font-mono">{a.sku || '—'}</p>
                        </td>
                        <td className="p-3 text-center">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${a.type === 'add' ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}`}>
                            {a.type === 'add' ? '+ Add' : '− Deduct'}
                          </span>
                        </td>
                        <td className={`p-3 text-right font-mono font-black ${a.type === 'add' ? 'text-emerald-700' : 'text-rose-600'}`}>{a.type === 'add' ? '+' : '-'}{a.qty}</td>
                        <td className="p-3 text-right font-mono text-slate-500">{a.previousStock}</td>
                        <td className="p-3 text-right font-mono font-bold text-slate-800">{a.newStock}</td>
                        <td className="p-3 text-slate-500 max-w-[180px] truncate">{a.reason || '—'}</td>
                        <td className="p-3 text-slate-500">{a.performedByName || '—'}</td>
                      </tr>
                    ))}
                    {!stockLoading && !stockError && stockAdjustmentRows.length === 0 && (
                      <tr>
                        <td colSpan={8} className="p-10 text-center text-slate-400">
                          <div className="flex flex-col items-center gap-2">
                            <ArrowUpDown className="w-8 h-8 text-slate-200" />
                            <span>No stock adjustments in this date range.</span>
                            <span className="text-[11px] text-slate-300">Historical manual changes saved only to old device caches may be unavailable. Future adjustments will be recorded securely.</span>
                          </div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              </div>
            </div>
          </div>
        )}

        {reportTab !== 'p&l' && reportTab !== 'sales-report' && reportTab !== 'inventory' && reportTab !== 'expenses' && reportTab !== 'money-bank' && reportTab !== 'product-monitoring' && reportTab !== 'payments' && reportTab !== 'deliveries' && reportTab !== 'purchases-report' && reportTab !== 'stock-adjustment' && (
          <div className="flex flex-col items-center justify-center py-20 text-center space-y-4">
            <div className="p-6 bg-slate-50 rounded-full text-slate-300">
              <FileText className="w-12 h-12" />
            </div>
            <div className="px-4">
              <h5 className="text-lg font-black text-slate-900">{REPORT_DOCUMENT_TITLES[reportTab]}</h5>
              <p className="text-sm text-slate-500 max-w-xs mx-auto">
                This report is currently being generated. Please check back in a moment.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

