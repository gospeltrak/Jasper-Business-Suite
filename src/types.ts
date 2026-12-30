export interface User {
  id: string;
  email: string;
  name: string;
  role: 'Admin' | 'Cashier' | 'Manager' | 'SuperAdmin' | 'Affiliate' | 'Partner';
  tenantId: string;
  activeTenant: string;
  profileImage?: string;
  isDuress?: boolean;
  isSaaSStaff?: boolean;
  /** Routing hint only: server revalidates private Pro membership on /pro. */
  isProAccount?: boolean;
  saasPermissions?: Record<string, boolean>;
  rolePermissions?: CustomRole['permissions'];
  phone?: string;
  password?: string;
  securityQuestion?: string;
  securityAnswer?: string;
  // Subscription trial assignment tracking
  trial_start_date?: string;
  trial_end_date?: string;
  is_affiliate_lead?: boolean;
  referral_code_used?: string;
  // Partner / Affiliate portal role
  portal_role?: 'affiliate' | 'partner';
}

export interface Tenant {
  id: string;
  name: string;
  country: 'Nigeria' | 'Kenya' | 'Ghana' | 'South Africa' | 'Tanzania';
  city: string;
  currency: '₦' | 'KSh' | 'GH₵' | 'R' | 'TSh';
  currencyCode: 'NGN' | 'KES' | 'GHS' | 'ZAR' | 'TZS';
  taxRate: number; // e.g. 0.075 for Nigeria, 0.16 for Kenya
  mobileMoneyProviders: string[];
  businessType?: 'retail' | 'pharmacy';
  selectedPackageId?: 'ruby' | 'diamond' | 'tanzanite';
  activePackageId?: 'ruby' | 'diamond' | 'tanzanite';
  subscriptionStatus?: 'trial' | 'pending' | 'active' | 'expired' | 'suspended';
  subscriptionStartDate?: string;
  subscriptionEndDate?: string;
  businessName?: string;
  businessNameSlug?: string | null;
  subdomainSlug?: string | null;
  customDomain?: string | null;
  primaryDomain?: string | null;
  domainStatus?: 'pending' | 'active' | 'inactive' | 'failed' | 'verified' | string;
  isDomainActive?: boolean;
  company_settings?: {
    logo_url: string | null;
  };
}

export interface Branch {
  id: string;
  tenantId: string;
  branchName: string;
  branchCode: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  managerId?: string;
  status: 'active' | 'inactive';
  isDefault: boolean;
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
  // Branch-level branding — used on all customer-facing documents for this branch
  businessLogo?: string;        // generic branch logo (used as fallback)
  businessLogoLight?: string;   // light mode / document logo
  businessLogoDark?: string;    // dark mode logo
  businessName?: string;        // override branch display name on documents
}

export interface BranchStock {
  id: string;
  tenantId: string;
  branchId: string;
  productId: string;
  quantity: number;
  shopStockQty: number;
  storeStockQty: number;
  buyingPrice?: number;
  sellingPrice?: number;
  lowStockAlert?: number;
  createdAt: string;
  updatedAt: string;
}

export interface BranchStaffAssignment {
  id: string;
  tenantId: string;
  branchId: string;
  staffId: string;
  role?: string;
  permissions?: Record<string, unknown>;
  status: 'active' | 'inactive';
  createdAt: string;
  updatedAt: string;
}

export type InventoryCostingMethod = 'fifo' | 'average_price' | 'batch_price';
export type LegacySellingMethod = 'fifo' | 'average_cost' | 'manual_batch';

export interface FractionSaleOption {
  id: string;
  label: string;
  quantityInBaseUnit: number;
  price?: number;
  isDefault?: boolean;
}

export interface PharmacyUnitBreakdown {
  purchaseUnit: string;
  stripUnit: string;
  baseUnit: string;
  stripsPerBox: number;
  tabletsPerStrip: number;
}

export type PharmacyProductType = 'pharmaceutical' | 'non_pharmaceutical';
export type PharmacyHierarchyStart = 'box' | 'packet' | 'master_box' | 'carton';

export interface PharmacyHierarchyLevel {
  id: string;
  label: string;
  unit: string;
  quantityToBaseUnit: number;
}

