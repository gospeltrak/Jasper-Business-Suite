import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '../shared/contexts/LanguageContext';
import { confirmConnectivityLoss, normalizeActionNotice, permissionNotice, offlineNotice, OFFLINE_CONFIRMATION_MS } from '../shared/utils/actionNoticePolicy';
import { useTenantLogo } from '../shared/contexts/TenantLogoContext';
import { useTheme } from '../shared/contexts/ThemeContext';
import { useJasperNotifications } from '../shared/contexts/JasperNotificationContext';
import { Branch, BranchStaffAssignment, BranchStock, User, Tenant, Product, Sale, SyncLog, Supplier, Expense, Purchase, PurchasePaymentAllocation, Delivery, DeliveryRider, SystemSettings, SaleItem } from "../types";
import { 
  DEFAULT_TENANTS, 
  DEFAULT_PRODUCTS, 
  DEFAULT_SUPPLIERS,
  MOCK_SALES_HISTORY,
  MOCK_EXPENSES_HISTORY
} from '../data';
import { lazyWithReload } from '../shared/utils/lazyWithReload';

// Subcomponents imports
// Each dashboard tab (and the SaaS admin view) is code-split via React.lazy().
// Importing them eagerly means every tab's code (POS, products, cash & bank,
// forecasting, settings, the entire SaaS admin panel, etc.) has to be
// downloaded AND parsed/executed as one monolithic bundle before ANY tab can
// render, even though a login only ever needs the one tab the user lands on.
// See STEP1_INSPECTION_REPORT.md / commit history for the original fix and
// why this must stay lazy-loaded.
const DashboardOverview = lazyWithReload('DashboardOverview', () => import('../modules/overview/DashboardOverview'));
const DashboardPOS = lazyWithReload('DashboardPOS', () => import('../modules/pos/DashboardPOS'));
const DashboardProducts = lazyWithReload('DashboardProducts', () => import('../modules/products/DashboardProducts'));
const DashboardSuppliers = lazyWithReload('DashboardSuppliers', () => import('../modules/suppliers/DashboardSuppliers'));
const DashboardLogsAndSync = lazyWithReload('DashboardLogsAndSync', () => import('../modules/logs-sync/DashboardLogsAndSync'));
const DashboardReports = lazyWithReload('DashboardReports', () => import('../modules/reports/DashboardReports'));
const DashboardExpenses = lazyWithReload('DashboardExpenses', () => import('../modules/expenses/DashboardExpenses'));
const DashboardSalesList = lazyWithReload('DashboardSalesList', () => import('../modules/sales/DashboardSalesList'));
const OrvixProSettleWorkspace = lazyWithReload('OrvixProSettleWorkspace', () => import('../modules/sales/OrvixProSettleWorkspace'));
const OrvixProAccountabilityWorkspace = lazyWithReload('OrvixProAccountabilityWorkspace', () => import('../modules/sales/OrvixProAccountabilityWorkspace'));

const DashboardForecasting = lazyWithReload('DashboardForecasting', () => import('../modules/forecasting/DashboardForecasting'));
const DashboardCashBank = lazyWithReload('DashboardCashBank', () => import('../modules/cash-bank/DashboardCashBank'));
import { saveData } from '../shared/utils/dbSync';
import { loadOrvixProFeatures, ORVIX_PRO_DISABLED, type OrvixProFeatures } from '../shared/utils/orvixProEntitlement';
import { findBatchBarcodeConflict } from '../modules/products/utils/barcodeUniqueness';
import type { ManualStockAudit } from '../modules/products/utils/manualStockAdjustment';
const DashboardPurchases = lazyWithReload('DashboardPurchases', () => import('../modules/purchases/DashboardPurchases'));
const DashboardDeliveries = lazyWithReload('DashboardDeliveries', () => import('../modules/deliveries/DashboardDeliveries'));
const DashboardSandboxVerticals = lazyWithReload('DashboardSandboxVerticals', () => import('../modules/verticals/DashboardSandboxVerticals'));
const DashboardWhiteLabel = lazyWithReload('DashboardWhiteLabel', () => import('../modules/white-label/DashboardWhiteLabel'));
const DashboardSettings = lazyWithReload('DashboardSettings', () => import('../modules/settings/DashboardSettings'));
const DashboardStaff = lazyWithReload('DashboardStaff', () => import('../modules/staff/DashboardStaff'));
import DashboardScreenErrorBoundary from '../shared/components/DashboardScreenErrorBoundary';
import GlobalStickyAd from '../shared/components/GlobalStickyAd';
const SuperSaaSAdminView = lazyWithReload('SuperSaaSAdminView', () => import('../modules/platform-admin/components/SuperSaaSAdminView'));
import DuressDashboard from '../shared/components/DuressDashboard';

import { savePendingSaleOffline } from '../shared/utils/offlineDb';
import { createCleanTenantSettings, isDemoTenant } from '../shared/utils/tenantIsolation';
import { addTenantPurchasePayment, sendTenantPurchaseToShop, cancelTenantSaleAtomically, flushPendingTenantWorkspace, hasPendingTenantWorkspaceSave, loadTenantProductFresh, loadTenantWorkspace, loadTenantWorkspaceCore, markTenantProductsUpdated, readCachedWorkspace, reloadTenantWorkspace, saveTenantDeliveriesOnly, saveTenantExpensesOnly, saveTenantProductsOnly, saveTenantPurchasesOnly, saveTenantSalesOnly, saveTenantSettings, scheduleTenantWorkspaceSave, subscribeToTenantBusinessType, subscribeToTenantWorkspace, TenantWorkspace, waitForTenantWorkspaceLoad, workspaceHasBusinessData } from '../shared/utils/tenantWorkspace';
import { safeSetJsonItem, safeSetTenantMapItem } from '../shared/utils/dataSafety';
import { findPaymentChannel, getDebtCollectionPaymentChannels, getTreasuryPaymentMethods, reconcilePaymentChannels } from '../shared/utils/paymentAccounts';
import { markLocalProductTombstones, mergeProductTombstones, mergeProductsForSync, readLocalProductTombstones, stampProductsForSync, writeLocalProductTombstones } from '../modules/products/utils/productSync';
import { pharmacyHierarchyMatches } from '../modules/verticals/utils/pharmacyHierarchyPersistence';
import {
  attachPayloadSaleTombstones,
  markLocalSaleTombstone,
  readLocalSaleTombstones,
  reverseSaleInventory,
  saleHasTenantConflict,
} from '../modules/sales/utils/saleSync';
import { mergeSettingsForSync, stampSettingsForSync } from '../shared/utils/settingsSync';
import { BranchProvider, useBranchContext, useOptionalBranchContext } from '../modules/branches/BranchContext';
import GlobalBranchSwitcher from '../modules/branches/components/GlobalBranchSwitcher';
import {
  mergeScopedProducts,
  recordBelongsToActiveBranch,
  replaceScopedBranchRecords,
  scopeBranchRecords,
  scopeProductsForBranch,
  type ActiveBranchSelection,
} from '../modules/branches/branchScope';
import { ONLINE_ONLY_WRITE_MESSAGE, canWriteBusinessDataOnline } from '../shared/utils/onlineOnly';
import { getSecureDataBridgeClient, isPlaceholderSecureDataBridgeClient } from '../shared/dataBridge/secureDataBridge';
import { saveExpensePayment, saveFundedPurchase, addSalePayment } from '../modules/cash-bank/utils/operationPayments';
import DashboardFundsTransfer from '../modules/cash-bank/DashboardFundsTransfer';
import { collectDeliveryPayment, syncTreasuryPaymentAccounts, postTreasurySplitIncome, reverseTreasuryEntry } from '../modules/cash-bank/utils/treasuryApi';
import { reversePurchaseInventory } from '../shared/utils/inventoryCosting';
import { isPurchaseFundingBalanced, registeredPurchaseFunding } from '../modules/purchases/utils/purchaseFunding';
import { getSubscriptionReminder, getSubscriptionReminderKey } from '../shared/utils/subscriptionReminder';
import { compressPaymentReceipt } from '../shared/utils/imageCompression';
import { formatLocalDate } from '../shared/utils/localDate';
import { Shield, AlertTriangle, CreditCard as CardIcon, Bell } from "lucide-react";
import { 
  getSubscriptionState, 
  checkSubscriptionStatus, 
  loadSubscriptionFromDB,
  SUBSCRIPTION_PLANS, 
  PAID_PACKAGE_IDS,
  isTenantPackageTabAllowed,
  normalizeSubscriptionPlanId,
  SubscriptionPlanId,
  SubscriptionState
} from '../shared/utils/subscription';

const DashboardBranchesSettings = lazyWithReload('DashboardBranchesSettings', () => import('../modules/branches/components/DashboardBranchesSettings'));

import { BookOpen, LogOut, LayoutDashboard, ShoppingCart, Package, Users, Activity, Database, Building, TrendingUp, FileText, Receipt, Truck, Globe, Clock, Settings as SettingsIcon, Wallet, ChevronLeft, ChevronRight, Award, MessageSquare, Inbox, MonitorPlay, Menu, X, Sun, Moon, PieChart, TrendingDown, CloudLightning, MapPin, MinusCircle, Handshake, LoaderCircle, Network } from "lucide-react";

// A high-fidelity composite component representing a rider on a motorcycle with a delivery basket on their back
function DeliveryMotorcycleIcon({ className, size = 18 }: { className?: string; size?: number }) {
  return (
    <svg 
      viewBox="0 0 24 24" 
      width={size} 
      height={size} 
      fill="none" 
      stroke="currentColor" 
      strokeWidth="2" 
      strokeLinecap="round" 
      strokeLinejoin="round" 
      className={className}
    >
      {/* Wheels with inner hubs */}
      <circle cx="5" cy="18" r="2.5" />
      <circle cx="19" cy="18" r="2.5" />
      <circle cx="5" cy="18" r="0.8" fill="currentColor" />
      <circle cx="19" cy="18" r="0.8" fill="currentColor" />
      
      {/* Front Fork & Scooter Shield & Body */}
      <path d="M5 18h4.5l1.5-3.5h5.5l2.5 3.5" />
      <path d="M17 14.5l1.5-6" strokeWidth="2.2" />
      <path d="M15.5 8.5h3" />

      {/* Seat */}
      <path d="M8 14.5h4.5" strokeWidth="1.5" />

      {/* Rider Helmet (Head) */}
      <circle cx="12" cy="6" r="1.5" fill="currentColor" />

      {/* Rider's Torso leaning forward slightly */}
      <path d="M10 14l2-5" strokeWidth="1.8" />

      {/* Rider's Arms reaching to the handlebar */}
      <path d="M11.5 9.5l4.5-0.5" />

      {/* Rider's Legs sitting on the scooter */}
      <path d="M10 14l1.5 2H13" />

      {/* Large Delivery Backpack on the rider's back */}
      <rect x="5" y="6" width="4.5" height="5.5" rx="1.2" fill="currentColor" className="text-emerald-500 stroke-none" />
      {/* Backpack design line / straps */}
      <path d="M5.5 8h3.5" stroke="white" strokeWidth="0.8" />
      <path d="M5.5 10h3.5" stroke="white" strokeWidth="0.8" />
      <path d="M9.5 7.5c0.5 0.5 0.8 1.2 0.5 2.2" stroke="currentColor" strokeWidth="1" />
    </svg>
  );
}

interface UI_Toast {
  id: string;
  type: 'success' | 'error' | 'warning' | 'info';
  message: string;
}

interface DashboardProps {
  user: User;
  onLogout: () => void;
  onNavigate: (route: string) => void;
  isDark?: boolean;
  onToggleTheme?: () => void;
  initialTab?: string;
  // Set when a Super Admin is viewing a tenant's workspace from the
  // mirror screen: hides tenant-facing chrome that is meaningless or
  // confusing for an admin just reading/editing data (the PWA install
  // banner, the sticky ad), without touching any data-loading or
  // save logic -- every feature tab, report, and export stays identical.
  mirrorMode?: boolean;
}

import { NotificationCenterModal } from '../shared/components/NotificationCenterModal';

const getInitialSystemSettings = (tenant: Tenant): SystemSettings => {
  if (!isDemoTenant(tenant.id)) return createCleanTenantSettings(tenant);

  return {
    company: {
      companyName: tenant.name,
      usernameKey: tenant.id,
      phone: tenant.id === 't-lagos-01' ? '+234 803 444 5555' : '+254 722 000 111',
      email: 'info@orvix-wholesale.com',
      address: `${tenant.city}, ${tenant.country}`,
      tin: 'TIN-492942-A',
      vat: 'VAT-492040-B',
      currency: tenant.currency,
      timezone: tenant.currencyCode === 'KES' ? 'EAT' : 'WAT',
      themeMode: 'light'
    },
    business: {
      businessName: tenant.name,
      businessPhone: tenant.id === 't-lagos-01' ? '+234 803 444 5555' : '+254 722 000 111',
      businessAddress: `${tenant.city}, ${tenant.country}`,
      businessLogo: '',
      paymentModes: ['Cash', 'Card', 'M-Pesa', 'MTN MoMo', 'Paystack', 'Bank Transfer'],
      registeredStores: ['Main Store', 'In-Shelf Store', 'Backroom Storage']
    },
    productStore: {
      categories: ['Groceries', 'Beverages', 'Electronics', 'Pharmaceuticals', 'Personal Care', 'Homeware'],
      units: ['pcs', 'kg', 'litres', 'box', 'bottle', 'dozen', 'meters'],
      brands: []
    },
    staffs: [
      { id: 'st-01', name: 'John Mwangi', phone: '+254 722 123 456', role: 'Seller', salary: 35000 },
      { id: 'st-02', name: 'Babajide Cole', phone: '+234 802 111 2222', role: 'Delivery Rider / Permanent Driver', salary: 45000 },
      { id: 'st-03', name: 'Kofi Mensah', phone: '+233 244 888 999', role: 'Cashier', salary: 50000 }
    ]
  };
};

const normalizeSystemSettings = (
  tenant: Tenant,
  incoming?: Partial<SystemSettings> | null,
): SystemSettings => {
  // A tenant that has deliberately cleared a list down to zero (e.g.
  // removing every seed category to replace them with their own) must stay
  // empty — falling back to `fallback` here previously meant any list that
  // reached zero items snapped back to the generic seed defaults on the very
  // next save, silently destroying the tenant's real configuration. The
  // fallback now only applies when `value` itself is missing/malformed
  // (undefined, or not an array at all), which is the only case where we
  // don't actually know what the tenant wants.
  const normalizeNamedList = (value: unknown, fallback: string[] = []) => {
    if (!Array.isArray(value)) return fallback;
    return value
      .map((item: any) => {
        if (typeof item === 'string') return item.trim();
        if (!item || typeof item !== 'object') return '';
        return String(item.name || item.label || item.provider || item.value || '').trim();
      })
      .filter(Boolean);
  };
  const normalizeBrandList = (
    value: unknown,
    fallback: Array<{ name: string; logo?: string }> = [],
  ) => {
    if (!Array.isArray(value)) return fallback;
    return value
      .map((item: any) => typeof item === 'string'
        ? { name: item.trim() }
        : { name: String(item?.name || item?.label || '').trim(), logo: item?.logo || item?.logoUrl || undefined })
      .filter((item) => item.name);
  };
  const defaults = getInitialSystemSettings(tenant);
  const merged = mergeSettingsForSync(incoming, defaults);
  const company: Partial<SystemSettings['company']> = merged?.company && typeof merged.company === 'object' ? merged.company : {};
  const business: Partial<SystemSettings['business']> = merged?.business && typeof merged.business === 'object' ? merged.business : {};
  const productStore: Partial<SystemSettings['productStore']> = merged?.productStore && typeof merged.productStore === 'object' ? merged.productStore : {};

  return {
    ...merged,
    company: { ...defaults.company, ...company },
    business: {
      ...defaults.business,
      ...business,
      paymentModes: normalizeNamedList(
        business.paymentModes,
        (defaults.business.paymentModes || []).map((mode: any) => (
          typeof mode === 'string' ? { name: mode } : mode
        )),
      ),
      registeredStores: normalizeNamedList(business.registeredStores, defaults.business.registeredStores),
    },
    productStore: {
      ...defaults.productStore,
      ...productStore,
      categories: normalizeNamedList(productStore.categories, defaults.productStore.categories),
      units: normalizeNamedList(productStore.units, defaults.productStore.units),
      brands: normalizeBrandList(productStore.brands, defaults.productStore.brands),
    },
    staffs: Array.isArray(merged?.staffs) ? merged.staffs : [],
    customRoles: Array.isArray(merged?.customRoles) ? merged.customRoles : [],
    paymentChannels: Array.isArray(merged?.paymentChannels) ? merged.paymentChannels : [],
  };
};

// The local `jasper_custom_tenants` cache is written once at registration
// and otherwise never re-synced from the server. Keep it in step so a
// Super Admin-driven business type change (retail/pharmacy) still shows the
// right value after this browser reloads or the tenant re-logs in later.
const patchCachedTenantBusinessType = (tenantId: string, businessType: string) => {
  try {
    const cached = JSON.parse(onlineStorage.getItem('jasper_custom_tenants') || '[]');
    if (!Array.isArray(cached)) return;
    const next = cached.map((tenant: any) => (
      tenant && tenant.id === tenantId ? { ...tenant, businessType } : tenant
    ));
    onlineStorage.setItem('jasper_custom_tenants', JSON.stringify(next));
  } catch { /* ignore */ }
};

type SubscriptionCheckoutRenderState = {
  checkoutStep: 'plan' | 'payment';
  setCheckoutStep: React.Dispatch<React.SetStateAction<'plan' | 'payment'>>;
  selectedPlanId: SubscriptionPlanId;
  setSelectedPlanId: React.Dispatch<React.SetStateAction<SubscriptionPlanId>>;
  paymentMode: 'online' | 'offline';
  setPaymentMode: React.Dispatch<React.SetStateAction<'online' | 'offline'>>;
};

function SubscriptionCheckoutStateBridge({
  initialPlan,
  children,
}: {
  initialPlan: SubscriptionPlanId;
  children: (state: SubscriptionCheckoutRenderState) => React.ReactNode;
}) {
  const normalizedInitialPlan = normalizeSubscriptionPlanId(initialPlan);
  const [selectedPlanId, setSelectedPlanId] = useState<SubscriptionPlanId>(
    PAID_PACKAGE_IDS.includes(normalizedInitialPlan as any) ? normalizedInitialPlan : 'diamond'
  );
  const [paymentMode, setPaymentMode] = useState<'online' | 'offline'>('online');
  // A deliberately short two-step journey on mobile. Desktop retains the
  // side-by-side plan and payment review without changing payment handlers.
  const [checkoutStep, setCheckoutStep] = useState<'plan' | 'payment'>('plan');

  return <>{children({ checkoutStep, setCheckoutStep, selectedPlanId, setSelectedPlanId, paymentMode, setPaymentMode })}</>;
}