export interface ProductInventorySettings {
  costingMethod: InventoryCostingMethod;
  allowPosMethodOverride: boolean;
  allowScaleSelling: boolean;
  purchaseUnit: string;
  baseUnit: string;
  conversionToBaseUnit: number;
  packageUnitPrice?: number;
  wholePackagePrice?: number;
  halfPackagePrice?: number;
  packageBuyingCost?: number;
  allowCustomQuantity: boolean;
  defaultPricePerBaseUnit?: number;
  fractionSaleOptions?: FractionSaleOption[];
  fractionSaleEnabled?: boolean;
  packetPriceOverridden?: boolean;
  pharmacyUnitBreakdown?: PharmacyUnitBreakdown;
}

// ─── Universal Inventory Unit & Packaging Engine ────────────────────────────
// One shared model for Pharmacy dosage packaging (Box -> Blister -> Tablet)
// and Retail measured/packaged goods (Sack -> Kg, Carton -> Piece). A
// conversion always belongs to a specific product's packageLevels entry,
// never to a unit name globally -- two products can both use the label
// "Sack" with completely different quantityInBaseUnit values.
export type ProductType =
  | 'medicine'
  | 'medical_supply'
  | 'personal_care'
  | 'cosmetics_beauty'
  | 'baby_care'
  | 'hygiene'
  | 'supplements'
  | 'food_drinks'
  | 'general_retail';

export type DosageForm =
  | 'tablet' | 'capsule' | 'syrup' | 'suspension' | 'oral_solution' | 'drops'
  | 'cream' | 'ointment' | 'gel' | 'injection' | 'inhaler' | 'sachet'
  | 'powder' | 'suppository' | 'other';

export interface UniversalPackageLevel {
  id: string;
  label: string; // the tenant's own word for this level, e.g. "Box", "Blister", "Sack"
  quantityInBaseUnit: number; // product-specific; never shared across products
  isPurchaseUnit?: boolean; // the level normally used when buying stock
}

export interface UniversalSellingUnit {
  id: string;
  packageLevelId: string; // references a UniversalPackageLevel.id, or 'base' for the base unit itself
  label: string; // shown in POS, e.g. "Capsule", "Blister", "Kg"
  price: number; // independent of packageLevel math -- not forced to equal qty * base price
  isDefault?: boolean;
}

export interface UniversalPreset {
  id: string;
  label: string; // "Full Dose", "Half Dose", "1/4 Kg" -- a POS shortcut, not an inventory unit
  quantityInBaseUnit: number;
  price?: number;
  isDefault?: boolean;
}

export interface PriceChangeInfo {
  previousBuyingPrice: number;
  newBuyingPrice: number;
  percentage: number;
  direction: 'increased' | 'decreased' | 'unchanged';
}

export interface Product {
  id: string;
  name: string;
  /** Group-only product: POS requires selection of one sellable child. */
  isVariationParent?: boolean;
  /** Immutable parent identity. Each child remains a standard stock-ledger product. */
  variationParentId?: string;
  /** Human-readable option such as "Fresh Rolls" or "Classic". */
  variationLabel?: string;
  /** Display attribute for this product family, e.g. Size / Volume, Flavor or Formula. */
  variationOptionName?: string;
  sku: string;
  barcode: string;
  category: string;
  unit?: string;
  costPrice: number;
  sellingPrice: number;
  stockQty: number; // total stock (shop + store)
  shopStockQty: number; // stock currently on shop floor
  storeStockQty: number; // stock currently in store backroom
  alertQty: number;
  image?: string;
  imageBase64?: string;
  brand?: string;
  syncUpdatedAt?: string;
  updatedAt?: string;
  // Pharmacy dosage configs
  tabsPerPack?: number;
  allowsDosageDividing?: boolean;
  pharmacyProductType?: PharmacyProductType;
  pharmacyHierarchyStart?: PharmacyHierarchyStart;
  pharmacyBaseUnit?: string;
  pharmacyUnitLevels?: PharmacyHierarchyLevel[];
  dosesPerPacket?: number;
  tabsPerDose?: number;
  packetPrice?: number;
  // Only meaningful for a 4-tier Box hierarchy (pharmacyHierarchyStart === 'box'),
  // where "Strip" sits between the Box and Dose levels -- undefined falls back to
  // tabPrice * the strip's tablet count, same as every other unpriced level.
  stripPrice?: number;
  fullDosePrice?: number;
  halfDosePrice?: number;
  tabPrice?: number;
  // Retail & Wholesale properties
  sellInRetail?: boolean;
  sellInWholesale?: boolean;
  wholesalePrice?: number;
  minWholesaleQty?: number;
  /** Optional cap on a single wholesale sale for this SKU; undefined means unlimited. */
  maxWholesaleQty?: number;
  
  // Bulk-to-Unit Selling feature fields
  isBulkProduct?: boolean;
  bulkUnit?: string;
  bulkPurchaseQty?: number;
  sellUnit?: string;
  sellUnitQty?: number;
  sellUnitPrice?: number;
  bulkToUnitsRatio?: number;
  sellingMode?: 'standard' | 'scale' | 'pcs' | 'hybrid';
  /** 'open-ended': total quantity unknown upfront (e.g. a cable roll) — priced
   * per unit only, depleted manually via "Mark as Finished" instead of a count. */
  stockTrackingMode?: 'quantity' | 'open-ended';
  markedFinished?: boolean;

  // Batch feature fields
  sellingMethod?: LegacySellingMethod;
  inventorySettings?: ProductInventorySettings;
  costingMethod?: InventoryCostingMethod;
  allowPosMethodOverride?: boolean;
  allowScaleSelling?: boolean;
  purchaseUnit?: string;
  baseUnit?: string;
  conversionToBaseUnit?: number;
  packageUnitPrice?: number;
  wholePackagePrice?: number;
  halfPackagePrice?: number;
  packageBuyingCost?: number;
  fractionSaleOptions?: FractionSaleOption[];
  /** Enables Piece/Packet selling. Medicine products always use Pharmacy Unit Hierarchy instead. */
  fractionSaleEnabled?: boolean;
  /** Distinguishes a tenant-entered packet price from the calculated piece price × packet quantity. */
  packetPriceOverridden?: boolean;
  allowCustomQuantity?: boolean;
  defaultPricePerBaseUnit?: number;
  pharmacyUnitBreakdown?: PharmacyUnitBreakdown;
  latestBuyingPrice?: number;
  averageBuyingCost?: number;
  batches?: ProductBatch[];
  branchId?: string;

  // Universal Inventory Unit & Packaging Engine (additive; legacy pharmacy
  // dosage fields and legacy bulk-selling fields above remain untouched and
  // keep working for products that only have those set).
  productType?: ProductType;
  // Medicine-specific -- only meaningful when productType === 'medicine'
  genericName?: string;
  manufacturer?: string;
  dosageForm?: DosageForm;
  strengthValue?: number;
  strengthUnit?: string; // e.g. "mg", "ml", "%"
  strengthDenominator?: string; // e.g. "per tablet", "per 5ml"
  prescriptionRequired?: boolean;
  // Shared packaging/selling model (Pharmacy and Retail both use this)
  packageLevels?: UniversalPackageLevel[];
  sellingUnits?: UniversalSellingUnit[];
  dispensingPresets?: UniversalPreset[];
  trackBatch?: boolean;
  trackExpiry?: boolean;
}

export interface ProductBatch {
  id: string;
  productId: string;
  purchaseId?: string;
  destination?: 'shop' | 'store';
  batchNumber: string;
  supplierName?: string;
  purchaseDate: string;
  quantityPurchased: number;
  quantityRemaining: number;
  buyingPrice: number;
  previousBuyingPrice?: number;
  priceChangePercentage?: number;
  suggestedSellingPrice?: number;
  finalSellingPrice?: number;
  baseUnit?: string;
  quantityPurchasedBase?: number;
  quantityRemainingBase?: number;
  costingMethodAtCreation?: InventoryCostingMethod;
  status: 'active' | 'finished';
  createdBy: string;
  createdAt: string;
  // FEFO support -- optional; a batch with no expiryDate is treated as
  // never-expiring and falls back to existing oldest-createdAt ordering.
  expiryDate?: string;
  manufacturingDate?: string;
}

export interface SaleBatchInfo {
  batchId: string;
  batchNumber: string;
  qty: number;
  buyingPrice: number; // For profit calculation
  baseQty?: number;
  sellingPrice?: number;
}