function DashboardContent({ user, onLogout, onNavigate, isDark = false, onToggleTheme, initialTab, mirrorMode = false }: DashboardProps) {
  const { t, lang, setLang } = useTranslation();
  const { getFallbackInitials, getLogoUrl } = useTenantLogo();
  const { refreshInbox, addSubscriptionReminderNotification, unreadCount, hydrateTenantModuleSettings, configureInbox } = useJasperNotifications();
  const [showDashLangMenu, setShowDashLangMenu] = useState(false);
  // Mobile top-bar "quick settings" menu (theme/language/notifications/
  // online-offline), collapsed behind one animated trigger instead of four
  // always-visible icons -- see the xl:hidden mobile header below. Only
  // used when the branch switcher is actually taking up the row's space
  // (see hasBranchSwitcherSurface); otherwise those icons render inline,
  // same as before this menu existed.
  const [showMobileQuickMenu, setShowMobileQuickMenu] = useState(false);
  const mobileQuickMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const [mobileQuickMenuPosition, setMobileQuickMenuPosition] = useState<{ top: number; right: number } | null>(null);
  const [isNotificationCenterOpen, setIsNotificationCenterOpen] = useState(false);

  // The mobile header uses `transform: translateZ(0)` for scroll
  // performance, which creates a new containing block for any
  // position:fixed descendant -- so the quick-settings panel, if kept as a
  // normal DOM child positioned absolute/fixed inside that header, renders
  // clipped by the header's own overflow-hidden bounds (added separately to
  // stop the branch switcher from overlapping these same icons) instead of
  // floating above the page content below it. Same root cause and same fix
  // GlobalBranchSwitcher already uses for its own dropdown: render the
  // panel through a portal to document.body, positioned via the trigger
  // button's measured screen coordinates instead of CSS absolute/top-full.
  useEffect(() => {
    if (!showMobileQuickMenu) return;
    const updatePosition = () => {
      const rect = mobileQuickMenuTriggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      setMobileQuickMenuPosition({
        top: rect.bottom + 8,
        right: Math.max(8, window.innerWidth - rect.right),
      });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [showMobileQuickMenu]);

  // Same clipping issue as showMobileQuickMenu above, for tenants/roles with
  // hasBranchSwitcherSurface false, whose mobile header shows the language
  // button directly instead of folding it into that quick-settings menu.
  const mobileLangMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const [mobileLangMenuPosition, setMobileLangMenuPosition] = useState<{ top: number; right: number } | null>(null);

  useEffect(() => {
    if (!showDashLangMenu) return;
    const updatePosition = () => {
      const rect = mobileLangMenuTriggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      setMobileLangMenuPosition({
        top: rect.bottom + 8,
        right: Math.max(8, window.innerWidth - rect.right),
      });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [showDashLangMenu]);

  // Load standard + custom registered tenants dynamically
  const [tenantsList] = useState<Tenant[]>(() => {
    const cached = onlineStorage.getItem('jasper_custom_tenants');
    const parsed = cached ? JSON.parse(cached) : [];
    return [...DEFAULT_TENANTS, ...parsed];
  });

  // Determine starting tenant from combined lists
  const [activeTenant, setActiveTenant] = useState<Tenant>(() => {
    const targetTenantId = user.activeTenant || user.tenantId;
    if (!targetTenantId) {
      return {
        id: '',
        name: 'No Tenant Suite Available',
        country: 'Tanzania',
        city: 'Dar es Salaam',
        currency: 'TSh',
        currencyCode: 'TZS',
        taxRate: 0.18,
        mobileMoneyProviders: [],
        businessType: 'retail'
      };
    }
    const matched = tenantsList.find(t => t.id === targetTenantId);
    if (matched) return matched;

    // Dynamically fallback to a clean empty tenant matching the user's activeTenant ID
    return {
      id: targetTenantId,
      name: user.name ? `${user.name}'s Business` : 'My Business',
      country: 'Tanzania',
      city: 'Dar es Salaam',
      currency: 'TSh',
      currencyCode: 'TZS',
      taxRate: 0.18,
      mobileMoneyProviders: ['M-Pesa', 'Airtel Money', 'Halopesa'],
      businessType: 'retail'
    };
  });

  // Sidebar Collapse state (icons vs full sidebar labels)
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  
  const [moreMenuOpen, setMoreMenuOpen] = useState<boolean>(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState<boolean>(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [showUserMenu, setShowUserMenu] = useState<boolean>(false);

  const handleConfirmLogout = async () => {
    try {
      setLogoutError(null);
      await onLogout();
      setMoreMenuOpen(false);
      setShowLogoutConfirm(false);
    } catch (err) {
      console.error("Sign out error", err);
      setLogoutError("Sign out failed, please try again");
    }
  };

  // State Management - Starts on correct tab depending on tenant business vertical
  const knownDashboardTabs = new Set([
    'admin-dashboard',
    'admin-subscribers',
    'admin-hw-pos',
    'admin-hw-inventory',
    'admin-hw-sales',
    'admin-affiliates',
    'admin-affiliate-agents',
    'admin-sub-affiliates',
    'admin-status',
    'admin-reports',
    'admin-user-activity',
    'admin-expenses',
    'admin-chats',
    'admin-inbox',
    'admin-promotions',
    'admin-ad-placements',
    'admin-web-editor',
    'admin-settings',
    'sandbox-pms',
    'overview',
    'pos',
    'products',
    'suppliers',
    'purchases-list',
    'deliveries',
    'sync',
    'reports',
    'sales-list',
    'expenses',
    'inventory',
    'forecasting',
    'cash-bank-matrix',
    'pro-settle',
    'pro-accountability',
    'whitelabel',
    'staff-members',
    'settings'
  ]);

  const getDefaultDashboardTab = () => {
    if (user.role === 'SuperAdmin') return 'admin-dashboard';
    if (activeTenant.businessType === 'pharmacy') return 'sandbox-pms';
    return 'overview';
  };

  // Always opens on the default tab (Overview) rather than restoring
  // whatever tab was open last time — a cached "last tab" was landing
  // tenants back on screens like Money & Bank both on a fresh login and on
  // simply reopening the app, since a resumed session never re-runs the
  // login flow that would have cleared it.
  const [activeTab, setActiveTab ] = useState<string>(() => {
    if (initialTab && knownDashboardTabs.has(initialTab)) return initialTab;
    return getDefaultDashboardTab();
  });

  const [actingStaffId] = useState<string>('logged-in-user');
  const [productsMap, setProductsMap] = useState<Record<string, Product[]>>(() => isDemoTenant(activeTenant.id) ? DEFAULT_PRODUCTS : {});
  const [salesMap, setSalesMap] = useState<Record<string, Sale[]>>(() => isDemoTenant(activeTenant.id) ? MOCK_SALES_HISTORY : {});
  const [expensesMap, setExpensesMap] = useState<Record<string, Expense[]>>(() => isDemoTenant(activeTenant.id) ? MOCK_EXPENSES_HISTORY : {});
  const [branchesMap, setBranchesMap] = useState<Record<string, Branch[]>>({});
  const [branchStocksMap, setBranchStocksMap] = useState<Record<string, BranchStock[]>>({});
  const [branchStaffAssignmentsMap, setBranchStaffAssignmentsMap] = useState<Record<string, BranchStaffAssignment[]>>({});
  
  const [pendingDeliveryNotesMap, setPendingDeliveryNotesMap] = useState<Record<string, any[]>>({});
  const [deliveriesSubTab, setDeliveriesSubTab] = useState<'queue' | 'riders' | 'notes' | 'accounting'>('queue');

  const [deliveriesMap, setDeliveriesMap] = useState<Record<string, Delivery[]>>(() => ({
    't-lagos-01': [
      {
        id: 'DL-MOCKNG1',
        saleId: 'SL-MOCK1',
        customerName: 'John Doe',
        customerPhone: '+234 803 444 5555',
        items: [
          { productId: 'p-lag-01', productName: 'Dangote Refined Sugar (50kg)', qty: 1, price: 45000, discount: 0 }
        ],
        totalAmount: 45000,
        deliveryCost: 1500,
        status: 'Pending Dispatch',
        timestamp: '2026-05-18T14:30:00Z',
        tenantId: 't-lagos-01'
      }
    ],
    't-nairobi-02': [
      {
        id: 'DL-MOCKKE1',
        saleId: 'SL-MOCK2',
        customerName: 'Jane Doe',
        customerPhone: '+254 722 000 111',
        items: [
          { productId: 'p-nai-05', productName: 'Menengai Bar Soap White (800g x 10)', qty: 2, price: 1500, discount: 0 }
        ],
        totalAmount: 3000,
        deliveryCost: 200,
        status: 'Pending Dispatch',
        timestamp: '2026-05-19T09:15:00Z',
        tenantId: 't-nairobi-02'
      }
    ],
    't-accra-03': []
  }));

  const [riders, setRiders] = useState<DeliveryRider[]>(() => [
    {
      id: 'r-01',
      name: 'John Mwangi',
      phone: '+254 722 123 456',
      vehicleType: 'motorcycle',
      classification: 'rider',
      vehicleColor: 'Black & Orange',
      licensePlate: 'KMRD 420A',
      tenantId: 't-nairobi-02'
    },
    {
      id: 'r-02',
      name: 'Babajide Cole',
      phone: '+234 802 111 2222',
      vehicleType: 'tuktuk',
      classification: 'rider',
      vehicleColor: 'Yellow / Black stripe',
      licensePlate: 'LND-929-AA',
      tenantId: 't-lagos-01'
    },
    {
      id: 'r-03',
      name: 'Kofi Mensah',
      phone: '+233 244 888 999',
      vehicleType: 'car',
      classification: 'driver',
      vehicleColor: 'White Toyota Probox',
      licensePlate: 'GW-8842-20',
      tenantId: 't-accra-03'
    }
  ]);
  const [purchasesMap, setPurchasesMap] = useState<Record<string, Purchase[]>>(() => ({
    't-lagos-01': [
      {
        id: 'PC-MOCKNG1',
        supplierId: 's-01',
        supplierName: 'Dangote Foods Distribution Ltd',
        items: [
          { productId: 'p-lag-01', productName: 'Dangote Refined Sugar (50kg)', qty: 10, costPrice: 42000 }
        ],
        totalAmount: 420000,
        amountPaid: 420000,
        amountDue: 0,
        destination: 'store',
        deliveryStatus: 'Full order delivered',
        timestamp: '2026-05-18T14:30:00Z',
        tenantId: 't-lagos-01'
      }
    ],
    't-nairobi-02': [
      {
        id: 'PC-MOCKKE1',
        supplierId: 's-02',
        supplierName: 'Bidco Africa Logistics Kenya',
        items: [
          { productId: 'p-nai-05', productName: 'Menengai Bar Soap White (800g x 10)', qty: 20, costPrice: 1100 }
        ],
        totalAmount: 22000,
        amountPaid: 15000,
        amountDue: 7000,
        destination: 'shop',
        deliveryStatus: 'Full order delivered',
        timestamp: '2026-05-19T09:15:00Z',
        tenantId: 't-nairobi-02'
      }
    ],
    't-accra-03': [
      {
        id: 'PC-MOCKGH1',
        supplierId: 's-03',
        supplierName: 'GB Foods Ghana Limited',
        items: [
          { productId: 'p-acc-02', productName: 'Enapa Sardines in Tomato Sauce (Box of 50)', qty: 5, costPrice: 310 }
        ],
        totalAmount: 1550,
        amountPaid: 1550,
        amountDue: 0,
        destination: 'store',
        deliveryStatus: 'Full order delivered',
        timestamp: '2026-05-17T11:45:00Z',
        tenantId: 't-accra-03'
      }
    ]
  }));
  const [suppliers, setSuppliers] = useState<Supplier[]>(() => DEFAULT_SUPPLIERS);
  // Starts empty, not RECENT_SYNC_LOGS -- that was fabricated placeholder
  // content (fixed May 2026 timestamps) that every real tenant saw as if it
  // were a live event, both on the Logs & Sync page and as the toast banner
  // the effect below fires for logs[0] on mount.
  const [logs, setLogs] = useState<SyncLog[]>(() => []);

  // The existing toast UI is unchanged. Short mobile-network flaps are quiet,
  // and genuine staff authorization failures use one localized message.
  const [toasts, setToasts] = useState<UI_Toast[]>([]);
  const confirmedOfflineRef = useRef(false);
  const recentNoticesRef = useRef<Map<string, number>>(new Map());
  // Never announce the same persisted POS sale twice, including if the log
  // list is reloaded or another state update replays the latest log.
  const confirmedPosSaleNoticeIdsRef = useRef<Set<string>>(new Set());
  const addToast = (message: string, type: 'success' | 'error' | 'warning' | 'info' = 'success') => {
    const localized = normalizeActionNotice(message, lang === 'sw' ? 'sw' : 'en', confirmedOfflineRef.current);
    if (!localized) return;
    const now = Date.now();
    const lastShown = recentNoticesRef.current.get(localized) || 0;
    const delay = localized === offlineNotice(lang === 'sw' ? 'sw' : 'en') ? 30_000 : 1800;
    if (now - lastShown < delay) return;
    recentNoticesRef.current.set(localized, now);
    if (recentNoticesRef.current.size > 40) {
      for (const [key, at] of recentNoticesRef.current) if (now - at > 35_000) recentNoticesRef.current.delete(key);
    }
    const id = Math.random().toString(36).substr(2, 9);
    setToasts(prev => [...prev, { id, type, message: localized }].slice(-3));
    window.setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 3500);
  };
  const notifyPermissionDenied = () => addToast(permissionNotice(lang === 'sw' ? 'sw' : 'en'), 'warning');

  const blockOfflineBusinessWrite = (action: string) => {
    if (canWriteBusinessDataOnline()) return false;
    const message = `${ONLINE_ONLY_WRITE_MESSAGE} Action blocked: ${action}.`;
    addToast(message, 'warning');
    setLogs(prev => [{
      id: 'ONLINE-ONLY-' + Math.random().toString(36).slice(2, 8),
      type: 'system_action',
      status: 'warning',
      message,
      timestamp: new Date().toISOString()
    }, ...prev]);
    return true;
  };

  // Monitor logs for normal action toasts. For a successful POS sale, keep
  // the detailed audit log (receipt reference, payment method) but show ONE
  // short, localized confirmation. Stock deduction's success notice is
  // suppressed only in the POS callback, not for manual stock adjustments.
  useEffect(() => {
    const latest = logs[0];
    if (!latest?.message) return;

    const savedPosSale = latest.type === 'sale' && latest.status === 'success'
      ? /^Sale \(Ref: ([^)]+)\) saved as a manual /i.exec(latest.message)
      : null;
    if (savedPosSale) {
      const saleId = savedPosSale[1];
      if (confirmedPosSaleNoticeIdsRef.current.has(saleId)) return;
      const seen = confirmedPosSaleNoticeIdsRef.current;
      seen.add(saleId);
      if (seen.size > 120) seen.delete(seen.values().next().value!);
      addToast(lang === 'sw'
        ? 'Mauzo yamekamilika na kuhifadhiwa.'
        : 'Sale completed and saved.', 'success');
      return;
    }
    addToast(latest.message, latest.status === 'error' ? 'error' : latest.status === 'warning' ? 'warning' : 'success');
  }, [logs]);

  // Load and cache branch specific Settings
  const [systemSettings, setSystemSettings] = useState<SystemSettings>(() => normalizeSystemSettings(activeTenant));
  const [databaseBusinessName, setDatabaseBusinessName] = useState('');
  const [activeBranchBusinessName, setActiveBranchBusinessName] = useState('');
  const [activeBranchSelection, setActiveBranchSelection] = useState<ActiveBranchSelection>({
    activeBranchId: null,
    activeScope: 'compatibility_primary',
    selectedBranch: null,
  });
  const [branchSwitching, setBranchSwitching] = useState(false);
  const privateProPortal = typeof window !== 'undefined' && window.location.pathname === '/pro';
  const [proFeatures, setProFeatures] = useState<OrvixProFeatures>({ ...ORVIX_PRO_DISABLED });
  useEffect(() => {
    let cancelled = false;
    if (!privateProPortal || !activeTenant.id || user.role === 'SuperAdmin') {
      setProFeatures({ ...ORVIX_PRO_DISABLED });
      return;
    }
    setProFeatures({ ...ORVIX_PRO_DISABLED });
    void loadOrvixProFeatures(activeTenant.id).then(features => {
      if (!cancelled) setProFeatures(features);
    });
    return () => { cancelled = true; };
  }, [privateProPortal, activeTenant.id, user.role]);

  // Direct read of the centralized branch context, in addition to the
  // window-event-driven state above. The event only fires when
  // BranchContext successfully publishes a snapshot; if that publish is
  // ever missed (e.g. listener not yet mounted, or the very first render
  // before any event has fired), this direct hook read still has the
  // real, current snapshot, so the header never falls through to a
  // placeholder while real branch data is actually available. Returns
  // null for SuperAdmin (no BranchProvider mounted in that tree).
  const branchContextValue = useOptionalBranchContext();
  const branchContextSelectedBranch = branchContextValue?.snapshot?.context.selectedBranch || null;
  // Mirrors GlobalBranchSwitcher's own `isEligibleSurface` check exactly
  // (packageId === 'tanzanite' or more than one branch) so the mobile
  // header only collapses its quick-settings icons behind a hamburger menu
  // when the branch switcher is actually rendered there and squeezing the
  // row for space. Tenants without that switcher (or SuperAdmin, who never
  // gets one) keep seeing the icons directly -- no menu needed. Defaults to
  // true while branch data is still loading, matching the switcher's own
  // "render rather than flash to null" choice during that window.
  const hasBranchSwitcherSurface = user.role !== 'SuperAdmin' && (
    branchContextValue?.isLoading
    || branchContextValue?.snapshot?.entitlement?.packageId === 'tanzanite'
    || (branchContextValue?.snapshot?.directory.branches?.length || 0) > 1
  );

  // Self-healing fallback for activeBranchSelection itself, not just the
  // header's business name above. That state is otherwise only advanced by
  // the 'jasper_branch_context_changed' event; if that event is ever missed
  // (e.g. a network hiccup during the initial load, before this listener
  // is mounted), activeBranchSelection stays stuck at its literal initial
  // default (activeBranchId: null / 'compatibility_primary') even though
  // the header already shows the real branch name via the direct hook read.
  // Live data confirmed this actually happens: products added/edited while
  // stuck end up tagged to the wrong branch (or none), so they silently
  // vanish from Purchases/Catalog for the branch the user is really on.
  // Resync from this always-current hook read whenever it disagrees with
  // the event-driven state, so a missed event can never leave it stuck.
  useEffect(() => {
    const resolvedContext = branchContextValue?.snapshot?.context;
    if (!resolvedContext) return;
    const resolvedBranchId = resolvedContext.activeBranchId || null;
    const resolvedScope = resolvedContext.activeScope || 'no_branch_access';
    const resolvedSelectedBranch = resolvedContext.selectedBranch || null;
    setActiveBranchSelection(previous => {
      if (
        previous.activeBranchId === resolvedBranchId
        && previous.activeScope === resolvedScope
        && previous.selectedBranch?.id === resolvedSelectedBranch?.id
      ) return previous;
      return {
        activeBranchId: resolvedBranchId,
        activeScope: resolvedScope,
        selectedBranch: resolvedSelectedBranch,
      };
    });
  }, [branchContextValue?.snapshot?.context]);

  const [preloadedCart, setPreloadedCart] = useState<{
    items: SaleItem[];
    backdate?: string;
    deliveryCost?: number;
    paymentMethod?: string;
    customerName?: string;
    customerPhone?: string;
    hasVat?: boolean;
  } | null>(null);
  // Seeds Settings' sub-tab the next time it mounts (it's conditionally
  // rendered per activeTab, so a fresh useState pickup is enough -- no
  // live-update effect needed) -- used by POS's "go set up payment modes"
  // prompt to land the tenant directly on Account Settings.
  const [settingsInitialSubTab, setSettingsInitialSubTab] = useState<'account' | undefined>(undefined);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [workspaceLoadFailed, setWorkspaceLoadFailed] = useState(false);
  const cloudWorkspaceLoadedRef = useRef(false);
  const localWorkspaceChangedAtRef = useRef(0);
  const skipNextWorkspaceSaveRef = useRef(false);
  // The cloud workspace, not a React hydration effect, owns normalized ledgers.
  const normalizedWorkspaceRef = useRef(false);
  const autosaveFailedRef = useRef(false);
  const settingsSaveVersionRef = useRef(0);
  const branchWorkspaceCacheRef = useRef(new Map<string, TenantWorkspace>());
  const lastBranchReloadAttemptRef = useRef<{ cacheKey: string; at: number } | null>(null);
  const LOCAL_WORKSPACE_PROTECTION_MS = 10000; // 10s — save completes in < 5s normally

  useEffect(() => {
    hydrateTenantModuleSettings(
      activeTenant.id,
      systemSettings.notificationModuleSettings || [],
    );
  }, [activeTenant.id, systemSettings.notificationModuleSettings, hydrateTenantModuleSettings]);

  useEffect(() => {
    let active = true;
    setSuppliers([]);
    void (async () => {
      try {
        const client: any = await getSecureDataBridgeClient();
        const { data, error } = await client
          .from('suppliers')
          .select('id, tenant_id, name, contact_person, phone, email, categories')
          .eq('tenant_id', activeTenant.id)
          .order('created_at', { ascending: false });
        if (error) throw error;
        if (!active || !Array.isArray(data)) return;
        setSuppliers(data.map((supplier: any): Supplier => ({
          id: String(supplier.id),
          tenantId: String(supplier.tenant_id || activeTenant.id),
          name: String(supplier.name || ''),
          contactPerson: String(supplier.contact_person || ''),
          phone: String(supplier.phone || ''),
          email: String(supplier.email || ''),
          categories: Array.isArray(supplier.categories) ? supplier.categories.map(String) : [],
        })));
      } catch (error: any) {
        console.warn('[Dashboard] Supplier directory load failed:', error?.message || error);
      }
    })();
    return () => { active = false; };
  }, [activeTenant.id]);

  // Set safe defaults while the selected tenant workspace loads from Supabase.
  useEffect(() => {
    setSystemSettings(normalizeSystemSettings(activeTenant));
    setDatabaseBusinessName('');
    document.documentElement.classList.remove('dark');
  }, [activeTenant.id]);

  // The encrypted database is the only durable tenant source of truth.
  useEffect(() => {
    let active = true;
    let unsubscribe = () => undefined;
    let unsubscribeBusinessType = () => undefined;
    let refreshInFlight = false;
    // Realtime already carries normal changes. A tab focus/keyboard event
    // must not re-fetch every product, ledger and form on a hot POS screen.
    let lastFullRefreshAt = Date.now();
    const MIN_RECOVERY_REFRESH_MS = 3 * 60 * 1000;
    cloudWorkspaceLoadedRef.current = false;
    normalizedWorkspaceRef.current = false;
    localWorkspaceChangedAtRef.current = 0;
    setWorkspaceReady(false);
    setWorkspaceLoadFailed(false);
    let initialLoadRetryTimer: number | null = null;

    const applyWorkspace = (workspace: TenantWorkspace, options: { ledgersReady?: boolean; coreReady?: boolean } = {}) => {
      const { ledgersReady = true, coreReady = true } = options;
      if (!active) return;
      if (Date.now() - localWorkspaceChangedAtRef.current < LOCAL_WORKSPACE_PROTECTION_MS) {
        return;
      }
      // The fixed time window above assumes a save finishes quickly. If one is
      // still queued/in-flight (slow network, several writes stacked up), a
      // realtime payload taken before it lands would overwrite the not-yet-
      // committed edit. Skip until this tenant's save queue is actually clear.
      if (hasPendingTenantWorkspaceSave(activeTenant.id)) {
        return;
      }
      skipNextWorkspaceSaveRef.current = true;
      // Core fields (products, branches, settings) are only applied when this
      // call actually carries fresh core data. The follow-up apply once a
      // core-first load's background ledger fetch completes reuses the SAME
      // core snapshot captured before the ledgers started loading -- applying
      // it again here would silently undo any product/settings/branch edit
      // (e.g. deleting a product) made locally while ledgers were still in
      // flight, since that snapshot has no idea the edit happened.
      if (coreReady) {
        normalizedWorkspaceRef.current = workspace.businessStorage === 'normalized';
        const cloudBusinessName = String(workspace.settings?.business?.businessName || '').trim();
        setDatabaseBusinessName(cloudBusinessName);
        const workspaceProductTombstones = mergeProductTombstones(
          readLocalProductTombstones(activeTenant.id),
          workspace.productTombstones,
        );
        writeLocalProductTombstones(activeTenant.id, workspaceProductTombstones);
        // A locally-deleted product must stay deleted even if this payload was
        // fetched/cached before the deletion reached the server -- merge against
        // local tombstones instead of trusting the incoming array verbatim.
        setProductsMap(prev => ({
          ...prev,
          [activeTenant.id]: mergeProductsForSync(
            workspace.products || [],
            prev[activeTenant.id] || [],
            workspaceProductTombstones,
          ),
        }));
        setBranchesMap(prev => ({ ...prev, [activeTenant.id]: workspace.branches || [] }));
        setBranchStocksMap(prev => ({ ...prev, [activeTenant.id]: workspace.branchStocks || [] }));
        setBranchStaffAssignmentsMap(prev => ({ ...prev, [activeTenant.id]: workspace.branchStaffAssignments || [] }));
        if (workspace.settings) {
          // Realtime and recovery reads can arrive out of order. Merge using the
          // per-field clocks so an older payload cannot hide a newly saved staff
          // member or their role from the current session.
          setSystemSettings(current => normalizeSystemSettings(
            activeTenant,
            mergeSettingsForSync(workspace.settings, current),
          ));
        }
      }
      // Historical ledgers (sales/expenses/deliveries/purchases) may still be
      // paginating in from the background completion of a core-first load --
      // skip them here so an empty placeholder never overwrites data the
      // dashboard is already showing; the follow-up full apply once loading
      // finishes carries the real values instead.
      if (ledgersReady) {
        setSalesMap(prev => ({ ...prev, [activeTenant.id]: workspace.sales || [] }));
        setExpensesMap(prev => ({ ...prev, [activeTenant.id]: workspace.expenses || [] }));
        setDeliveriesMap(prev => ({ ...prev, [activeTenant.id]: workspace.deliveries || [] }));
        setPendingDeliveryNotesMap(prev => ({ ...prev, [activeTenant.id]: workspace.pendingDeliveryNotes || [] }));
        setPurchasesMap(prev => ({ ...prev, [activeTenant.id]: workspace.purchases || [] }));
      }
      setWorkspaceLoadFailed(false);
      setWorkspaceReady(true);
    };

    const refreshWorkspaceFromDatabase = async (force = false) => {
      if (!active || !navigator.onLine || refreshInFlight) return;
      if (!force && Date.now() - lastFullRefreshAt < MIN_RECOVERY_REFRESH_MS) return;
      if (Date.now() - localWorkspaceChangedAtRef.current < LOCAL_WORKSPACE_PROTECTION_MS) return;
      refreshInFlight = true;
      try {
        await flushPendingTenantWorkspace(activeTenant.id);
        const workspace = await loadTenantWorkspace(activeTenant.id);
        if (workspace) {
          cloudWorkspaceLoadedRef.current = true;
          lastFullRefreshAt = Date.now();
          applyWorkspace(workspace);
        }
      } finally {
        refreshInFlight = false;
      }
    };

    const loadInitialWorkspace = async (attempt = 0): Promise<void> => {
      // Core (settings, products, stock, branches, permissions) unblocks the
      // dashboard immediately; historical ledgers stream in behind it without
      // making the user wait through the full paginated fetch first.
      const core = await loadTenantWorkspaceCore(activeTenant.id);
      if (!active) return;
      if (core) {
        cloudWorkspaceLoadedRef.current = true;
        applyWorkspace(core, { ledgersReady: false });
        await waitForTenantWorkspaceLoad(activeTenant.id);
        if (!active) return;
        const full = readCachedWorkspace(activeTenant.id);
        // coreReady: false -- this is the SAME core snapshot already applied
        // above (loadTenantWorkspaceCore's background ledger completion only
        // adds sales/expenses/deliveries/purchases to it, it never re-fetches
        // products/settings/branches). Re-applying those stale core fields
        // here would silently revert any edit made locally while ledgers
        // were still loading.
        if (full) applyWorkspace(full, { coreReady: false });
        return;
      }

      // Null means the authoritative workspace was not available; it must not
      // be treated as a real empty tenant. Keep writes disabled and retry.
      setWorkspaceLoadFailed(true);
      const retryDelay = Math.min(5000, 1000 * (attempt + 1));
      initialLoadRetryTimer = window.setTimeout(() => {
        void loadInitialWorkspace(attempt + 1);
      }, retryDelay);
    };

    const prefetchedWorkspace = readCachedWorkspace(activeTenant.id);
    if (prefetchedWorkspace) applyWorkspace(prefetchedWorkspace);
    void loadInitialWorkspace();

    subscribeToTenantWorkspace(activeTenant.id, applyWorkspace).then((cleanup) => {
      unsubscribe = cleanup;
    });

    subscribeToTenantBusinessType(activeTenant.id, (businessType) => {
      if (!active) return;
      setActiveTenant(prev => prev.businessType === businessType ? prev : { ...prev, businessType: businessType as Tenant['businessType'] });
      patchCachedTenantBusinessType(activeTenant.id, businessType);
    }).then((cleanup) => {
      unsubscribeBusinessType = cleanup;
    });

    // The Realtime subscription above only corrects an already-open tab. A
    // tenant whose business type was changed by Super Admin while their tab
    // was closed would otherwise keep reading the stale locally-cached value
    // forever, since activeTenant bootstraps from that cache, not a live
    // fetch. One authoritative check per session load closes that gap.
    (async () => {
      try {
        const client: any = await getSecureDataBridgeClient();
        const { data: sessionData } = await client.auth.getSession();
        const token = sessionData?.session?.access_token;
        if (!token || !active) return;
        const response = await fetch(`/api/tenant/business-type?tenantId=${encodeURIComponent(activeTenant.id)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!response.ok || !active) return;
        const payload = await response.json().catch(() => null);
        const businessType = payload?.businessType;
        if ((businessType === 'pharmacy' || businessType === 'retail') && businessType !== activeTenant.businessType) {
          setActiveTenant(prev => prev.businessType === businessType ? prev : { ...prev, businessType });
          patchCachedTenantBusinessType(activeTenant.id, businessType);
        }
      } catch {
        // Best-effort correction only -- Realtime and the existing cache
        // remain the primary paths; a failed check here is silently skipped.
      }
    })();

    const handleOnline = () => {
      refreshWorkspaceFromDatabase(true);
    };
    const handleFocus = () => {
      // Focus also fires during native keyboard interactions. Refresh only
      // if the realtime recovery window has truly elapsed.
      void refreshWorkspaceFromDatabase();
    };
    // Realtime is the primary synchronisation path. This low-frequency,
    // visible-tab refresh is only a recovery net for silent disconnects.
    const liveRefreshTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshWorkspaceFromDatabase();
      }
    }, 5 * 60 * 1000);

    // A tab closed/killed outright (backgrounded app swiped away, browser
    // quit) never reaches this effect's own React cleanup below in time —
    // the Realtime channel is left registered on Supabase's side until its
    // own idle-connection reaper eventually closes it. Sending an explicit
    // unsubscribe on pagehide (fires more reliably than beforeunload,
    // including on iOS Safari) closes it immediately instead of leaving it
    // for that server-side timeout to clean up.
    const handlePageHide = () => { unsubscribe(); unsubscribeBusinessType(); };

    window.addEventListener('online', handleOnline);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      active = false;
      if (initialLoadRetryTimer !== null) window.clearTimeout(initialLoadRetryTimer);
      window.clearInterval(liveRefreshTimer);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('pagehide', handlePageHide);
      unsubscribe();
      unsubscribeBusinessType();
    };
  }, [activeTenant.id]);

  useEffect(() => {
    let active = true;
    setActiveBranchBusinessName('');

    const applyBranchContext = (detail: any) => {
      if (!active) return;
      setActiveBranchBusinessName(String(detail?.businessName || '').trim());
      setActiveBranchSelection({
        activeBranchId: detail?.activeBranchId || null,
        activeScope: detail?.activeScope || detail?.scope || 'no_branch_access',
        selectedBranch: detail?.selectedBranch || null,
      });
    };
    const applyBranchWorkspace = (workspace: TenantWorkspace) => {
      normalizedWorkspaceRef.current = workspace.businessStorage === 'normalized';
      skipNextWorkspaceSaveRef.current = true;
      const workspaceProductTombstones = mergeProductTombstones(
        readLocalProductTombstones(activeTenant.id),
        workspace.productTombstones,
      );
      writeLocalProductTombstones(activeTenant.id, workspaceProductTombstones);
      // Same tombstone protection as applyWorkspace above -- this path is fed
      // by a branch-context cache (branchWorkspaceCacheRef) that can be older
      // than a product deleted moments ago, and by design re-applies on every
      // branch-context refresh (branch switches, but also unrelated events
      // like a branch logo update), not just an explicit branch switch.
      setProductsMap(previous => ({
        ...previous,
        [activeTenant.id]: mergeProductsForSync(
          workspace.products || [],
          previous[activeTenant.id] || [],
          workspaceProductTombstones,
        ),
      }));
      setBranchesMap(previous => ({ ...previous, [activeTenant.id]: workspace.branches || [] }));
      setBranchStocksMap(previous => ({ ...previous, [activeTenant.id]: workspace.branchStocks || [] }));
      setBranchStaffAssignmentsMap(previous => ({
        ...previous,
        [activeTenant.id]: workspace.branchStaffAssignments || [],
      }));
      setSalesMap(previous => ({ ...previous, [activeTenant.id]: workspace.sales || [] }));
      setExpensesMap(previous => ({ ...previous, [activeTenant.id]: workspace.expenses || [] }));
      setDeliveriesMap(previous => ({ ...previous, [activeTenant.id]: workspace.deliveries || [] }));
      setPendingDeliveryNotesMap(previous => ({
        ...previous,
        [activeTenant.id]: workspace.pendingDeliveryNotes || [],
      }));
      setPurchasesMap(previous => ({ ...previous, [activeTenant.id]: workspace.purchases || [] }));
      setSystemSettings(current => normalizeSystemSettings(
        activeTenant,
        mergeSettingsForSync(workspace.settings, current),
      ));
      cloudWorkspaceLoadedRef.current = true;
    };
    const handleBranchContextChanged = async (event: Event) => {
      const detail = (event as CustomEvent).detail;
      applyBranchContext(detail);
      const cacheKey = `${detail?.activeScope || detail?.scope || 'branch'}:${detail?.activeBranchId || 'primary'}`;
      const cachedWorkspace = branchWorkspaceCacheRef.current.get(cacheKey);
      if (cachedWorkspace) {
        applyBranchWorkspace(cachedWorkspace);
        setBranchSwitching(false);
      }
      // A single branch switch publishes this event twice -- once optimistically
      // (before the server confirms) and once with the confirmed context -- so
      // this handler fires twice per switch. Without this guard, a real or
      // transient reload failure showed the same error toast twice for one
      // user action. Skip the redundant reload attempt within the same burst.
      const lastAttempt = lastBranchReloadAttemptRef.current;
      if (lastAttempt && lastAttempt.cacheKey === cacheKey && Date.now() - lastAttempt.at < 1500) {
        if (!cachedWorkspace) setBranchSwitching(false);
        return;
      }
      lastBranchReloadAttemptRef.current = { cacheKey, at: Date.now() };
      try {
        const workspace = await reloadTenantWorkspace(activeTenant.id);
        if (!active) return;
        if (!workspace) {
          addToast('The selected branch workspace could not be loaded. No previous-branch data was shown.', 'error');
          return;
        }
        branchWorkspaceCacheRef.current.set(cacheKey, workspace);
        applyBranchWorkspace(workspace);
      } finally {
        if (active) setBranchSwitching(false);
      }
    };
    const handleBranchSwitchStarted = () => setBranchSwitching(true);
    const handleBranchSwitchFailed = () => setBranchSwitching(false);

    window.addEventListener('jasper_branch_context_changed', handleBranchContextChanged);
    window.addEventListener('jasper_branch_switch_started', handleBranchSwitchStarted);
    window.addEventListener('jasper_branch_switch_failed', handleBranchSwitchFailed);

    return () => {
      active = false;
      window.removeEventListener('jasper_branch_context_changed', handleBranchContextChanged);
      window.removeEventListener('jasper_branch_switch_started', handleBranchSwitchStarted);
      window.removeEventListener('jasper_branch_switch_failed', handleBranchSwitchFailed);
    };
  }, [activeTenant.id]);

  useEffect(() => {
    if (!workspaceReady) return;
    if (!canWriteBusinessDataOnline()) return;
    if (skipNextWorkspaceSaveRef.current) {
      skipNextWorkspaceSaveRef.current = false;
      return;
    }
    localWorkspaceChangedAtRef.current = Date.now();
    const workspace: TenantWorkspace = {
      branches:             branchesMap[activeTenant.id]             || [],
      branchStocks:         branchStocksMap[activeTenant.id]         || [],
      branchStaffAssignments: branchStaffAssignmentsMap[activeTenant.id] || [],
      products:             productsMap[activeTenant.id]             || [],
      sales:                salesMap[activeTenant.id]                || [],
      expenses:             expensesMap[activeTenant.id]             || [],
      settings:             systemSettings,
      deliveries:           deliveriesMap[activeTenant.id]           || [],
      pendingDeliveryNotes: pendingDeliveryNotesMap[activeTenant.id] || [],
      purchases:            purchasesMap[activeTenant.id]            || [],
      productTombstones:    readLocalProductTombstones(activeTenant.id),
    };
    if (!cloudWorkspaceLoadedRef.current && !workspaceHasBusinessData(workspace)) {
      return;
    }
    // Coalesce render-driven snapshots. Explicit sale, stock, treasury and
    // settings operations still use immediate durable save paths.
    // The save is fire-and-forget from React's perspective, but a failure here
    // was previously silent (console.warn only) -- the user kept working while
    // nothing reached the database. Surface it once per failure streak so a
    // real connectivity/backend problem is visible instead of losing data quietly.
    void scheduleTenantWorkspaceSave(activeTenant.id, workspace).then((saved) => {
      if (!saved) {
        if (!autosaveFailedRef.current) {
          autosaveFailedRef.current = true;
          addToast('Your recent changes could not be saved. Please check your connection and try again.', 'error');
        }
      } else {
        autosaveFailedRef.current = false;
      }
    });
  }, [workspaceReady, activeTenant.id, branchesMap, branchStocksMap, branchStaffAssignmentsMap, productsMap, salesMap, expensesMap, systemSettings, deliveriesMap, pendingDeliveryNotesMap, purchasesMap]);

  // PHASE 3 — Auto-create the business owner as a staff record on first login.
  // This ensures the admin appears in the HR/staff list with full permissions
  // and is protected from deletion. Only runs once when settings are ready
  // and no owner record exists yet.
  useEffect(() => {
    if (!workspaceReady || user.role === 'SuperAdmin') return;
    if (!canWriteBusinessDataOnline()) return;
    const staffs: any[] = systemSettings?.staffs || [];
    const ownerExists = staffs.some((s: any) => s.isOwner);
    if (ownerExists) return;

    // Create an owner staff record from the logged-in admin's details
    const ownerRecord = {
      id: `owner-${activeTenant.id}`,
      name: user.name || activeTenant.name,
      phone: user.phone || '',
      role: 'Admin',
      salary: 0,
      salaryType: 'monthly' as const,
      status: 'active' as const,
      staffType: 'permanent' as const,
      dateJoined: formatLocalDate(),
      isOwner: true,
      profileImage: user.profileImage || undefined,
      notes: 'Business owner account — auto-created on first login',
    };

    const updatedStaffs = [ownerRecord, ...staffs];
    const updatedSettings = stampSettingsForSync({ ...systemSettings, staffs: updatedStaffs }, systemSettings);
    setSystemSettings(updatedSettings);
    try {
      safeSetJsonItem(`jasper_settings_${activeTenant.id}`, updatedSettings, {
        tenantId: activeTenant.id,
        dataKey: 'settings',
        logLabel: `${activeTenant.id}/settings`,
      });
      void saveTenantSettings(activeTenant.id, updatedSettings);
    } catch { /* quota */ }
  }, [workspaceReady, activeTenant.id]);

  // AUTO-MIGRATE: Upload any remaining base64 product images to Supabase Storage.
  // Runs once per session, 8 seconds after workspace is ready (avoids race with
  // active user edits). Uses server-side API with service role key — bypasses RLS.
  useEffect(() => {
    if (!workspaceReady || user.role === 'SuperAdmin') return;
    if (!canWriteBusinessDataOnline()) return;

    let cancelled = false;
    const tid = activeTenant.id;

    // Delay 8 seconds to avoid interfering with user edits on page load
    const startTimer = setTimeout(async () => {
      try {
        // Re-read from latest productsMap at time of execution
        const products = productsMap[tid] || [];
        const needsMigration = products.filter(
          (p: any) => p.image && typeof p.image === 'string' && p.image.startsWith('data:image')
        );
        if (needsMigration.length === 0 || cancelled) return;

        let migrated = 0;
        const updatedProducts = [...products];

        const migrationClient: any = await getSecureDataBridgeClient();
        const { data: migrationSessionData } = await migrationClient.auth.getSession();
        const migrationToken = migrationSessionData?.session?.access_token;
        if (!migrationToken || cancelled) return;

        for (const prod of needsMigration) {
          if (cancelled) break;
          try {
            const response = await fetch('/api/images/migrate-product', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${migrationToken}` },
              body: JSON.stringify({ tenantId: tid, productId: prod.id, base64DataUrl: prod.image }),
            });
            const result = await response.json();
            if (result.success && result.url) {
              const idx = updatedProducts.findIndex((p: any) => p.id === prod.id);
              if (idx !== -1) {
                updatedProducts[idx] = { ...updatedProducts[idx], image: result.url };
                migrated++;
              }
            }
          } catch { /* skip */ }
          await new Promise(r => setTimeout(r, 400));
        }

        if (migrated > 0 && !cancelled) {
          const syncUpdatedAt = new Date().toISOString();
          const syncedProducts = stampProductsForSync(updatedProducts, products, syncUpdatedAt);
          markTenantProductsUpdated(tid, syncUpdatedAt);
          setProductsMap(prev => ({ ...prev, [tid]: syncedProducts }));
          try {
            const currentMap = JSON.parse(onlineStorage.getItem('jasper_products_map') || '{}');
            currentMap[tid] = syncedProducts;
            safeSetTenantMapItem('jasper_products_map', 'products_map', currentMap);
          } catch { /* quota */ }
          saveData(tid, 'products_map', { [tid]: syncedProducts });
          console.log(`[Orvix] Migrated ${migrated} product images to Storage.`);
        }
      } catch (err) {
        console.warn('[Orvix] Image migration failed:', err);
      }
    }, 8000);

    return () => {
      cancelled = true;
      clearTimeout(startTimer);
    };
  }, [workspaceReady, activeTenant.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if ('serviceWorker' in navigator) {
      const handleServiceWorkerMessage = (event: MessageEvent) => {
        if (event.data && event.data.type === 'OFFLINE_BACKGROUND_SYNC_SUCCESS') {
          const newLog: SyncLog = {
            id: 'ONLINE-ONLY-SW-' + Math.random().toString(36).slice(2, 8),
            type: 'sale',
            status: 'warning',
            message: 'Ignored legacy background sync success event. Online-only mode will not mark local pending sales as synced automatically.',
            timestamp: new Date().toISOString()
          };
          setLogs(prev => [newLog, ...prev]);
        }
      };

      navigator.serviceWorker.addEventListener('message', handleServiceWorkerMessage);

      // Never log/toast "connected" for every Wi-Fi-to-mobile handoff.
      return () => {
        navigator.serviceWorker.removeEventListener('message', handleServiceWorkerMessage);
      };
    }
  }, []);

  // Dynamic system permissions resolver based on actingStaffId
  const activeRoleName = (() => {
    const rawRole = actingStaffId === 'logged-in-user' 
      ? user.role 
      : (systemSettings.staffs.find(s => s.id === actingStaffId)?.role || 'Seller');
    return rawRole;
  })();

  const canAccessNotificationInbox = user.role === 'SuperAdmin' || activeRoleName === 'Admin';

  useEffect(() => {
    configureInbox({
      tenantId: user.role === 'SuperAdmin' ? '' : activeTenant.id,
      userId: user.id,
      role: user.role === 'SuperAdmin' ? 'SuperAdmin' : (activeRoleName === 'Admin' ? 'Admin' : activeRoleName),
    });
    if (!canAccessNotificationInbox) setIsNotificationCenterOpen(false);
  }, [activeRoleName, activeTenant.id, canAccessNotificationInbox, configureInbox, user.id, user.role]);

  const getSimulatedPermissions = () => {
    // The tenant owner (Admin, acting as themselves -- never a simulated
    // staff role) must always have full access. This takes priority over
    // user.rolePermissions below: a real tenant was found with a non-empty
    // but wrong-shaped role_permissions row (missing/undefined per-module
    // keys), which was being returned as-is by the check below, silently
    // denying every module -- and since Settings is itself permission-
    // gated, the owner had no self-service way to fix it. An owner's own
    // access must never depend on that row's shape being correct.
    if (actingStaffId === 'logged-in-user' && activeRoleName === 'Admin') {
      return {
        pos: { read: true, write: true, edit: true },
        products: { read: true, write: true, edit: true },
        purchases: { read: true, write: true, edit: true },
        suppliers: { read: true, write: true, edit: true },
        expenses: { read: true, write: true, edit: true },
        reportsSalesExpenses: { read: true, write: true, edit: true },
        reportsProfitCogs: { read: true, write: true, edit: true },
        sync: { read: true, write: true, edit: true },
        cashAndBank: { read: true, write: true, edit: true },
        fundTransfers: { read: true, write: true, edit: true },
        paymentIn: { read: true, write: true, edit: true },
        paymentOut: { read: true, write: true, edit: true },
        settings: { read: true, write: true, edit: true }
      };
    }

    if (actingStaffId === 'logged-in-user' && user.rolePermissions) return user.rolePermissions;

    const customRoles = systemSettings.customRoles || [];
    const matched = customRoles.find(r => r.name.toLowerCase() === activeRoleName.toLowerCase());
    if (matched) return matched.permissions;

    // Never turn an unrecognised staff role into an administrator, and never
    // fall back to a hardcoded preset role — the tenant's own customRoles
    // list (created in Settings → Roles & Permissions) is the only source
    // of truth. Access is denied until the owner assigns a real role.
    return {
      pos: { read: false, write: false, edit: false },
      products: { read: false, write: false, edit: false },
      purchases: { read: false, write: false, edit: false },
      suppliers: { read: false, write: false, edit: false },
      expenses: { read: false, write: false, edit: false },
      reportsSalesExpenses: { read: false, write: false, edit: false },
      reportsProfitCogs: { read: false, write: false, edit: false },
      sync: { read: false, write: false, edit: false },
      settings: { read: false, write: false, edit: false }
    };
  };

  const currentPermissions = getSimulatedPermissions();

  const getSuperAdminPermissionKey = (tabId: string) => {
    const mapping: Record<string, string> = {
      'admin-dashboard': 'dashboard',
      'admin-subscribers': 'subscribers',
      'admin-hw-pos': 'hw-pos',
      'admin-hw-inventory': 'hw-inventory',
      'admin-hw-sales': 'hw-sales',
      'admin-affiliates': 'affiliates',
      'admin-affiliate-agents': 'affiliates',
      'admin-sub-affiliates': 'affiliates',
      'admin-status': 'status',
      'admin-reports': 'reports',
      'admin-user-activity': 'user-activity',
      'admin-expenses': 'expenses',
      'admin-chats': 'chats',
      'admin-inbox': 'inbox',
      'admin-promotions': 'promotions',
      'admin-orvix-pro': 'orvix-pro',
      'admin-ad-placements': 'web-editor',
      'admin-tutorials': 'tutorials',
      'admin-web-editor': 'web-editor',
      'admin-settings': 'settings'
    };
    return mapping[tabId] || tabId.replace(/^admin-/, '');
  };

  const isTabAllowed = (tabId: string) => {
    if (activeRoleName === 'SuperAdmin') {
      if (user.isSaaSStaff) {
        const permissions = user.saasPermissions || {};
        return Boolean(permissions[getSuperAdminPermissionKey(tabId)]);
      }
      return tabId === 'super-saas' || tabId.startsWith('admin-') || tabId === 'staff' || tabId === 'staff-members';
    }

    if (tabId === 'pro-settle') return privateProPortal && proFeatures.settle;
    if (tabId === 'pro-accountability') return privateProPortal && proFeatures.cashierAccountability && ['Admin','Manager'].includes(user.role);

    // Enforce package access at the common navigation boundary. Desktop,
    // mobile More, Lucy navigation, and restored session tabs all call this
    // helper, so a lower package cannot reach a premium screen through a
    // navigation path that happens not to be rendered in the desktop sidebar.
    if (!isTenantPackageTabAllowed(subStatus.plan.id, tabId)) return false;

    const perms = currentPermissions;
    if (!perms) return true;
    
    switch (tabId) {
      case 'overview':
        // Dashboard/Overview is the universal landing tab (see
        // getDefaultDashboardTab) — every role can always reach it. Gating
        // it behind report permissions meant a role without report access
        // failed isTabAllowed('overview') on every mount, and the
        // auto-redirect effect below sent them to the first ungated tab in
        // the sidebar list instead (Money & Bank), which is what was
        // actually landing tenants there, not any tab-caching behavior.
        return true;
      case 'pos':
        return perms.pos?.read;
      case 'sales-list':
        return perms.pos?.read;
      case 'purchases-list':
        return perms.purchases?.read;
      case 'deliveries':
        return perms.pos?.read;
      case 'cash-bank-matrix':
        return Boolean(perms.cashAndBank?.read || perms.fundTransfers?.write);
      case 'expenses':
        return perms.expenses?.read;
      case 'inventory':
        return perms.products?.read && perms.reportsSalesExpenses?.read;
      case 'forecasting':
        return perms.products?.read && perms.reportsProfitCogs?.read;
      case 'products':
        return perms.products?.read;
      case 'suppliers':
        return perms.suppliers?.read;
      case 'reports':
        return perms.reportsSalesExpenses?.read || perms.reportsProfitCogs?.read;
      case 'sync':
        return perms.sync?.read;
      case 'whitelabel':
        return perms.settings?.read;
      case 'settings':
        return perms.settings?.read;
      case 'staff-members':
        return perms.settings?.read;
      case 'sandbox-pms':
        return perms.products?.read;
      default:
        return true;
    }
  };

  // The dot updates immediately, but a toast requires continuous disconnection
  // plus a failed same-origin health probe. HTTP errors are not "no internet".
  const [isOfflineMode, setIsOfflineMode] = useState(!navigator.onLine);
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    const clear = () => { if (timer !== undefined) window.clearTimeout(timer); timer = undefined; };
    const handleOnline = () => {
      clear();
      confirmedOfflineRef.current = false;
      setIsOfflineMode(false);
    };
    const handleOffline = () => {
      setIsOfflineMode(true);
      clear();
      timer = window.setTimeout(async () => {
        const offline = await confirmConnectivityLoss(() => !navigator.onLine, async () => {
          const controller = new AbortController();
          const abortTimer = window.setTimeout(() => controller.abort(), 4500);
          try {
            await fetch('/api/health', { method: 'GET', cache: 'no-store', signal: controller.signal });
            return true; // Any HTTP response proves connectivity.
          } finally {
            window.clearTimeout(abortTimer);
          }
        });
        if (active && offline && !confirmedOfflineRef.current) {
          confirmedOfflineRef.current = true;
          addToast(offlineNotice(lang === 'sw' ? 'sw' : 'en'), 'warning');
        }
      }, OFFLINE_CONFIRMATION_MS);
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    if (!navigator.onLine) handleOffline();
    return () => {
      active = false;
      clear();
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [lang]);

  // Multi-tenant pivot controller keys
  const currentTenantId = user.activeTenant || user.tenantId;
  // Scope branch inventory only when its source or selected branch changes.
  // Previously every unrelated Dashboard update (notifications, badges, clock,
  // etc.) created a fresh product array. POS then re-filtered, re-priced and
  // re-rendered EVERY product image card in the catalog during an active sale.
  const tenantProducts = productsMap[activeTenant.id];
  const tenantBranchStocks = branchStocksMap[activeTenant.id];
  const activeProducts = React.useMemo(() =>
    currentTenantId
      ? scopeProductsForBranch(tenantProducts || [], tenantBranchStocks || [], activeBranchSelection)
      : [],
  [currentTenantId, tenantProducts, tenantBranchStocks, activeBranchSelection]);
  const activeSales: Sale[] = currentTenantId ? scopeBranchRecords<Sale>(salesMap[activeTenant.id] || [], activeBranchSelection) : [];
  const activeExpenses: Expense[] = currentTenantId ? scopeBranchRecords<Expense>(expensesMap[activeTenant.id] || [], activeBranchSelection) : [];
  const activePurchases: Purchase[] = currentTenantId ? scopeBranchRecords<Purchase>(purchasesMap[activeTenant.id] || [], activeBranchSelection) : [];
  const activeDeliveries: Delivery[] = currentTenantId ? scopeBranchRecords<Delivery>(deliveriesMap[activeTenant.id] || [], activeBranchSelection) : [];
  const activePendingDeliveryNotes = currentTenantId
    ? scopeBranchRecords<any>(pendingDeliveryNotesMap[activeTenant.id] || [], activeBranchSelection)
    : [];

  const activeSuppliers = currentTenantId
    ? scopeBranchRecords<Supplier>(suppliers.filter(s => s.tenantId === activeTenant.id), activeBranchSelection)
    : [];
  const activeRiders = currentTenantId
    ? scopeBranchRecords<DeliveryRider>(riders.filter(r => r.tenantId === activeTenant.id), activeBranchSelection)
    : [];

  // Premium subscription state setup 
  const [subState, setSubState] = useState<SubscriptionState>(() => getSubscriptionState());
  const [isBillingBannerDismissed, setIsBillingBannerDismissed] = useState(false);
  const [manualActivationPackage, setManualActivationPackage] = useState<SubscriptionPlanId>('diamond');
  const [manualActivationReceipt, setManualActivationReceipt] = useState<File | null>(null);
  const [manualActivationNote, setManualActivationNote] = useState('');
  const [manualActivationSubmitting, setManualActivationSubmitting] = useState(false);
  const manualActivationInFlightRef = useRef(false);
  const [manualActivationSubmittedProofId, setManualActivationSubmittedProofId] = useState<string | null>(null);
  const [manualActivationMessage, setManualActivationMessage] = useState<string | null>(null);
  const [onlinePaymentSubmitting, setOnlinePaymentSubmitting] = useState(false);
  const [onlinePaymentMessage, setOnlinePaymentMessage] = useState<string | null>(null);
  
  // Custom interactive limit modal state
  const [subModal, setSubModal] = useState<{
    show: boolean;
    title: string;
    description: string;
    limitType: 'general' | 'products' | 'stores' | 'staff' | 'expired';
  } | null>(null);

  useEffect(() => {
    const openPackages = () => {
      setManualActivationPackage('diamond');
      setSubModal({
        show: true,
        title: 'Choose Subscription Package',
        limitType: 'expired',
        description: 'Choose a package and submit your payment receipt for activation.'
      });
    };
    window.addEventListener('jasper_open_subscription_packages', openPackages);
    return () => window.removeEventListener('jasper_open_subscription_packages', openPackages);
  }, []);

  // Sync state with localstorage on change of tenant
  useEffect(() => {
    setSubState(getSubscriptionState());
  }, [activeTenant.id]);

  // ── LOAD SUBSCRIPTION FROM DB ─────────────────────────────────────────────
  // This is the source of truth — overrides onlineStorage with the DB plan.
  // Re-checked on mount, whenever the tab regains focus/visibility, and on a
  // slow interval -- not just once at login. Otherwise a tenant who pays
  // while this tab stays open (or whose device simply hasn't reloaded in a
  // while) keeps seeing a stale cached plan/trial label indefinitely.
  useEffect(() => {
    if (!activeTenant.id) return;
    const refreshSubscriptionState = () => {
      loadSubscriptionFromDB(activeTenant.id).then(dbState => {
        if (dbState) setSubState(dbState);
      }).catch(() => {
        // Silently fall back to onlineStorage state — system still works offline
      });
    };
    refreshSubscriptionState();
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshSubscriptionState();
    };
    window.addEventListener('focus', refreshSubscriptionState);
    document.addEventListener('visibilitychange', onVisible);
    const intervalId = window.setInterval(refreshSubscriptionState, 15 * 60 * 1000);
    return () => {
      window.removeEventListener('focus', refreshSubscriptionState);
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(intervalId);
    };
  }, [activeTenant.id]);

  const submitManualActivationRequest = async (requestedPlanId: SubscriptionPlanId = manualActivationPackage) => {
    // Lock synchronously, before React can rerender, so double taps cannot
    // upload two receipts or create duplicate admin notifications.
    if (manualActivationInFlightRef.current || manualActivationSubmittedProofId) return;
    const selectedPlanId = normalizeSubscriptionPlanId(requestedPlanId);
    if (selectedPlanId === 'trial') {
      setManualActivationMessage('Please choose Ruby, Diamond, or Tanzanite before submitting.');
      return;
    }
    if (!manualActivationReceipt) {
      setManualActivationMessage('Attach a payment receipt image before submitting the offline request.');
      return;
    }
    if (manualActivationReceipt) {
      if (manualActivationReceipt.size > 10 * 1024 * 1024) {
        setManualActivationMessage('Choose a receipt image smaller than 10 MB; it will be compressed to 14 KB.');
        return;
      }
      const allowedReceiptTypes = ['image/jpeg', 'image/png', 'image/webp'];
      if (!allowedReceiptTypes.includes(manualActivationReceipt.type)) {
        setManualActivationMessage('Use a JPG, PNG, or WebP receipt.');
        return;
      }
    }

    manualActivationInFlightRef.current = true;
    setManualActivationSubmitting(true);
    setManualActivationMessage(null);
    const selectedPlan = SUBSCRIPTION_PLANS[selectedPlanId];

    try {
      const client: any = await getSecureDataBridgeClient();
      const { data: sessionData } = await client.auth.getSession();
      const token = sessionData?.session?.access_token;
      if (!token) throw new Error('Your secure session has expired. Sign in again.');
      const receiptBase64 = await compressPaymentReceipt(manualActivationReceipt, 14 * 1024);
      const trimmedNote = manualActivationNote.trim();
      const uploadResponse = await fetch('/api/subscriptions/payment-proof-file', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          tenantId: activeTenant.id,
          fileName: manualActivationReceipt ? `${manualActivationReceipt.name.replace(/\.[^.]+$/, '')}.webp` : null,
          fileType: manualActivationReceipt ? 'image/webp' : null,
          originalFileSize: manualActivationReceipt ? manualActivationReceipt.size : null,
          receiptBase64,
          requestedPackageId: selectedPlanId,
          note: `Package: ${selectedPlan.name}.${trimmedNote ? ` ${trimmedNote}` : ''}`,
        }),
      });
      const uploadPayload = await uploadResponse.json().catch(() => ({}));
      if (!uploadResponse.ok || !uploadPayload?.proof?.id) {
        throw new Error(uploadPayload?.error || 'Receipt upload failed.');
      }
      setManualActivationSubmittedProofId(String(uploadPayload.proof.id));
      setManualActivationMessage('Your request is being processed. If your dashboard is still locked after 5 minutes, contact Deployments using the link below.');
      setManualActivationReceipt(null);
      setManualActivationNote('');
    } catch (err: any) {
      setManualActivationMessage(
        err?.message
          ? `Internet is required to submit activation requests. Nothing was saved offline: ${err.message}`
          : 'Internet is required to submit activation requests. Nothing was saved offline.'
      );
    } finally {
      manualActivationInFlightRef.current = false;
      setManualActivationSubmitting(false);
    }
  };

  const startOnlineSubscriptionPayment = async (
    requestedPlanId: SubscriptionPlanId = manualActivationPackage,
    onOfflineAvailable?: () => void
  ) => {
    const planId = normalizeSubscriptionPlanId(requestedPlanId);
    if (!PAID_PACKAGE_IDS.includes(planId as any)) {
      setOnlinePaymentMessage('Choose Ruby, Diamond, or Tanzanite first.');
      return;
    }
    setOnlinePaymentSubmitting(true);
    // Shown immediately, before the redirect below takes the tenant to the
    // external AzamPay checkout page -- there's no chance to show anything
    // in-app again until they're redirected back, so this needs to set
    // expectations up front rather than after the payment starts.
    setOnlinePaymentMessage('Processing your payment… you will be redirected to a secure checkout page. Your subscription unlocks automatically as soon as the payment is approved.');
    try {
      const client: any = await getSecureDataBridgeClient();
      const { data: sessionData } = await client.auth.getSession();
      const token = sessionData?.session?.access_token;
      if (!token) throw new Error('Your secure session has expired. Sign in again.');

      const response = await fetch('/api/subscriptions/azam-checkout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          tenantId: activeTenant.id,
          planId,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (payload?.offlineAvailable) {
          setOnlinePaymentMessage(payload?.error || 'Online payment is temporarily unavailable. Use the offline receipt option below.');
          onOfflineAvailable?.();
          return;
        }
        throw new Error(payload?.error || 'Online payment could not be started.');
      }
      if (payload?.checkoutUrl) {
        window.location.assign(payload.checkoutUrl);
        return;
      }
      throw new Error('AzamPay did not return a secure checkout link.');
    } catch (error: any) {
      setOnlinePaymentMessage(error?.message || 'Online payment could not be started.');
    } finally {
      setOnlinePaymentSubmitting(false);
    }
  };

  const currentProductCount = activeProducts.length;
  const currentStoreCount = systemSettings.business?.registeredStores?.length || 1;
  const currentStaffCount = systemSettings.staffs?.length || 0;

  useEffect(() => {
    if (!workspaceReady || normalizedWorkspaceRef.current || !canWriteBusinessDataOnline()) return;
    Object.entries(salesMap).forEach(([tid, data]) => {
      saveData(
        tid,
        'sales_map',
        attachPayloadSaleTombstones(
          { [tid]: data },
          tid,
          readLocalSaleTombstones(tid),
        ),
      );
    });
  }, [salesMap, workspaceReady]);

  useEffect(() => {
    if (!workspaceReady || normalizedWorkspaceRef.current || !canWriteBusinessDataOnline()) return;
    Object.entries(expensesMap).forEach(([tid, data]) => {
      saveData(tid, 'expenses_map', { [tid]: data });
    });
  }, [expensesMap, workspaceReady]);

  const subStatus = checkSubscriptionStatus(
    subState,
    currentProductCount,
    currentStoreCount,
    currentStaffCount
  );
  const isTrialAccount = normalizeSubscriptionPlanId(subStatus.state.planId) === 'trial' && !subStatus.state.isSubscribedPaid;
  // Locks the whole dashboard behind the renew/upgrade screen the instant a
  // subscription expires -- previously this only fired for expired trials
  // (isTrialAccount &&), so a paid plan (Ruby/Diamond/Tanzanite) that ran out
  // left the tenant with normal, unrestricted access except a dismissible
  // banner. No grace period, per explicit instruction.
  const isSubscriptionAccessLocked = user.role !== 'SuperAdmin' && subStatus.isExpired;
  const expiredPlanId = normalizeSubscriptionPlanId(subStatus.state.planId);
  const expiredPlan = SUBSCRIPTION_PLANS[expiredPlanId];
  const expiredOnLabel = subStatus.state.subscriptionEndAt
    ? new Date(subStatus.state.subscriptionEndAt).toLocaleDateString()
    : null;
  const trialDurationDays = subStatus.state.promoCodeUsed ? 20 : 10;
  const rubyDowngradeNotes = [
    'Lucy AI online assistant is not included',
    'Product limit drops from 5,000 to 1,000',
    'Branch capacity remains 1 store',
    'Staff limit drops from 5 users to 2 users',
    'Custom role security controls are reduced',
    'Advanced consolidated reports and delivery workflows are limited'
  ];
  const tanzaniteUpgradeNotes = [
    'Unlimited product catalog capacity',
    '2 total branches included; Super Admin can grant more',
    'Up to 15 staff accounts',
    'Lucy AI Tanzanite limits: 500 chats, 6 reports, 3 forecasts per day',
    'Full white-label branding tools',
    'Staff payroll, allowances, and richer executive reporting'
  ];

  const subscriptionReminder = getSubscriptionReminder(
    subStatus.plan.id,
    subStatus.plan.name,
    subStatus.daysRemaining,
    subStatus.isExpired,
    isTrialAccount,
    lang,
  );
  const subscriptionReminderKey = subscriptionReminder
    ? getSubscriptionReminderKey(
      activeTenant.id,
      isTrialAccount ? subStatus.state.trialStartedAt : subStatus.state.subscriptionEndAt,
      subscriptionReminder,
    )
    : null;

  useEffect(() => {
    setIsBillingBannerDismissed(
      Boolean(subscriptionReminderKey && sessionStorage.getItem(subscriptionReminderKey) === 'dismissed'),
    );
  }, [subscriptionReminderKey]);

  // Phone has no header to show the countdown badge in (Dashboard's top bar
  // only exists from 768px up) — deliver the same 3/2/1-day reminder into
  // the bell/inbox instead, once per key (matches the badge's own dismiss
  // key: tenant + subscription end date + day count, so day 3, day 2, and
  // day 1 are each a distinct key and each notify exactly once).
  useEffect(() => {
    if (!subscriptionReminder || !subscriptionReminderKey) return;
    if (typeof window === 'undefined' || window.innerWidth >= 768) return;
    const notifiedKey = `${subscriptionReminderKey}:notified`;
    if (sessionStorage.getItem(notifiedKey) === 'sent') return;
    // Set the guard before adding the notification (not after) so a second
    // effect run with the same key -- e.g. a double-invoked effect -- sees
    // it already marked sent instead of racing to add a duplicate.
    sessionStorage.setItem(notifiedKey, 'sent');
    addSubscriptionReminderNotification({
      tenantId: activeTenant.id,
      title: subscriptionReminder.title,
      message: subscriptionReminder.message,
    });
  }, [subscriptionReminder, subscriptionReminderKey, activeTenant.id, addSubscriptionReminderNotification]);

  // Compact header countdown between search and online status.
  const renderSubscriptionCountdownBadge = () => {
    if (!subscriptionReminder || isBillingBannerDismissed || user.role === 'SuperAdmin') return null;

    return (
      <div
        className="flex min-w-0 items-center gap-1 rounded-xl border border-amber-200 bg-amber-50 px-2 py-1.5 text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200"
        role="status"
      >
        <button
          type="button"
          onClick={() => {
          setSubModal({
            show: true,
            title: subscriptionReminder.level === 'trial' ? 'Pay Now' : 'Renew Subscription',
            limitType: 'expired',
            description: subscriptionReminder.message,
          });
          }}
          className="flex min-w-0 items-center gap-1.5 text-[11px] font-semibold"
          title={subscriptionReminder.message}
        >
          <Clock className="h-3.5 w-3.5 shrink-0 text-amber-500" />
          <span className="subscription-reminder-full max-w-[260px] truncate">{subscriptionReminder.message}</span>
          <span className="subscription-reminder-short">{subscriptionReminder.title}</span>
        </button>
        <button
          type="button"
          aria-label="Dismiss subscription reminder for this session"
          className="rounded-md p-0.5 hover:bg-amber-100 dark:hover:bg-amber-900/50"
          onClick={() => {
            if (subscriptionReminderKey) sessionStorage.setItem(subscriptionReminderKey, 'dismissed');
            setIsBillingBannerDismissed(true);
          }}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  };

  // Mutators passed down
  const getTreasuryOpeningBalances = () => {
    const channels = (systemSettings.paymentChannels || []).filter(channel =>
      channel.category !== 'person'
      && channel.status !== 'inactive'
      && channel.status !== 'archived'
    );
    const balances = Object.fromEntries(channels.map(channel => [channel.id, 0])) as Record<string, number>;
    const creditMethod = (method: string, amount: number) => {
      const channel = findPaymentChannel(channels, method);
      if (channel && amount > 0) balances[channel.id] = (balances[channel.id] || 0) + amount;
    };

    activeSales.forEach(sale => {
      // Product cash only. A 20k sale + 6k delivery must never seed 26k
      // into Sales then seed another 6k from Delivery.
      const productAmount = Math.max(0, Number(sale.total || 0) - Number(sale.deliveryCost || 0));
      const receivedProducts = sale.paymentStatus === 'unpaid' || sale.paymentMethod === 'Credit'
        ? 0
        : Math.max(0, Math.min(productAmount, Number(sale.amountPaid ?? productAmount)));
      if (receivedProducts <= 0) return;
      const breakdown = sale.paymentBreakdown?.length
        ? sale.paymentBreakdown
        : [{ method: sale.paymentMethod || 'Cash', amount: receivedProducts }];
      const totalAllocated = breakdown.reduce((sum, part) =>
        sum + Math.max(0, Number(part.amount || 0)), 0);
      const scale = totalAllocated > receivedProducts && totalAllocated > 0
        ? receivedProducts / totalAllocated : 1;
      breakdown.forEach(part => creditMethod(
        part.method || sale.paymentMethod || 'Cash',
        Math.max(0, Number(part.amount || 0)) * scale,
      ));
    });
    activeDeliveries.forEach(delivery => {
      const collected = delivery.deliveryPaymentStatus === 'collected'
        || (!delivery.deliveryPaymentStatus && delivery.status === 'Delivered');
      if (collected && delivery.status !== 'Cancelled') {
        creditMethod(
          delivery.deliveryPaymentMethod || 'Cash',
          Math.max(0, Number(delivery.deliveryCost || 0)),
        );
      }
    });
    activeExpenses.forEach(expense => {
      if (expense.paidFromAccountId && balances[expense.paidFromAccountId] !== undefined) {
        balances[expense.paidFromAccountId] -= Math.max(0, Number(expense.amount || 0));
      }
    });
    activePurchases.forEach(purchase => {
      const allocations = Array.isArray(purchase.paymentAllocations)
        ? purchase.paymentAllocations.filter(allocation => allocation.fundingType === 'registered')
        : [];
      const paymentLines = (purchase.paymentAllocations?.length || 0) > 0
        ? allocations.map(allocation => ({ accountId: allocation.accountId || allocation.sourceKey, amount: allocation.amount }))
        : [{ accountId: purchase.paidFromAccountId, amount: purchase.amountPaid }];
      paymentLines.forEach(({ accountId, amount }) => {
        if (accountId && balances[accountId] !== undefined) balances[accountId] -= Math.max(0, Number(amount || 0));
      });
    });
    return Object.fromEntries(Object.entries(balances).map(([id, balance]) => [id, Math.max(0, balance)]));
  };

  const handleAddExpense = async (expense: Expense) => {
    if (!currentPermissions?.expenses?.write && activeRoleName !== 'SuperAdmin') {
      notifyPermissionDenied();
      return false;
    }
    if (blockOfflineBusinessWrite('expense entry')) return false;

    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;
    const hasValidExpensePayload = Boolean(
      expense?.id &&
      expense?.category?.trim() &&
      expense?.description?.trim() &&
      Number.isFinite(Number(expense?.amount)) &&
      Number(expense?.amount) > 0
    );
    if (!hasValidExpensePayload) {
      console.warn('Blocked invalid automatic expense payload', expense);
      return false;
    }

    try {
      await syncTreasuryPaymentAccounts(systemSettings.paymentChannels || [], getTreasuryOpeningBalances());
      expense = await saveExpensePayment(expense);
    } catch (error: any) {
      addToast(error?.message || 'Money & Bank could not post this expense safely.', 'error');
      return false;
    }

    setExpensesMap(prev => {
      const currentTenantExpenses = prev[activeTenant.id] || [];
      return {
        ...prev,
        [activeTenant.id]: [expense, ...currentTenantExpenses]
      };
    });

    const newLog: SyncLog = {
      id: 'l-' + Math.random().toString(36).substr(2, 9),
      type: 'auth_sync',
      status: 'success',
      message: `Recorded debit voucher (${expense.category}: ${activeTenant.currency}${expense.amount}) for branch: ${activeTenant.name}`,
      timestamp: new Date().toISOString()
    };
    setLogs(prev => [newLog, ...prev]);
    return true;
  };

  const handleDeleteExpense = async (expenseId: string) => {
    if (blockOfflineBusinessWrite('expense delete')) return false;
    const expense = (expensesMap[activeTenant.id] || []).find(item => item.id === expenseId);
    if (!expense || !recordBelongsToActiveBranch(expense, activeBranchSelection)) {
      addToast('This expense is not part of the active branch workspace.', 'error');
      return false;
    }
    if (readCachedWorkspace(activeTenant.id)?.businessStorage === 'normalized') {
      const nextExpenses = (expensesMap[activeTenant.id] || []).filter(item => item.id !== expenseId);
      const saved = await saveTenantExpensesOnly(activeTenant.id, nextExpenses, { [expenseId]: new Date().toISOString() });
      if (!saved) { addToast('Expense could not be deleted safely. Nothing was removed.', 'error'); return false; }
      setExpensesMap(prev => ({ ...prev, [activeTenant.id]: readCachedWorkspace(activeTenant.id)?.expenses || nextExpenses }));
      return true;
    }
    if (expense?.treasuryJournalId) {
      try {
        await reverseTreasuryEntry(
          expense.treasuryJournalId,
          expense.id,
          `Voided expense: ${expense.description}`,
        );
      } catch (error: any) {
        addToast(error?.message || 'Money & Bank could not reverse this expense safely.', 'error');
        return false;
      }
    }

    setExpensesMap(prev => ({
      ...prev,
      [activeTenant.id]: (prev[activeTenant.id] || []).filter(e => e.id !== expenseId)
    }));
    return true;
  };

  const handleUpdateExpense = async (updatedExpense: Expense): Promise<boolean> => {
    if (blockOfflineBusinessWrite('expense update')) return false;
    const existingExpense = (expensesMap[activeTenant.id] || []).find(item => item.id === updatedExpense.id);
    if (!existingExpense || !recordBelongsToActiveBranch(existingExpense, activeBranchSelection)) return false;
    try {
      await syncTreasuryPaymentAccounts(systemSettings.paymentChannels || [], getTreasuryOpeningBalances());
      const savedExpense = await saveExpensePayment(updatedExpense, existingExpense);
      localWorkspaceChangedAtRef.current = Date.now();
      setExpensesMap(prev => ({ ...prev, [activeTenant.id]: (prev[activeTenant.id] || []).map(item => item.id === savedExpense.id ? savedExpense : item) }));
      return true;
    } catch (error: any) {
      addToast(error?.message || 'Expense changes could not be saved safely.', 'error');
      return false;
    }
  };

  // Returns both the optimistically-applied products (for callers that need
  // the value immediately) and the underlying database-write promise, so a
  // failed save can be surfaced to the user and rolled back instead of
  // silently leaving the UI showing an edit that never actually reached the
  // server -- the same "looks saved, reverts on next real reload" gap
  // already fixed for settings via persistSystemSettingsNow.
  const persistTenantProductsNow = (updatedProducts: Product[], branchStockUpdates?: BranchStock[], changedProductIds?: string[], stockAudit?: ManualStockAudit): { products: Product[]; saved: Promise<boolean> } => {
    if (blockOfflineBusinessWrite('product or stock changes')) {
      return { products: productsMap[activeTenant.id] || [], saved: Promise.resolve(false) };
    }

    const previousProducts = productsMap[activeTenant.id] || [];
    const syncUpdatedAt = new Date().toISOString();
    const nextProductIds = new Set(updatedProducts.map(product => product.id));
    const deletedProductIds = previousProducts
      .filter((product) => !nextProductIds.has(product.id))
      .map((product) => product.id)
      .filter(Boolean);
    if (deletedProductIds.length > 0) {
      markLocalProductTombstones(activeTenant.id, deletedProductIds, syncUpdatedAt);
    }
    const syncedProducts = stampProductsForSync(updatedProducts, previousProducts, syncUpdatedAt);
    const changedIds = changedProductIds ? new Set(changedProductIds) : null;
    const productsToSave = changedIds ? syncedProducts.filter(product => changedIds.has(product.id)) : syncedProducts;

    markTenantProductsUpdated(activeTenant.id, syncUpdatedAt);
    // This is an explicit, queued narrow RPC write. Do NOT also launch
    // fire-and-forget products_map or a render-driven full-workspace autosave:
    // both race the same normalized product rows and can restore stale stock.
    // The narrow RPC is the single authoritative write for this mutation.
    skipNextWorkspaceSaveRef.current = true;
    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;

    const changedMedicine = syncedProducts.find(product => {
      const previous = previousProducts.find(candidate => candidate.id === product.id);
      return product.productType === 'medicine' && !pharmacyHierarchyMatches(product, previous);
    });
    // The save queue serializes in-flight writes. Database timestamp guards also
    // protect against a debounced older autosave, so do not force a full save first.
    const saved = saveTenantProductsOnly(activeTenant.id, productsToSave,
      readLocalProductTombstones(activeTenant.id), branchStockUpdates, stockAudit)
      .then(async (didSave) => {
        if (!didSave || !changedMedicine) return didSave;
        const persisted = await loadTenantProductFresh(activeTenant.id, changedMedicine.id);
        if (pharmacyHierarchyMatches(changedMedicine, persisted)) return true;
        console.warn('[Dashboard] Pharmacy hierarchy post-save verification failed:', changedMedicine.id);
        return false;
      })
      .then((didSave) => {
        if (!didSave) {
          skipNextWorkspaceSaveRef.current = true;
          setProductsMap(prev => ({ ...prev, [activeTenant.id]: previousProducts }));
          addToast('Product changes could not be saved. Your previous saved data was kept — please check your connection and try again.', 'error');
        }
        return didSave;
      })
      .catch((error) => {
        console.warn('[Dashboard] Unable to immediately sync updated products workspace:', error);
        skipNextWorkspaceSaveRef.current = true;
        setProductsMap(prev => ({ ...prev, [activeTenant.id]: previousProducts }));
        addToast('Product changes could not be saved. Your previous saved data was kept — please check your connection and try again.', 'error');
        return false;
      });

    return { products: syncedProducts, saved };
  };

  // Returns both the optimistically-applied settings (for callers that need
  // the value immediately, e.g. to read back a just-saved logo) and the
  // underlying database-write promise, so a caller that needs certainty
  // before proceeding (e.g. closing a "staff registered" form) can await
  // `saved` instead of assuming the fire-and-forget write already landed.
  const persistSystemSettingsNow = (updated: SystemSettings): { settings: SystemSettings; saved: Promise<boolean> } => {
    if (blockOfflineBusinessWrite('settings changes')) {
      return { settings: systemSettings, saved: Promise.resolve(false) };
    }

    const previousSettings = systemSettings;
    const saveVersion = settingsSaveVersionRef.current + 1;
    settingsSaveVersionRef.current = saveVersion;
    const syncUpdatedAt = new Date().toISOString();
    // Merge against the latest in-memory settings before stamping. A queued
    // settings write created from an older render must not replace a newer
    // staff list after that staff registration has already been confirmed.
    const mergedUpdatedSettings = mergeSettingsForSync(updated, systemSettings);
    const safeUpdatedSettings = normalizeSystemSettings(activeTenant, mergedUpdatedSettings);
    const syncedSettings = stampSettingsForSync(safeUpdatedSettings, systemSettings, syncUpdatedAt);
    setDatabaseBusinessName(String(syncedSettings.business?.businessName || '').trim());
    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;
    skipNextWorkspaceSaveRef.current = true;
    setSystemSettings(syncedSettings);
    const saved = saveTenantSettings(activeTenant.id, syncedSettings).then((didSave) => {
      if (didSave || settingsSaveVersionRef.current !== saveVersion) return didSave;
      setSystemSettings(previousSettings);
      setDatabaseBusinessName(String(previousSettings.business?.businessName || '').trim());
      addToast('Settings could not be saved safely. Your previous saved settings were kept.', 'error');
      return didSave;
    });
    return { settings: syncedSettings, saved };
  };

  const handleUpdateActiveStocks = async (
    updatedProducts: Product[],
    changedProductIds?: string[],
    options: { suppressSuccessToast?: boolean; stockAudit?: ManualStockAudit } = {},
  ): Promise<boolean> => {
    if (blockOfflineBusinessWrite('stock adjustment')) return false;
    const changedIds = changedProductIds ? new Set(changedProductIds) : null;
    const scopedUpdates = changedIds ? updatedProducts.filter(product => changedIds.has(product.id)) : updatedProducts;
    const tenantProducts = productsMap[activeTenant.id] || [];
    const catalogueById = new Map(tenantProducts.map(product => [product.id, product]));
    const safeCatalogueUpdates = scopedUpdates.map(updated => {
      const existing = catalogueById.get(updated.id);
      if (!existing || recordBelongsToActiveBranch(existing, activeBranchSelection)) return updated;
      return existing;
    });
    const nextTenantProducts = mergeScopedProducts(tenantProducts, safeCatalogueUpdates);
    const previousStocks = branchStocksMap[activeTenant.id] || [];
    let branchStockUpdates: BranchStock[] | undefined;
    if (activeBranchSelection.activeScope === 'branch' && activeBranchSelection.activeBranchId) {
      const now = new Date().toISOString();
      const branchId = activeBranchSelection.activeBranchId;
      const stocksByProductId = new Map(previousStocks.filter(stock => stock.branchId === branchId).map(stock => [stock.productId, stock]));
      branchStockUpdates = scopedUpdates.flatMap(product => {
        const existing = stocksByProductId.get(product.id);
        const original = catalogueById.get(product.id);
        const update: BranchStock = {
          ...existing,
          id: existing?.id || `branch-stock-${branchId}-${product.id}`,
          tenantId: activeTenant.id,
          branchId,
          productId: product.id,
          quantity: Number(product.stockQty || 0),
          shopStockQty: Number(product.shopStockQty || 0),
          storeStockQty: Number(product.storeStockQty || 0),
          buyingPrice: product.costPrice,
          sellingPrice: product.sellingPrice,
          lowStockAlert: product.alertQty,
          createdAt: existing?.createdAt || now,
          updatedAt: now,
        };
        if (existing && Number(existing.quantity || 0) === update.quantity
          && Number(existing.shopStockQty || 0) === update.shopStockQty
          && Number(existing.storeStockQty || 0) === update.storeStockQty
          && (existing.buyingPrice ?? original?.costPrice) === update.buyingPrice
          && (existing.sellingPrice ?? original?.sellingPrice) === update.sellingPrice
          && (existing.lowStockAlert ?? original?.alertQty) === update.lowStockAlert) return [];
        return [update];
      });
    }
    const branchScopedAudit = options.stockAudit ? {
      ...options.stockAudit,
      branchId: activeBranchSelection.activeScope === 'branch'
        ? activeBranchSelection.activeBranchId || undefined
        : undefined,
    } : undefined;
    const { products: syncedProducts, saved } = persistTenantProductsNow(nextTenantProducts, branchStockUpdates, changedProductIds, branchScopedAudit);
    setProductsMap(prev => ({ ...prev, [activeTenant.id]: syncedProducts }));
    const didSave = await saved;
    if (!didSave) return false;
    // Apply the authoritative result only after catalogue and branch stock commit together.
    const durable = readCachedWorkspace(activeTenant.id);
    // Acknowledged catalogue and stock state is not another autosave.
    if (durable?.products || (branchStockUpdates !== undefined && durable?.branchStocks)) {
      skipNextWorkspaceSaveRef.current = true;
    }
    if (durable?.products) setProductsMap(prev => ({ ...prev, [activeTenant.id]: durable.products }));
    if (branchStockUpdates !== undefined && durable?.branchStocks) {
      setBranchStocksMap(prev => ({ ...prev, [activeTenant.id]: durable.branchStocks || [] }));
    }
    // Checkout already announces the completed sale through handleAddSale.
    // Don't pop a second "inventory updated" success notice for the same
    // transaction. Manual stock changes still announce normally, and errors
    // from persistTenantProductsNow remain visible in either flow.
    if (!options.suppressSuccessToast) {
      const newLog: SyncLog = {
        id: 'l-' + Math.random().toString(36).substr(2, 9),
        type: 'product_update',
        status: 'success',
        message: `Adjusted inventory stock counts on central ledger for branch: ${activeTenant.name}`,
        timestamp: new Date().toISOString()
      };
      setLogs(prev => [newLog, ...prev]);
    }
    return true;
  };

  const handleUpdateSales = async (updatedSales: Sale[]): Promise<boolean> => {
    if (blockOfflineBusinessWrite('sales ledger update')) return false;

    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;
    const syncUpdatedAt = new Date().toISOString();
    const previousScopedSales = new Map(activeSales.map(sale => [sale.id, sale]));
    const synchronizedScopedSales = updatedSales.map((sale) => {
      const previous = previousScopedSales.get(sale.id);
      return previous === sale ? sale : { ...sale, syncUpdatedAt };
    });
    const synchronizedSales = replaceScopedBranchRecords(
      salesMap[activeTenant.id] || [],
      synchronizedScopedSales,
      activeBranchSelection,
    );
    // Narrow save: only the `sales` key changes here.
    const saved = await saveTenantSalesOnly(
      activeTenant.id,
      synchronizedSales,
      readLocalSaleTombstones(activeTenant.id),
    );
    if (!saved) {
      addToast('Sale changes could not be saved. Nothing was changed.', 'error');
      return false;
    }
    setSalesMap(prev => ({
      ...prev,
      [activeTenant.id]: synchronizedSales
    }));
    
    const newLog: SyncLog = {
      id: 'l-' + Math.random().toString(36).substr(2, 9),
      type: 'sale',
      status: 'success',
      message: `Sales updated for branch: ${activeTenant.name}`,
      timestamp: new Date().toISOString()
    };
    setLogs(prev => [newLog, ...prev]);
    return true;
  };

  const handleDeleteSale = async (sale: Sale): Promise<boolean> => {
    if (blockOfflineBusinessWrite('sale deletion')) return false;
    if (!sale?.id) {
      addToast('This sale has no valid transaction ID and could not be deleted.', 'error');
      return false;
    }
    const tenantId = activeTenant.id;
    const currentSales = salesMap[tenantId] || [];
    const persistedSale = currentSales.find(candidate => candidate.id === sale.id);
    if (!persistedSale) {
      throw new Error('Receipt is no longer available. Refresh Sales before retrying.');
    }
    if (saleHasTenantConflict(sale, persistedSale, tenantId)) {
      throw new Error('This sale belongs to a different business and cannot be cancelled here.');
    }
    if (!recordBelongsToActiveBranch(persistedSale, activeBranchSelection)) {
      throw new Error('Switch to the branch that owns this receipt before cancelling it.');
    }
    if (Array.isArray(persistedSale.payments) && persistedSale.payments.length > 0) {
      throw new Error('This receipt has customer payments in its audit history. Use the authorized refund or reversal workflow.');
    }
    const deletedAt = new Date().toISOString();
    const previousSaleTombstones = readLocalSaleTombstones(tenantId);
    const nextSaleTombstones = { ...previousSaleTombstones, [sale.id]: deletedAt };
    const nextSales = currentSales.filter(candidate => candidate.id !== sale.id);
    const currentProducts = productsMap[tenantId] || [];
    const restoredProducts = reverseSaleInventory(persistedSale, currentProducts, deletedAt);
    const nextDeliveries = (deliveriesMap[tenantId] || []).filter(delivery => delivery.saleId !== sale.id);

    // ONE atomic, tenant/branch-checked database transaction for sale, stock,
    // delivery and Money & Bank. The previous two-RPC sequence could leave a
    // deleted sale after the journal reversal or compensating save failed.
    // Do not set a local tombstone or dismiss the modal until DB confirms all.
    await cancelTenantSaleAtomically(
      tenantId, sale.id, nextSales, nextSaleTombstones, restoredProducts, nextDeliveries,
    );

    markLocalSaleTombstone(tenantId, sale.id, deletedAt);
    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;
    setSalesMap(previous => ({ ...previous, [tenantId]: nextSales }));
    setProductsMap(previous => ({ ...previous, [tenantId]: restoredProducts }));
    setDeliveriesMap(previous => ({ ...previous, [tenantId]: nextDeliveries }));
    saveData(
      tenantId, 'sales_map',
      attachPayloadSaleTombstones({ [tenantId]: nextSales }, tenantId, nextSaleTombstones),
    );
    saveData(tenantId, 'products_map', { [tenantId]: restoredProducts });
    saveData(tenantId, 'deliveries_map', { [tenantId]: nextDeliveries });
    setLogs(previous => [{
      id: `sale-delete-${sale.id}-${Date.now()}`,
      type: 'sale', status: 'success',
      message: `Cancelled receipt ${sale.reference || sale.id} and reversed stock and linked payments.`,
      timestamp: deletedAt,
    }, ...previous]);
    return true;
  };

  const handleSendToDeliveryNote = (sale: Sale) => {
    if (blockOfflineBusinessWrite('delivery note creation')) return;

    const newDelivery: Delivery = {
      id: `DL-${sale.id.replace(/[^a-zA-Z0-9]/g, '').toUpperCase()}`,
      saleId: sale.id,
      customerName: sale.customerName || 'Walk-In Customer',
      customerPhone: sale.customerPhone || '',
      items: sale.items,
      totalAmount: sale.total,
      deliveryPaymentMethod: sale.deliveryPaymentMethod || '',
      deliveryCost: sale.deliveryCost || 0,
      status: 'Pending Dispatch',
      timestamp: sale.timestamp,
      tenantId: activeTenant.id,
      branchId: sale.branchId || activeBranchSelection.activeBranchId || undefined,
    };

    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;
    setDeliveriesMap(prev => {
      const currentDeliveries = prev[activeTenant.id] || [];
      if (currentDeliveries.some(delivery => delivery.saleId === sale.id)) return prev;
      return { ...prev, [activeTenant.id]: [newDelivery, ...currentDeliveries] };
    });

    // Go directly to the operational dispatch queue, not the document-notes workspace.
    setDeliveriesSubTab('queue');
    setActiveTab('deliveries');
  };

  const handleUpdatePendingDeliveryNotes = (updatedNotes: any[]) => {
    if (blockOfflineBusinessWrite('pending delivery notes update')) return;

    const tenantNotes = replaceScopedBranchRecords(
      pendingDeliveryNotesMap[activeTenant.id] || [],
      updatedNotes,
      activeBranchSelection,
    );
    const updated = {
      ...pendingDeliveryNotesMap,
      [activeTenant.id]: tenantNotes
    };
    setPendingDeliveryNotesMap(updated);
    safeSetTenantMapItem('jasper_pending_delivery_notes_map', 'pending_delivery_notes_map', updated);
    saveData(activeTenant.id, 'pending_delivery_notes_map', updated);
  };

  const handleAddSale = async (sale: Sale) => {
    if (!currentPermissions?.pos?.write && activeRoleName !== 'SuperAdmin') {
      notifyPermissionDenied();
      return false;
    }
    if (blockOfflineBusinessWrite('POS sale')) return false;

    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;
    const syncUpdatedAt = new Date().toISOString();
    let saleToStore = {
      ...sale,
      branchId: sale.branchId || activeBranchSelection.activeBranchId || undefined,
      syncUpdatedAt,
    } as Sale;
    let postedTreasuryJournalId = '';
    let saleSavedAtomically = false;
    let deliverySavedAtCheckout: Delivery | null = null;
    const deliveryFee = Math.max(0, Number(sale.deliveryCost || 0));
    const saleIncome = Math.max(0, Number(sale.total || 0) - Number(sale.deliveryCost || 0));
    const collectedAmount = sale.paymentStatus === 'unpaid'
      ? 0
      : Math.min(saleIncome, Math.max(0, Number(sale.amountPaid ?? saleIncome)));
    const localDemoWithoutTreasury = (collectedAmount > 0 || deliveryFee > 0)
      && ['localhost', '127.0.0.1'].includes(window.location.hostname)
      && isPlaceholderSecureDataBridgeClient(await getSecureDataBridgeClient());
    if ((collectedAmount > 0 || deliveryFee > 0) && !localDemoWithoutTreasury) {
      // Reconcile against currently configured payment modes rather than reading
      // systemSettings.paymentChannels raw: that array is only seeded/persisted the
      // first time a tenant opens Money & Bank, so a tenant who never opened that
      // screen (or who just added a new payment mode) would have no matching
      // account here and every checkout would be blocked, regardless of the
      // payment mode chosen. reconcilePaymentChannels auto-derives a channel for
      // every active payment mode, matching the pattern already used in
      // DashboardCashBank.tsx.
      const channels = reconcilePaymentChannels(
        getTreasuryPaymentMethods(systemSettings.business),
        systemSettings.paymentChannels || [],
        { currency: activeTenant.currencyCode },
      );
      // POS delivery is assumed paid as soon as a payment mode is chosen;
      // it needs its own resolved treasury account (separate from products).
      const deliveryPaymentAccount = deliveryFee > 0
        ? findPaymentChannel(channels, sale.deliveryPaymentMethod || '')
        : undefined;
      if (deliveryFee > 0 && !deliveryPaymentAccount) {
        addToast('Choose an active Delivery payment method in Settings before checkout.', 'error');
        return false;
      }
      const rawBreakdown = sale.paymentBreakdown?.length
        ? sale.paymentBreakdown
        : [{ method: sale.paymentMethod || 'Cash', amount: collectedAmount }];
      const availableTotal = rawBreakdown.reduce((sum, part) => sum + Math.max(0, Number(part.amount || 0)), 0);
      const scale = availableTotal > collectedAmount && availableTotal > 0
        ? collectedAmount / availableTotal
        : 1;
      const paymentLines = rawBreakdown
        .map(part => {
          const channel = findPaymentChannel(channels, part.method || sale.paymentMethod || 'Cash');
          return {
            sourceAccountKey: channel?.id || '',
            amount: Math.max(0, Number(part.amount || 0)) * scale,
          };
        })
        .filter(line => line.amount > 0);
      if (paymentLines.some(line => !line.sourceAccountKey)) {
        addToast('Every sale payment must use an active Money & Bank account.', 'error');
        return false;
      }
      try {
        const posted = await postTreasurySplitIncome({
          channels,
          lines: paymentLines,
          sourceType: 'sale',
          sale: saleToStore,
          deliveryAccountSourceKey: deliveryPaymentAccount?.id,
          sourceId: sale.id,
          description: `Sale payment ${sale.reference || sale.id}`,
          openingBalances: getTreasuryOpeningBalances(),
          cacheKey: `${activeBranchSelection.activeScope}:${activeBranchSelection.activeBranchId || 'all'}`,
          metadata: {
            reference: sale.reference,
            cashierName: sale.cashierName,
            customerName: sale.customerName || null,
          },
        });
        if (deliveryFee > 0 && (!posted.delivery || !posted.deliveryJournalId)) {
          throw new Error('Delivery Treasury posting could not be verified. Check Sales and Deliveries before retrying.');
        }
        saleToStore = {
          ...saleToStore,
          branchId: posted.branchId,
          ...(posted.journalId ? { treasuryJournalId: posted.journalId } : {}),
        };
        deliverySavedAtCheckout = posted.delivery || null;
        postedTreasuryJournalId = posted.journalId;
        saleSavedAtomically = true;
      } catch (error: any) {
        addToast(error?.message || 'Money & Bank could not post this sale safely.', 'error');
        return false;
      }
    }
    const nextTenantSales = [
      saleToStore,
      ...(salesMap[activeTenant.id] || []).filter(existing => existing.id !== saleToStore.id),
    ];
    // Paid POS sales were already saved atomically with their Money & Bank
    // journal by post_current_branch_pos_sale. Saving again would risk a
    // redundant write; unpaid/local-demo sales retain the existing path.
    // Stock updates still use the existing onUpdateStocks pipeline.
    const saleSaved = saleSavedAtomically || await saveTenantSalesOnly(
      activeTenant.id,
      nextTenantSales,
      readLocalSaleTombstones(activeTenant.id),
    );
    if (!saleSaved) {
      if (postedTreasuryJournalId) {
        try {
          await reverseTreasuryEntry(postedTreasuryJournalId, sale.id, 'Sale workspace save failed');
        } catch (error) {
          console.error('Failed to reverse treasury entry after sale save failure', error);
        }
      }
      addToast('Sale could not be saved. Your cart is still available; please try again.', 'error');
      return false;
    }
    setSalesMap(prev => ({ ...prev, [activeTenant.id]: nextTenantSales }));

    // Owner notification is recorded atomically on the server when the sale
    // enters normalized Sales. Do not generate a second client-only alert;
    // the existing tenant inbox is the single authoritative notification feed.
    // Refresh once only when an admin personally completes the checkout.
    if (activeRoleName === 'Admin') {
      void refreshInbox().catch(() => undefined);
    }

    if (sale.syncStatus === 'pending') {
      savePendingSaleOffline(saleToStore).catch(() => {});
    }

    // Delivery is saved with its own treasury posting in the checkout RPC.
    // Reuse the authoritative record; do not create another payment.
    if (sale.deliveryCost && sale.deliveryCost > 0) {
      const newDelivery: Delivery = deliverySavedAtCheckout || {
        id: 'DL-' + sale.id.substring(3).toUpperCase(),
        saleId: sale.id,
        customerName: sale.customerName || 'Walk-In Customer',
        customerPhone: sale.customerPhone || '',
        items: sale.items,
        totalAmount: sale.total,
        deliveryPaymentMethod: sale.deliveryPaymentMethod || systemSettings?.business?.deliveryPaymentModes?.[0] || 'Cash',
        deliveryCost: sale.deliveryCost,
        status: 'Pending Dispatch',
        timestamp: sale.timestamp,
        tenantId: sale.tenantId,
        branchId: saleToStore.branchId || activeBranchSelection.activeBranchId || undefined,
      };
      setDeliveriesMap(prev => {
        const currentDeliveries = prev[sale.tenantId] || [];
        return {
          ...prev,
          [sale.tenantId]: [newDelivery, ...currentDeliveries.filter(existing => existing.id !== newDelivery.id)]
        };
      });
    }

    // Logging sales logs
    const newLog: SyncLog = {
      id: 'l-' + Math.random().toString(36).substr(2, 9),
      type: 'sale',
      status: sale.syncStatus === 'pending' ? 'warning' : 'success',
      message: sale.syncStatus === 'pending'
        ? `Sale (Ref: ${sale.id}) needs internet to confirm.`
        : `Sale (Ref: ${sale.id}) saved as a manual ${sale.paymentMethod || 'payment'} record.`,
      timestamp: new Date().toISOString()
    };
    setLogs(prev => [newLog, ...prev]);
    return true;
  };

  const handleAddRider = (newRider: DeliveryRider) => {
    setRiders(prev => [{
      ...newRider,
      branchId: activeBranchSelection.activeBranchId || undefined,
    }, ...prev]);
  };

  const handleDispatchDelivery = (deliveryId: string, riderDetails: NonNullable<Delivery['riderDetails']>, riderId?: string, customerData?: { name: string, phone: string, location: string, paymentMethod?: string }) => {
    if (blockOfflineBusinessWrite('delivery dispatch')) return;
    const delivery = (deliveriesMap[activeTenant.id] || []).find(item => item.id === deliveryId);
    if (!delivery || !recordBelongsToActiveBranch(delivery, activeBranchSelection)) return;

    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;
    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;
    setDeliveriesMap(prev => {
      const currentTenantDels = prev[activeTenant.id] || [];
      return {
        ...prev,
        [activeTenant.id]: currentTenantDels.map(del => 
          del.id === deliveryId 
            ? { 
                ...del, 
                status: 'Dispatched', 
                riderId, 
                riderDetails, 
                dispatchedAt: new Date().toISOString(),
                ...(customerData ? { 
                  customerName: customerData.name || del.customerName, 
                  customerPhone: customerData.phone || del.customerPhone, 
                  notes: customerData.location || del.notes,
                  ...(customerData.paymentMethod && !del.treasuryJournalId
                    ? { deliveryPaymentMethod: customerData.paymentMethod } : {})
                } : {})
              } 
            : del
        )
      };
    });

    const newLog: SyncLog = {
      id: 'l-' + Math.random().toString(36).substr(2, 9),
      type: 'product_update',
      status: 'success',
      message: `Dispatched order for ${riderDetails.name} to deliver to customer. Route tracked.`,
      timestamp: new Date().toISOString()
    };
    setLogs(prev => [newLog, ...prev]);
  };

  const handleUpdateDeliveryStatus = async (deliveryId: string, status: Delivery['status']) => {
    if (blockOfflineBusinessWrite('delivery status update')) return false;
    const currentDelivery = (deliveriesMap[activeTenant.id] || []).find(delivery => delivery.id === deliveryId);
    if (!currentDelivery || !recordBelongsToActiveBranch(currentDelivery, activeBranchSelection)) return false;
    let treasuryJournalId = currentDelivery.treasuryJournalId;
    let treasuryBranchId = currentDelivery.branchId;

    const deliveryIncomeAmount = Math.max(0, Number(currentDelivery.deliveryCost || 0));
    // POS checkout already booked Delivery Treasury. Mark Delivered without
    // posting money for a second time; status and collection stay independent.
    if (status === 'Delivered'
      && currentDelivery.deliveryPaymentStatus === 'collected'
      && !!currentDelivery.treasuryJournalId) {
      const changedAt = new Date().toISOString();
      const updated = (deliveriesMap[activeTenant.id] || []).map(delivery =>
        delivery.id === deliveryId
          ? { ...delivery, status: 'Delivered' as const, deliveredAt: changedAt, syncUpdatedAt: changedAt }
          : delivery
      );
      const saved = await saveTenantDeliveriesOnly(activeTenant.id, updated);
      if (!saved) {
        addToast('Delivery status could not be saved. Please try again.', 'error');
        return false;
      }
      setDeliveriesMap(previous => ({ ...previous, [activeTenant.id]: updated }));
      return true;
    }
    if (status === 'Delivered') {
      const channels = reconcilePaymentChannels(
        getTreasuryPaymentMethods(systemSettings.business),
        systemSettings.paymentChannels || [],
        { currency: activeTenant.currencyCode },
      );
      const account = deliveryIncomeAmount > 0
        ? findPaymentChannel(channels, currentDelivery.deliveryPaymentMethod || 'Cash')
        : undefined;
      if (deliveryIncomeAmount > 0 && !account) {
        addToast('Select an active delivery payment account before marking this delivery as collected.', 'error');
        return false;
      }
      try {
        const committed = await collectDeliveryPayment(currentDelivery.id, account?.id);
        localWorkspaceChangedAtRef.current = Date.now();
        cloudWorkspaceLoadedRef.current = true;
        setDeliveriesMap(previous => ({
          ...previous,
          [activeTenant.id]: (previous[activeTenant.id] || []).map(delivery => delivery.id === committed.id ? committed : delivery),
        }));
        setLogs(previous => [{
          id: 'delivery-payment-' + Math.random().toString(36).slice(2, 9),
          type: 'product_update',
          status: 'success',
          message: `Delivery dispatch ${deliveryId} status updated: Delivered.`,
          timestamp: new Date().toISOString(),
        }, ...previous]);
        return true;
      } catch (error: any) {
        addToast(error?.message || 'Delivery payment could not be saved safely.', 'error');
        return false;
      }
    }
    if (status === 'Cancelled' && currentDelivery.treasuryJournalId) {
      try {
        await reverseTreasuryEntry(
          currentDelivery.treasuryJournalId,
          currentDelivery.id,
          `Cancelled delivery collection: ${currentDelivery.id}`,
        );
        treasuryJournalId = undefined;
      } catch (error: any) {
        addToast(error?.message || 'Money & Bank could not reverse this delivery income safely.', 'error');
        return false;
      }
    }

    setDeliveriesMap(prev => {
      const currentTenantDels = prev[activeTenant.id] || [];
      // Delivered status is fully handled and persisted above. Only pending,
      // dispatched or cancelled states can reach this branch.
      const collectedAt: string | undefined = undefined;
      return {
        ...prev,
        [activeTenant.id]: currentTenantDels.map(del => 
          del.id === deliveryId
            ? (() => {
                return {
                  ...del,
                  status,
                  deliveredAt: collectedAt,
                  deliveryPaymentStatus: status === 'Cancelled'
                    ? 'cancelled'
                    : del.deliveryPaymentStatus === 'collected'
                      ? 'collected'
                      : 'pending',
                  paymentCollectedAt: collectedAt || del.paymentCollectedAt,
                  deliveryPaymentAccountId: del.deliveryPaymentAccountId,
                  treasuryJournalId,
                  branchId: treasuryBranchId,
                };
              })()
            : del
        )
      };
    });

    const newLog: SyncLog = {
      id: 'l-' + Math.random().toString(36).substr(2, 9),
      type: 'product_update',
      status: 'failed',
      message: `Delivery dispatch ${deliveryId} status updated: ${status}.`,
      timestamp: new Date().toISOString()
    };
    setLogs(prev => [newLog, ...prev]);
    return true;
  };

  const handleUpdateDeliveryDetails = async (
    deliveryId: string,
    updates: {
      customerName?: string;
      customerPhone?: string;
      customerAddress?: string;
      deliveryCost?: number;
      notes?: string;
      riderId?: string | null;
      riderDetails?: Delivery['riderDetails'] | null;
    },
  ): Promise<boolean> => {
    if (blockOfflineBusinessWrite('delivery edit')) return false;
    const currentDelivery = (deliveriesMap[activeTenant.id] || []).find(delivery => delivery.id === deliveryId);
    if (!currentDelivery || !recordBelongsToActiveBranch(currentDelivery, activeBranchSelection)) {
      addToast('Switch to the branch that owns this delivery before editing it.', 'error');
      return false;
    }

    if (currentDelivery.treasuryJournalId
      && updates.deliveryCost !== undefined
      && Number(updates.deliveryCost) !== Number(currentDelivery.deliveryCost)) {
      addToast('Delivery fee is already booked in Treasury. Reverse the payment before changing its amount.', 'error');
      return false;
    }
    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;
    // Applied against whichever delivery list is passed in — used both for
    // the immediate save below (pre-await snapshot) and again against the
    // *latest* state once the save resolves, so a delivery added/edited
    // elsewhere during the await isn't silently dropped by committing a
    // stale pre-await snapshot back into React state (that stale commit
    // would then get persisted for real by the reactive autosave effect).
    const applyUpdate = (list: Delivery[]) => list.map(del =>
      del.id === deliveryId
        ? {
            ...del,
            ...(updates.customerName !== undefined ? { customerName: updates.customerName } : {}),
            ...(updates.customerPhone !== undefined ? { customerPhone: updates.customerPhone } : {}),
            ...(updates.customerAddress !== undefined ? { customerAddress: updates.customerAddress } : {}),
            ...(updates.deliveryCost !== undefined ? { deliveryCost: updates.deliveryCost } : {}),
            ...(updates.notes !== undefined ? { notes: updates.notes } : {}),
            ...(updates.riderId !== undefined ? { riderId: updates.riderId === null ? undefined : updates.riderId } : {}),
            ...(updates.riderDetails !== undefined ? { riderDetails: updates.riderDetails === null ? undefined : updates.riderDetails } : {}),
          }
        : del
    );
    const nextDeliveries = applyUpdate(deliveriesMap[activeTenant.id] || []);
    // Narrow save: only the `deliveries` key changes here.
    const saved = await saveTenantDeliveriesOnly(activeTenant.id, nextDeliveries);
    if (!saved) return false;
    setDeliveriesMap(prev => ({ ...prev, [activeTenant.id]: applyUpdate(prev[activeTenant.id] || []) }));

    const newLog: SyncLog = {
      id: 'l-' + Math.random().toString(36).substr(2, 9),
      type: 'product_update',
      status: 'success',
      message: `Delivery ${deliveryId} details were edited.`,
      timestamp: new Date().toISOString()
    };
    setLogs(prev => [newLog, ...prev]);
    return true;
  };

  const handleDeleteDelivery = async (deliveryId: string): Promise<boolean> => {
    if (blockOfflineBusinessWrite('delivery deletion')) return false;
    const tenantId = activeTenant.id;
    const currentDeliveries = deliveriesMap[tenantId] || [];
    const currentDelivery = currentDeliveries.find(delivery => delivery.id === deliveryId);
    if (!currentDelivery) return true;
    if (!recordBelongsToActiveBranch(currentDelivery, activeBranchSelection)) {
      addToast('Switch to the branch that owns this delivery before deleting it.', 'error');
      return false;
    }

    const nextDeliveries = currentDeliveries.filter(delivery => delivery.id !== deliveryId);

    // Narrow save: only the `deliveries` key changes here.
    const saved = await saveTenantDeliveriesOnly(tenantId, nextDeliveries, readCachedWorkspace(tenantId)?.businessStorage === 'normalized' ? { [deliveryId]: new Date().toISOString() } : undefined);
    if (!saved) {
      addToast('Delivery could not be deleted from the system. Nothing was removed.', 'error');
      return false;
    }

    if (currentDelivery.treasuryJournalId) {
      try {
        await reverseTreasuryEntry(
          currentDelivery.treasuryJournalId,
          currentDelivery.id,
          `Deleted delivery ${currentDelivery.id}`,
        );
      } catch (error: any) {
        await saveTenantDeliveriesOnly(tenantId, currentDeliveries);
        addToast(error?.message || 'Money & Bank could not reverse this delivery income safely.', 'error');
        return false;
      }
    }

    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;
    // Filter against the *latest* state, not the pre-await nextDeliveries
    // snapshot — a delivery added/edited elsewhere during the awaits above
    // (save + treasury reversal) would otherwise be silently dropped when
    // this commits, and then persisted as gone by the reactive autosave.
    setDeliveriesMap(previous => ({
      ...previous,
      [tenantId]: (previous[tenantId] || []).filter(delivery => delivery.id !== deliveryId),
    }));
    saveData(tenantId, 'deliveries_map', { [tenantId]: nextDeliveries });

    setLogs(previous => [{
      id: `delivery-delete-${deliveryId}-${Date.now()}`,
      type: 'product_update',
      status: 'success',
      message: `Deleted delivery ${currentDelivery.id}${currentDelivery.treasuryJournalId ? ' and reversed its collected income' : ''}.`,
      timestamp: new Date().toISOString(),
    }, ...previous]);
    return true;
  };

  const handleCreateProducts = (newProducts: Product[]) => {
    if (!currentPermissions?.products?.write && activeRoleName !== 'SuperAdmin') {
      notifyPermissionDenied();
      return Promise.resolve(false);
    }
    if (blockOfflineBusinessWrite('product creation')) return Promise.resolve(false);
    if (newProducts.length === 0) return Promise.resolve(false);
    const collision = findBatchBarcodeConflict(productsMap[activeTenant.id] || [], newProducts);
    if (collision) {
      addToast(`Barcode "${collision.barcode}" is already assigned to "${collision.product.name}". Choose another barcode or edit that product.`, 'error');
      return Promise.resolve(false);
    }
    const branchScopedProducts = newProducts.map(newProd => ({
      ...newProd,
      branchId: activeBranchSelection.activeBranchId || undefined,
    }));
    const updatedProducts = [...branchScopedProducts, ...(productsMap[activeTenant.id] || [])];
    // Only send newly-created parent/child SKU rows to the normalized RPC.
    // Rewriting the whole catalogue can overwrite stock changed by another
    // sale or branch while this product-creation request was in flight.
    const { products: syncedProducts, saved } = persistTenantProductsNow(
      updatedProducts, undefined, branchScopedProducts.map(product => product.id),
    );
    setProductsMap(prev => {
      return {
        ...prev,
        [activeTenant.id]: syncedProducts
      };
    });

    // Mark that local workspace has changed so the sync useEffect saves it
    localWorkspaceChangedAtRef.current = Date.now();
    // Ensure cloudWorkspaceLoadedRef is set so protection check doesn't skip save
    cloudWorkspaceLoadedRef.current = true;

    const newLog: SyncLog = {
      id: 'l-' + Math.random().toString(36).substr(2, 9),
      type: 'product_update',
      status: 'success',
      message: `Registered ${branchScopedProducts.length} catalog item${branchScopedProducts.length === 1 ? '' : 's'} at branch ${activeTenant.name}.`,
      timestamp: new Date().toISOString()
    };
    void saved.then(didSave => { if (didSave) setLogs(prev => [newLog, ...prev]); });
    return saved;
  };

  const handleCreateProduct = (newProd: Product) => {
    return handleCreateProducts([newProd]);
  };

  const handleDeleteProduct = (id: string) => {
    if (!currentPermissions?.products?.edit && activeRoleName !== 'SuperAdmin') {
      notifyPermissionDenied();
      return;
    }
    if (blockOfflineBusinessWrite('product delete/archive')) return;

    const tenantProducts = productsMap[activeTenant.id] || [];
    const product = tenantProducts.find(item => item.id === id);
    if (!product || !activeProducts.some(item => item.id === id)) return;
    // Removing a grouping parent without its children would orphan live
    // stock, transactions and receipts. A destructive cascade is forbidden.
    if (product.isVariationParent) {
      addToast('This product has variations. Its stock and sales history must remain linked; the parent cannot be deleted.', 'error');
      return;
    }
    // A child variation is a permanent SKU identity referenced by purchases,
    // sales, stock transactions and receipts. Never silently delete its ledger.
    if (product.variationParentId) {
      addToast('This variation is linked to product and inventory history. Its SKU must be preserved for audit.', 'error');
      return;
    }
    if (!recordBelongsToActiveBranch(product, activeBranchSelection)) {
      if (!activeBranchSelection.activeBranchId) return;
      setBranchStocksMap(previous => ({
        ...previous,
        [activeTenant.id]: (previous[activeTenant.id] || []).filter(stock => !(
          stock.branchId === activeBranchSelection.activeBranchId
          && stock.productId === id
        )),
      }));
      return;
    }
    const updatedProducts = tenantProducts.filter(p => p.id !== id);
    const { products: syncedProducts } = persistTenantProductsNow(updatedProducts);
    setProductsMap(prev => {
      return {
        ...prev,
        [activeTenant.id]: syncedProducts
      };
    });

    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;

    const newLog: SyncLog = {
      id: 'l-' + Math.random().toString(36).substr(2, 9),
      type: 'product_update',
      status: 'success',
      message: `De-registered catalog item from active store: ${activeTenant.name}`,
      timestamp: new Date().toISOString()
    };
    setLogs(prev => [newLog, ...prev]);
  };

  const handleCreateSupplier = async (newSup: Supplier): Promise<boolean> => {
    if (blockOfflineBusinessWrite('supplier registration')) return false;

    try {
      const client: any = await getSecureDataBridgeClient();
      const { data, error } = await client
        .from('suppliers')
        .insert({
          tenant_id: activeTenant.id,
          name: newSup.name,
          contact_person: newSup.contactPerson || null,
          phone: newSup.phone || null,
          email: newSup.email || null,
          categories: newSup.categories || [],
        })
        .select('id, tenant_id, name, contact_person, phone, email, categories')
        .single();
      if (error || !data) throw error || new Error('Supplier insert returned no row.');

      const persistedSupplier: Supplier = {
        id: String(data.id),
        tenantId: String(data.tenant_id || activeTenant.id),
        name: String(data.name || ''),
        contactPerson: String(data.contact_person || ''),
        phone: String(data.phone || ''),
        email: String(data.email || ''),
        categories: Array.isArray(data.categories) ? data.categories.map(String) : [],
      };
      setSuppliers(prev => [persistedSupplier, ...prev.filter(supplier => supplier.id !== persistedSupplier.id)]);
    } catch (error: any) {
      addToast(error?.message || 'Supplier could not be saved.', 'error');
      return false;
    }

    const newLog: SyncLog = {
      id: 'l-' + Math.random().toString(36).substr(2, 9),
      type: 'inventory_audit',
      status: 'success',
      message: `Linked external logistics supply vendor: ${newSup.name} into master catalog directory.`,
      timestamp: new Date().toISOString()
    };
    setLogs(prev => [newLog, ...prev]);
    return true;
  };

  const handleAddPurchase = async (purchase: Purchase, updatedProducts?: Product[]) => {
    if (!currentPermissions?.purchases?.write && activeRoleName !== 'SuperAdmin') {
      notifyPermissionDenied();
      return false;
    }
    if (blockOfflineBusinessWrite('purchase entry')) return false;

    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;
    purchase = {
      ...purchase,
      branchId: purchase.branchId || activeBranchSelection.activeBranchId || undefined,
    };
    const paymentAllocations: PurchasePaymentAllocation[] = Array.isArray(purchase.paymentAllocations)
      ? purchase.paymentAllocations
          .map(allocation => ({
            ...allocation,
            amount: Math.max(0, Number(allocation.amount || 0)),
            currency: allocation.currency || activeTenant.currencyCode,
          }))
          .filter(allocation => allocation.amount > 0)
      : Number(purchase.amountPaid || 0) > 0 && purchase.paidFromAccountId
        ? [{
            fundingType: 'registered' as const,
            accountId: purchase.paidFromAccountId,
            accountName: purchase.paymentMethod || purchase.paidFromAccountId,
            sourceKey: purchase.paidFromAccountId,
            amount: Number(purchase.amountPaid || 0),
            currency: activeTenant.currencyCode,
          }]
        : [];
    if (paymentAllocations.length > 0 && !isPurchaseFundingBalanced(paymentAllocations, Number(purchase.amountPaid || 0))) {
      addToast('Purchase funding allocations must equal the amount paid.', 'error');
      return false;
    }
    const registeredAllocations = registeredPurchaseFunding(paymentAllocations);
    if (registeredAllocations.some(allocation => !allocation.accountId || !allocation.sourceKey)) {
      addToast('Every registered purchase funding row must use an active Money & Bank account.', 'error');
      return false;
    }
    purchase = { ...purchase, paymentAllocations };
    const tenantProducts = productsMap[activeTenant.id] || [];
    const nextProducts = updatedProducts ? mergeScopedProducts(tenantProducts, updatedProducts) : tenantProducts;
    const nextBranchStocks = activeBranchSelection.activeScope === 'branch' && activeBranchSelection.activeBranchId && updatedProducts
      ? (() => {
        const now = new Date().toISOString();
        const currentStocks = branchStocksMap[activeTenant.id] || [];
        const updates = new Map(updatedProducts.map(product => [product.id, product]));
        const retained = currentStocks.filter(stock => (
          stock.branchId !== activeBranchSelection.activeBranchId || !updates.has(stock.productId)
        ));
        return [...retained, ...updatedProducts.map(product => {
          const existing = currentStocks.find(stock => (
            stock.branchId === activeBranchSelection.activeBranchId && stock.productId === product.id
          ));
          return {
            id: existing?.id || `branch-stock-${activeBranchSelection.activeBranchId}-${product.id}`,
            tenantId: activeTenant.id,
            branchId: activeBranchSelection.activeBranchId!,
            productId: product.id,
            quantity: Number(product.stockQty || 0),
            shopStockQty: Number(product.shopStockQty || 0),
            storeStockQty: Number(product.storeStockQty || 0),
            buyingPrice: product.costPrice,
            sellingPrice: product.sellingPrice,
            lowStockAlert: product.alertQty,
            createdAt: existing?.createdAt || now,
            updatedAt: now,
          } satisfies BranchStock;
        })];
      })()
      : (branchStocksMap[activeTenant.id] || []);
    
    // Narrow save: purchases always changes; products/branchStocks only
    // travel when this purchase actually adjusted stock, matching the
    // nextProducts/nextBranchStocks computation above exactly.
    try {
      if (registeredAllocations.length > 0) {
        await syncTreasuryPaymentAccounts(systemSettings.paymentChannels || [], getTreasuryOpeningBalances());
      }
      purchase = await saveFundedPurchase(purchase, updatedProducts ? nextProducts : undefined,
        activeBranchSelection.activeScope === 'branch' && updatedProducts ? nextBranchStocks : undefined);
    } catch (error: any) {
      addToast(error?.message || 'Purchase could not be saved safely. No partial payment was recorded.', 'error');
      return false;
    }
    
    setPurchasesMap(prev => ({
      ...prev,
      [activeTenant.id]: [purchase, ...(prev[activeTenant.id] || []).filter(item => item.id !== purchase.id)]
    }));
    if (updatedProducts) {
      setProductsMap(prev => ({ ...prev, [activeTenant.id]: nextProducts }));
      setBranchStocksMap(prev => ({ ...prev, [activeTenant.id]: nextBranchStocks }));
    }

    const newLog: SyncLog = {
      id: 'l-' + Math.random().toString(36).substr(2, 9),
      type: 'inventory_audit',
      status: 'success',
      message: `Procured warehouse stocks (Ref: ${purchase.id}) from ${purchase.supplierName} inside ${purchase.destination === 'shop' ? 'Shop Floor shelves' : 'Backroom Storage'}`,
      timestamp: new Date().toISOString()
    };
    setLogs(prev => [newLog, ...prev]);
    return true;
  };

  const handleAddSalePayment = async (saleId: string, paymentId: string, amount: number, sourceKey: string, paidAt?: string): Promise<Sale> => {
    if (blockOfflineBusinessWrite('customer payment')) throw new Error('Connect to the internet to record a payment.');
    if (activeBranchSelection.activeScope !== 'branch' || !activeBranchSelection.activeBranchId) {
      throw new Error('Select the sale branch before recording a payment.');
    }
    const availableAccounts = getDebtCollectionPaymentChannels(
      systemSettings.business,
      systemSettings.paymentChannels || [],
      { currency: activeTenant.currencyCode, branchId: activeBranchSelection.activeBranchId },
    );
    if (!availableAccounts.some(account => account.id === sourceKey)) {
      throw new Error('This Money & Bank payment account is not active in the selected branch. Refresh Sales and try again.');
    }
    // Synchronize the SAME resolved channel selected on the debt form, then
    // confirm the server recognizes its source key in this branch before
    // posting an idempotent, ledger-backed installment.
    const synced = await syncTreasuryPaymentAccounts(availableAccounts, getTreasuryOpeningBalances());
    if (!synced.some(account => account.sourceKey === sourceKey
      && account.accountId && account.branchId === activeBranchSelection.activeBranchId)) {
      throw new Error('The selected Money & Bank account could not be verified for this branch. Check Settings before retrying.');
    }
    const sale = await addSalePayment(saleId, paymentId, amount, sourceKey, paidAt);
    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;
    setSalesMap(prev => ({ ...prev, [activeTenant.id]: (prev[activeTenant.id] || []).map(item => item.id === sale.id ? sale : item) }));
    return sale;
  };

  const handleAddPurchasePayment = async (purchaseId: string, paymentId: string, amount: number, fundingType: 'registered' | 'external', sourceKey?: string): Promise<Purchase> => {
    if (blockOfflineBusinessWrite('purchase payment')) throw new Error('Connect to the internet to record a payment.');
    if (activeBranchSelection.activeScope !== 'branch') throw new Error('Select the purchase branch before recording a payment.');
    if (fundingType === 'registered') {
      await syncTreasuryPaymentAccounts(systemSettings.paymentChannels || [], getTreasuryOpeningBalances());
    }
    const purchase = await addTenantPurchasePayment(activeTenant.id, purchaseId, paymentId, amount, fundingType, sourceKey);
    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;
    setPurchasesMap(prev => ({ ...prev, [activeTenant.id]: (prev[activeTenant.id] || []).map(item => item.id === purchase.id ? purchase : item) }));
    addToast('Purchase payment recorded successfully.', 'success');
    return purchase;
  };

  const canSendPurchaseToShop = activeBranchSelection.activeScope === 'branch'
    && Boolean(currentPermissions?.purchases?.write && currentPermissions?.products?.write);

  const handleSendPurchaseToShop = async (purchaseId: string): Promise<Purchase> => {
    if (!canSendPurchaseToShop) throw new Error('Select the purchase branch and check Purchases and Products write permissions.');
    if (blockOfflineBusinessWrite('purchase stock transfer')) throw new Error('Connect to the internet to send stock to Shop.');
    const tenantId = activeTenant.id;
    const result = await sendTenantPurchaseToShop(tenantId, purchaseId);
    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;
    skipNextWorkspaceSaveRef.current = true;
    // The server committed the purchase and touched SKUs together. Apply only
    // its authoritative result, never trigger another workspace save.
    const replace = <T extends { id: string }>(current: T[], incoming: T[]) => {
      const byId = new Map(incoming.map(item => [item.id, item]));
      const existingIds = new Set(current.map(item => item.id));
      return [...current.map(item => byId.get(item.id) || item),
        ...incoming.filter(item => !existingIds.has(item.id))];
    };
    setPurchasesMap(prev => ({ ...prev, [tenantId]: replace(prev[tenantId] || [], [result.purchase]) }));
    setProductsMap(prev => ({ ...prev, [tenantId]: replace(prev[tenantId] || [], result.products) }));
    setBranchStocksMap(prev => ({ ...prev, [tenantId]: replace(prev[tenantId] || [], result.branchStocks) }));
    addToast('Purchase sent to Shop.', 'success');
    return result.purchase;
  };

  const handleUpdatePurchases = async (nextPurchases: Purchase[], updatedProducts?: Product[]): Promise<boolean> => {
    if (blockOfflineBusinessWrite('purchase update')) return false;
    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;
    const tenantPurchases = replaceScopedBranchRecords(
      purchasesMap[activeTenant.id] || [],
      nextPurchases,
      activeBranchSelection,
    );
    const tenantProducts = productsMap[activeTenant.id] || [];
    const nextProducts = updatedProducts ? mergeScopedProducts(tenantProducts, updatedProducts) : tenantProducts;
    // updatedProducts is only passed when editing a purchase's items changed
    // stock (see EditPurchaseModal) -- mirrors handleAddPurchase's own
    // branchStocks recompute exactly, so an item edit keeps per-branch stock
    // rows in sync the same way receiving a new purchase already does.
    const nextBranchStocks = activeBranchSelection.activeScope === 'branch' && activeBranchSelection.activeBranchId && updatedProducts
      ? (() => {
        const now = new Date().toISOString();
        const currentStocks = branchStocksMap[activeTenant.id] || [];
        const updates = new Map(updatedProducts.map(product => [product.id, product]));
        const retained = currentStocks.filter(stock => (
          stock.branchId !== activeBranchSelection.activeBranchId || !updates.has(stock.productId)
        ));
        return [...retained, ...updatedProducts.map(product => {
          const existing = currentStocks.find(stock => (
            stock.branchId === activeBranchSelection.activeBranchId && stock.productId === product.id
          ));
          return {
            id: existing?.id || `branch-stock-${activeBranchSelection.activeBranchId}-${product.id}`,
            tenantId: activeTenant.id,
            branchId: activeBranchSelection.activeBranchId!,
            productId: product.id,
            quantity: Number(product.stockQty || 0),
            shopStockQty: Number(product.shopStockQty || 0),
            storeStockQty: Number(product.storeStockQty || 0),
            buyingPrice: product.costPrice,
            sellingPrice: product.sellingPrice,
            lowStockAlert: product.alertQty,
            createdAt: existing?.createdAt || now,
            updatedAt: now,
          } satisfies BranchStock;
        })];
      })()
      : (branchStocksMap[activeTenant.id] || []);

    // Narrow save: purchases always changes; products/branchStocks only
    // travel when this edit actually adjusted stock (item quantities changed).
    const saved = await saveTenantPurchasesOnly(
      activeTenant.id,
      tenantPurchases,
      updatedProducts ? nextProducts : undefined,
      (activeBranchSelection.activeScope === 'branch' && activeBranchSelection.activeBranchId && updatedProducts)
        ? nextBranchStocks
        : undefined,
    );
    if (!saved) return false;
    setPurchasesMap(prev => ({ ...prev, [activeTenant.id]: readCachedWorkspace(activeTenant.id)?.purchases || tenantPurchases }));
    if (updatedProducts) {
      setProductsMap(prev => ({ ...prev, [activeTenant.id]: nextProducts }));
      setBranchStocksMap(prev => ({ ...prev, [activeTenant.id]: nextBranchStocks }));
    }
    return true;
  };

  const handleDeletePurchase = async (purchaseId: string) => {
    if (blockOfflineBusinessWrite('purchase deletion')) return false;
    const purchase = (purchasesMap[activeTenant.id] || []).find(item => item.id === purchaseId);
    if (!purchase || !recordBelongsToActiveBranch(purchase, activeBranchSelection)) return false;
    if (purchase.payments?.length) {
      addToast('Purchases with recorded installments must be kept for payment audit history.', 'error');
      return false;
    }
    localWorkspaceChangedAtRef.current = Date.now();
    cloudWorkspaceLoadedRef.current = true;
    
    const previousPurchases = purchasesMap[activeTenant.id] || [];
    const previousProducts = productsMap[activeTenant.id] || [];
    const previousBranchStocks = branchStocksMap[activeTenant.id] || [];
    const nextPurchases = previousPurchases.filter(p => p.id !== purchaseId);
    const nextProducts = reversePurchaseInventory(previousProducts, purchase);
    const nextBranchStocks = previousBranchStocks.map(stock => {
      const product = nextProducts.find(item => item.id === stock.productId);
      if (!product || !activeBranchSelection.activeBranchId || stock.branchId !== activeBranchSelection.activeBranchId) return stock;
      return {
        ...stock,
        quantity: Number(product.stockQty || 0),
        shopStockQty: Number(product.shopStockQty || 0),
        storeStockQty: Number(product.storeStockQty || 0),
        buyingPrice: product.costPrice,
        sellingPrice: product.sellingPrice,
        updatedAt: new Date().toISOString(),
      };
    });
    // Narrow save: this delete atomically touches purchases + products
    // (stock reversed) + branchStocks, exactly as before.
    const saved = await saveTenantPurchasesOnly(activeTenant.id, nextPurchases, nextProducts, nextBranchStocks, readCachedWorkspace(activeTenant.id)?.businessStorage === 'normalized' ? { [purchaseId]: new Date().toISOString() } : undefined);
    if (!saved) return false;

    if (purchase.treasuryJournalId) {
      try {
        await reverseTreasuryEntry(
          purchase.treasuryJournalId,
          purchase.id,
          `Voided purchase payment: ${purchase.supplierName}`,
        );
      } catch (error: any) {
        await saveTenantPurchasesOnly(activeTenant.id, previousPurchases, previousProducts, previousBranchStocks);
        addToast(error?.message || 'Money & Bank could not reverse this purchase safely. Nothing was deleted.', 'error');
        return false;
      }
    }
    
    setPurchasesMap(prev => ({
      ...prev,
      [activeTenant.id]: nextPurchases
    }));
    setProductsMap(prev => ({ ...prev, [activeTenant.id]: nextProducts }));
    setBranchStocksMap(prev => ({ ...prev, [activeTenant.id]: nextBranchStocks }));
    setLogs(prev => [{
      id: 'l-' + Math.random().toString(36).substr(2, 9),
      type: 'inventory_audit',
      status: 'success',
      message: `Removed purchase record ${purchaseId} from ${activeTenant.name}. Remaining stock from this purchase was reversed.`,
      timestamp: new Date().toISOString()
    }, ...prev]);
    return true;
  };

  // Legacy pending queue review: replay is disabled in online-only mode.
  const handleSyncOfflineQueue = (callback: () => void) => {
    const newLog: SyncLog = {
      id: 'ONLINE-ONLY-SYNC-' + Math.random().toString(36).slice(2, 8),
      type: 'sale',
      status: 'warning',
      message: 'Old saved records were kept but not sent automatically.',
      timestamp: new Date().toISOString()
    };

    setLogs(prev => [newLog, ...prev]);
    callback();
  };

  // Turn off offline state and record that legacy queue replay stays disabled.
  const handleToggleOnlineAndSync = () => {
    setIsOfflineMode(false);
    
    // Log the reconnect sequence
    const reconnectLog: SyncLog = {
      id: 'RECONNECT-' + Math.random().toString(36).substring(3, 8),
      type: 'auth_sync',
      status: 'success',
      message: `Internet connection restored.`,
      timestamp: new Date().toISOString()
    };
    setLogs(prev => [reconnectLog, ...prev]);

    // Preserve queue without replay.
    handleSyncOfflineQueue(() => {
      console.log('[Dashboard] Legacy offline queue preserved; replay disabled.');
    });
  };

  useEffect(() => {
    if (!isOfflineMode) {
      const currentList = salesMap[currentTenantId] || [];
      const pendingCount = currentList.filter(s => s.syncStatus === 'pending').length;
      if (pendingCount > 0) {
        // Preserve pending records for manual review.
        const logMsg = `Internet connected. ${pendingCount} old saved receipt(s) kept for review.`;
        setLogs(prev => [{
          id: 'AUTO-SYNC-' + Math.random().toString(36).substring(3, 8),
          type: 'system_action',
          status: 'success',
          message: logMsg,
          timestamp: new Date().toISOString()
        }, ...prev]);

        handleSyncOfflineQueue(() => {
          console.log('[Dashboard] Legacy pending queue preserved; replay disabled.');
        });
      }
    }
  }, [isOfflineMode, salesMap, currentTenantId]);

  // Calculate size of offline sync queue
  const offlinePendingCount = activeSales.filter(s => s.syncStatus === 'pending').length;

  // Dynamic branding selectors to personalize the user's Orvix
  
  const activeProfileBusinessName = String(databaseBusinessName || '').trim();
  const branchContextBusinessName = String(
    branchContextSelectedBranch?.businessName || branchContextSelectedBranch?.branchName || ''
  ).trim();
  // On the main/default branch (including the virtual compatibility-primary
  // branch every tenant starts on before creating a physical branch), the
  // branch RPC's businessName is sourced from tenants.name - a short name
  // captured at signup, NOT the full name the user configures in Business
  // Settings. Prefer the real Business Settings name there. Only prefer the
  // branch-sourced name when a genuinely different (non-default) branch is
  // active, since that branch's own configured identity is what the user
  // wants shown in that case.
  const businessDisplayName = branchContextBusinessName
    || activeBranchBusinessName
    || activeProfileBusinessName
    || 'My Business';
  const customSidebarItems = activeRoleName === 'SuperAdmin' ? [
    { id: 'admin-dashboard', label: 'Dashboard', icon: LayoutDashboard, tabId: 'admin-dashboard' },
    { id: 'admin-subscribers', label: 'Subscribers', icon: Users, tabId: 'admin-subscribers' },
    { id: 'admin-hw-pos', label: 'Hardware POS', icon: ShoppingCart, tabId: 'admin-hw-pos' },
    { id: 'admin-hw-inventory', label: 'HW Inventory', icon: Package, tabId: 'admin-hw-inventory' },
    { id: 'admin-hw-sales', label: 'HW Sales', icon: TrendingUp, tabId: 'admin-hw-sales' },
    { id: 'admin-affiliate-agents', label: 'Agents', icon: Users, tabId: 'admin-affiliate-agents' },
    { id: 'admin-sub-affiliates', label: 'Sub-Affiliates', icon: Network, tabId: 'admin-sub-affiliates' },

    { id: 'admin-orvix-pro', label: 'Orvix Pro', icon: Shield, tabId: 'admin-orvix-pro' },
    { id: 'admin-status', label: 'Status & Requests', icon: Activity, tabId: 'admin-status' },
    { id: 'admin-reports', label: 'Reports', icon: Database, tabId: 'admin-reports' },
    { id: 'admin-user-activity', label: 'User Activity', icon: Users, tabId: 'admin-user-activity' },
    { id: 'admin-expenses', label: 'Expenses', icon: Receipt, tabId: 'admin-expenses' },
    { id: 'admin-chats', label: 'Chats', icon: MessageSquare, tabId: 'admin-chats' },
    { id: 'admin-inbox', label: 'Inbox', icon: Inbox, tabId: 'admin-inbox' },
    { id: 'admin-security', label: 'Security', icon: Shield, tabId: 'admin-security' },
    { id: 'admin-ad-placements', label: 'Ad Placements', icon: MonitorPlay, tabId: 'admin-ad-placements' },
    { id: 'admin-promotions', label: 'Ad Exchange SSP', icon: MonitorPlay, tabId: 'admin-promotions' },
    { id: 'admin-tutorials', label: 'Tutorials', icon: BookOpen, tabId: 'admin-tutorials' },
    { id: 'admin-web-editor', label: 'Web Editor', icon: Globe, tabId: 'admin-web-editor' },
    { id: 'admin-settings', label: 'Settings', icon: SettingsIcon, tabId: 'admin-settings' }
  ] : (() => {
    // ── PACKAGE FEATURE GATES ──────────────────────────────────────────────
    // Determines which menu items are visible based on the active subscription plan.
    // Ruby = basic, Diamond = mid, Tanzanite = full
    const planId = subStatus.plan.id;
    
    const isDiamond   = planId === 'diamond'   || planId === 'business';
    const isTanzanite = planId === 'tanzanite' || planId === 'wholesale';

    // Features available per plan:
    // Ruby:      POS, Sales, Products, Expenses, basic Reports, Settings, Subscription
    // Diamond:   + Purchases, Deliveries, Money&Bank, Staff, Parties/Suppliers, advanced Reports
    // Tanzanite: + Forecasting + everything in Diamond

    const proItems = privateProPortal ? [
      ...(proFeatures.settle ? [{ id: 'pro-settle', label: 'Pro Settle', icon: Wallet, tabId: 'pro-settle', hasSubmenu: false }] : []),
      ...(proFeatures.cashierAccountability && ['Admin','Manager'].includes(user.role) ? [{ id: 'pro-accountability', label: 'Pro Accountability', icon: Users, tabId: 'pro-accountability', hasSubmenu: false }] : []),
    ] : [];
    const allItems = [
      { id: 'dashboard',          label: 'Dashboard',       icon: LayoutDashboard,      tabId: 'overview',            plans: ['ruby','diamond','tanzanite'] },
      { id: 'pos',                label: 'POS',             icon: ShoppingCart,          tabId: 'pos',                 plans: ['ruby','diamond','tanzanite'] },
      { id: 'sales',              label: 'Sales',           icon: FileText,              tabId: 'sales-list',          plans: ['ruby','diamond','tanzanite'] },
      { id: 'products',           label: 'Products',        icon: Package,               tabId: 'products',            plans: ['ruby','diamond','tanzanite'], hasSubmenu: true },
      { id: 'expenses',           label: 'Expenses',        icon: TrendingDown,          tabId: 'expenses',            plans: ['ruby','diamond','tanzanite'] },
      { id: 'reports-menu',       label: 'Reports',         icon: PieChart,              tabId: 'reports',             plans: ['ruby','diamond','tanzanite'] },
      { id: 'parties',            label: 'Parties',         icon: Users,                 tabId: 'suppliers',           plans: ['ruby','diamond','tanzanite'] },
      { id: 'purchases',          label: 'Purchases',       icon: Truck,                 tabId: 'purchases-list',      plans: ['ruby','diamond','tanzanite'] },
      { id: 'stock-transfer',     label: 'Delivery Menu',   icon: DeliveryMotorcycleIcon,tabId: 'deliveries',          plans: ['diamond','tanzanite'] },
      { id: 'ledger-balance-matrix', label: 'Money & Bank', icon: Wallet,               tabId: 'cash-bank-matrix',    plans: ['diamond','tanzanite'] },
      { id: 'staff',              label: 'Staff',           icon: Shield,                tabId: 'staff-members',       plans: ['diamond','tanzanite'] },
      { id: 'cash-bank',          label: 'Forecasting',     icon: TrendingUp,            tabId: 'forecasting',         plans: ['tanzanite'] },
      { id: 'branches',           label: 'Branches',        icon: Building,              tabId: 'branches',            plans: ['tanzanite'] },
      { id: 'settings',           label: 'Settings',        icon: SettingsIcon,          tabId: 'settings',            plans: ['ruby','diamond','tanzanite'] },
      { id: 'subscription',       label: 'Subscription',    icon: CardIcon,              tabId: 'subscription-modal',  plans: ['ruby','diamond','tanzanite'] },
    ];

    // For trial — show all items so user can see what they'll get, but limits still apply
    if (subStatus.plan.id === 'trial') return [...proItems, ...allItems.map(({ plans, ...rest }) => rest)];

    // Filter by current plan
    const currentPlanKey = isTanzanite ? 'tanzanite' : isDiamond ? 'diamond' : 'ruby';
    return [...proItems, ...allItems
      .filter(item => item.plans.includes(currentPlanKey))
      .map(({ plans, ...rest }) => rest)];
  })();
  const visibleSidebarItems = customSidebarItems.filter(item => isTabAllowed(item.tabId || item.id));

  useEffect(() => {
    if (isTabAllowed(activeTab)) return;
    // Role/package data can briefly pass through its safe fallback while a
    // realtime workspace payload is being merged. Redirecting synchronously
    // during that transient frame ejects users from POS/forms back to Home.
    // Re-check after the hydration burst; a genuinely forbidden route still
    // redirects, while a temporary permission gap leaves navigation intact.
    const redirectTimer = window.setTimeout(() => {
      if (isTabAllowed(activeTab)) return;
      const firstAllowed = visibleSidebarItems.find((item) => isTabAllowed(item.tabId || item.id));
      if (firstAllowed?.tabId) setActiveTab(firstAllowed.tabId);
    }, 800);
    return () => window.clearTimeout(redirectTimer);
  }, [activeRoleName, activeTab, subStatus.plan.id, user.isSaaSStaff]);

  if (user.isDuress) {
    return <DuressDashboard onLogout={onLogout} onNavigate={onNavigate} />;
  }

  if (user.role !== 'SuperAdmin' && !workspaceReady) {
    return <WorkspaceBootstrapScreen failed={workspaceLoadFailed} onRetry={() => window.location.reload()} />;
  }

  return (
    <div id="dashboard-scaffold" className={`${user.role === 'SuperAdmin' ? 'dark' : '' } w-full h-dvh bg-[#f5f6fa] dark:bg-slate-950 flex text-slate-800 dark:text-slate-200 font-sans antialiased overflow-hidden select-none`}>

      {/* Branch-switch data reload indicator. GlobalBranchSwitcher's own
          spinner only covers the quick branch-selection step; this covers
          the longer step after it -- reloading that branch's actual
          workspace data -- which previously had no visible feedback at all
          (branchSwitching was tracked but never rendered), so a slow or
          retried reload looked like the app had frozen. */}
      {branchSwitching && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-[9998] flex items-center gap-2 rounded-full bg-slate-900/90 dark:bg-slate-800/90 px-4 py-2 text-xs font-bold text-white shadow-lg pointer-events-none">
          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
          <span>Inapakia data ya tawi…</span>
        </div>
      )}

      {/* 0. HIGH-FIDELITY FLOATING TOAST STACK (Centered at top on mobile, max 3 stacked) */}
      <div className="fixed top-16 left-1/2 -translate-x-1/2 z-[9999] flex flex-col items-center space-y-2 w-full max-w-sm px-4 pointer-events-none">
        {toasts.map((t) => {
          let borderTheme = 'border-transparent';
          let bgTheme = 'bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800';
          let textColor = 'text-slate-800 dark:text-slate-100';
          
          let iconSvg = (
            <svg className="w-5 h-5 text-emerald-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          );

          if (t.type === 'error') {
            borderTheme = 'border-transparent';
            iconSvg = (
              <svg className="w-5 h-5 text-rose-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            );
          } else if (t.type === 'warning') {
            borderTheme = 'border-transparent';
            iconSvg = (
              <svg className="w-5 h-5 text-amber-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
              </svg>
            );
          } else if (t.type === 'info') {
            borderTheme = 'border-transparent';
            iconSvg = (
              <svg className="w-5 h-5 text-blue-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            );
          }

          return (
            <div
              key={t.id}
              className={`flex items-center space-x-3 p-3.5 rounded-2xl shadow-xl w-full select-text pointer-events-auto transition-all duration-300 animate-slide-up-fade ${borderTheme} ${bgTheme}`}
            >
              {iconSvg}
              <p className={`text-xs font-semibold leading-tight flex-1 ${textColor}`}>
                {t.message}
              </p>
              <button
                onClick={() => setToasts(prev => prev.filter(x => x.id !== t.id))}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors p-1"
                type="button"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          );
        })}
      </div>

      
      {/* 1. Left Sidebar (Fixed, Dark #1a1f2e with smooth transition) */}
      <aside className={`hidden xl:flex flex-col ${sidebarCollapsed ? 'w-20' : user.role === 'SuperAdmin' ? 'w-72' : 'w-64'} bg-[#1a1f2e] border-r border-[#262c3f]/50 text-white h-full shrink-0 sticky top-0 overflow-y-auto overflow-x-hidden select-none z-45 transition-all duration-300 ease-in-out`}>
        
        {/* Fixed Header Section with Logo top left */}
        <div className="p-5 border-b border-[#262c3f]/50 shrink-0 select-none flex flex-col items-center justify-center">
          {sidebarCollapsed ? (
            <div className="flex flex-col items-center space-y-3 w-full">
              <div className="w-10 h-10 bg-white rounded-full flex items-center justify-center shrink-0 shadow-md overflow-hidden">
                {user.profileImage ? (
                  <img src={user.profileImage} alt={user.name} className="w-full h-full object-cover" />
                ) : getLogoUrl(isDark) ? (
                  <img src={getLogoUrl(isDark) || ''} alt={user.name} className="w-full h-full object-cover" />
                ) : (
                  <span className="text-[#1a1f2e] font-bold text-lg uppercase tracking-wider">
                    {getFallbackInitials(user.name)}
                  </span>
                )}
              </div>
              <button 
                onClick={() => setSidebarCollapsed(false)} 
                className="p-1.5 hover:bg-white/10 rounded-lg text-slate-400 hover:text-white transition-all cursor-pointer hidden lg:block"
                title="Expand Sidebar"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between w-full">
              <div className="flex items-center space-x-3 min-w-0">
                <div className="w-10 h-10 bg-white rounded-full flex items-center justify-center shrink-0 shadow-md transform hover:scale-105 transition-transform duration-200 overflow-hidden">
                  {user.profileImage ? (
                    <img src={user.profileImage} alt={user.name} className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-[#1a1f2e] font-bold text-lg uppercase tracking-wider">
                      {user.name.substring(0, 2)}
                    </span>
                  )}
                </div>
                <div className="text-left leading-tight min-w-0 transition-opacity duration-300">
                  <div translate="no" className="font-extrabold text-sm text-white truncate max-w-[140px] tracking-tight">{user.name}</div>
                  <div className="text-[10px] text-slate-400 capitalize truncate max-w-[140px]">{user.role} Profile</div>
                </div>
              </div>
              <button 
                onClick={() => setSidebarCollapsed(true)} 
                className="p-1.5 hover:bg-white/10 rounded-lg text-slate-400 hover:text-white transition-all cursor-pointer hidden lg:block"
                title="Collapse Sidebar"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>

        {/* Scrollable list of sidebar items */}
        <div className={`flex-grow overflow-y-auto ${sidebarCollapsed ? 'px-2' : 'px-3'} py-4 space-y-1 scrollbar-none flex flex-col items-center ${sidebarCollapsed ? 'items-center' : 'items-stretch'}`}>
          {visibleSidebarItems.map(item => {
            const IconComponent = item.icon;
            const isActive = activeTab === item.tabId;

            return (
              <div key={item.id} className="w-full relative group">
                <button
                  onClick={() => {
                    if (item.tabId === 'subscription-modal') {
                      setSubModal({
                        show: true,
                        title: 'System Subscription Options',
                        limitType: 'general',
                        description: 'Manage active subscriptions and premium account plans easily to expand store limits.'
                      });
                    } else {
                      setActiveTab(item.tabId as any);
                    }
                  }}
                  className={`w-full flex items-center px-4 ${user.role === 'SuperAdmin' ? 'py-3.5' : 'py-3'} rounded-xl transition-colors cursor-pointer group relative ${
                    sidebarCollapsed ? 'justify-center' : 'justify-start space-x-3.5'
                  } ${
                    isActive 
                      ? 'bg-emerald-500/10 text-emerald-100 font-semibold' 
                      : 'bg-transparent hover:bg-white/5 text-slate-400 hover:text-white'
                  }`}
                >
                  <IconComponent className={`w-5 h-5 shrink-0 transition-colors ${isActive ? 'text-emerald-400' : 'text-slate-500 group-hover:text-slate-200'}`} />
                  
                  {/* Label with clean fade transition */}
                  <span 
                    className={`text-[13px] font-medium tracking-tight truncate transition-all duration-300 ease-in-out origin-left flex items-center justify-between flex-1 ${
                      sidebarCollapsed 
                        ? 'opacity-0 scale-x-0 w-0 pointer-events-none' 
                        : 'opacity-100 scale-x-100 w-auto'
                    }`}
                  >
                    <span>{t(item.label)}</span>
                  </span>

                  {item.hasSubmenu && !sidebarCollapsed && (
                    <ChevronRight className="ml-auto w-3.5 h-3.5 text-slate-600 group-hover:text-slate-400 transition-colors transition-all duration-300" />
                  )}
                </button>

                {/* Hover Tooltip - Pop up next to icon if collapsed */}
                {sidebarCollapsed && (
                  <div className="absolute left-full top-1/2 -translate-y-1/2 ml-3 bg-[#11131e] border border-[#2d354d] text-white font-sans text-xs px-2.5 py-1.5 rounded-lg shadow-xl opacity-0 translate-x-[-10px] group-hover:opacity-100 group-hover:translate-x-0 transition-all duration-200 ease-out pointer-events-none whitespace-nowrap z-50">
                    <span className="font-semibold block">{t(item.label)}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Sidebar Fixed Footer Section - Avatar & Globe icon */}
        <div className={`mt-auto p-4 bg-[#141824] border-t border-[#262c3f]/50 flex shrink-0 items-center justify-center ${sidebarCollapsed ? 'flex-col space-y-3' : 'justify-between space-x-3'}`}>
          <div className="flex items-center space-x-3 overflow-hidden">
            <div className="w-9 h-9 bg-gradient-to-tr from-[#6c63ff] to-indigo-500 text-white rounded-full flex items-center justify-center font-black text-xs uppercase shadow shadow-xs shrink-0 select-text">
              {user.name.charAt(0).toUpperCase()}
            </div>
            {!sidebarCollapsed && (
              <div className="space-y-0.5 leading-none min-w-0 text-left transition-opacity duration-300">
                <p translate="no" className="text-xs font-bold text-white leading-tight truncate">{user.name}</p>
                <span className="text-[9px] font-mono text-slate-550 uppercase tracking-widest leading-none block mt-0.5 truncate">{activeRoleName}</span>
              </div>
            )}
          </div>
          
          <div
            title={isOfflineMode ? "Offline - saving disabled" : "Network Connected"}
            className={`p-1.5 rounded-lg text-slate-500 transition-all cursor-default ${sidebarCollapsed ? '' : 'hidden xl:flex'} items-center justify-center`}
          >
            <Globe className={`w-4 h-4 ${isOfflineMode ? 'text-amber-500 animate-pulse' : 'text-emerald-400'}`} />
          </div>
        </div>

      </aside>

      {/* Main Independence Dashboard Right scroll-container (independent scroll-box) */}
      <div className={`flex-1 flex flex-col h-full min-w-0 overflow-hidden relative ${activeTab === 'super-saas' || activeTab.startsWith('admin-') ? 'bg-slate-950' : 'bg-[#f5f6fa] dark:bg-slate-950'} select-none`}>
        
        {/* Screen container — flex-col, header shrink-0, main scrolls, bottom nav fixed */}
        <div className={`flex-1 flex flex-col ${activeTab === 'super-saas' || activeTab.startsWith('admin-') ? 'bg-slate-950' : 'bg-[#f5f6fa] dark:bg-slate-950'} min-h-0 overflow-hidden relative`}>

        
          {/* 2. Top Bar Desktop */}
          <header className={`hidden xl:flex sticky top-0 z-35 shrink-0 ${activeTab === 'super-saas' || activeTab.startsWith('admin-') ? 'bg-slate-950 border-slate-800' : 'bg-white dark:bg-slate-905 border-slate-100/80 dark:border-slate-800/80 shadow-xs'} border-b px-6 py-4.5 select-none items-center justify-between transition-colors duration-300`}>
            <div className="flex items-center space-x-3.5 flex-1 animate-fade-in">
              {/* Business Logo / Avatar and Name */}
              <div className="flex items-center space-x-3 shrink-0">
                {(() => {
                  // Header logo: ONLY Business Setup logos (businessLogoLight / businessLogoDark)
                  // Company Account logo is NEVER used here — only in staff/HR profile fallback
                  const biz = systemSettings?.business;
                  let logo = isDark
                    ? (biz?.businessLogoDark || biz?.businessLogoLight || biz?.businessLogo || null)
                    : (biz?.businessLogoLight || biz?.businessLogoDark || biz?.businessLogo || null);
                  if (!logo) {
                    // Check cached settings for business logo (offline fallback)
                    try {
                      const pSet = JSON.parse(onlineStorage.getItem(`jasper_settings_${activeTenant.id}`) || 'null');
                      if (pSet) {
                        logo = isDark
                          ? (pSet?.business?.businessLogoDark || pSet?.business?.businessLogoLight || pSet?.business?.businessLogo || null)
                          : (pSet?.business?.businessLogoLight || pSet?.business?.businessLogoDark || pSet?.business?.businessLogo || null);
                      }
                    } catch { /* use initials fallback */ }
                  }
                  if (logo) {
                    return (
                      <img 
                        src={logo} 
                        alt={`${businessDisplayName} Logo`}
                        className="w-10 h-10 rounded-full object-cover border-2 border-emerald-400 shrink-0 shadow-xs" 
                        referrerPolicy="no-referrer"
                      />
                    );
                  } else {
                    return (
                      <div className="w-10 h-10 rounded-full bg-gradient-to-tr from-emerald-400 to-teal-400 text-white flex items-center justify-center font-black text-xs tracking-wider shrink-0 shadow-xs">
                        {getFallbackInitials(businessDisplayName)}
                      </div>
                    );
                  }
                })()}
                <div className="flex flex-col text-left">
                  <span className="text-sm font-extrabold text-slate-900 dark:text-white leading-tight">
                    {businessDisplayName}
                  </span>
                  <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-widest mt-0.5">
                    {t(visibleSidebarItems.find((m: any) => m.id === activeTab || m.tabId === activeTab)?.label || activeTab.replace(/-/g, ' '))}
                  </span>
                </div>
              </div>
              {user.role !== 'SuperAdmin' ? (
                <GlobalBranchSwitcher onManageBranches={() => setActiveTab('branches')} />
              ) : null}

            </div>

            <div className="flex items-center space-x-4">
              {renderSubscriptionCountdownBadge()}

              {/* Online / offline state tag indicators with globe icon */}
              <div 
                title={isOfflineMode ? 'Device is offline' : 'Device is online'}
                className="flex items-center space-x-2 text-[11px] font-medium tracking-tight px-3 py-1.5 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400 cursor-default transition-all font-sans"
              >
                <Globe className={`w-3.5 h-3.5 ${isOfflineMode ? 'text-amber-500 animate-pulse' : 'text-emerald-500'}`} />
                <span className="hidden sm:inline font-semibold">{isOfflineMode ? 'OFFLINE' : 'ONLINE'}</span>
              </div>

              {/* Super Admin has a fixed dark workspace; tenant theme controls remain available. */}
              {user.role !== 'SuperAdmin' && (
                <button
                  onClick={() => onToggleTheme?.()}
                  title={isDark ? "Switch to Day Mode" : "Switch to Dark Mode"}
                  className="p-2 text-slate-400 dark:text-slate-300 hover:text-amber-400 transition-colors cursor-pointer bg-slate-50 dark:bg-slate-900 rounded-xl border border-slate-100 dark:border-slate-800 flex items-center justify-center active:scale-95"
                >
                  {isDark ? <Sun className="w-4 h-4 text-amber-500" /> : <Moon className="w-4 h-4 text-indigo-500" />}
                </button>
              )}

              {/* Language Selection dropdown */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowDashLangMenu(!showDashLangMenu)}
                  className="flex items-center space-x-1 px-2 py-2 text-xs font-bold border rounded-xl cursor-pointer transition-all bg-slate-50 dark:bg-slate-900 border-slate-100 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:bg-slate-150/40 dark:hover:bg-slate-800 active:scale-95"
                  title="Select Language / Badili Lugha"
                >
                  <Globe className="w-4 h-4 text-emerald-500" />
                  <span className="uppercase font-mono text-[10px] ml-0.5">{lang}</span>
                </button>

                {showDashLangMenu && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setShowDashLangMenu(false)} />
                    <div className="absolute right-0 mt-2 w-32 rounded-xl border p-1 shadow-xl z-50 bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-850 text-slate-800 dark:text-slate-200">
                      {[
                        { code: 'en', label: 'English' },
                        { code: 'sw', label: 'Kiswahili' },
                      ].map((item) => (
                        <button
                          key={item.code}
                          type="button"
                          onClick={() => {
                            setLang(item.code as any);
                            setShowDashLangMenu(false);
                          }}
                          className={`w-full text-left px-2 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer flex items-center justify-between ${
                            lang === item.code 
                              ? 'bg-emerald-500 text-slate-950 font-bold' 
                              : 'hover:bg-slate-100 dark:hover:bg-slate-900 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          <span>{item.label}</span>
                          {lang === item.code && <span className="text-[9px] font-bold">✓</span>}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>

              {/* Notification bell desk pivot */}
              {canAccessNotificationInbox && <div
                className="relative p-2 text-slate-400 dark:text-slate-300 hover:text-slate-600 dark:hover:text-white transition-colors cursor-pointer bg-slate-50 dark:bg-slate-900 rounded-xl border border-slate-100 dark:border-slate-800"
                onClick={() => {
                  setIsNotificationCenterOpen(true);
                  setMoreMenuOpen(false);
                }}
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && <div className="absolute top-1 right-1 w-2 h-2 bg-rose-500 rounded-full border border-white" />}
                {offlinePendingCount > 0 && unreadCount === 0 && <div className="absolute top-1 right-1 w-2 h-2 bg-[#ef4444] rounded-full border border-white" />}
              </div>}

              {/* User Avatar Circle with dropdown */}
              <div className="relative">
                <div 
                  className="w-9 h-9 bg-white text-slate-800 rounded-full flex items-center justify-center font-black text-xs uppercase shadow cursor-pointer hover:opacity-90 hover:scale-105 active:scale-95 transition-all leading-none select-none overflow-hidden border border-slate-200 dark:border-slate-700"
                  onClick={() => setShowUserMenu(!showUserMenu)}
                >
                  {user.profileImage ? (
                    <img src={user.profileImage} alt={user.name} className="w-full h-full object-cover" />
                  ) : (
                    user.name.charAt(0).toUpperCase()
                  )}
                </div>

                {showUserMenu && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setShowUserMenu(false)} />
                    <div className="absolute right-0 mt-2 w-52 bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl shadow-xl z-50 overflow-hidden animate-fade-in">
                      {/* User info header */}
                      <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800">
                        <p translate="no" className="text-xs font-black text-slate-800 dark:text-white truncate">{user.name}</p>
                        <p className="text-[10px] text-slate-400 capitalize mt-0.5">{user.role}</p>
                      </div>
                      {/* Menu items */}
                      <div className="py-1">
                        <button
                          type="button"
                          onClick={() => { setActiveTab('settings' as any); setShowUserMenu(false); }}
                          className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                        >
                          <Shield className="w-4 h-4 text-slate-400" />
                          <span className="font-semibold">Profile</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => { setActiveTab('settings' as any); setShowUserMenu(false); }}
                          className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                        >
                          <SettingsIcon className="w-4 h-4 text-slate-400" />
                          <span className="font-semibold">Settings</span>
                        </button>
                        {!user.isSaaSStaff && user.role !== 'SuperAdmin' && (
                          <button type="button" onClick={() => { setShowUserMenu(false); onNavigate('/account-deletion'); }} className="w-full text-left px-4 py-2.5 text-sm text-slate-700 dark:text-slate-300">Account deletion</button>
                        )}
                        <div className="border-t border-slate-100 dark:border-slate-800 my-1" />
                        <button
                          type="button"
                          onClick={() => { setShowUserMenu(false); setShowLogoutConfirm(true); }}
                          className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10 transition-colors cursor-pointer"
                        >
                          <LogOut className="w-4 h-4 text-rose-500" />
                          <span className="font-semibold">Sign Out</span>
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          </header>

          {/* 2b. Top Bar Mobile - Exact 60px height sticky glassmorphic header */}
          <header className="xl:hidden shrink-0 z-50 h-[calc(60px+env(safe-area-inset-top))] bg-white dark:bg-slate-950 border-b border-slate-100 dark:border-slate-800/60 px-4 pt-[env(safe-area-inset-top)] select-none flex items-center justify-between overflow-hidden" style={{boxShadow:'0 1px 0 rgba(0,0,0,0.06)', transform:'translateZ(0)', willChange:'transform'}}>
            {/* Left: business logo or initials avatar on mobile top bar */}
            <div className="flex items-center space-x-3 animate-fade-in">
              <div 
                onClick={() => setMoreMenuOpen(true)}
                className="cursor-pointer active:scale-95 shrink-0 select-none"
                title="Open Workspace Menu"
              >
                {(() => {
                  // Header logo: ONLY Business Setup logos (businessLogoLight / businessLogoDark)
                  // Company Account logo is NEVER used here — only in staff/HR profile fallback
                  const biz = systemSettings?.business;
                  let logo = isDark
                    ? (biz?.businessLogoDark || biz?.businessLogoLight || biz?.businessLogo || null)
                    : (biz?.businessLogoLight || biz?.businessLogoDark || biz?.businessLogo || null);
                  if (!logo) {
                    // Check cached settings for business logo (offline fallback)
                    try {
                      const pSet = JSON.parse(onlineStorage.getItem(`jasper_settings_${activeTenant.id}`) || 'null');
                      if (pSet) {
                        logo = isDark
                          ? (pSet?.business?.businessLogoDark || pSet?.business?.businessLogoLight || pSet?.business?.businessLogo || null)
                          : (pSet?.business?.businessLogoLight || pSet?.business?.businessLogoDark || pSet?.business?.businessLogo || null);
                      }
                    } catch { /* use initials fallback */ }
                  }
                  if (logo) {
                    return (
                      <img 
                        src={logo} 
                        alt={`${businessDisplayName} Logo`}
                        className="w-10 h-10 rounded-full object-cover border-2 border-emerald-400 shadow-sm shrink-0" 
                        referrerPolicy="no-referrer"
                      />
                    );
                  } else {
                    return (
                      <div className="w-10 h-10 rounded-full bg-gradient-to-tr from-emerald-400 to-teal-400 text-white flex items-center justify-center font-black text-xs tracking-wider shrink-0 shadow-sm">
                        {getFallbackInitials(businessDisplayName)}
                      </div>
                    );
                  }
                })()}
              </div>
              <div className="flex flex-col items-start leading-none text-left">
                <span className="text-xs font-extrabold text-slate-900 dark:text-white capitalize tracking-tight mb-0.5">
                  {businessDisplayName}
                </span>
                <span className="text-[9px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  {t(visibleSidebarItems.find((m: any) => m.id === activeTab || m.tabId === activeTab)?.label || activeTab.replace(/-/g, ' '))}
                </span>
              </div>
            </div>

            <div className="min-w-0 flex-1 px-2">
              {user.role !== 'SuperAdmin' ? (
                <GlobalBranchSwitcher onManageBranches={() => setActiveTab('branches')} />
              ) : null}
            </div>

            {/* Tablet only (this whole header is xl:hidden, so 768-1279px
                here) — same subscription countdown badge desktop shows,
                invisible until now because the desktop header it lived in is
                hidden below 1280px. Phone stays hidden; that reminder goes
                through notifications instead (see below). A custom class,
                not hidden/md:flex — the tablet-native-mode block elsewhere
                in index.css forces any literal .hidden.md\:flex back to
                display:none. */}
            <div className="tablet-subscription-badge shrink-0">
              {renderSubscriptionCountdownBadge()}
            </div>

            {/* Right: online/offline, dark mode, language, notifications.
                When the branch switcher above is actually rendered (and
                squeezing this row for space), these collapse behind one
                animated hamburger trigger. Tenants/roles that never get a
                branch switcher (hasBranchSwitcherSurface false) have the
                room to show them directly instead, same as before that
                menu existed. */}
            {hasBranchSwitcherSurface ? (
              <div className="relative shrink-0">
                <button
                  ref={mobileQuickMenuTriggerRef}
                  type="button"
                  onClick={() => setShowMobileQuickMenu(!showMobileQuickMenu)}
                  className="relative p-2 text-slate-500 dark:text-slate-400 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors active:scale-90 cursor-pointer"
                  title="Quick settings"
                  aria-label="Quick settings"
                  aria-expanded={showMobileQuickMenu}
                >
                  <span className="relative block w-5 h-5">
                    <Menu className={`absolute inset-0 w-5 h-5 transition-all duration-200 ease-out ${showMobileQuickMenu ? 'opacity-0 rotate-45 scale-75' : 'opacity-100 rotate-0 scale-100'}`} />
                    <X className={`absolute inset-0 w-5 h-5 transition-all duration-200 ease-out ${showMobileQuickMenu ? 'opacity-100 rotate-0 scale-100' : 'opacity-0 -rotate-45 scale-75'}`} />
                  </span>
                  {!showMobileQuickMenu && (unreadCount > 0 || offlinePendingCount > 0) && (
                    <div className={`absolute top-1.5 right-1.5 w-2.5 h-2.5 rounded-full border-2 border-white dark:border-slate-900 ${unreadCount > 0 ? 'bg-rose-500' : 'bg-[#ef4444]'}`} />
                  )}
                </button>

                {typeof document !== 'undefined' && createPortal(
                  <>
                    {showMobileQuickMenu && (
                      <div className="fixed inset-0 z-[10040]" onClick={() => setShowMobileQuickMenu(false)} />
                    )}
                    <div
                      className={`fixed w-52 origin-top-right rounded-2xl border p-1.5 shadow-xl z-[10050] bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-850 text-slate-800 dark:text-slate-200 transition-all duration-200 ease-out ${
                        showMobileQuickMenu && mobileQuickMenuPosition
                          ? 'opacity-100 scale-100 translate-y-0 pointer-events-auto'
                          : 'opacity-0 scale-95 -translate-y-2 pointer-events-none'
                      }`}
                      style={mobileQuickMenuPosition ? { top: mobileQuickMenuPosition.top, right: mobileQuickMenuPosition.right } : { top: 0, right: 0 }}
                    >
                      {/* Online / Offline status */}
                      <div className="flex items-center space-x-2 px-2.5 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300">
                        <span className={`w-2 h-2 rounded-full ${isOfflineMode ? 'bg-red-500' : 'bg-emerald-500'}`} />
                        <span>{isOfflineMode ? 'Offline' : 'Online'}</span>
                      </div>

                      <div className="h-px bg-slate-100 dark:bg-slate-800 my-1" />

                      {/* Dark / Light Mode Toggle */}
                      {onToggleTheme && user.role !== 'SuperAdmin' && (
                        <button
                          type="button"
                          onClick={onToggleTheme}
                          className="w-full flex items-center space-x-2 px-2.5 py-2 text-xs font-medium rounded-lg transition-colors cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-900 text-slate-700 dark:text-slate-300"
                        >
                          {isDark
                            ? <Sun className="w-4 h-4 text-amber-400" />
                            : <Moon className="w-4 h-4 text-slate-500" />
                          }
                          <span>{isDark ? 'Light Mode' : 'Dark Mode'}</span>
                        </button>
                      )}

                      {/* Language */}
                      {[
                        { code: 'en', label: 'English' },
                        { code: 'sw', label: 'Kiswahili' },
                      ].map((item) => (
                        <button
                          key={item.code}
                          type="button"
                          onClick={() => setLang(item.code as any)}
                          className={`w-full text-left px-2.5 py-2 text-xs font-medium rounded-lg transition-colors cursor-pointer flex items-center justify-between ${
                            lang === item.code
                              ? 'bg-emerald-500 text-slate-950 font-bold'
                              : 'hover:bg-slate-100 dark:hover:bg-slate-900 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          <span className="flex items-center space-x-2">
                            <Globe className="w-4 h-4 text-emerald-500" />
                            <span>{item.label}</span>
                          </span>
                          {lang === item.code && <span className="text-[9px] font-bold">✓</span>}
                        </button>
                      ))}

                      {canAccessNotificationInbox && (
                        <>
                          <div className="h-px bg-slate-100 dark:bg-slate-800 my-1" />
                          <button
                            type="button"
                            onClick={() => {
                              setIsNotificationCenterOpen(true);
                              setShowMobileQuickMenu(false);
                            }}
                            className="w-full flex items-center space-x-2 px-2.5 py-2 text-xs font-medium rounded-lg transition-colors cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-900 text-slate-700 dark:text-slate-300"
                          >
                            <Bell className="w-4 h-4" />
                            <span>Notifications</span>
                            {unreadCount > 0 && <span className="ml-auto w-2 h-2 bg-rose-500 rounded-full shrink-0" />}
                            {offlinePendingCount > 0 && unreadCount === 0 && <span className="ml-auto w-2 h-2 bg-[#ef4444] rounded-full shrink-0" />}
                          </button>
                        </>
                      )}
                    </div>
                  </>,
                  document.body
                )}
              </div>
            ) : (
              <div className="flex items-center space-x-1 shrink-0">
                {/* Online / Offline status dot */}
                <div
                  className="flex items-center justify-center p-2"
                  title={isOfflineMode ? 'Offline' : 'Online'}
                  aria-label={isOfflineMode ? 'Offline' : 'Online'}
                >
                  <span className={`w-2.5 h-2.5 rounded-full ${isOfflineMode ? 'bg-red-500' : 'bg-emerald-500'}`} />
                </div>

                {/* Dark / Light Mode Toggle */}
                {onToggleTheme && user.role !== 'SuperAdmin' && (
                  <button
                    type="button"
                    onClick={onToggleTheme}
                    className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors active:scale-90 cursor-pointer"
                    title={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
                  >
                    {isDark
                      ? <Sun className="w-5 h-5 text-amber-400" />
                      : <Moon className="w-5 h-5 text-slate-500" />
                    }
                  </button>
                )}

                {/* Mobile Language Button -- panel rendered through a portal
                    (see mobileLangMenuTriggerRef/Position above) since this
                    button lives in the overflow-hidden mobile header and a
                    normal absolute-positioned panel gets clipped there. */}
                <div className="relative">
                  <button
                    ref={mobileLangMenuTriggerRef}
                    type="button"
                    onClick={() => setShowDashLangMenu(!showDashLangMenu)}
                    className="p-2 text-slate-500 dark:text-slate-400 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors active:scale-90 flex items-center justify-center cursor-pointer"
                    title="Select Language / Badili Lugha"
                  >
                    <Globe className="w-5 h-5 text-emerald-500" />
                  </button>

                  {typeof document !== 'undefined' && createPortal(
                    <>
                      {showDashLangMenu && (
                        <div className="fixed inset-0 z-[10040]" onClick={() => setShowDashLangMenu(false)} />
                      )}
                      {showDashLangMenu && mobileLangMenuPosition && (
                        <div
                          className="fixed w-32 rounded-xl border p-1 shadow-xl z-[10050] bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-850 text-slate-800 dark:text-slate-200"
                          style={{ top: mobileLangMenuPosition.top, right: mobileLangMenuPosition.right }}
                        >
                          {[
                            { code: 'en', label: 'English' },
                            { code: 'sw', label: 'Kiswahili' },
                          ].map((item) => (
                            <button
                              key={item.code}
                              type="button"
                              onClick={() => {
                                setLang(item.code as any);
                                setShowDashLangMenu(false);
                              }}
                              className={`w-full text-left px-2 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer flex items-center justify-between ${
                                lang === item.code
                                  ? 'bg-emerald-500 text-slate-950 font-bold'
                                  : 'hover:bg-slate-100 dark:hover:bg-slate-900 text-slate-700 dark:text-slate-300'
                              }`}
                            >
                              <span>{item.label}</span>
                              {lang === item.code && <span className="text-[9px] font-bold">✓</span>}
                            </button>
                          ))}
                        </div>
                      )}
                    </>,
                    document.body
                  )}
                </div>

                {canAccessNotificationInbox && <div
                  className="relative p-2 text-slate-500 dark:text-slate-400 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors active:scale-90 cursor-pointer"
                  onClick={() => setIsNotificationCenterOpen(true)}
                >
                  <Bell className="w-5 h-5" />
                  {unreadCount > 0 && <div className="absolute top-1.5 right-1.5 w-2.5 h-2.5 bg-rose-500 rounded-full border-2 border-white dark:border-slate-900" />}
                  {offlinePendingCount > 0 && unreadCount === 0 && <div className="absolute top-1.5 right-1.5 w-2.5 h-2.5 bg-[#ef4444] rounded-full border-2 border-white dark:border-slate-900" />}
                </div>}
              </div>
            )}
          </header>

          {/* Core workspace content viewports */}
          <main id="workspace-content" className={`relative flex-1 overflow-y-auto scrollbar-none overscroll-contain touch-pan-y ${activeTab === 'super-saas' || activeTab.startsWith('admin-') ? 'admin-workspace p-0 bg-slate-950 flex flex-col' : 'p-3 sm:p-4 xl:p-6 bg-[#f5f6fa] dark:bg-slate-950 space-y-5 xl:space-y-6 pb-[calc(72px+env(safe-area-inset-bottom))] xl:pb-6'} min-h-0`}>
            <DashboardScreenErrorBoundary
              resetKey={activeTab}
              onReturnToDashboard={() => setActiveTab(getDefaultDashboardTab())}
            >

            {isSubscriptionAccessLocked ? (
              <div className="min-h-[calc(100dvh-120px)] px-0 py-2 sm:px-4 sm:py-8">
                <section className="mx-auto flex w-full max-w-5xl flex-col gap-6">
                  <div className="relative isolate overflow-hidden rounded-[24px] border border-slate-800 bg-[#0b1724] text-white shadow-[0_16px_44px_rgba(15,23,42,0.12)] sm:rounded-[28px]">
                    <div className="pointer-events-none absolute -top-36 -right-28 h-64 w-64 rounded-full bg-emerald-500/10 blur-3xl" />
                    <div className="pointer-events-none absolute -bottom-32 -left-28 h-56 w-56 rounded-full bg-teal-500/5 blur-3xl" />
                    <div className={`relative grid gap-5 p-5 sm:p-7 md:p-8 ${isTrialAccount ? 'lg:grid-cols-[1.15fr_0.85fr]' : ''}`}>
                      <div className="space-y-5">
                        <div className="inline-flex items-center gap-2 rounded-full border border-amber-300/20 bg-amber-400/10 px-3 py-1.5 text-[10px] font-bold uppercase tracking-[0.12em] text-amber-200">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          {isTrialAccount ? 'Trial expired' : 'Subscription expired'}
                        </div>
                        <div className="space-y-2">
                          <h2 className="max-w-xl text-[26px] font-bold leading-[1.16] tracking-[-0.035em] sm:text-3xl md:text-[34px]">
                            {isTrialAccount ? 'Your free trial has ended' : `Your ${expiredPlan.name} package has expired`}
                          </h2>
                          <p className="max-w-xl text-[13px] leading-6 text-slate-300 sm:text-sm">
                            {isTrialAccount
                              ? `Your ${trialDurationDays}-day Diamond trial has ended. Your business data is safe. Choose a plan below to restore access.`
                              : `Your data is safe and unchanged. Renew ${expiredPlan.name} or choose a different plan below.${expiredOnLabel ? ` Expired ${expiredOnLabel}.` : ''}`}
                          </p>
                        </div>
                        <div className="subscription-stat-grid grid grid-cols-2 gap-2.5 pt-1 sm:grid-cols-3">
                          <div className="rounded-2xl border border-white/10 bg-white/[0.055] px-3 py-3.5">
                            <p className="text-[10px] font-medium text-slate-400">{isTrialAccount ? 'Trial plan' : 'Current plan'}</p>
                            <p className="mt-1 text-sm font-bold text-white">{isTrialAccount ? 'Diamond' : expiredPlan.name}</p>
                          </div>
                          <div className="rounded-2xl border border-white/10 bg-white/[0.055] px-3 py-3.5">
                            <p className="text-[10px] font-medium text-slate-400">{isTrialAccount ? 'Trial duration' : 'Plan status'}</p>
                            <p className="mt-1 text-sm font-bold text-amber-200">{isTrialAccount ? `${trialDurationDays} days` : 'Expired'}</p>
                          </div>
                          <div className="col-span-2 flex items-center gap-3 rounded-2xl border border-emerald-400/15 bg-emerald-400/[0.08] px-3 py-3.5 sm:col-span-1">
                            <Shield className="h-4 w-4 shrink-0 text-emerald-300" aria-hidden="true" />
                            <div><p className="text-[10px] font-medium text-slate-400">Business data</p><p className="mt-0.5 text-sm font-bold text-emerald-200">Preserved</p></div>
                          </div>
                        </div>
                      </div>
                      {isTrialAccount && (
                        <div className="rounded-3xl border border-amber-300/20 bg-amber-300/10 p-5">
                          <h3 className="text-sm font-black uppercase tracking-wider text-amber-200">Before choosing Ruby</h3>
                          <p className="mt-2 text-xs leading-5 text-amber-50/85">Ruby is cheaper, but because your trial was Diamond, these Diamond features will no longer be available on Ruby:</p>
                          <ul className="mt-3 space-y-2 text-xs text-amber-50/90">
                            {rubyDowngradeNotes.map((note) => <li key={note} className="flex gap-2"><span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-300" />{note}</li>)}
                          </ul>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="subscription-plan-grid grid gap-3.5 md:grid-cols-3 md:gap-4">
                    {([
                      { id: 'ruby' as const, tag: 'Essential', tone: 'border-slate-200 bg-white', trialCta: 'Choose Ruby', notes: ['1,000 products', '1 branch', '2 staff users'] },
                      { id: 'diamond' as const, tag: 'Popular', tone: 'border-slate-200 bg-white', trialCta: 'Keep Diamond', notes: ['5,000 products', 'Diamond Lucy AI', '5 staff users'] },
                      { id: 'tanzanite' as const, tag: 'Advanced', tone: 'border-slate-200 bg-white', trialCta: 'Upgrade Tanzanite', notes: ['Unlimited products', 'Forecasting + higher Lucy limits', '15 staff users'] },
                    ]).map((pkg) => {
                      const plan = SUBSCRIPTION_PLANS[pkg.id];
                      const isDiamond = pkg.id === 'diamond';
                      const isCurrentPlan = !isTrialAccount && pkg.id === expiredPlanId;
                      const cta = isTrialAccount ? pkg.trialCta : (isCurrentPlan ? `Renew ${plan.name}` : `Switch to ${plan.name}`);
                      const tag = isTrialAccount ? pkg.tag : (isCurrentPlan ? 'Your current plan' : pkg.tag);
                      return (
                        <article key={pkg.id} className={`group relative flex h-full flex-col rounded-[22px] border px-4 pb-4 pt-5 shadow-[0_3px_16px_rgba(15,23,42,0.035)] transition-all duration-200 hover:border-emerald-300 hover:shadow-lg sm:p-5 ${pkg.tone} ${isDiamond ? 'md:ring-1 md:ring-emerald-400/70' : ''}`}>
                          {isDiamond && (
                            <span className="absolute -top-2.5 right-4 rounded-full bg-emerald-600 px-2.5 py-1 text-[9px] font-semibold uppercase tracking-wide text-white">
                              Recommended
                            </span>
                          )}
                          <div className="flex items-center justify-between gap-3">
                            <div>
                              <span className={`inline-block rounded-full px-2.5 py-1 text-[10px] font-semibold ${isDiamond ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>{tag}</span>
                              <h3 translate="no" className="mt-2 text-xl font-bold tracking-tight text-slate-950">{plan.name}</h3>
                            </div>
                            <div className="text-right">
                              <p className="text-[11px] font-medium text-slate-400">per month</p>
                              <p className="text-xl font-bold tracking-tight text-slate-950">{activeTenant.currency}{plan.price.toLocaleString()}</p>
                            </div>
                          </div>
                          <ul className="mt-3 grid gap-x-2 gap-y-2 sm:mt-5 sm:space-y-2 text-xs text-slate-600 sm:text-sm">
                            {pkg.notes.map((note) => <li key={note} className="flex gap-2"><span className="mt-1 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-[10px] font-bold text-emerald-700">✓</span><span>{note}</span></li>)}
                          </ul>
                          {pkg.id === 'tanzanite' && (
                            <details className="mt-3 rounded-xl border border-slate-100 bg-slate-50/80 p-3">
                              <summary className="cursor-pointer text-[11px] font-semibold text-slate-600">What’s included beyond Diamond</summary>
                              <ul className="mt-2 space-y-1.5 pl-1 text-xs leading-5 text-slate-600">
                                {tanzaniteUpgradeNotes.slice(0, 4).map((note) => <li key={note}>+ {note}</li>)}
                              </ul>
                            </details>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setManualActivationPackage(pkg.id);
                              setSubModal({
                                show: true,
                                title: cta,
                                limitType: 'expired',
                                description: `Select ${plan.name}, pay, and upload your receipt for activation.`
                              });
                            }}
                            className={`mt-4 min-h-11 w-full rounded-xl px-4 py-2.5 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 md:mt-auto ${isCurrentPlan || isDiamond ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'bg-slate-950 text-white hover:bg-slate-800'}`}
                          >
                            {cta}
                          </button>
                        </article>
                      );
                    })}
                  </div>
                </section>
              </div>
            ) : (
            <React.Suspense fallback={(
              <div className="flex min-h-[50vh] w-full items-center justify-center">
                <div className="flex items-center gap-3 text-slate-400 dark:text-slate-500">
                  <div className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-emerald-500 dark:border-slate-700" />
                  <span className="text-sm font-semibold">Loading…</span>
                </div>
              </div>
            )}>
            <>

          {/* TAB ROOT: Pharmacy workspace */}
          {activeTab === 'sandbox-pms' && (
            <DashboardSandboxVerticals 
              activeTenant={activeTenant} 
              currentUser={user}
              onAddSale={handleAddSale}
            />
          )}

          {/* TAB ROOT: Ledger Metrics Overview */}
          {activeTab === 'overview' && (
            <DashboardOverview 
              activeTenant={activeTenant}
              systemSettings={systemSettings}
              products={activeProducts}
              sales={activeSales}
              expenses={activeExpenses}
              purchases={activePurchases}
              isOfflineMode={isOfflineMode}
              offlinePendingCount={offlinePendingCount}
              onToggleOffline={handleToggleOnlineAndSync}
              userName={user.name}
              userRole={user.role}
              userProfileImage={user.profileImage}
            />
          )}

          {/* TAB ROOT: Point of Sale cashier register terminals */}
          {activeTab === 'pos' && (
            <DashboardPOS 
              activeTenant={activeTenant}
              products={activeProducts}
              userName={user.name}
              isOfflineMode={isOfflineMode}
              onUpdateStocks={(updatedProducts) => handleUpdateActiveStocks(
                updatedProducts,
                undefined,
                { suppressSuccessToast: true },
              )}
              onAddSale={handleAddSale}
              systemSettings={systemSettings}
              activeBranch={branchContextSelectedBranch}
              preloadedCart={preloadedCart}
              onClearPreloadedCart={() => setPreloadedCart(null)}
              onGoToPaymentSettings={() => {
                setSettingsInitialSubTab('account');
                setActiveTab('settings' as any);
              }}
            />
          )}

          {/* TAB ROOT: Inventory Products catalogs */}
          {activeTab === 'products' && (
            <DashboardProducts 
              activeTenant={activeTenant}
              products={activeProducts}
              systemSettings={systemSettings}
              onUpdateSettings={(updated) => {
                persistSystemSettingsNow(updated);
              }}
              onAddProduct={handleCreateProduct}
              onAddProducts={handleCreateProducts}
              onDeleteProduct={handleDeleteProduct}
              onUpdateProducts={handleUpdateActiveStocks}
              subscriptionStatus={subStatus}
              onTriggerUpgrade={(type) => {
                setSubModal({
                  show: true,
                  title: 'Upgrade System Plan',
                  limitType: type,
                  description: 'Register standard or upgrade plans to upload more products without limit caps.'
                });
              }}
            />
          )}

          {/* TAB ROOT: Supplier entities management */}
          {activeTab === 'suppliers' && (
            <DashboardSuppliers
              suppliers={activeSuppliers}
              onAddSupplier={handleCreateSupplier}
              purchases={activePurchases}
              sales={activeSales}
              products={activeProducts}
              activeTenant={activeTenant}
            />
          )}

          {/* TAB ROOT: High-Fidelity Supplier Purchases Receipts list */}
          {activeTab === 'purchases-list' && (
            <DashboardPurchases 
              activeTenant={activeTenant}
              products={activeProducts}
              suppliers={activeSuppliers}
              onUpdateStocks={handleUpdateActiveStocks}
              purchases={activePurchases}
              onAddPurchase={handleAddPurchase}
              onAddPayment={handleAddPurchasePayment}
              canSendToShop={canSendPurchaseToShop}
              onSendToShop={handleSendPurchaseToShop}
              onUpdatePurchases={handleUpdatePurchases}
              onDeletePurchase={handleDeletePurchase}
              systemSettings={systemSettings}
            />
          )}

          {/* TAB ROOT: Deliveries & Logistics tracker */}
          {activeTab === 'deliveries' && (
            <DashboardDeliveries 
              activeTenant={activeTenant}
              deliveries={activeDeliveries}
              riders={activeRiders}
              onAddRider={handleAddRider}
              onAddDelivery={(delivery) => {
                setDeliveriesMap(prev => {
                  const currentDeliveries = prev[delivery.tenantId] || [];
                  const scopedDelivery = {
                    ...delivery,
                    branchId: delivery.branchId || activeBranchSelection.activeBranchId || undefined,
                  };
                  return { ...prev, [delivery.tenantId]: [scopedDelivery, ...currentDeliveries] };
                });
              }}
              onDispatchDelivery={handleDispatchDelivery}
              onUpdateDeliveryStatus={handleUpdateDeliveryStatus}
              products={activeProducts}
              systemSettings={{
                ...systemSettings,
                staffs: scopeBranchRecords<NonNullable<SystemSettings['staffs']>[number]>(
                  systemSettings.staffs || [],
                  activeBranchSelection,
                ),
              }}
              sales={activeSales}
              pendingNotes={activePendingDeliveryNotes}
              onUpdatePendingNotes={handleUpdatePendingDeliveryNotes}
              defaultSubTab={deliveriesSubTab}
              onSubTabChange={(tab) => setDeliveriesSubTab(tab)}
              expenses={activeExpenses}
              onAddExpense={handleAddExpense}
              onEditDelivery={handleUpdateDeliveryDetails}
              onDeleteDelivery={handleDeleteDelivery}
              activeBranchName={
                branchContextSelectedBranch?.businessName
                || branchContextSelectedBranch?.branchName
                || activeBranchBusinessName
                || activeTenant.name
              }
              activeBranch={branchContextSelectedBranch}
            />
          )}

          {/* TAB ROOT: Sockets logging and sync status queue flusher */}
          {activeTab === 'sync' && (
            <DashboardLogsAndSync 
              logs={logs}
              sales={activeSales}
              isOfflineMode={isOfflineMode}
              onToggleOffline={() => setIsOfflineMode(!isOfflineMode)}
              onSyncOfflineQueue={handleSyncOfflineQueue}
            />
          )}

          {/* TAB ROOT: Comprehensive financial reports and branch audits */}
          {activeTab === 'reports' && (
            <DashboardReports 
              activeTenant={activeTenant}
              products={activeProducts}
              sales={activeSales}
              expenses={activeExpenses}
              onAddExpense={handleAddExpense}
              userName={user.name}
              rolePermissions={currentPermissions}
              suppliers={activeSuppliers}
              purchases={activePurchases}
              deliveries={activeDeliveries}
              systemSettings={systemSettings}
              activeBranch={branchContextSelectedBranch}
            />
          )}

          {/* TAB ROOT: High-Fidelity Sales Receipts History list */}
          {activeTab === 'sales-list' && (
            <DashboardSalesList
              activeTenant={activeTenant}
              sales={activeSales}
              onUpdateSales={handleUpdateSales}
              onAddPayment={handleAddSalePayment}
              onDeleteSale={handleDeleteSale}
              rolePermissions={currentPermissions}
              products={activeProducts}
              activeBranchId={activeBranchSelection.activeBranchId}
              activeBranch={branchContextSelectedBranch}
              systemSettings={systemSettings}
              onPreloadCartForPOS={(items, backdate, options) => {
                setPreloadedCart({ items, backdate, ...options });
                setActiveTab('pos');
              }}
              currentUser={user}
              subscriptionStatus={subStatus}
              onSendToDeliveryNote={handleSendToDeliveryNote}
            />
          )}

          {/* TAB ROOT: Operating Expenses Logging Journal */}
          {activeTab === 'expenses' && (
            <DashboardExpenses 
              activeTenant={activeTenant}
              expenses={activeExpenses}
              onAddExpense={handleAddExpense}
              onDeleteExpense={handleDeleteExpense}
              onUpdateExpense={handleUpdateExpense}
              rolePermissions={currentPermissions}
              userName={user.name}
              sales={activeSales}
              systemSettings={systemSettings}
              onUpdateSystemSettings={(updated) => {
                persistSystemSettingsNow(updated);
              }}
            />
          )}

          {/* TAB ROOT: Stock Valuations */}
          {activeTab === 'inventory' && (
            <DashboardReports 
              activeTenant={activeTenant}
              products={activeProducts}
              sales={activeSales}
              expenses={activeExpenses}
              onAddExpense={handleAddExpense}
              userName={user.name}
              defaultTab="inventory"
              rolePermissions={currentPermissions}
              suppliers={activeSuppliers}
              purchases={activePurchases}
              systemSettings={systemSettings}
              activeBranch={branchContextSelectedBranch}
            />
          )}

          {/* TAB ROOT: Smart Generative Forecasting (AI Pro) */}
          {activeTab === 'forecasting' && (
            <DashboardForecasting 
              activeTenant={activeTenant}
              products={activeProducts}
              sales={activeSales}
              expenses={activeExpenses}
              systemSettings={systemSettings}
              onUpdateStocks={handleUpdateActiveStocks}
            />
          )}

          {/* Pro-only audited cashier shifts. No general plan inherits this route. */}
          {activeTab === 'pro-settle' && privateProPortal && proFeatures.settle && (
            <OrvixProSettleWorkspace
              branchId={activeBranchSelection.activeBranchId || branchContextSelectedBranch?.id || null}
              userId={user.id}
              cashierName={user.name}
              currency={activeTenant.currencyCode || 'TZS'}
            />
          )}

          {/* Read-only Pro activity and employee profiles for verified managers. */}
          {activeTab === 'pro-accountability' && privateProPortal && proFeatures.cashierAccountability && ['Admin','Manager'].includes(user.role) && (
            <OrvixProAccountabilityWorkspace
              branchId={activeBranchSelection.activeBranchId || branchContextSelectedBranch?.id || null}
              currency={activeTenant.currencyCode || 'TZS'}
            />
          )}

          {/* TAB ROOT: Money & Bank Balance Matrix (Double-Entry Treasury Ledger) */}
          {activeTab === 'cash-bank-matrix' && (currentPermissions?.cashAndBank?.read ? (
            <DashboardCashBank
              key={`${activeTenant.id}:${activeBranchSelection.activeScope}:${activeBranchSelection.activeBranchId || 'all'}`}
              activeTenant={activeTenant}
              sales={activeSales}
              expenses={activeExpenses}
              deliveries={activeDeliveries}
              purchases={activePurchases}
              user={user}
              systemSettings={systemSettings}
              canTransfer={Boolean(currentPermissions?.fundTransfers?.write)}
              branchScopeKey={`${activeBranchSelection.activeScope}:${activeBranchSelection.activeBranchId || 'all'}`}
              onUpdateSystemSettings={persistSystemSettingsNow}
            />
          ) : (
            <DashboardFundsTransfer key={`${activeTenant.id}:${activeBranchSelection.activeBranchId || 'all'}`} channels={systemSettings.paymentChannels || []} canTransfer={Boolean(currentPermissions?.fundTransfers?.write)} />
          ))}

          {/* TAB ROOT: Agency White-Label Branding Studio */}
          {activeTab === 'whitelabel' && (
            <DashboardWhiteLabel 
              activeTenant={activeTenant}
            />
          )}

          {/* TAB ROOT: Staff */}
          {activeTab === 'staff-members' && (
            <DashboardStaff 
              systemSettings={{
                ...systemSettings,
                staffs: scopeBranchRecords<NonNullable<SystemSettings['staffs']>[number]>(
                  systemSettings.staffs || [],
                  activeBranchSelection,
                ),
              }}
              onUpdateSettings={(updated) => {
                const { saved } = persistSystemSettingsNow({
                  ...updated,
                  staffs: replaceScopedBranchRecords(
                    systemSettings.staffs || [],
                    (updated.staffs || []).map(staff => ({
                      ...staff,
                      branchId: staff.branchId || activeBranchSelection.activeBranchId || undefined,
                    })),
                    activeBranchSelection,
                  ),
                });
                return saved;
              }}
              sales={activeSales}
              expenses={activeExpenses}
              activeTenant={activeTenant}
              activeBranchId={activeBranchSelection.activeBranchId}
              deliveries={activeDeliveries}
              onPayStaff={handleAddExpense}
              payrollEnabled={subStatus.plan.id === 'tanzanite'}
              canPayPayroll={Boolean(currentPermissions?.expenses?.write || activeRoleName === 'SuperAdmin')}
            />
          )}

          {/* TAB ROOT: System Settings */}
          {activeTab === 'settings' && (
            <DashboardSettings
              activeTenant={activeTenant}
              systemSettings={systemSettings}
              initialSubTab={settingsInitialSubTab}
              onRequestDeletion={() => onNavigate('/account-deletion')}
              onSaveSettings={(updated) => {
                if (blockOfflineBusinessWrite('settings save')) return Promise.resolve(false);
                // Report alert preferences need the actual database outcome, not
                // an optimistic update mistaken for a confirmed saved setting.
                return persistSystemSettingsNow(updated).saved;
              }}
              subscriptionStatus={subStatus}
              onTriggerUpgrade={(type) => {
                setSubModal({
                  show: true,
                  title: 'Upgrade System Plan',
                  limitType: type,
                  description: 'Upgrade your subscription tier to allow unlimited shops and team staff accounts.'
                });
              }}
              sales={activeSales}
              expenses={activeExpenses}
              deliveries={activeDeliveries}
            />
          )}

          {activeTab === 'branches' && (
            <React.Suspense fallback={(
              <div className="rounded-[22px] border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-950">
                <div className="h-8 w-44 animate-pulse rounded-lg bg-slate-200 dark:bg-slate-800" />
                <div className="mt-6 h-48 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-900" />
              </div>
            )}>
              <DashboardBranchesSettings
                activeTenant={activeTenant}
                onTriggerUpgrade={(type) => {
                  setSubModal({
                    show: true,
                    title: 'Upgrade System Plan',
                    limitType: type,
                    description: 'Upgrade to Tanzanite to activate multi-branch business controls.'
                  });
                }}
              />
            </React.Suspense>
          )}

           {/* TAB ROOT: Super SaaS Admin Control Panel */}
           {(activeTab === 'super-saas' || activeTab.startsWith('admin-')) && (
             <SuperSaaSAdminView 
               user={user}
               activeAdminSubTab={
                 activeTab === 'admin-dashboard' ? 'dashboard' :
                 activeTab === 'admin-subscribers' ? 'subscribers' :
                 activeTab === 'admin-hw-pos' ? 'hw-pos' :
                 activeTab === 'admin-hw-inventory' ? 'hw-inventory' :
                 activeTab === 'admin-hw-sales' ? 'hw-sales' :
                 activeTab === 'admin-affiliates' ? 'affiliates' :
                 activeTab === 'admin-affiliate-agents' ? 'affiliate-agents' :
                 activeTab === 'admin-sub-affiliates' ? 'sub-affiliates' :
                 activeTab === 'admin-status' ? 'status' :
                 activeTab === 'admin-reports' ? 'reports' :
                 activeTab === 'admin-user-activity' ? 'user-activity' :
                  activeTab === 'admin-expenses' ? 'expenses' :
                 activeTab === 'admin-chats' ? 'chats' :
                 activeTab === 'admin-inbox' ? 'inbox' :
                 activeTab === 'admin-security' ? 'security' :
                 activeTab === 'admin-orvix-pro' ? 'orvix-pro' :
                 activeTab === 'admin-promotions' ? 'promotions' :
                 activeTab === 'admin-tutorials' ? 'tutorials' :
                 activeTab === 'admin-ad-placements' ? 'ad-placements' :
                 activeTab === 'admin-web-editor' ? 'web-editor' :
                 activeTab === 'admin-settings' ? 'settings' : 'dashboard'
               }
               setActiveAdminSubTab={(subTab) => {
                 const mappedTab = 
                   subTab === 'dashboard' ? 'admin-dashboard' :
                   subTab === 'subscribers' ? 'admin-subscribers' :
                   subTab === 'hw-pos' ? 'admin-hw-pos' :
                   subTab === 'hw-inventory' ? 'admin-hw-inventory' :
                   subTab === 'hw-sales' ? 'admin-hw-sales' :
                   subTab === 'affiliates' ? 'admin-affiliates' :
                   subTab === 'affiliate-agents' ? 'admin-affiliate-agents' :
                   subTab === 'sub-affiliates' ? 'admin-sub-affiliates' :
                   subTab === 'status' ? 'admin-status' :
                   subTab === 'reports' ? 'admin-reports' :
                   subTab === 'user-activity' ? 'admin-user-activity' :
                    subTab === 'expenses' ? 'admin-expenses' :
                   subTab === 'chats' ? 'admin-chats' :
                   subTab === 'inbox' ? 'admin-inbox' :
                   subTab === 'security' ? 'admin-security' :
                   subTab === 'orvix-pro' ? 'admin-orvix-pro' :
                   subTab === 'promotions' ? 'admin-promotions' :
                   subTab === 'tutorials' ? 'admin-tutorials' :
                   subTab === 'ad-placements' ? 'admin-ad-placements' :
                   subTab === 'web-editor' ? 'admin-web-editor' :
                   subTab === 'settings' ? 'admin-settings' : 'admin-dashboard';
                 setActiveTab(mappedTab);
               }}
              hideSidebar={true}
            />
          )}

            </>
            </React.Suspense>
            )}

            </DashboardScreenErrorBoundary>

          </main>

          {/* Mobile Bottom Navigation Component */}
          <nav id="dashboard-mobile-nav" className="xl:hidden shrink-0 z-[80] bg-white/95 dark:bg-slate-950/95 backdrop-blur-xl border-t border-slate-100 dark:border-slate-800" style={{height:'var(--dashboard-bottom-nav-height)', paddingBottom:'calc(env(safe-area-inset-bottom) + var(--browser-bottom-inset, 0px))', boxShadow:'0 -1px 0 rgba(0,0,0,0.05)', transform:'translateZ(0)', willChange:'transform', isolation:'isolate'}}>
            <div className="flex items-stretch h-14">
              {(user.role === 'SuperAdmin' ? [
                // ── Super SaaS Admin bottom nav ──────────────────────────
                { id: 'admin-dashboard',    label: 'Dashboard',    icon: LayoutDashboard },
                { id: 'admin-subscribers',  label: 'Subscribers',  icon: Users },
                { id: '__more__',           label: 'More',         icon: Menu },
              ] : [
                // ── Tenant / business user bottom nav ────────
                { id: 'overview',    label: 'Home',  icon: LayoutDashboard, alwaysShow: true },
                { id: 'sales-list',  label: 'Sales', icon: FileText,        alwaysShow: true },
                { id: 'pos',         label: 'Sell',  icon: ShoppingCart,    isPOS: true, alwaysShow: true },
                { id: 'products',    label: 'Stock', icon: Database,        alwaysShow: true },
                { id: '__more__',    label: 'More',  icon: Menu },
              ]).filter(tab => tab.id === '__more__' || (tab as any).alwaysShow || isTabAllowed(tab.id)).map((tab: any) => {
                const isMore = tab.id === '__more__';
                const isActive = (!isMore && activeTab === tab.id) || (isMore && moreMenuOpen);
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    onClick={() => {
                      if (isMore) { setMoreMenuOpen(true); }
                      else if (!isTabAllowed(tab.id)) { notifyPermissionDenied(); }
                      else { setActiveTab(tab.id as any); setMoreMenuOpen(false); }
                    }}
                    className="flex-1 flex flex-col items-center justify-center relative transition-all duration-150 active:scale-90 cursor-pointer bg-transparent border-none outline-none"
                    type="button"
                  >
                    {tab.isPOS ? (
                      <>
                        <div className="w-12 h-12 rounded-2xl bg-emerald-500 flex items-center justify-center shadow-lg shadow-emerald-500/30" style={{marginTop:'-18px'}}>
                          <Icon className="w-6 h-6 text-white" strokeWidth={2.5} />
                        </div>
                        <span className="text-[9px] font-bold text-emerald-500 mt-0.5 leading-none">{t('Sell')}</span>
                      </>
                    ) : (
                      <>
                        <div className={`flex items-center justify-center w-7 h-6 rounded-lg mb-0.5 transition-all ${isActive ? 'bg-emerald-50 dark:bg-emerald-500/10' : ''}`}>
                          <Icon className={`w-5 h-5 transition-all ${isActive ? 'stroke-emerald-500' : 'stroke-slate-400 dark:stroke-slate-500'}`} strokeWidth={isActive ? 2.5 : 1.8} />
                        </div>
                        <span className={`text-[9px] font-semibold leading-none ${isActive ? 'text-emerald-400' : 'text-slate-400 dark:text-slate-500'}`}>{t(tab.label)}</span>
                        {isActive && <span className="absolute bottom-1 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-gradient-to-r from-emerald-400 to-teal-400" />}
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          </nav>

          {/* 5. Mobile Floating Action Button (FAB)

          {/* 5. Mobile Floating Action Button (FAB) (Brand green, rounded-full, 56px, above bottom nav) */}


        </div>

        {/* Universal sub-modal anchors & floating elements */}
        {/* Native App Full-Screen More Menu */}
        <div
          className={`xl:hidden fixed inset-x-0 top-0 z-[70] flex flex-col bg-slate-50 dark:bg-slate-950 select-none transition-all duration-300 ease-out ${moreMenuOpen ? 'opacity-100 pointer-events-auto translate-y-0' : 'opacity-0 pointer-events-none translate-y-4'}`}
          style={{
            bottom: 'var(--dashboard-bottom-nav-height)',
            paddingTop: 'env(safe-area-inset-top)'
          }}
        >
          {/* Top Bar */}
          <div className="flex items-center justify-between px-5 h-[60px] bg-white dark:bg-slate-950 border-b border-slate-100 dark:border-slate-800/60 shrink-0" style={{boxShadow:'0 1px 0 rgba(0,0,0,0.06)'}}>
            <div>
              <p className="text-xs font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-widest leading-none mb-0.5">All Features</p>
              <h2 className="text-base font-bold text-slate-900 dark:text-white leading-tight">
                {user.role === 'SuperAdmin' ? 'SaaS Admin Portal' : businessDisplayName}
              </h2>
            </div>
            <button onClick={() => setMoreMenuOpen(false)} className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-500 dark:text-slate-400 active:scale-90 transition-all border-none cursor-pointer" type="button">
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Scrollable content */}
          <div className="flex-1 overflow-y-auto pb-24">
            <div className="px-5 pt-5 pb-2">
              <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 dark:text-slate-500 mb-3">All Features</p>
              <div className="mobile-more-features-grid gap-4">
                {(user.role === 'SuperAdmin' ? [
                  // ── Super SaaS Admin more menu ─────────────────────
                  { id: 'admin-dashboard',   label: 'Dashboard',  icon: LayoutDashboard, bg: 'bg-emerald-600' },
                  { id: 'admin-subscribers', label: 'Subscribers',icon: Users,           bg: 'bg-blue-600' },
                  { id: 'admin-affiliate-agents', label: 'Agents', icon: Users,           bg: 'bg-teal-600' },
                  { id: 'admin-sub-affiliates', label: 'Sub-Affiliates', icon: Network,   bg: 'bg-emerald-600' },
                  { id: 'admin-status',      label: 'Approvals',  icon: Activity,        bg: 'bg-teal-600' },
                  { id: 'admin-hw-pos',      label: 'HW POS',     icon: ShoppingCart,    bg: 'bg-violet-600' },
                  { id: 'admin-hw-inventory',label: 'HW Stock',   icon: Database,        bg: 'bg-orange-500' },
                  { id: 'admin-hw-sales',    label: 'HW Sales',   icon: TrendingUp,      bg: 'bg-rose-500' },
                  { id: 'admin-reports',     label: 'Reports',    icon: PieChart,        bg: 'bg-indigo-600' },
                  { id: 'admin-user-activity', label: 'Activity', icon: Users,           bg: 'bg-sky-600' },
                  { id: 'admin-expenses',    label: 'Expenses',   icon: MinusCircle,     bg: 'bg-rose-600' },
                  { id: 'admin-chats',       label: 'Chats',      icon: MessageSquare,   bg: 'bg-cyan-600' },
                  { id: 'admin-inbox',       label: 'Inbox',      icon: Inbox,          bg: 'bg-sky-600' },
                  { id: 'admin-security',    label: 'Security',   icon: Shield,         bg: 'bg-rose-600' },
                  { id: 'admin-ad-placements', label: 'Placements', icon: MonitorPlay,   bg: 'bg-purple-600' },
                  { id: 'admin-orvix-pro',  label: 'Orvix Pro', icon: Shield, bg: 'bg-emerald-600' },
                  { id: 'admin-promotions',  label: 'Ads',        icon: MonitorPlay,     bg: 'bg-pink-600' },
                  { id: 'admin-tutorials',   label: 'Tutorials',  icon: BookOpen,      bg: 'bg-teal-600' },
                  { id: 'admin-web-editor',  label: 'Web Editor', icon: Globe,         bg: 'bg-indigo-600' },
                  { id: 'admin-settings',    label: 'Settings',   icon: SettingsIcon,    bg: 'bg-slate-700' },
                ] : [
                  // ── Tenant / business user more menu (UNCHANGED) ──
                  { id: 'overview',          label: 'Home',       icon: LayoutDashboard, bg: 'bg-blue-500',    alwaysShow: true },
                  { id: 'sales-list',        label: 'Sales',      icon: FileText,        bg: 'bg-emerald-500', alwaysShow: true },
                  { id: 'pos',               label: 'Sell',       icon: ShoppingCart,    bg: 'bg-gradient-to-r from-emerald-400 to-teal-400' },
                  { id: 'purchases-list',    label: 'Buying',     icon: Package,         bg: 'bg-violet-500' },
                  { id: 'products',          label: 'Stock',      icon: Database,        bg: 'bg-orange-500',  alwaysShow: true },
                  { id: 'expenses',          label: 'Expenses',   icon: MinusCircle,     bg: 'bg-rose-500' },
                  { id: 'reports',           label: 'Reports',    icon: PieChart,        bg: 'bg-indigo-500',  alwaysShow: true },
                  { id: 'deliveries',        label: 'Delivery',   icon: MapPin,          bg: 'bg-teal-500' },
                  { id: 'suppliers',         label: 'Partners',   icon: Handshake,       bg: 'bg-purple-500' },
                  { id: 'cash-bank-matrix',  label: 'Money',      icon: Wallet,          bg: 'bg-amber-500' },
                  { id: 'forecasting',       label: 'Planning',   icon: TrendingUp,      bg: 'bg-cyan-500' },
                  { id: 'staff-members',     label: 'Staff',      icon: Shield,          bg: 'bg-slate-700' },
                ]).filter(item => (item as any).alwaysShow || isTabAllowed(item.id)).map((item) => {
                  const Icon = item.icon;
                  return (
                    <button key={item.id} type="button"
                      onClick={() => {
                        if (!isTabAllowed(item.id)) { notifyPermissionDenied(); return; }
                        setActiveTab(item.id as any);
                        setMoreMenuOpen(false);
                      }}
                      className="flex flex-col items-center gap-1.5 active:scale-90 transition-all duration-150 cursor-pointer bg-transparent border-none outline-none">
                      <div className={`w-14 h-14 rounded-2xl ${item.bg} flex items-center justify-center shadow-sm`}>
                        <Icon className="w-6 h-6 text-white" strokeWidth={2} />
                      </div>
                      <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 text-center leading-tight">{t(item.label)}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mx-5 my-4 h-px bg-slate-200 dark:bg-slate-800" />

            {/* Quick actions list */}
            <div className="px-5">
              <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 dark:text-slate-500 mb-3">System</p>
              <div className="bg-white dark:bg-slate-900 rounded-2xl overflow-hidden border border-slate-100 dark:border-slate-800">
                {(user.role === 'SuperAdmin' ? [
                  { id: 'admin-web-editor', label: 'Web Editor',  icon: Globe,       desc: 'Edit landing page content', color: 'text-blue-600 dark:text-blue-400',   bg: 'bg-blue-50 dark:bg-blue-500/10' },
                ] : [
                  { id: 'settings', label: 'Settings', icon: SettingsIcon, desc: 'Manage your business settings', color: 'text-slate-600 dark:text-slate-400', bg: 'bg-slate-100 dark:bg-slate-800' },
                  { id: 'subscription-modal', label: 'Subscription', icon: CardIcon, desc: 'Pay online or upload an offline receipt', color: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-50 dark:bg-emerald-500/10', alwaysShow: true },
                ]).filter(item => (item as any).alwaysShow || isTabAllowed(item.id)).map((item, idx, arr) => {
                  const Icon = item.icon;
                  return (
                    <button key={item.id} type="button"
                      onClick={() => {
                        if (item.id === 'subscription-modal') {
                          setSubModal({
                            show: true,
                            title: 'System Subscription Options',
                            limitType: 'general',
                            description: 'Manage active subscriptions and premium account plans.',
                          });
                        } else {
                          if (!isTabAllowed(item.id)) { notifyPermissionDenied(); return; }
                          setActiveTab(item.id as any);
                        }
                        setMoreMenuOpen(false);
                      }}
                      className={`w-full flex items-center gap-3 px-4 py-3.5 active:bg-slate-50 dark:active:bg-slate-800/50 transition-colors cursor-pointer bg-transparent border-none text-left ${idx < arr.length - 1 ? 'border-b border-slate-100 dark:border-slate-800' : ''}`}>
                      <div className={`w-9 h-9 rounded-xl ${item.bg} flex items-center justify-center shrink-0`}>
                        <Icon className={`w-5 h-5 ${item.color}`} strokeWidth={2} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-slate-800 dark:text-slate-200 leading-tight">{t(item.label)}</p>
                        <p className="text-xs text-slate-400 dark:text-slate-500 leading-tight mt-0.5">{t(item.desc)}</p>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-300 dark:text-slate-600 shrink-0" />
                    </button>
                  );
                })}
              </div>
            </div>

            {!user.isSaaSStaff && user.role !== 'SuperAdmin' && <div className="px-5 mt-4">
              <button type="button" onClick={() => { setMoreMenuOpen(false); onNavigate('/account-deletion'); }} className="w-full flex items-center justify-between px-4 py-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 text-sm font-semibold text-left">Account deletion <ChevronRight className="w-4 h-4 text-slate-400" /></button>
            </div>}
            {/* Logout */}
            <div className="px-5 mt-4">
              <button
                type="button"
                onClick={() => { setShowLogoutConfirm(true); setMoreMenuOpen(false); }}
                className="w-full flex items-center gap-3 px-4 py-3.5 bg-white dark:bg-slate-900 rounded-2xl border border-slate-100 dark:border-slate-800 active:bg-rose-50 transition-colors cursor-pointer text-left"
              >
                <div className="w-9 h-9 rounded-xl bg-rose-50 dark:bg-rose-500/10 flex items-center justify-center shrink-0">
                  <LogOut className="w-5 h-5 text-rose-500" strokeWidth={2} />
                </div>
                <div className="flex-1">
                  <p className="text-sm font-semibold text-rose-600 leading-tight">Sign Out</p>
                  <p translate="no" className="text-xs text-slate-400 dark:text-slate-500 leading-tight mt-0.5">{user.name}</p>
                </div>
              </button>
            </div>

          </div>
        </div>

        </div> {/* End of Main scroll-container */}

      {user.role !== 'SuperAdmin' && !mirrorMode && (
        <GlobalStickyAd
          bottomOffsetClass="bottom-[var(--dashboard-sticky-ad-clearance)] xl:bottom-4"
          leftOffsetClass="left-3 xl:left-1/2 xl:-translate-x-1/2"
          maxWidthClass="max-w-[640px]"
        />
      )}

      {/* Live Premium Subscription upgrade popups */}
      {subModal && subModal.show && (
        <SubscriptionCheckoutStateBridge initialPlan={manualActivationPackage}>
          {({ checkoutStep, setCheckoutStep, selectedPlanId, setSelectedPlanId, paymentMode, setPaymentMode }) => (
        <div className="fixed inset-0 z-[170] flex items-end justify-center bg-slate-950/55 p-0 backdrop-blur-[3px] md:items-center md:p-5 animate-in fade-in">
          <div role="dialog" aria-modal="true" aria-labelledby="subscription-title" className={`relative mt-auto flex max-h-[92dvh] w-full max-w-4xl flex-col overflow-hidden rounded-t-[24px] border border-slate-200 bg-white shadow-[0_24px_64px_rgba(15,23,42,0.18)] md:mt-0 md:h-auto md:max-h-[calc(100dvh-40px)] md:rounded-[20px] animate-in slide-in-from-bottom-10 md:slide-in-from-bottom-0 ${checkoutStep === 'plan' ? 'h-auto' : 'h-[92dvh]'}`}>
            <div className="flex justify-center pb-0.5 pt-3 md:hidden">
              <div className="h-1 w-10 rounded-full bg-slate-200" />
            </div>

            <header className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-100 bg-white px-5 pb-4 pt-4 sm:px-6 md:px-8 md:py-6">
              <div className="min-w-0">
                <h3 id="subscription-title" className="text-[23px] font-semibold leading-tight tracking-[-0.035em] text-slate-950 sm:text-[26px] md:text-[28px]">
                  {checkoutStep === 'plan' ? 'Choose your plan' : 'Complete your subscription'}
                </h3>
                <p className="mt-1.5 max-w-sm text-[12px] leading-5 text-slate-500 md:text-sm">{checkoutStep === 'plan' ? 'Monthly plans for your business.' : 'Choose a payment method to continue.'}</p>
              </div>
              <button
                type="button"
                onClick={() => setSubModal(null)}
                aria-label="Close subscription options"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-transparent bg-transparent text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-950 focus-visible:ring-2 focus-visible:ring-emerald-500"
              >
                <X className="h-5 w-5" strokeWidth={1.8} />
              </button>
            </header>

            <div aria-label={`Checkout step ${checkoutStep === 'plan' ? '1' : '2'} of 2`} className="flex shrink-0 items-center gap-3 border-b border-slate-100 bg-white px-5 py-2.5 md:hidden">
              <span className="text-[11px] font-medium text-slate-500">{checkoutStep === 'plan' ? '1 of 2 · Plan' : '2 of 2 · Payment'}</span>
              <div className="grid h-1 flex-1 grid-cols-2 gap-1.5" aria-hidden="true">
                <span className="rounded-full bg-emerald-600" />
                <span className={`rounded-full ${checkoutStep === 'payment' ? 'bg-emerald-600' : 'bg-slate-200'}`} />
              </div>
            </div>

            <div className="subscription-shell-grid min-h-0 flex-1 overflow-y-auto overscroll-contain bg-[#fafbfc] px-4 py-4 sm:px-6 md:grid md:grid-cols-[minmax(260px,0.9fr)_minmax(0,1.1fr)] md:gap-6 md:bg-white md:px-8 md:py-6">
              <section aria-label="Choose subscription plan" className={`space-y-2.5 ${checkoutStep === 'payment' ? 'hidden md:block' : ''}`}>
                <div className="mb-3 px-0.5"><p className="text-xs font-medium text-slate-500">Select a monthly subscription</p></div>
                {PAID_PACKAGE_IDS.map((planId) => {
                  const plan = SUBSCRIPTION_PLANS[planId];
                  const isSelected = selectedPlanId === planId;
                  const isActivePlan = !isTrialAccount && planId === expiredPlanId;
                  return (
                    <button
                      key={planId}
                      type="button"
                      onClick={() => setSelectedPlanId(planId)}
                      aria-pressed={isSelected}
                      aria-label={`${plan.name}, ${activeTenant.currency}${plan.price.toLocaleString()} per month${isSelected ? ', selected' : ''}`}
                      className={`group flex min-h-[86px] w-full items-center gap-3 rounded-2xl border bg-white px-4 py-3.5 text-left transition-[border-color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 sm:px-5 ${
                        isSelected
                          ? 'border-emerald-600 shadow-[0_0_0_1px_rgba(5,150,105,0.25)]'
                          : 'border-slate-200 shadow-[0_2px_8px_rgba(15,23,42,0.025)] hover:border-slate-300'
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span translate="no" className="text-[15px] font-semibold tracking-[-0.015em] text-slate-950">{plan.name}</span>
                          {isActivePlan ? <span className="text-[10px] font-medium text-slate-500">Current plan</span> : null}
                        </span>
                        <span className="mt-0.5 block text-[18px] font-semibold leading-snug tracking-[-0.025em] text-slate-950">
                          {activeTenant.currency}{plan.price.toLocaleString()}<span className="ml-1 text-[11px] font-normal tracking-normal text-slate-500">/ month</span>
                        </span>
                        <span className="mt-1 block text-[11px] leading-[1.45] text-slate-500">
                          {planId === 'ruby'
                            ? '1 branch · 2 users · 1,000 products'
                            : planId === 'diamond'
                              ? '1 branch · 5 users · 5,000 products'
                              : '2 branches · 15 users · unlimited products'}
                        </span>
                      </span>
                      <span aria-hidden="true" className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-[1.5px] ${
                        isSelected ? 'border-emerald-600' : 'border-slate-300'
                      }`}>
                        {isSelected ? <span className="h-2.5 w-2.5 rounded-full bg-emerald-600" /> : null}
                      </span>
                    </button>
                  );
                })}
              </section>

              <section className={`mt-5 border-t border-slate-200 pt-5 md:mt-0 md:border-l md:border-t-0 md:pl-6 md:pt-0 ${checkoutStep === 'plan' ? 'hidden md:block' : 'mt-0 border-t-0 pt-0'}`}>
                <button
                  type="button"
                  onClick={() => setCheckoutStep('plan')}
                  className="mb-3 inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-slate-600 focus-visible:rounded-md focus-visible:outline-2 focus-visible:outline-emerald-500 md:hidden"
                >
                  <ChevronLeft className="h-4 w-4" /> Back to plans
                </button>
                <h4 className="mb-2.5 text-[13px] font-semibold text-slate-950">Payment method</h4>
                <div role="group" aria-label="Payment method" className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-1">
                  <button
                    type="button"
                    aria-pressed={paymentMode === 'online'}
                    onClick={() => setPaymentMode('online')}
                    className={`flex w-full items-center gap-3 rounded-xl border bg-white px-4 py-3.5 text-left transition-[border-color,box-shadow] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${paymentMode === 'online' ? 'border-emerald-600 shadow-[0_0_0_1px_rgba(5,150,105,0.2)]' : 'border-slate-200 hover:border-slate-300'}`}
                  >
                    <span className="min-w-0 flex-1"><span className="block text-[13px] font-bold text-slate-900">Pay online</span><span className="block text-[11px] leading-4 text-slate-500">Secure digital checkout</span></span>
                    <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${paymentMode === 'online' ? 'border-emerald-600' : 'border-slate-300'}`}>{paymentMode === 'online' ? <span className="h-2.5 w-2.5 rounded-full bg-emerald-600" /> : null}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={paymentMode === 'offline'}
                    onClick={() => setPaymentMode('offline')}
                    className={`flex w-full items-center gap-3 rounded-xl border bg-white px-4 py-3.5 text-left transition-[border-color,box-shadow] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${paymentMode === 'offline' ? 'border-emerald-600 shadow-[0_0_0_1px_rgba(5,150,105,0.2)]' : 'border-slate-200 hover:border-slate-300'}`}
                  >
                    <span className="min-w-0 flex-1"><span className="block text-[13px] font-bold text-slate-900">Pay offline</span><span className="block text-[11px] leading-4 text-slate-500">Send payment proof for approval</span></span>
                    <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${paymentMode === 'offline' ? 'border-emerald-600' : 'border-slate-300'}`}>{paymentMode === 'offline' ? <span className="h-2.5 w-2.5 rounded-full bg-emerald-600" /> : null}</span>
                  </button>
                </div>

                {paymentMode === 'online' ? (
                  <div className="mt-5">
                    <h4 className="text-sm font-bold text-slate-950 md:text-base">Order summary</h4>
                    <div className="mt-3 overflow-hidden rounded-xl border border-slate-200 bg-white">
                      <div className="flex items-center justify-between gap-4 px-4 py-4 md:px-5">
                        <span className="text-sm font-medium text-slate-500">Selected plan</span>
                        <span translate="no" className="text-base font-black text-slate-950">
                          {SUBSCRIPTION_PLANS[selectedPlanId].name}
                        </span>
                      </div>
                      <div className="mx-4 border-t border-slate-100 md:mx-5" />
                      <div className="flex items-end justify-between gap-4 px-4 py-4 md:px-5">
                        <span className="text-sm font-medium text-slate-500">Monthly total</span>
                        <span className="text-[22px] font-bold tracking-tight text-slate-950">
                          {activeTenant.currency}{SUBSCRIPTION_PLANS[selectedPlanId].price.toLocaleString()}
                        </span>
                      </div>
                    </div>

                    <div className="mt-4 flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-slate-700">
                      <Shield className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" strokeWidth={1.8} />
                      <p className="text-xs font-semibold leading-5">Secure payment. Access activates after payment confirmation.</p>
                    </div>

                    {onlinePaymentMessage ? (
                      <p role="status" aria-live="polite" className={`mt-3 rounded-2xl border px-4 py-3 text-xs font-semibold leading-5 ${onlinePaymentMessage.startsWith('Processing your payment') ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>{onlinePaymentMessage}</p>
                    ) : null}



                    <a
                      href="https://wa.me/255655746552?text=Hello%20Orvix%20Deployments%2C%20I%20need%20help%20with%20subscription%20payment."
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-3 flex min-h-12 items-center justify-center gap-2 rounded-2xl text-sm font-bold text-emerald-700 transition-colors hover:bg-emerald-50"
                    >
                      <MessageSquare className="h-4 w-4" />
                      Need help? Contact deployments
                    </a>
                  </div>
                ) : (
                  <div className="mt-5">
                    <div className="rounded-2xl border border-slate-200 bg-white p-4 md:p-5">
                      <div className="flex items-center gap-2">
                        <div>
                          <p className="text-[11px] font-medium text-slate-500">Offline transfer</p>
                          <h4 className="text-base font-bold tracking-tight text-slate-950">Pay with Mixx by Yas</h4>
                        </div>
                      </div>
                      <div className="mt-4 flex flex-wrap items-end justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-3">
                        <div>
                          <p className="text-[11px] font-medium text-slate-500">Selected package</p>
                          <p translate="no" className="mt-0.5 text-sm font-bold text-slate-900">{SUBSCRIPTION_PLANS[selectedPlanId].name}</p>
                        </div>
                        <div className="text-left sm:text-right">
                          <p className="text-[11px] font-medium text-slate-500">Amount due · monthly</p>
                          <p className="mt-0.5 text-lg font-bold tracking-tight text-slate-950">{activeTenant.currency}{SUBSCRIPTION_PLANS[selectedPlanId].price.toLocaleString()}</p>
                        </div>
                      </div>
                      <div className="mt-3 overflow-hidden rounded-xl border border-slate-200 bg-white">
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-4 py-3">
                          <span className="text-[11px] font-semibold tracking-wide text-slate-700">Mixx by Yas · Lipa Namba</span>
                          <span className="rounded-md border border-slate-200 px-2 py-0.5 text-[10px] font-medium text-slate-600">Demo only</span>
                        </div>
                        <div className="px-4 pb-4 pt-3.5">
                          <p className="text-xs font-medium text-slate-500">Lipa Namba · No.</p>
                          <p className="mt-1 font-mono text-[24px] font-semibold leading-none tracking-[0.03em] text-slate-950" aria-label="Demo Lipa Namba: zero zero zero zero zero zero">000000</p>
                          <div className="mt-3 border-t border-slate-100 pt-3">
                            <p className="text-[11px] font-medium text-slate-500">Account name</p>
                            <p className="mt-0.5 text-sm font-bold tracking-tight text-slate-900">Orvix Pos</p>
                          </div>
                        </div>
                      </div>
                      <p className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs leading-5 text-slate-700">
                        <strong>Example only — do not pay this number.</strong> Ask Orvix deployments for the official Lipa Namba before transferring money.
                      </p>
                      <a
                        href="https://wa.me/255655746552?text=Hello%20Orvix%20Deployments%2C%20please%20confirm%20the%20official%20Mixx%20by%20Yas%20Lipa%20Namba%20for%20my%20subscription."
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-xl px-1 text-xs font-bold text-emerald-800 underline-offset-4 hover:underline"
                      >
                        <MessageSquare className="h-4 w-4" /> Confirm official payment number <ChevronRight className="h-4 w-4" />
                      </a>
                    </div>

                    <label className="mt-4 block">
                      <span className="text-xs font-bold text-slate-900">Transaction reference</span>
                      <input
                        type="text"
                        value={manualActivationNote}
                        onChange={(event) => setManualActivationNote(event.target.value)}
                        placeholder="Enter transaction ID or payment reference"
                        className="mt-2 min-h-12 w-full rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-950 outline-none transition-colors placeholder:text-slate-400 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100"
                      />
                    </label>

                    <div className="relative mt-4">
                      <p className="mb-2 text-xs font-bold text-slate-900">Payment receipt</p>
                      <input
                        type="file"
                        id="receipt-upload"
                        aria-label="Upload your payment receipt image"
                        aria-describedby="receipt-upload-hint"
                        className="absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
                        accept="image/png,image/jpeg,image/webp"
                        onChange={(event) => {
                          if (manualActivationSubmittedProofId) return; // request already submitted for review
                          setManualActivationReceipt(event.target.files?.[0] || null);
                          setManualActivationMessage(null);
                        }}
                      />
                      <div className="flex min-h-20 items-center justify-center gap-3 rounded-xl border border-dashed border-slate-300 bg-white px-4 py-3 text-slate-600 transition-colors hover:border-emerald-400 hover:bg-emerald-50/20">
                        <CloudLightning className="h-5 w-5" />
                        <span className="min-w-0 text-left"><span className="block truncate text-xs font-semibold text-slate-800">{manualActivationReceipt ? manualActivationReceipt.name : 'Tap to upload receipt'}</span><span id="receipt-upload-hint" className="mt-0.5 block text-[11px] text-slate-500">PNG, JPG or WebP · Optimized to 14 KB</span></span>
                      </div>
                    </div>



                    {manualActivationMessage ? (
                      <p role="status" aria-live="polite" className={`mt-3 rounded-xl border px-4 py-3 text-xs font-medium leading-5 ${manualActivationSubmittedProofId ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>{manualActivationMessage}</p>
                    ) : null}

                    <a
                      href={`https://wa.me/255655746552?text=${encodeURIComponent(`Habari Orvix, activation yangu imechelewa. Jina la kampuni: ${activeTenant.name}. Kifurushi nilicholipia: ${SUBSCRIPTION_PLANS[selectedPlanId].name}. Naomba msaada.`)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label="Contact Orvix Deployments"
                      className="mt-3 flex min-h-12 items-center justify-center gap-2 rounded-2xl text-sm font-semibold text-emerald-700 transition-colors hover:bg-emerald-50"
                    >
                      <MessageSquare className="h-4 w-4" />
                      Contact Deployments
                    </a>
                  </div>
                )}
              </section>
            </div>

            <footer className="subscription-checkout-footer shrink-0 border-t border-slate-100 bg-white px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 sm:px-6 md:pb-5">
              {checkoutStep === 'plan' ? (
                <button
                  type="button"
                  onClick={() => setCheckoutStep('payment')}
                  className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 text-sm font-semibold text-white shadow-[0_3px_8px_rgba(6,95,70,0.12)] transition-colors hover:bg-emerald-800 focus-visible:outline-2 focus-visible:outline-emerald-500 md:hidden"
                >
                  Continue with {SUBSCRIPTION_PLANS[selectedPlanId].name}
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
              ) : null}
              {/* ONE final payment action on both mobile and desktop, always
                  using the very same paymentMode as the selected method. */}
              <button
                type="button"
                data-testid="subscription-final-payment"
                data-payment-mode={paymentMode}
                onClick={() => {
                  if (paymentMode === 'offline') {
                    void submitManualActivationRequest(selectedPlanId);
                  } else {
                    void startOnlineSubscriptionPayment(selectedPlanId);
                  }
                }}
                disabled={manualActivationSubmitting || onlinePaymentSubmitting || (paymentMode === 'offline' && !!manualActivationSubmittedProofId)}
                aria-label={paymentMode === 'offline' ? 'Pay offline — submit payment receipt for review' : 'Pay online — open secure checkout'}
                className={`${checkoutStep === 'plan' ? 'hidden md:flex' : 'flex'} min-h-12 w-full items-center justify-center rounded-xl bg-emerald-700 px-5 text-sm font-semibold text-white shadow-[0_3px_8px_rgba(6,95,70,0.12)] transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60`}
              >
                {paymentMode === 'offline'
                  ? (manualActivationSubmittedProofId ? 'Request sent' : manualActivationSubmitting ? 'Sending…' : 'Pay')
                  : (onlinePaymentSubmitting ? 'Opening checkout…' : 'Pay')}
              </button>
            </footer>
          </div>
        </div>
          )}
        </SubscriptionCheckoutStateBridge>
      )}

      {/* 🔒 Sign Out Confirmation Modal */}
      {showLogoutConfirm && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs z-[200] flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 max-w-sm w-full space-y-6 shadow-2xl border border-slate-100 dark:border-slate-800 text-center animate-scale-up">
            <div className="mx-auto w-12 h-12 bg-rose-50 dark:bg-rose-950/30 rounded-full flex items-center justify-center text-rose-500 mb-2">
              <LogOut className="w-6 h-6" />
            </div>
            
            <div className="space-y-2">
              <h3 className="text-lg font-black text-slate-800 dark:text-white tracking-tight">Sign Out</h3>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Are you sure you want to sign out of your account?
              </p>
            </div>

            {logoutError && (
              <div className="bg-rose-50 dark:bg-rose-950/30 text-rose-600 dark:text-rose-450 text-xs rounded-xl p-3 border border-rose-100 dark:border-rose-900/50 flex items-center justify-center space-x-1.5">
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>{logoutError}</span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setShowLogoutConfirm(false);
                  setLogoutError(null);
                }}
                className="w-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-400 font-bold py-3 px-4 rounded-xl text-xs uppercase tracking-wider transition-all cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmLogout}
                className="w-full bg-rose-600 hover:bg-rose-500 text-white font-bold py-3 px-4 rounded-xl text-xs uppercase tracking-wider transition-all cursor-pointer shadow-lg shadow-rose-600/15"
              >
                Sign Out
              </button>
            </div>
          </div>
        </div>
      )}
      
      {canAccessNotificationInbox && <NotificationCenterModal
        isOpen={isNotificationCenterOpen} 
        onClose={() => setIsNotificationCenterOpen(false)} 
        audienceLabel={user.role === 'SuperAdmin' ? 'Super Admin' : 'Tenant Admin'}
        onNavigateToReports={() => {
           setActiveTab('reports');
           setIsNotificationCenterOpen(false);
        }} 
      />}
    </div>
  );
}

export default function Dashboard(props: DashboardProps) {
  if (props.user.role === 'SuperAdmin') return <DashboardContent {...props} />;
  const tenantKey = props.user.activeTenant || props.user.tenantId;
  return (
    <BranchProvider tenantKey={tenantKey}>
      <TenantDashboardGate {...props} />
    </BranchProvider>
  );
}

function WorkspaceBootstrapScreen({ failed = false, onRetry }: { failed?: boolean; onRetry?: () => void } = {}) {
  const { getLogoUrl } = useTenantLogo();
  const { isDark } = useTheme();

  return (
    <div className="flex min-h-[100dvh] w-full items-center justify-center bg-slate-50 px-6 dark:bg-slate-950">
      <div role="status" aria-label="Loading business" className="flex flex-col items-center">
        <img
          src={getLogoUrl(isDark) || '/icon-512.png'}
          alt=""
          className="max-h-28 w-auto max-w-[min(70vw,18rem)] animate-pulse object-contain"
        />
        <span className="sr-only">Loading…</span>
        {failed && <div className="mt-6 text-center text-sm text-slate-600 dark:text-slate-300">
          <p>{document.documentElement.lang.toLowerCase().startsWith('sw') ? 'Taarifa zinachelewa kupakia.' : 'Business data is taking longer to load.'}</p>
          {onRetry && <button type="button" onClick={onRetry} className="mt-3 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white">{document.documentElement.lang.toLowerCase().startsWith('sw') ? 'Jaribu tena' : 'Try again'}</button>}
        </div>}
      </div>
    </div>
  );
}

function TenantDashboardGate(props: DashboardProps) {
  const branchContext = useBranchContext();
  if (!branchContext.snapshot) {
    return <WorkspaceBootstrapScreen failed={Boolean(branchContext.error)} onRetry={() => void branchContext.refresh()} />;
  }
  return <DashboardContent {...props} />;
}