export interface SaleBatchItem {
  saleId: string;
  productId: string;
  batchId: string;
  quantitySold: number;
  baseQuantityDeducted: number;
  buyingCost: number;
  sellingPrice: number;
  costingMethodUsed: InventoryCostingMethod;
  profit: number;
  remainingStock: number;
}

export interface SaleItem {
  productId: string;
  productName: string;
  /** Optional variation snapshot. Legacy sale lines remain unchanged. */
  variationParentId?: string;
  variationLabel?: string;
  qty: number;
  quantity?: number;
  price: number;
  discount: number; // percentage
  subtotal?: number;
  discountType?: 'percent' | 'cash';
  
  batchesUsed?: SaleBatchInfo[]; // Which batches were drawn from for this sale
  costPriceAtSale?: number; // Calculated blended cost or average cost at the time of sale
  baseQuantityDeducted?: number;
  costingMethodUsed?: InventoryCostingMethod;
  batchBreakdown?: SaleBatchItem[];
  
  // For Bulk-to-unit selling
  isBulkProduct?: boolean;
  // Immutable unit snapshot from the completed sale. Reports must prefer this
  // over the current product unit, which may change later.
  unit?: string;
  baseUnit?: string;
  conversionToBaseUnit?: number;
  sellUnit?: string;
  sellMode?: 'scale' | 'pcs';
  
  // Pharmacy dosage options
  dosageType?: 'packet' | 'full' | 'half' | 'tabs' | 'strip' | 'dose' | 'unit';
  tabsSelected?: number;
  tabsPerPack?: number;
  selectedLevel?: 'piece' | 'packet' | 'full' | 'half' | 'tabs' | 'strip' | 'dose' | 'unit';
  selectedLevelQuantity?: number;
  unitsPerSelectedLevel?: number;
  selectedUnitPrice?: number;
  lineTotal?: number;
  channel?: 'retail' | 'wholesale';
  // Immutable snapshot of the product's Prescription Required flag at the
  // moment of sale -- editing the product afterward must not change what a
  // past sale's report shows.
  prescriptionRequired?: boolean;
  // Internal Tanzanite document routing. Customer-facing PDFs must never render
  // these source fields.
  sourceBranchId?: string;
  sourceBranchName?: string;
}

export interface SalePayment {
  id: string; amount: number; method: string; sourceKey: string; date: string;
  recordedAt?: string; recordedBy?: string; treasuryJournalId?: string;
}

export interface Sale {
  payments?: SalePayment[];
  id: string;
  items: SaleItem[];
  total: number;           // grandTotal including delivery (kept for backward compat)
  productTotal?: number;   // total excluding delivery — use this for revenue/profit reports
  tax: number;
  deliveryCost?: number;
  deliveryPaymentMethod?: string;
  discount?: number;
  discountType?: 'percent' | 'cash';
  paymentMethod: 'Cash' | 'Card' | 'M-Pesa' | 'MTN MoMo' | 'Paystack' | 'Airtel Money' | 'Credit' | 'Bank' | 'Mobile Money' | 'Multi-Channel';
  customerName?: string; // name of the client
  customerPhone?: string; // phone of the client
  staffName?: string; // cashier or recording staff
  reference: string;
  receiptNo?: string;
  tenantId: string;
  timestamp: string; // ISO String
  date?: string;
  syncUpdatedAt?: string;
  syncStatus: 'synced' | 'pending';
  cashierName: string;
  amountPaid?: number;
  amountDue?: number;
  change?: number;
  paymentStatus?: 'paid' | 'partial' | 'unpaid';
  transactionReference?: string;
  paymentNote?: string;
  isManualPayment?: boolean;
  gatewayProvider?: string | null;
  gatewayTransactionId?: string | null;
  vatStatus?: 'vat' | 'non-vat';
  vfdControlNo?: string;
  vfdSignature?: string;
  multiCashAmount?: number;
  multiBankAmount?: number;
  paymentBreakdown?: Array<{ method: string; amount: number; reference?: string }>;
  channel?: 'retail' | 'wholesale';
  approvals?: any[];
  actualTimestamp?: string; // actual entry date/time for security
  branchId?: string;
  treasuryJournalId?: string;
}

export interface Expense {
  id: string;
  category: string; // wages, rent, fuel, electricity, packaging, transport, other
  amount: number;
  timestamp: string; // ISO String
  description: string;
  staffName: string; // staff who recorded/requested it
  receiptRef?: string; // simulated receipt file name / id
  tenantId: string; // tenant branch ID
  receiptImage?: string; // base64 or object URL of attached receipt image
  transactionMessage?: string;
  note?: string;
  paymentMethod?: string;
  paidFromAccountId?: string;
  branchId?: string;
  staffId?: string;
  payrollPaymentType?: 'salary' | 'wages' | 'allowance' | 'bonus' | 'overtime' | 'advance_recovery' | 'other';
  payrollPeriodStart?: string;
  payrollPeriodEnd?: string;
  payrollReference?: string;
  payrollAttachmentName?: string;
  treasuryJournalId?: string;
  syncUpdatedAt?: string;
}

export interface SyncLog {
  id: string;
  type: 'sale' | 'product_update' | 'inventory_audit' | 'auth_sync' | 'system_action';
  status: 'success' | 'warning' | 'pending' | 'failed' | 'error';
  message: string;
  timestamp: string;
}

export interface Supplier {
  id: string;
  name: string;
  contactPerson: string;
  phone: string;
  email: string;
  categories: string[];
  tenantId?: string;
  branchId?: string;
}

export interface PurchaseItem {
  productId: string;
  productName: string;
  variationParentId?: string;
  variationLabel?: string;
  qty: number;
  costPrice: number;
  // Universal Inventory Unit & Packaging Engine -- which package level was
  // actually bought (e.g. "Box"), separate from the base-unit stock that
  // was added. Undefined/omitted means the base unit was bought directly,
  // exactly as before this was introduced.
  packageLevelId?: string;
  packageLevelLabel?: string;
  baseQty?: number;
  /** Immutable purchase-unit snapshot used after the product configuration changes. */
  selectedLevel?: 'piece' | 'packet' | 'package' | 'base';
  selectedLevelQuantity?: number;
  unitsPerSelectedLevel?: number;
  selectedUnitCost?: number;
  lineTotal?: number;
  baseUnit?: string;
}

export interface PurchasePaymentAllocation {
  id?: string;
  fundingType: 'registered' | 'external';
  accountId?: string;
  accountName: string;
  sourceKey?: string;
  amount: number;
  currency?: string;
  reference?: string;
  treasuryJournalId?: string;
  paidAt?: string;
}

export interface PurchasePayment {
  id: string;
  amount: number;
  fundingType: 'registered' | 'external';
  sourceKey?: string;
  accountName: string;
  paidAt: string;
  recordedBy: string;
  treasuryJournalId?: string;
  reversedAt?: string;
  reversalJournalId?: string;
}

export interface Purchase {
  id: string;
  supplierId: string;
  supplierName: string;
  items: PurchaseItem[];
  totalAmount: number;
  amountPaid: number;
  amountDue: number;
  paymentMethod?: string;
  paidFromAccountId?: string;
  paymentAllocations?: PurchasePaymentAllocation[];
  payments?: PurchasePayment[];
  destination: 'shop' | 'store';
  deliveryStatus: 'Pending' | 'Partial' | 'Full order delivered';
  timestamp: string; // ISO String
  tenantId: string;
  discount?: number;
  discountType?: 'percentage' | 'cash';
  deliveryFee?: number;
  branchId?: string;
  treasuryJournalId?: string;
  storeToShopTransferredAt?: string;
  storeToShopTransferredBy?: string;
  syncUpdatedAt?: string;
  updatedAt?: string;
}

export interface DeliveryRider {
  id: string;
  name: string;
  phone: string;
  vehicleType: 'motorcycle' | 'tuktuk' | 'car';
  classification: 'rider' | 'driver';
  vehicleColor: string;
  licensePlate: string;
  tenantId: string;
  branchId?: string;
  signatureImage?: string;
}

export interface Delivery {
  id: string;
  saleId: string;
  customerName: string;
  customerPhone: string;
  customerAddress?: string;
  items: SaleItem[];
  totalAmount: number;
  deliveryCost: number;
  status: 'Pending Dispatch' | 'Dispatched' | 'Delivered' | 'Cancelled';
  riderId?: string; // empty if ad-hoc
  riderDetails?: {
    name: string;
    phone: string;
    vehicleType: 'motorcycle' | 'tuktuk' | 'car';
    classification: 'rider' | 'driver';
    vehicleColor: string;
    licensePlate: string;
  };
  timestamp: string; // ISO timestamp
  dispatchedAt?: string;
  deliveredAt?: string;
  notes?: string;
  tenantId: string;
  deliveryPaymentMethod?: string;
  deliveryPaymentAccountId?: string;
  deliveryPaymentStatus?: 'pending' | 'collected' | 'cancelled';
  paymentCollectedAt?: string;
  branchId?: string;
  treasuryJournalId?: string;
}

export interface CompanySettings {
  companyName: string;
  usernameKey: string; // generated based on company name
  phone: string;
  email: string;
  address: string;
  tin: string;
  vat: string;
  currency: string;
  timezone: string;
  themeMode: 'light' | 'dark';
}

export interface BranchBranding {
  businessLogo?: string;
  businessLogoLight?: string;
  businessLogoDark?: string;
  businessName?: string;
}

export interface PaymentModeConfig {
  name: string;
  logoUrl?: string; // transparent PNG or white-bg image uploaded by user
  type?: 'cash' | 'mobile_money' | 'bank' | 'card' | 'credit'; // payment category
}

export interface BusinessSettings {
  businessName: string;
  businessPhone: string;
  businessAddress: string;
  businessLogo: string; // base64 or placeholder URL
  businessLogoLight?: string; // Day mode branding logo
  businessLogoDark?: string;  // Dark mode branding logo
  paymentModes: Array<string | PaymentModeConfig>;
  deliveryPaymentModes?: string[];
  registeredStores: string[];
  tagline?: string;
  businessEmail?: string;
  businessNameSlug?: string;
  subdomainSlug?: string;
  primaryDomain?: string;
  domainStatus?: string;
  isDomainActive?: boolean;
  branchBranding?: Record<string, BranchBranding>; // keyed by store name
}

export interface ProductStoreSettings {
  categories: string[];
  units: string[]; // pcs, kg, litres, box, bottle, etc.
  brands?: { name: string; logo?: string }[];
}

export interface StaffSettings {
  id: string;
  branchId?: string;
  name: string;
  email?: string;
  phone: string;
  /** @deprecated Legacy migration only. Never persist new plaintext credentials. */
  password?: string;
  role: string;
  salary: number;
  salaryType?: 'monthly' | 'weekly' | 'daily' | 'commission' | 'custom';
  salaryStartDate?: string;
  salaryNotes?: string;
  staffType?: 'permanent' | 'temporary' | 'driver' | 'rider' | 'temporary-driver' | 'temporary-rider' | 'other';
  department?: string;
  status?: 'active' | 'inactive';
  dateJoined?: string;
  notes?: string;
  passwordUpdatedAt?: string;
  temporaryPasswordIssuedAt?: string;
  allowances?: StaffAllowance[];
  profileImage?: string;
  signatureImage?: string;
  isOwner?: boolean; // true for the system owner/admin — cannot be deleted
  classification?: 'rider' | 'driver';
  vehicleType?: 'motorcycle' | 'tuktuk' | 'car';
  vehicleColor?: string;
  licensePlate?: string;
}

export interface StaffAllowance {
  id: string;
  name: string;
  amount: number;
  frequency: 'daily' | 'weekly' | 'monthly' | 'one-time' | 'custom';
  startDate: string;
  endDate?: string;
  notes?: string;
}

export interface RolePermission {
  read: boolean;
  write: boolean;
  edit: boolean;
}

export interface CustomRole {
  id: string;
  name: string;
  /**
   * Tanzanite (multi-branch) only. Undefined/true means unrestricted — this
   * preserves current behavior for every existing role. Only an explicit
   * `false` restricts staff assigned this role; enforcement of that
   * restriction is not wired up yet, this field only stores the tenant's
   * intent for a future release to read.
   */
  canAccessAllBranches?: boolean;
  permissions: {
    pos: RolePermission;
    products: RolePermission;
    purchases: RolePermission;
    suppliers: RolePermission;
    expenses: RolePermission;
    reportsSalesExpenses: RolePermission;
    reportsProfitCogs: RolePermission;
    sync: RolePermission;
    settings: RolePermission;

    // Advanced modular permission controls based on the user request
    salesList?: RolePermission;
    salesReturn?: RolePermission;
    deleteSale?: RolePermission;
    orderPayments?: RolePermission;
    paymentIn?: RolePermission;
    paymentOut?: RolePermission;
    quotation?: RolePermission;
    stockAdjustment?: RolePermission;
    stockTransfer?: RolePermission;
    companySettings?: RolePermission;
    storageSettings?: RolePermission;
    emailSettings?: RolePermission;
    updateApp?: RolePermission;
    cashAndBank?: RolePermission;
  fundTransfers?: RolePermission;
    storesBranch?: RolePermission;
    translations?: RolePermission;
    rolePermissions?: RolePermission;
    taxes?: RolePermission;
    currencies?: RolePermission;
    paymentModes?: RolePermission;
    units?: RolePermission;
    customFields?: RolePermission;
    staffMembers?: RolePermission;
    customersList?: RolePermission;
    suppliersList?: RolePermission;
    saleItemsStats?: RolePermission;
    totalAmountStats?: RolePermission;
    totalExpensesStats?: RolePermission;
    totalPurchasesStats?: RolePermission;
    totalProfitStats?: RolePermission;
    salesDueStats?: RolePermission;
    brands?: RolePermission;
    productCategories?: RolePermission;
    productVariations?: RolePermission;
    productsList?: RolePermission;
    expenseCategories?: RolePermission;
    expensesList?: RolePermission;
    purchaseReturn?: RolePermission;
  };
}

export interface InvoiceSettings {
  invoiceColor?: string; // Hex color code
  tin?: string;
  tinNumber?: string;
  vatNumber?: string;
  bankName?: string;
  accountNumber?: string;
  accountName?: string;
  authorisedPerson?: string;
  signatureImage?: string; // authorized person signature image
  termsAndConditions?: string[];
  footerNote?: string;
  hasVatByDefault?: boolean;
}

export interface SystemSettings {
  company: CompanySettings;
  business: BusinessSettings;
  productStore: ProductStoreSettings;
  staffs: StaffSettings[];
  settingsSync?: Record<string, string>;
  customRoles?: CustomRole[];
  invoiceSettings?: InvoiceSettings;
  posSettings?: {
    showProductImages: boolean;
  };
  paymentChannels?: PaymentChannel[]; // persisted bank/mobile/cash accounts
  expenseCategories?: string[];
  notificationModuleSettings?: JasperModuleNotificationSettings[];
}

export interface SalesDocument {
  id: string;
  type: 'quotation' | 'proforma invoice' | 'price quote' | 'price quote invoice';
  documentNumber: string;
  items: SaleItem[];
  total: number;
  tax: number;
  discountAmount?: number;
  discountValue?: number;
  discountType?: 'percent' | 'cash';
  deliveryCost?: number;
  paymentMethod?: string;
  paymentAccountNumber?: string;
  paymentAccountName?: string;
  paymentAmount?: number;
  hasVat?: boolean;
  taxRate?: number;
  customerName: string;
  customerPhone?: string;
  customerAddress?: string;
  customerTin?: string;
  customerVrn?: string;
  notes?: string;
  timestamp: string; // Issue Date
  tenantId: string;
  status: 'pending' | 'approved' | 'converted' | 'cancelled';
  validUntil?: string;
  convertedSaleId?: string;
  convertedBranchSaleIds?: string[];
  convertedAt?: string;
  tagline?: string;
  issuingBranchId?: string;
  issuingBranchName?: string;
  serverDocumentId?: string;
  brandingSnapshot?: Record<string, any>;
  deletedAt?: string;
}

export interface PaymentChannel {
  id: string;
  name: string;
  category: 'telco' | 'bank' | 'physical' | 'person';
  provider?: string;
  accountNumber?: string;
  maskedReference?: string;
  paymentMethod?: string;
  currency?: string;
  branchId?: string;
  status?: 'active' | 'inactive' | 'archived';
  isDefault?: boolean;
}

export interface JasperNotificationSettings {
  id: string;
  tenantId: string;
  ownerPhone: string;
  ownerWhatsapp?: string;
  ownerEmail?: string;
  timezone: string;
  enabledModules: string[]; // 'all', 'wholesale', 'pharmacy'
  enableSaleNotifications: boolean;
  enableMorningSummary: boolean;
  enableEndDayProfitLoss: boolean;
  enableEndDayExpenses: boolean;
  enableWeeklySummary: boolean;
  enableMonthlySummary: boolean;
  morningSummaryTime: string; // '07:00'
  endDayReportTime: string; // '21:00'
  weeklySummaryDay: string; // 'Monday'
  monthlySummaryDay: string; // '1'
  enableInApp: boolean;
  enableEmail: boolean;
  enableSms: boolean;
  enableWhatsapp: boolean;
  enablePush: boolean;
}

export interface JasperModuleNotificationSettings {
  id: string;
  tenantId: string;
  moduleName: string;
  receiverName: string;
  receiverRole?: string;
  whatsappNumber: string;
  backupWhatsappNumber?: string;
  emailAddress?: string;
  smsPhoneNumber?: string;
  timezone: string;
  enableInApp: boolean;
  enableWhatsapp: boolean;
  enableEmail: boolean;
  enableSms: boolean;
  enablePush: boolean;
  enableSaleNotifications: boolean;
  enableMorningSummary: boolean;
  enableEndDayProfitLoss: boolean;
  enableEndDayExpenses: boolean;
  enableWeeklySummary: boolean;
  enableMonthlySummary: boolean;
  enableLowStockAlerts: boolean;
  enablePriceAlerts: boolean;
  enableCashAlerts: boolean;
  enableLossWarnings: boolean;
  morningSummaryTime: string;
  endDayReportTime: string;
  weeklySummaryDay: string;
  monthlySummaryDay: string;
  createdAt: string;
  updatedAt: string;
}
export interface JasperNotification {
  /** Validated, tenant-scoped sale details from the existing inbox API. */
  saleDetails?: {
    seller?: string;
    productAmount?: number;
    deliveryAmount?: number;
    total?: number;
    productPaymentMethod?: string;
    deliveryPaymentMethod?: string;
    reference?: string;
    items?: Array<{ name: string; qty: number }>;
    payments?: Array<{ method: string; amount: number }>;
  };
  id: string;
  tenantId: string;
  moduleName: string;
  title: string;
  message: string;
  notificationType: 'sale' | 'report' | 'daily_summary' | 'weekly_summary' | 'monthly_summary' | 'profit_loss_report' | 'expense_report' | 'low_stock' | 'price_alert' | 'cash_alert' | 'stock_alert' | 'system_alert';
  reportPeriodStart?: string;
  reportPeriodEnd?: string;
  deliveryChannel: string;
  status: 'pending' | 'sent' | 'failed' | 'pending_configuration';
  isRead: boolean;
  relatedReportId?: string;
  createdAt: string;
  sentAt?: string;
}

export interface JasperScheduledReport {
  id: string;
  tenantId: string;
  reportType: 'daily_summary' | 'profit_loss' | 'expenses' | 'weekly_summary' | 'monthly_summary';
  moduleScope: string;
  periodStart: string;
  periodEnd: string;
  summaryDataJson: string;
  status: 'pending' | 'sent' | 'failed';
  createdAt: string;
  sentAt?: string;
}

export interface LedgerEntry {
  id: string;
  tenantId: string;
  channelId: string;
  amount: number;
  entryType: 'debit' | 'credit';
  sourceType: 'POS_CHECKOUT' | 'DELIVERY_COLLECTION' | 'PURCHASE_PAYMENT' | 'SETTLE_TILL_DEPOSIT' | 'EXPENSE_WITHDRAWAL' | 'INITIAL_BALANCE';
  description: string;
  timestamp: string;
  referenceId?: string;
  counterPartyChannelId?: string;
  receiptFile?: string;
  muamalaFile?: string;
  // Metadata from the authoritative normalized treasury journal lines.
  branchId?: string;
  journalId?: string;
  journalType?: string;
  journalSourceType?: string;
  /** Whether treasury movement involves external cash, not bank-to-bank transfer. */
  externalCashFlow?: boolean;
  balanceAfter?: number;
  currency?: string;
}


