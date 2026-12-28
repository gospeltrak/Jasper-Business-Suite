import { RealtimeChannel } from '@supabase/supabase-js';
import { Branch, BranchStaffAssignment, BranchStock, Delivery, Expense, Product, Purchase, SystemSettings } from '../../types';
import { getSecureDataBridgeClient } from '../dataBridge/secureDataBridge';
import { getProductPayloadQualityScore, isProductPayloadDestructiveShrink, isProductPayloadQualityDowngrade } from './dataSafety';
import {
  mergeProductsForSync,
  mergeProductTombstones,
  readLocalProductTombstones,
  writeLocalProductTombstones,
} from '../../modules/products/utils/productSync';
import { mergeRecordsById } from './recordSync';
import { mergeSettingsForSync } from './settingsSync';
import {
  extractPayloadSaleTombstones,
  mergeSalesForSync,
  mergeSaleTombstones,
  readLocalSaleTombstones,
  writeLocalSaleTombstones,
  type SaleTombstones,
} from '../../modules/sales/utils/saleSync';
import { canWriteBusinessDataOnline, warnOfflineWriteBlocked } from './onlineOnly';
import type { ManualStockAudit } from '../../modules/products/utils/manualStockAdjustment';

// ─── Types ─────────────────────────────────────────────────────────────────

export interface TenantWorkspace {
  businessStorage?: 'normalized';
  branches?: Branch[];
  branchStocks?: BranchStock[];
  branchStaffAssignments?: BranchStaffAssignment[];
  products: Product[];
  sales: any[];
  expenses: Expense[];
  settings: SystemSettings;
  deliveries: Delivery[];
  pendingDeliveryNotes: any[];
  purchases: Purchase[];
  productTombstones?: Record<string, string>;
  saleTombstones?: SaleTombstones;
}

// ─── Runtime state helpers ──────────────────────────────────────────────────

const runtimeWorkspaces = new Map<string, TenantWorkspace>();
const runtimeProductsUpdatedAt = new Map<string, string>();
const workspaceSaveQueue = new Map<string, Promise<boolean>>();
const settingsSaveQueue = new Map<string, Promise<boolean>>();
const AUTO_SAVE_DELAY_MS = 1000;

type PendingWorkspaceAutoSave = {
  workspace: TenantWorkspace;
  options: SaveTenantWorkspaceOptions;
  timer: ReturnType<typeof setTimeout>;
  promise: Promise<boolean>;
  resolve: (saved: boolean) => void;
};

const pendingWorkspaceAutoSaves = new Map<string, PendingWorkspaceAutoSave>();

type SaveTenantWorkspaceOptions = {
  allowSettingsWrite?: boolean;
};

type PaginatedWorkspaceCollection = 'sales' | 'expenses' | 'deliveries' | 'purchases';

type WorkspacePageCursor = {
  timestamp: string;
  id: string;
};

type WorkspacePage = {
  collection: PaginatedWorkspaceCollection;
  records: any[];
  hasMore: boolean;
  nextCursor: WorkspacePageCursor | null;
  readSource: 'normalized' | 'legacy_fallback';
  fallbackRequired: boolean;
};

const PAGINATED_WORKSPACE_COLLECTIONS: PaginatedWorkspaceCollection[] = [
  'sales',
  'expenses',
  'deliveries',
  'purchases',
];
const WORKSPACE_PAGE_SIZE = 200;
const WORKSPACE_PAGE_CONCURRENCY = 2;
const incompleteNormalizedLedgers = new Set<string>();
export const hasIncompleteTenantWorkspace = (tenantId: string) => incompleteNormalizedLedgers.has(tenantId);

const waitForRetry = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
// Retry only transport outages/statement cancellations. Authorization, validation,
// barcode uniqueness and other non-transient business failures must stay errors.
const isTransientWorkspaceError = (error: any, status?: number): boolean => {
  const code = String(error?.code || '');
  return ['57014', '55P03', '40P01', '40001', 'PGRST000', 'PGRST001', 'PGRST002'].includes(code)
    || (!code && ([0, 502, 503, 504].includes(Number(status))
      || /failed to fetch|network error|network request failed|timeout|timed out/i.test(String(error?.message || error || ''))));
};

export const readCachedWorkspace = (tenantId: string): TenantWorkspace | null => {
  return runtimeWorkspaces.get(tenantId) || null;
};

const cacheWorkspace = (tenantId: string, workspace: TenantWorkspace) => {
  runtimeWorkspaces.set(tenantId, workspace);
};

// Reuse one Map across all pages. Rebuilding a Map of every earlier page
// for each new batch is quadratic and freezes large-tenant workspaces.
const mergePageRecords = (target: Map<string, any>, incoming: any[]): void => {
  for (const record of incoming) {
    const id = String(record?.id || '').trim();
    const key = id || `anonymous:${JSON.stringify(record)}`;
    target.set(key, record);
  }
};

const loadNormalizedWorkspaceLedgers = async (client: any): Promise<Partial<TenantWorkspace> | null> => {
  const recordMaps: Record<PaginatedWorkspaceCollection, Map<string, any>> = {
    sales: new Map(),
    expenses: new Map(),
    deliveries: new Map(),
    purchases: new Map(),
  };
  const cursors: Partial<Record<PaginatedWorkspaceCollection, WorkspacePageCursor>> = {};
  let pending = [...PAGINATED_WORKSPACE_COLLECTIONS];

  while (pending.length > 0) {
    // Limit concurrent pages to avoid stampeding the same database connection
    // pool. A failed page retries itself, not all four ledgers/full workspace.
    const pages: Array<WorkspacePage | null> = [];
    for (let offset = 0; offset < pending.length; offset += WORKSPACE_PAGE_CONCURRENCY) {
      const batch = pending.slice(offset, offset + WORKSPACE_PAGE_CONCURRENCY);
      pages.push(...await Promise.all(batch.map(async (collection): Promise<WorkspacePage | null> => {
        const cursor = cursors[collection];
        const args = { p_collection: collection, p_limit: WORKSPACE_PAGE_SIZE,
          p_cursor_timestamp: cursor?.timestamp || null, p_cursor_id: cursor?.id || null };
        let result = await client.rpc('get_current_branch_workspace_page', args);
        if (result.error && isTransientWorkspaceError(result.error, result.status)) {
          await waitForRetry(600);
          result = await client.rpc('get_current_branch_workspace_page', args);
        }
        if (result.error) {
          // Only a missing legacy RPC permits full-workspace compatibility fallback.
          if (['PGRST202','42883'].includes(String(result.error.code || ''))) return null;
          throw new Error(`Unable to load ${collection} history; will retry safely.`);
        }
        return result.data as WorkspacePage;
      })));
    }

    if (pages.some(page => !page || page.fallbackRequired || page.readSource !== 'normalized')) {
      return null;
    }
    if (pages.some((page, index) => page?.collection !== pending[index] || !Array.isArray(page.records))) {
      return null;
    }

    const nextPending: PaginatedWorkspaceCollection[] = [];
    let invalidProgress = false;
    pages.forEach((page, index) => {
      const collection = pending[index];
      if (!page || page.collection !== collection || !Array.isArray(page.records)) return;
      mergePageRecords(recordMaps[collection], page.records);
      if (page.hasMore && page.nextCursor?.timestamp && page.nextCursor?.id) {
        const previousCursor = cursors[collection];
        if (previousCursor?.timestamp === page.nextCursor.timestamp && previousCursor.id === page.nextCursor.id) {
          invalidProgress = true;
          return;
        }
        cursors[collection] = page.nextCursor;
        nextPending.push(collection);
      }
    });
    if (invalidProgress) return null;
    pending = nextPending;
  }

  return {
    sales: Array.from(recordMaps.sales.values()),
    expenses: Array.from(recordMaps.expenses.values()),
    deliveries: Array.from(recordMaps.deliveries.values()),
    purchases: Array.from(recordMaps.purchases.values()),
  };
};

const normalizeWorkspace = (workspace: Partial<TenantWorkspace> | null | undefined): TenantWorkspace | null => {
  if (!workspace) return null;
  return {
    businessStorage: workspace.businessStorage,
    branches:            workspace.branches            || [],
    branchStocks:        workspace.branchStocks        || [],
    branchStaffAssignments: workspace.branchStaffAssignments || [],
    products:            workspace.products            || [],
    sales:               mergeSalesForSync(workspace.sales || [], [], workspace.saleTombstones || {}),
    expenses:            workspace.expenses            || [],
    settings:            workspace.settings            || ({} as SystemSettings),
    deliveries:          workspace.deliveries          || [],
    pendingDeliveryNotes:workspace.pendingDeliveryNotes|| [],
    purchases:           workspace.purchases           || [],
    productTombstones:   workspace.productTombstones   || {},
    saleTombstones:      workspace.saleTombstones      || {},
  };
};

/** Exact semantic JSON equality, not a timestamp-only or hash-based guess. */
export function sameNormalizedWorkspace(incoming: TenantWorkspace, confirmed: TenantWorkspace): boolean {
  const canonical = (value: any): any => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, canonical(value[key])]))
      : value;
  const { businessStorage: _incomingStorage, ...draft } = incoming;
  const { businessStorage: _confirmedStorage, ...saved } = confirmed;
  return JSON.stringify(canonical(draft)) === JSON.stringify(canonical(saved));
}

const scopedArray = (payload: any, tenantId: string): any[] => {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object' && Array.isArray(payload[tenantId])) return payload[tenantId];
  return [];
};


export const markTenantProductsUpdated = (tenantId: string, updatedAt = new Date().toISOString()) => {
  if (!tenantId) return;
  runtimeProductsUpdatedAt.set(tenantId, updatedAt);
};

const isNewerTimestamp = (candidate?: string | null, baseline?: string | null): boolean => {
  if (!candidate) return false;
  if (!baseline) return true;
  const candidateTime = new Date(candidate).getTime();
  const baselineTime = new Date(baseline).getTime();
  return Number.isFinite(candidateTime) && (!Number.isFinite(baselineTime) || candidateTime > baselineTime);
};

export const workspaceHasBusinessData = (workspace: Partial<TenantWorkspace> | null | undefined): boolean => {
  if (!workspace) return false;
  return [
    workspace.products,
    workspace.sales,
    workspace.expenses,
    workspace.deliveries,
    workspace.pendingDeliveryNotes,
    workspace.purchases,
    workspace.branches,
    workspace.branchStocks,
    workspace.branchStaffAssignments,
  ].some((entry) => Array.isArray(entry) && entry.length > 0);
};

type WorkspaceArrayKey =
  | 'products'
  | 'sales'
  | 'expenses'
  | 'deliveries'
  | 'pendingDeliveryNotes'
  | 'purchases'
  | 'branches'
  | 'branchStocks'
  | 'branchStaffAssignments';

const protectedArrayKeys: WorkspaceArrayKey[] = [
  'products',
  'sales',
  'expenses',
  'deliveries',
  'pendingDeliveryNotes',
  'purchases',
  'branches',
  'branchStocks',
  'branchStaffAssignments',
];

const appendMergeWorkspaceKeys: WorkspaceArrayKey[] = [
  'branches',
  'branchStocks',
  'branchStaffAssignments',
  // NOTE: expenses/deliveries/purchases were deliberately NOT added here.
  // mergeRecordsById is a union merge with no deletion tracking (no
  // tombstone set), which is only safe for keys that are effectively
  // add-only. For record types that get deleted-by-omission (an update
  // simply no longer includes the removed record), the union merge
  // resurrects the deleted record from mergeBase — proven by
  // tenantWorkspace.race.test.ts's purchases out-of-order-write test.
];

const countWorkspaceItems = (workspace: Partial<TenantWorkspace> | null | undefined): Record<WorkspaceArrayKey, number> => {
  return protectedArrayKeys.reduce((acc, key) => {
    acc[key] = Array.isArray(workspace?.[key]) ? (workspace?.[key] as any[]).length : 0;
    return acc;
  }, {} as Record<WorkspaceArrayKey, number>);
};

const reconcileProtectedWorkspace = (
  incoming: TenantWorkspace,
  current: TenantWorkspace | null,
): { workspace: TenantWorkspace; protectedKeys: WorkspaceArrayKey[]; shrank: boolean } => {
  if (!current) return { workspace: incoming, protectedKeys: [], shrank: false };

  const merged: TenantWorkspace = { ...incoming };
  const protectedKeys: WorkspaceArrayKey[] = [];
  let shrank = false;

  for (const key of protectedArrayKeys) {
    const incomingItems = Array.isArray(incoming[key]) ? incoming[key] as any[] : [];
    const currentItems = Array.isArray(current[key]) ? current[key] as any[] : [];

    if (currentItems.length > 0 && incomingItems.length === 0) {
      // Incoming is completely empty but DB has data — protect DB data
      (merged as any)[key] = currentItems;
      protectedKeys.push(key);
    } else if (
      key === 'products'
      && (
        isProductPayloadQualityDowngrade(incomingItems, currentItems)
        || isProductPayloadDestructiveShrink(incomingItems, currentItems)
      )
    ) {
      // Product payloads restored from stale caches can have the same count but
      // lose prices, categories, or real names. Keep the richer local/cloud copy.
      (merged as any)[key] = currentItems;
      protectedKeys.push(key);
      shrank = true;
    } else if (incomingItems.length > 0 && incomingItems.length < currentItems.length) {
      // Incoming has some data but fewer than DB — flag as shrunk for backup,
      // but STILL save incoming (user may have deleted items intentionally)
      shrank = true;
    }
    // If incoming has MORE data than DB → user just added items → always save
  }

  return { workspace: merged, protectedKeys, shrank };
};

// ─── Check if Supabase is configured ───────────────────────────────────────

async function getConfiguredClient(): Promise<any | null> {
  try {
    const client: any = await getSecureDataBridgeClient();
    // If URL is placeholder, Supabase isn't configured — return null
    const url = (client as any).supabaseUrl || '';
    if (!url || url.includes('placeholder-url')) return null;
    return client;
  } catch {
    return null;
  }
}

type LegacyWorkspaceMeta = {
  workspace: TenantWorkspace | null;
  updatedAtByKey: Record<string, string>;
};

async function loadLegacyTenantWorkspaceMeta(client: any, tenantId: string): Promise<LegacyWorkspaceMeta> {
  const { data, error } = await client
    .from('tenant_data')
    .select('data_key, payload, updated_at')
    .eq('tenant_id', tenantId)
    .in('data_key', [
      'products', 'products_map',
      'sales', 'sales_map',
      'expenses', 'expenses_map',
      'settings',
      'deliveries', 'deliveries_map',
      'pendingDeliveryNotes', 'pendingDeliveryNotes_map',
      'purchases', 'purchases_map',
      'branches', 'branches_map',
      'branchStocks', 'branchStocks_map',
      'branchStaffAssignments', 'branchStaffAssignments_map'
    ]);

  if (error || !Array.isArray(data) || data.length === 0) {
    return { workspace: null, updatedAtByKey: {} };
  }

  const byKey = new Map<string, any>(data.map((row: any) => [row.data_key, row.payload]));
  const updatedAtByKey = data.reduce((acc: Record<string, string>, row: any) => {
    if (row.data_key && row.updated_at) acc[row.data_key] = row.updated_at;
    return acc;
  }, {});
  const legacy = normalizeWorkspace({
    products: scopedArray(byKey.get('products_map'), tenantId).length ? scopedArray(byKey.get('products_map'), tenantId) : scopedArray(byKey.get('products'), tenantId),
    sales: scopedArray(byKey.get('sales_map'), tenantId).length ? scopedArray(byKey.get('sales_map'), tenantId) : scopedArray(byKey.get('sales'), tenantId),
    expenses: scopedArray(byKey.get('expenses_map'), tenantId).length ? scopedArray(byKey.get('expenses_map'), tenantId) : scopedArray(byKey.get('expenses'), tenantId),
    deliveries: scopedArray(byKey.get('deliveries_map'), tenantId).length ? scopedArray(byKey.get('deliveries_map'), tenantId) : scopedArray(byKey.get('deliveries'), tenantId),
    pendingDeliveryNotes: scopedArray(byKey.get('pendingDeliveryNotes_map'), tenantId).length ? scopedArray(byKey.get('pendingDeliveryNotes_map'), tenantId) : scopedArray(byKey.get('pendingDeliveryNotes'), tenantId),
    purchases: scopedArray(byKey.get('purchases'), tenantId).length ? scopedArray(byKey.get('purchases'), tenantId) : scopedArray(byKey.get('purchases_map'), tenantId),
    branches: scopedArray(byKey.get('branches_map'), tenantId).length ? scopedArray(byKey.get('branches_map'), tenantId) : scopedArray(byKey.get('branches'), tenantId),
    branchStocks: scopedArray(byKey.get('branchStocks_map'), tenantId).length ? scopedArray(byKey.get('branchStocks_map'), tenantId) : scopedArray(byKey.get('branchStocks'), tenantId),
    branchStaffAssignments: scopedArray(byKey.get('branchStaffAssignments_map'), tenantId).length ? scopedArray(byKey.get('branchStaffAssignments_map'), tenantId) : scopedArray(byKey.get('branchStaffAssignments'), tenantId),
    settings: byKey.get('settings') || ({} as SystemSettings),
    saleTombstones: mergeSaleTombstones(
      extractPayloadSaleTombstones(byKey.get('sales'), tenantId),
      extractPayloadSaleTombstones(byKey.get('sales_map'), tenantId),
    ),
  });

  return {
    workspace: legacy && (workspaceHasBusinessData(legacy) || Object.keys(legacy.settings || {}).length > 0) ? legacy : null,
    updatedAtByKey,
  };
}

async function loadLegacyTenantWorkspace(client: any, tenantId: string): Promise<TenantWorkspace | null> {
  const legacy = await loadLegacyTenantWorkspaceMeta(client, tenantId);
  return legacy.workspace;
}

async function saveRemoteWorkspaceBackup(
  client: any,
  tenantId: string,
  workspace: TenantWorkspace,
  reason: string,
): Promise<void> {
  if (!workspaceHasBusinessData(workspace)) return;

  try {
    const counts = countWorkspaceItems(workspace);
    const { error } = await client
      .from('tenant_data')
      .upsert({
        tenant_id: tenantId,
        // Supabase physical backups provide history; this bounded snapshot is
        // only the latest application-level rollback guard.
        data_key: 'workspace_backup_latest',
        payload: {
          reason,
          createdAt: new Date().toISOString(),
          counts,
          workspace,
        },
        updated_at: new Date().toISOString(),
      }, { onConflict: 'tenant_id,data_key' });

    if (error) console.warn('[workspace] remote backup error:', error.message);
  } catch (error: any) {
    console.warn('[workspace] remote backup exception:', error?.message || error);
  }
}

// ─── Load from DB ──────────────────────────────────────────────────────────

type WorkspaceCoreResult = {
  payload: TenantWorkspace;
  // True once payload already contains complete historical ledgers -- no
  // separate paginated fetch is needed (the RPC returned a non-paginated
  // readSource, or we went through the legacy/compatibility path below,
  // which always resolves a complete payload in one query).
  complete: boolean;
};

// Concurrent loads for the same tenant (App.tsx's cache-warming call racing
// Dashboard.tsx's own initial load, a branch switch overlapping an
// in-progress load, etc.) share one request instead of hitting the database
// twice. The same tracking gates writes -- see waitForTenantWorkspaceLoad --
// so a save can never fire while a workspace is still missing its
// just-in-progress historical ledgers.
const inFlightCoreLoads = new Map<string, Promise<WorkspaceCoreResult | null>>();
const inFlightLedgerLoads = new Map<string, Promise<void>>();
const workspaceLoadEpoch = new Map<string, number>();

export async function waitForTenantWorkspaceLoad(tenantId: string): Promise<void> {
  const core = inFlightCoreLoads.get(tenantId);
  if (core) await core.catch(() => null);
  const ledgers = inFlightLedgerLoads.get(tenantId);
  if (ledgers) await ledgers.catch(() => undefined);
}

async function fetchWorkspaceCore(tenantId: string): Promise<WorkspaceCoreResult | null> {
  if (!tenantId) return null;
  // Deliberately does not gate on navigator.onLine: that flag is known to be
  // unreliable (it can report false while the device has a working
  // connection, e.g. after a WiFi/cellular handoff) and this is a read, not
  // a write -- there is no data-safety reason to refuse attempting it. If
  // there truly is no connectivity, the request below fails on its own and
  // is handled by the existing error paths.

  const client = await getConfiguredClient();
  if (!client) return null;

  try {
    if (typeof client.rpc === 'function') {
      let scopedResult = await client.rpc('get_current_branch_workspace_bootstrap_v3');
      const missingV3Rpc = ['PGRST202', '42883'].includes(String(scopedResult.error?.code || ''));
      if (missingV3Rpc) scopedResult = await client.rpc('get_current_branch_workspace_v2');
      const missingV2Rpc = ['PGRST202', '42883'].includes(String(scopedResult.error?.code || ''));
      if (missingV2Rpc) scopedResult = await client.rpc('get_current_branch_workspace');
      if (!scopedResult.error && scopedResult.data?.payload) {
        const payload = scopedResult.data.payload as TenantWorkspace;
        const complete = scopedResult.data.readSource !== 'normalized_paginated';
        if (complete) {
          incompleteNormalizedLedgers.delete(tenantId);
          const scoped = normalizeWorkspace(payload);
          if (!scoped) return null;
          writeLocalSaleTombstones(tenantId, scoped.saleTombstones || {});
          cacheWorkspace(tenantId, scoped);
          return { payload: scoped, complete: true };
        }
        incompleteNormalizedLedgers.add(tenantId);
        return { payload, complete: false };
      }
      const missingRpc = ['PGRST202', '42883'].includes(String(scopedResult.error?.code || ''));
      if (scopedResult.error && !missingRpc) {
        console.warn('[workspace] secure branch load error:', scopedResult.error.message);
        return null;
      }
    }

    // Compatibility path for environments where the security migration has
    // not been applied yet. Once deployed, branch users only receive RPC-
    // filtered payloads and raw table RLS is administrator-only. This path
    // always resolves a complete payload in one query -- no ledger
    // pagination applies here.
    const { data, error } = await client
      .from('tenant_workspaces')
      .select('payload, updated_at')
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (data?.payload?.businessStorage === 'normalized') {
      console.warn('[workspace] normalized read API is unavailable; refusing a metadata-only fallback');
      return null;
    }
    if (error) {
      console.warn('[workspace] load error:', error.message);
      return null;
    }

    if (!data?.payload) {
      const legacy = await loadLegacyTenantWorkspace(client, tenantId);
      if (legacy && workspaceHasBusinessData(legacy)) {
        await client
          .from('tenant_workspaces')
          .upsert(
            { tenant_id: tenantId, payload: legacy, updated_at: new Date().toISOString() },
            { onConflict: 'tenant_id' }
          );
        cacheWorkspace(tenantId, legacy);
        return { payload: legacy, complete: true };
      }
      return null;
    }

    const safe = normalizeWorkspace(data.payload as TenantWorkspace);
    if (!safe) return null;
    writeLocalSaleTombstones(tenantId, safe.saleTombstones || {});
    // Online-only mode: do not push browser-local product cache into the
    // canonical cloud workspace during load. Cloud remains the source of truth.
    if (!workspaceHasBusinessData(safe)) {
      const legacy = await loadLegacyTenantWorkspace(client, tenantId);
      if (legacy && workspaceHasBusinessData(legacy)) {
        await client
          .from('tenant_workspaces')
          .upsert(
            { tenant_id: tenantId, payload: legacy, updated_at: new Date().toISOString() },
            { onConflict: 'tenant_id' }
          );
        cacheWorkspace(tenantId, legacy);
        return { payload: legacy, complete: true };
      }
    }
    const legacyMeta = await loadLegacyTenantWorkspaceMeta(client, tenantId);
    const legacyProductsUpdatedAt = legacyMeta.updatedAtByKey.products_map || legacyMeta.updatedAtByKey.products;
    const legacyProducts = legacyMeta.workspace?.products || [];
    const legacyProductScore = getProductPayloadQualityScore(legacyProducts);
    const workspaceProductScore = getProductPayloadQualityScore(safe.products || []);
    if (
      legacyProducts.length > 0 &&
      legacyProductScore >= workspaceProductScore &&
      isNewerTimestamp(legacyProductsUpdatedAt, data.updated_at)
    ) {
      const reconciled = normalizeWorkspace({
        ...safe,
        products: legacyProducts,
      });
      if (reconciled) {
        await client
          .from('tenant_workspaces')
          .upsert(
            { tenant_id: tenantId, payload: reconciled, updated_at: new Date().toISOString() },
            { onConflict: 'tenant_id' }
          );
        cacheWorkspace(tenantId, reconciled);
        writeLocalSaleTombstones(tenantId, reconciled.saleTombstones || {});
        return { payload: reconciled, complete: true };
      }
    }
    cacheWorkspace(tenantId, safe);
    return { payload: safe, complete: true };
  } catch (e) {
    console.warn('[workspace] load exception:', e);
    return null;
  }
}

async function completeWorkspaceLedgers(tenantId: string, core: WorkspaceCoreResult): Promise<void> {
  if (core.complete) return;
  const loadEpoch = workspaceLoadEpoch.get(tenantId) || 0;
  const productRevisionAtStart = runtimeProductsUpdatedAt.get(tenantId);
  const client = await getConfiguredClient();
  if (!client) return;
  try {
    const ledgers = await loadNormalizedWorkspaceLedgers(client);
    let payload: TenantWorkspace = core.payload;
    if (!ledgers) {
      const fallback = await client.rpc('get_current_branch_workspace_v2');
      if (fallback.error || !fallback.data?.payload) return;
      payload = fallback.data.payload as TenantWorkspace;
    } else {
      payload = { ...payload, ...ledgers };
    }
    const scoped = normalizeWorkspace(payload);
    if (!scoped) return;
    if (loadEpoch !== (workspaceLoadEpoch.get(tenantId) || 0)) return;
    writeLocalSaleTombstones(tenantId, scoped.saleTombstones || {});
    // A foreground product acknowledgement can arrive while pages are loading.
    // Preserve later catalogue and stock instead of overwriting it with core.
    const latest = readCachedWorkspace(tenantId);
    if (latest && runtimeProductsUpdatedAt.get(tenantId) !== productRevisionAtStart) {
      scoped.products = mergeProductsForSync(latest.products, scoped.products, latest.productTombstones);
      scoped.productTombstones = mergeProductTombstones(scoped.productTombstones, latest.productTombstones);
      scoped.branchStocks = mergeRecordsById(latest.branchStocks || [], scoped.branchStocks || []);
    }
    if (loadEpoch !== (workspaceLoadEpoch.get(tenantId) || 0)) return;
    cacheWorkspace(tenantId, scoped);
    incompleteNormalizedLedgers.delete(tenantId);
  } catch (e) {
    console.warn('[workspace] ledger load exception:', e);
  }
}

/**
 * Resolves as soon as the fast "core" payload (settings, products, stock,
 * branches, permissions) is available -- callers that only need to unblock
 * the UI (Dashboard's initial mount) should use this instead of the full
 * loadTenantWorkspace(), which additionally waits for the complete paginated
 * historical ledgers (sales/expenses/deliveries/purchases). Those continue
 * loading in the background; once they land, the runtime cache
 * (readCachedWorkspace) is updated in place -- await
 * waitForTenantWorkspaceLoad(tenantId) and re-read the cache to pick them up.
 */
export function loadTenantWorkspaceCore(tenantId: string): Promise<TenantWorkspace | null> {
  if (!tenantId) return Promise.resolve(null);
  let core = inFlightCoreLoads.get(tenantId);
  if (!core) {
    core = fetchWorkspaceCore(tenantId).finally(() => {
      if (inFlightCoreLoads.get(tenantId) === core) inFlightCoreLoads.delete(tenantId);
    });
    inFlightCoreLoads.set(tenantId, core);
  }
  return core.then(result => {
    if (!result) return null;
    if (!result.complete) {
      let ledgers = inFlightLedgerLoads.get(tenantId);
      if (!ledgers) {
        ledgers = completeWorkspaceLedgers(tenantId, result).finally(() => {
          if (inFlightLedgerLoads.get(tenantId) === ledgers) inFlightLedgerLoads.delete(tenantId);
        });
        inFlightLedgerLoads.set(tenantId, ledgers);
      }
    }
    return result.payload;
  });
}

/**
 * Full workspace load, including complete historical ledgers. Existing
 * callers (realtime refresh, branch switching, retries) keep this contract
 * unchanged; internally it now shares the same in-flight core/ledger
 * tracking as loadTenantWorkspaceCore, so calling both concurrently for the
 * same tenant never issues duplicate requests.
 */
export async function loadTenantWorkspace(tenantId: string): Promise<TenantWorkspace | null> {
  const core = await loadTenantWorkspaceCore(tenantId);
  if (!core) return null;
  await waitForTenantWorkspaceLoad(tenantId);
  if (hasIncompleteTenantWorkspace(tenantId)) return null;
  return readCachedWorkspace(tenantId) || core;
}

// A failed core fetch here is far more often a brief mobile-network blip
// than a real outage -- retrying a couple of times, a moment apart, lets
// that kind of transient failure self-heal before the caller (a branch
// switch) shows the user an error. Bounded and only on the failure path, so
// the normal, successful case is completely unaffected.
const RELOAD_RETRY_ATTEMPTS = 2;
const RELOAD_RETRY_DELAY_MS = 800;
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Reloads branch-scoped workspace data after the active branch changes. */
export async function reloadTenantWorkspace(tenantId: string): Promise<TenantWorkspace | null> {
  if (!tenantId) return null;
  workspaceLoadEpoch.set(tenantId, (workspaceLoadEpoch.get(tenantId) || 0) + 1);
  incompleteNormalizedLedgers.delete(tenantId);
  inFlightCoreLoads.delete(tenantId);
  inFlightLedgerLoads.delete(tenantId);
  let core = await fetchWorkspaceCore(tenantId);
  for (let attempt = 0; !core && attempt < RELOAD_RETRY_ATTEMPTS; attempt++) {
    await delay(RELOAD_RETRY_DELAY_MS);
    inFlightCoreLoads.delete(tenantId);
    core = await fetchWorkspaceCore(tenantId);
  }
  if (!core) return null;
  if (!core.complete) {
    const ledgers = completeWorkspaceLedgers(tenantId, core).finally(() => {
      if (inFlightLedgerLoads.get(tenantId) === ledgers) inFlightLedgerLoads.delete(tenantId);
    });
    inFlightLedgerLoads.set(tenantId, ledgers);
  }
  await waitForTenantWorkspaceLoad(tenantId);
  if (hasIncompleteTenantWorkspace(tenantId)) return null;
  return readCachedWorkspace(tenantId) || core.payload;
}

/** Performs an uncached authoritative core read for post-save verification. */
export async function loadTenantProductFresh(tenantId: string, productId: string): Promise<Product | null> {
  if (!tenantId || !productId) return null;
  const client = await getConfiguredClient();
  if (!client) return null;
  // The normalized endpoint returns only one authorized product, avoiding a
  // full workspace read and the stale-snapshot verification failure.
  if (typeof client.rpc === 'function') {
    const { data, error } = await client.rpc('get_current_branch_product_fresh', {
      p_product_id: productId,
    });
    if (!error) return (data as Product | null) || null;
    if (!['PGRST202', '42883'].includes(String(error.code || ''))) {
      console.warn('[workspace] normalized product readback failed:', error.message);
      return null; // Never silently accept a stale workspace after an RPC failure.
    }
  }
  // Compatibility only until the additive migration reaches all environments.
  const fresh = await fetchWorkspaceCore(tenantId);
  return fresh?.payload.products?.find(product => product.id === productId) || null;
}

// ─── Save to DB ────────────────────────────────────────────────────────────

async function saveTenantWorkspaceNow(
  tenantId: string,
  workspace: TenantWorkspace,
  options: SaveTenantWorkspaceOptions = {},
): Promise<boolean> {
  if (!tenantId) return false;

  if (!canWriteBusinessDataOnline()) {
    warnOfflineWriteBlocked(`saveTenantWorkspace:${tenantId}`);
    return false;
  }

  const client = await getConfiguredClient();
  if (!client) {
    warnOfflineWriteBlocked(`saveTenantWorkspace:no-client:${tenantId}`);
    return false;
  }

  // Start the remote guard while the historical ledgers finish loading. The
  // guard is independent of the local load, so awaiting them sequentially
  // adds a full network round-trip to every foreground save.
  const remoteWorkspacePromise = (async (): Promise<TenantWorkspace | null> => {
    try {
      const scopedRemote = typeof client.rpc === 'function'
        ? await client.rpc('get_current_branch_workspace')
        : null;
      const { data: remoteData, error: remoteError } = scopedRemote && !scopedRemote.error
        ? {
          data: scopedRemote.data?.payload
            ? { payload: scopedRemote.data.payload, updated_at: scopedRemote.data.updatedAt }
            : null,
          error: null,
        }
        : await client
          .from('tenant_workspaces')
          .select('payload, updated_at')
          .eq('tenant_id', tenantId)
          .maybeSingle();
      if (remoteError || !remoteData?.payload) return null;
      return normalizeWorkspace(remoteData.payload as TenantWorkspace);
    } catch (error: any) {
      console.warn('[workspace] remote guard load exception:', error?.message || error);
      return null;
    }
  })();

  // A workspace whose historical ledgers (sales/expenses/deliveries/
  // purchases) are still streaming in from loadTenantWorkspaceCore's
  // background completion has an incomplete local snapshot -- writing it now
  // would risk shrinking those collections on the server. Wait for that
  // load to finish (typically well under a second) before writing.
  await waitForTenantWorkspaceLoad(tenantId);

  try {
    const currentSafe = readCachedWorkspace(tenantId);
    const remoteSafe = await remoteWorkspacePromise;
    if (hasIncompleteTenantWorkspace(tenantId) && !remoteSafe) return false;

    const hasSaleDeletionIntent = Object.keys(workspace.saleTombstones || {}).length > 0;
    if (!workspaceHasBusinessData(workspace) && !hasSaleDeletionIntent) {
      if (workspaceHasBusinessData(currentSafe)) {
        cacheWorkspace(tenantId, currentSafe as TenantWorkspace);
        return false;
      }
      const legacy = await loadLegacyTenantWorkspace(client, tenantId);
      if (legacy && workspaceHasBusinessData(legacy)) {
        cacheWorkspace(tenantId, legacy);
        await client
          .from('tenant_workspaces')
          .upsert(
            { tenant_id: tenantId, payload: legacy, updated_at: new Date().toISOString() },
            { onConflict: 'tenant_id' }
          );
        return true;
      }
    }

    const protection = reconcileProtectedWorkspace(workspace, remoteSafe || currentSafe);
    let workspaceToSave = protection.workspace;
    const mergedTombstones = mergeProductTombstones(
      remoteSafe?.productTombstones,
      currentSafe?.productTombstones,
      workspaceToSave.productTombstones,
      readLocalProductTombstones(tenantId),
    );
    const mergedProducts = mergeProductsForSync(
      workspaceToSave.products || [],
      remoteSafe?.products || currentSafe?.products || [],
      mergedTombstones,
    );
    workspaceToSave = {
      ...workspaceToSave,
      products: mergedProducts,
      productTombstones: mergedTombstones,
    };

    const mergeBase = remoteSafe || currentSafe;
    const mergedSaleTombstones = mergeSaleTombstones(
      remoteSafe?.saleTombstones,
      currentSafe?.saleTombstones,
      workspaceToSave.saleTombstones,
      readLocalSaleTombstones(tenantId),
    );
    workspaceToSave = {
      ...workspaceToSave,
      sales: mergeSalesForSync(
        workspaceToSave.sales,
        mergeBase?.sales || [],
        mergedSaleTombstones,
      ),
      saleTombstones: mergedSaleTombstones,
    };
    if (mergeBase) {
      for (const key of appendMergeWorkspaceKeys) {
        (workspaceToSave as any)[key] = mergeRecordsById(
          (workspaceToSave as any)[key],
          (mergeBase as any)[key],
        );
      }
      workspaceToSave.settings = options.allowSettingsWrite
        ? mergeSettingsForSync(workspaceToSave.settings, mergeBase.settings)
        : mergeBase.settings;
    }

    if (remoteSafe?.businessStorage === 'normalized' && sameNormalizedWorkspace(workspaceToSave, remoteSafe)) {
      cacheWorkspace(tenantId, remoteSafe);
      incompleteNormalizedLedgers.delete(tenantId);
      return true;
    }

    if (protection.protectedKeys.length > 0) {
      console.warn(
        '[workspace] prevented destructive workspace overwrite for:',
        protection.protectedKeys.join(', ')
      );
      const backupSource = remoteSafe || currentSafe;
      if (backupSource) {
        saveRemoteWorkspaceBackup(client, tenantId, backupSource, `prevented-empty-overwrite:${protection.protectedKeys.join(',')}`).catch(() => {});
      }
      cacheWorkspace(tenantId, workspaceToSave);
    } else if (protection.shrank) {
      const backupSource = remoteSafe || currentSafe;
      if (backupSource) saveRemoteWorkspaceBackup(client, tenantId, backupSource, 'pre-shrink-save').catch(() => {});
    }

    let error: any = null;
    if (typeof client.rpc === 'function') {
      const secureSave = await client.rpc('save_current_branch_workspace', {
        p_workspace: workspaceToSave,
      });
      const missingRpc = ['PGRST202', '42883'].includes(String(secureSave.error?.code || ''));
      if (!secureSave.error) {
        error = null;
        // The database may retain a newer product/stock snapshot than this autosave.
        // Cache its committed values so the client does not briefly restore old data.
        const committed = secureSave.data?.payload;
        if (committed?.businessStorage === 'normalized') {
          workspaceToSave.businessStorage = 'normalized';
          workspaceToSave.sales = Array.isArray(committed.sales) ? committed.sales : workspaceToSave.sales;
          workspaceToSave.expenses = Array.isArray(committed.expenses) ? committed.expenses : workspaceToSave.expenses;
          workspaceToSave.deliveries = Array.isArray(committed.deliveries) ? committed.deliveries : workspaceToSave.deliveries;
          workspaceToSave.pendingDeliveryNotes = Array.isArray(committed.pendingDeliveryNotes) ? committed.pendingDeliveryNotes : workspaceToSave.pendingDeliveryNotes;
        }
        if (Array.isArray(committed?.purchases)) {
          workspaceToSave.purchases = mergeRecordsById(committed.purchases, workspaceToSave.purchases);
        }
        if (Array.isArray(committed?.products)) {
          workspaceToSave.products = mergeProductsForSync(committed.products, workspaceToSave.products, mergedTombstones);
        }
        if (Array.isArray(committed?.branchStocks)) {
          workspaceToSave.branchStocks = mergeRecordsById(committed.branchStocks, workspaceToSave.branchStocks);
        }
      } else if (!missingRpc) {
        error = secureSave.error;
      } else {
        const fallback = await client
          .from('tenant_workspaces')
          .upsert(
            { tenant_id: tenantId, payload: workspaceToSave, updated_at: new Date().toISOString() },
            { onConflict: 'tenant_id' }
          );
        error = fallback.error;
      }
    } else {
      const fallback = await client
        .from('tenant_workspaces')
        .upsert(
          { tenant_id: tenantId, payload: workspaceToSave, updated_at: new Date().toISOString() },
          { onConflict: 'tenant_id' }
        );
      error = fallback.error;
    }

    if (error) {
      console.warn('[workspace] save error:', error.message, '| code:', (error as any).code);
      return false;
    }
    // Preserve any legacy pending workspace payloads for manual audit/recovery.
    // Online-only mode must not silently delete local records, even after a
    // successful cloud save.
    writeLocalProductTombstones(tenantId, mergedTombstones);
    writeLocalSaleTombstones(tenantId, mergedSaleTombstones);
    cacheWorkspace(tenantId, workspaceToSave);
    return true;
  } catch (e) {
    console.warn('[workspace] save exception:', (e as any)?.message || e);
    return false;
  }
}

export function saveTenantWorkspace(
  tenantId: string,
  workspace: TenantWorkspace,
  options: SaveTenantWorkspaceOptions = {},
): Promise<boolean> {
  if (!tenantId) return Promise.resolve(false);
  const previous = workspaceSaveQueue.get(tenantId) || Promise.resolve(true);
  const next = previous
    .catch(() => false)
    .then(() => saveTenantWorkspaceNow(tenantId, workspace, options));
  workspaceSaveQueue.set(tenantId, next);
  void next.finally(() => {
    if (workspaceSaveQueue.get(tenantId) === next) workspaceSaveQueue.delete(tenantId);
  });
  return next;
}

const runPendingWorkspaceAutoSave = async (tenantId: string): Promise<boolean> => {
  const pending = pendingWorkspaceAutoSaves.get(tenantId);
  if (!pending) return true;
  clearTimeout(pending.timer);
  pendingWorkspaceAutoSaves.delete(tenantId);
  const saved = await saveTenantWorkspace(tenantId, pending.workspace, pending.options);
  pending.resolve(saved);
  return saved;
};

/**
 * Coalesce high-frequency React state snapshots into one durable workspace
 * save. Explicit transactional callers continue using saveTenantWorkspace().
 */
export function scheduleTenantWorkspaceSave(
  tenantId: string,
  workspace: TenantWorkspace,
  options: SaveTenantWorkspaceOptions = {},
): Promise<boolean> {
  if (!tenantId) return Promise.resolve(false);
  const current = pendingWorkspaceAutoSaves.get(tenantId);
  if (current) {
    clearTimeout(current.timer);
    current.workspace = workspace;
    current.options = options;
    current.timer = setTimeout(() => {
      void runPendingWorkspaceAutoSave(tenantId);
    }, AUTO_SAVE_DELAY_MS);
    return current.promise;
  }

  let resolvePending!: (saved: boolean) => void;
  const promise = new Promise<boolean>((resolve) => {
    resolvePending = resolve;
  });
  const pending: PendingWorkspaceAutoSave = {
    workspace,
    options,
    promise,
    resolve: resolvePending,
    timer: setTimeout(() => {
      void runPendingWorkspaceAutoSave(tenantId);
    }, AUTO_SAVE_DELAY_MS),
  };
  pendingWorkspaceAutoSaves.set(tenantId, pending);
  return promise;
}

async function saveTenantSettingsNow(
  tenantId: string,
  settings: SystemSettings,
): Promise<boolean> {
  if (!tenantId || !canWriteBusinessDataOnline()) {
    warnOfflineWriteBlocked(`saveTenantSettings:${tenantId}`);
    return false;
  }

  const client = await getConfiguredClient();
  if (!client) {
    warnOfflineWriteBlocked(`saveTenantSettings:no-client:${tenantId}`);
    return false;
  }

  try {
    if (typeof client.rpc === 'function') {
      const result = await client.rpc('save_current_tenant_settings', {
        p_settings: settings,
      });
      const missingRpc = ['PGRST202', '42883'].includes(String(result.error?.code || ''));
      if (!result.error) {
        const cached = readCachedWorkspace(tenantId);
        if (cached) {
          cacheWorkspace(tenantId, {
            ...cached,
            settings: (result.data?.settings || settings) as SystemSettings,
          });
        }
        return true;
      }
      if (!missingRpc) {
        console.warn('[workspace] settings save error:', result.error.message);
        return false;
      }
    }

    // Compatibility path while environments are receiving the authoritative
    // settings migration. This path is removed from normal workspace saves by
    // allowSettingsWrite being opt-in.
    const current = readCachedWorkspace(tenantId) || await loadTenantWorkspace(tenantId);
    return saveTenantWorkspace(
      tenantId,
      current ? { ...current, settings } : emptyWorkspace(settings),
      { allowSettingsWrite: true },
    );
  } catch (error: any) {
    console.warn('[workspace] settings save exception:', error?.message || error);
    return false;
  }
}

export function saveTenantSettings(
  tenantId: string,
  settings: SystemSettings,
): Promise<boolean> {
  if (!tenantId) return Promise.resolve(false);
  const previous = settingsSaveQueue.get(tenantId) || Promise.resolve(true);
  const next = previous
    .catch(() => false)
    .then(() => saveTenantSettingsNow(tenantId, settings));
  settingsSaveQueue.set(tenantId, next);
  void next.finally(() => {
    if (settingsSaveQueue.get(tenantId) === next) settingsSaveQueue.delete(tenantId);
  });
  return next;
}

// A product create/edit/delete only ever changes the `products` array, but
// the full saveTenantWorkspace() path round-trips the ENTIRE tenant
// workspace (every sale, purchase, expense, delivery) on every single save --
// confirmed live as the cause of slow product edits, and one that gets worse
// as a tenant's transaction history grows. This calls the narrow
// save_current_branch_products RPC instead, which merges only the products
// array (and tombstones) server-side and never reads or rewrites the other
// ledgers. Queued through the same workspaceSaveQueue as saveTenantWorkspace
// so a products-only save can never race a full workspace save for the same
// tenant.
async function saveTenantProductsOnlyNow(
  tenantId: string,
  products: Product[],
  productTombstones: Record<string, string>,
  branchStocks?: BranchStock[],
  stockAudit?: ManualStockAudit,
): Promise<boolean> {
  if (!canWriteBusinessDataOnline()) {
    warnOfflineWriteBlocked(`saveTenantProductsOnly:${tenantId}`);
    return false;
  }

  const client = await getConfiguredClient();
  if (!client) {
    warnOfflineWriteBlocked(`saveTenantProductsOnly:no-client:${tenantId}`);
    return false;
  }

  try {
    if (typeof client.rpc === 'function') {
      const rpcName = stockAudit ? 'save_current_branch_products_with_adjustment' : 'save_current_branch_products';
      const args = { p_products: products, p_product_tombstones: productTombstones,
        ...(stockAudit ? { p_branch_stocks: branchStocks ?? null, p_adjustment: stockAudit }
          : branchStocks !== undefined ? { p_branch_stocks: branchStocks } : {}) };
      let result: any;
      try { result = await client.rpc(rpcName, args); }
      catch (error) { if (stockAudit || !isTransientWorkspaceError(error)) throw error; result = { error }; }
      // Only ordinary catalogue saves are safe to replay with the exact same IDs.
      // Never blindly replay an audited stock adjustment after an uncertain commit.
      if (!stockAudit && result.error && isTransientWorkspaceError(result.error, result.status)) {
        await waitForRetry(800);
        result = await client.rpc(rpcName, args);
      }
      const missingRpc = ['PGRST202', '42883'].includes(String(result.error?.code || ''));
      if (!result.error) {
        // A 200 without authoritative products is NOT proof of a durable write.
        // Never accept the submitted draft as if it had been committed.
        if (!Array.isArray(result.data?.products)) {
          console.warn('[workspace] products-only save returned no confirmed products');
          return false;
        }
        const cached = readCachedWorkspace(tenantId);
        const mergedProducts = result.data.products as Product[];
        const acknowledged = new Map(mergedProducts.map(product => [product.id, product]));
        // A partial acknowledgement cannot be called a saved variation group.
        // Normal product edits still accept an authoritative newer price/stock.
        if (products.some(product => {
          if (productTombstones[product.id]) return false;
          const row = acknowledged.get(product.id);
          return !row || ((product.isVariationParent || product.variationParentId) && (
            Boolean(row.isVariationParent) !== Boolean(product.isVariationParent)
            || row.variationParentId !== product.variationParentId
            || row.variationLabel !== product.variationLabel
            || row.barcode !== product.barcode));
        })) return false;
        const mergedTombstones = (result.data?.productTombstones || productTombstones) as Record<string, string>;
        cacheWorkspace(tenantId, {
          ...(cached || emptyWorkspace()),
          products: mergedProducts,
          productTombstones: mergedTombstones,
          ...(branchStocks !== undefined ? {
            branchStocks: mergeRecordsById<BranchStock>(
              Array.isArray(result.data?.branchStocks) ? result.data.branchStocks : branchStocks,
              cached?.branchStocks,
            ),
          } : {}),
        });
        return true;
      }
      // A manual stock mutation MUST NOT fall back to an unaudited write.
      if (stockAudit || !missingRpc) {
        console.warn('[workspace] products-only save error:', result.error.message);
        return false;
      }
    }

    // Compatibility fallback for an environment that has not yet received
    // the save_current_branch_products migration: falls back to the full
    // workspace save this narrow path exists to avoid, so product edits
    // never silently stop saving during a rollout window.
    const current = readCachedWorkspace(tenantId) || await loadTenantWorkspace(tenantId) || emptyWorkspace();
    return await saveTenantWorkspaceNow(tenantId, {
      ...current,
      products: mergeProductsForSync(products, current.products, productTombstones),
      productTombstones: { ...(current.productTombstones || {}), ...productTombstones },
      ...(branchStocks !== undefined ? { branchStocks: mergeRecordsById(branchStocks, current.branchStocks) } : {}),
    });
  } catch (error: any) {
    console.warn('[workspace] products-only save exception:', error?.message || error);
    return false;
  }
}

export function saveTenantProductsOnly(
  tenantId: string,
  products: Product[],
  productTombstones: Record<string, string> = {},
  branchStocks?: BranchStock[],
  stockAudit?: ManualStockAudit,
): Promise<boolean> {
  if (!tenantId) return Promise.resolve(false);
  const previous = workspaceSaveQueue.get(tenantId) || Promise.resolve(true);
  const next = previous
    .catch(() => false)
    .then(() => saveTenantProductsOnlyNow(tenantId, products, productTombstones, branchStocks, stockAudit));
  workspaceSaveQueue.set(tenantId, next);
  void next.finally(() => {
    if (workspaceSaveQueue.get(tenantId) === next) workspaceSaveQueue.delete(tenantId);
  });
  return next;
}

// Same narrow-save pattern as saveTenantProductsOnly, for Expenses.
// handleUpdateExpense's only explicit save currently round-trips the whole
// workspace to change one expense row; this calls save_current_branch_expenses
// instead, which touches only the `expenses` key server-side.
async function saveTenantExpensesOnlyNow(
  tenantId: string,
  expenses: Expense[],
  tombstones?: Record<string, string>,
): Promise<boolean> {
  if (!canWriteBusinessDataOnline()) {
    warnOfflineWriteBlocked(`saveTenantExpensesOnly:${tenantId}`);
    return false;
  }
  const client = await getConfiguredClient();
  if (!client) {
    warnOfflineWriteBlocked(`saveTenantExpensesOnly:no-client:${tenantId}`);
    return false;
  }
  try {
    if (typeof client.rpc === 'function') {
      const result = await client.rpc('save_current_branch_expenses', tombstones ? { p_expenses: expenses, p_expense_tombstones: tombstones } : { p_expenses: expenses });
      const missingRpc = ['PGRST202', '42883'].includes(String(result.error?.code || ''));
      if (!result.error) {
        const mergedExpenses = Array.isArray(result.data?.expenses)
          ? result.data.expenses as Expense[]
          : expenses;
        const cached = readCachedWorkspace(tenantId);
        cacheWorkspace(tenantId, { ...(cached || emptyWorkspace()), expenses: mergedExpenses });
        return true;
      }
      if (!missingRpc) {
        console.warn('[workspace] expenses-only save error:', result.error.message);
        return false;
      }
    }
    const current = readCachedWorkspace(tenantId) || await loadTenantWorkspace(tenantId) || emptyWorkspace();
    return await saveTenantWorkspaceNow(tenantId, { ...current, expenses });
  } catch (error: any) {
    console.warn('[workspace] expenses-only save exception:', error?.message || error);
    return false;
  }
}

export function saveTenantExpensesOnly(
  tenantId: string,
  expenses: Expense[],
  tombstones?: Record<string, string>,
): Promise<boolean> {
  if (!tenantId) return Promise.resolve(false);
  const previous = workspaceSaveQueue.get(tenantId) || Promise.resolve(true);
  const next = previous.catch(() => false).then(() => saveTenantExpensesOnlyNow(tenantId, expenses, tombstones));
  workspaceSaveQueue.set(tenantId, next);
  void next.finally(() => {
    if (workspaceSaveQueue.get(tenantId) === next) workspaceSaveQueue.delete(tenantId);
  });
  return next;
}

// Same narrow-save pattern, for Deliveries. handleUpdateDeliveryDetails and
// handleDeleteDelivery each only change the `deliveries` key today; this
// calls save_current_branch_deliveries instead of the full workspace save.
async function saveTenantDeliveriesOnlyNow(
  tenantId: string,
  deliveries: Delivery[],
  tombstones?: Record<string, string>,
): Promise<boolean> {
  if (!canWriteBusinessDataOnline()) {
    warnOfflineWriteBlocked(`saveTenantDeliveriesOnly:${tenantId}`);
    return false;
  }
  const client = await getConfiguredClient();
  if (!client) {
    warnOfflineWriteBlocked(`saveTenantDeliveriesOnly:no-client:${tenantId}`);
    return false;
  }
  try {
    if (typeof client.rpc === 'function') {
      const result = await client.rpc('save_current_branch_deliveries', { p_deliveries: deliveries, p_delivery_tombstones: tombstones || {} });
      const missingRpc = ['PGRST202', '42883'].includes(String(result.error?.code || ''));
      if (!result.error) {
        const mergedDeliveries = Array.isArray(result.data?.deliveries)
          ? result.data.deliveries as Delivery[]
          : deliveries;
        const cached = readCachedWorkspace(tenantId);
        cacheWorkspace(tenantId, { ...(cached || emptyWorkspace()), deliveries: mergedDeliveries });
        return true;
      }
      if (!missingRpc) {
        console.warn('[workspace] deliveries-only save error:', result.error.message);
        return false;
      }
    }
    const current = readCachedWorkspace(tenantId) || await loadTenantWorkspace(tenantId) || emptyWorkspace();
    return await saveTenantWorkspaceNow(tenantId, { ...current, deliveries });
  } catch (error: any) {
    console.warn('[workspace] deliveries-only save exception:', error?.message || error);
    return false;
  }
}

export function saveTenantDeliveriesOnly(
  tenantId: string,
  deliveries: Delivery[],
  tombstones?: Record<string, string>,
): Promise<boolean> {
  if (!tenantId) return Promise.resolve(false);
  const previous = workspaceSaveQueue.get(tenantId) || Promise.resolve(true);
  const next = previous.catch(() => false).then(() => saveTenantDeliveriesOnlyNow(tenantId, deliveries, tombstones));
  workspaceSaveQueue.set(tenantId, next);
  void next.finally(() => {
    if (workspaceSaveQueue.get(tenantId) === next) workspaceSaveQueue.delete(tenantId);
  });
  return next;
}

// Same narrow-save pattern, for Sales. Unlike Expenses/Deliveries, two
// Sales handlers are genuinely atomic with other keys today:
// handleAddSale (and the bulk sales sync save) only ever touch `sales`,
// but handleDeleteSale also restores stock onto `products` and removes
// the sale's linked `deliveries` row in the same save. products/deliveries
// are therefore optional -- omitted means "don't touch that collection",
// matching handleAddSale; provided means "replace it", matching
// handleDeleteSale -- exactly mirroring save_current_branch_sales' RPC
// contract.
async function saveTenantSalesOnlyNow(
  tenantId: string,
  sales: any[],
  saleTombstones: Record<string, string>,
  products?: Product[],
  deliveries?: Delivery[],
): Promise<boolean> {
  if (!canWriteBusinessDataOnline()) {
    warnOfflineWriteBlocked(`saveTenantSalesOnly:${tenantId}`);
    return false;
  }
  const client = await getConfiguredClient();
  if (!client) {
    warnOfflineWriteBlocked(`saveTenantSalesOnly:no-client:${tenantId}`);
    return false;
  }
  try {
    if (typeof client.rpc === 'function') {
      const result = await client.rpc('save_current_branch_sales', {
        p_sales: sales,
        p_sale_tombstones: saleTombstones,
        p_products: products ?? null,
        p_deliveries: deliveries ?? null,
      });
      const missingRpc = ['PGRST202', '42883'].includes(String(result.error?.code || ''));
      if (!result.error) {
        const cached = readCachedWorkspace(tenantId);
        const base = cached || emptyWorkspace();
        cacheWorkspace(tenantId, {
          ...base,
          sales: Array.isArray(result.data?.sales) ? result.data.sales : sales,
          saleTombstones: (result.data?.saleTombstones || saleTombstones) as Record<string, string>,
          products: Array.isArray(result.data?.products) ? result.data.products as Product[] : base.products,
          deliveries: Array.isArray(result.data?.deliveries) ? result.data.deliveries as Delivery[] : base.deliveries,
        });
        return true;
      }
      if (!missingRpc) {
        console.warn('[workspace] sales-only save error:', result.error.message);
        return false;
      }
    }
    const current = readCachedWorkspace(tenantId) || await loadTenantWorkspace(tenantId) || emptyWorkspace();
    return await saveTenantWorkspaceNow(tenantId, {
      ...current,
      sales,
      saleTombstones: { ...(current.saleTombstones || {}), ...saleTombstones },
      ...(products ? { products } : {}),
      ...(deliveries ? { deliveries } : {}),
    });
  } catch (error: any) {
    console.warn('[workspace] sales-only save exception:', error?.message || error);
    return false;
  }
}

/**
 * Cancels a receipt, restores stock, removes its linked delivery and reverses
 * both payment journals in ONE DB transaction. Never fall back to two writes:
 * the old flow could leave a deleted sale after a treasury reversal failure.
 */
export function cancelTenantSaleAtomically(
  tenantId: string,
  saleId: string,
  sales: any[],
  saleTombstones: Record<string, string>,
  products: Product[],
  deliveries: Delivery[],
): Promise<void> {
  const previous = workspaceSaveQueue.get(tenantId) || Promise.resolve(true);
  const task = previous.catch(() => false).then(async () => {
    if (!tenantId || !saleId || !canWriteBusinessDataOnline()) {
      throw new Error('Connect to the internet before cancelling a receipt.');
    }
    const client = await getConfiguredClient();
    if (!client) throw new Error('The receipt cancellation service is unavailable. Check your connection.');
    const { data, error } = await client.rpc('cancel_current_branch_sale', {
      p_sale_id: saleId,
      p_sales: sales,
      p_sale_tombstones: saleTombstones,
      p_products: products,
      p_deliveries: deliveries,
    });
    if (error) {
      const message = String(error.message || '');
      if (message.includes('installments') || message.includes('payment audit history')) {
        throw new Error('This receipt has recorded payments. Use an authorized refund or reversal instead of deleting its payment history.');
      }
      if (message.includes('negative account balance')) {
        throw new Error('Receipt cannot be cancelled: the payment account has insufficient balance to reverse this sale. Review Money & Bank first.');
      }
      if (error.code === '42501') {
        throw new Error('You do not have permission to cancel this receipt or reverse its payment in this branch.');
      }
      if (error.code === 'P0002') {
        throw new Error('This receipt has changed or is already gone. Refresh Sales before trying again.');
      }
      if (['PGRST202', '42883'].includes(String(error.code || ''))) {
        throw new Error('Safe receipt cancellation is unavailable. A system update is required; no sale was removed.');
      }
      console.warn('[workspace] atomic receipt cancellation failed:', error.code || 'unknown');
      throw new Error('Receipt cancellation was not confirmed by the database. Check your connection and refresh Sales before retrying.');
    }
    if (!data || data.status !== 'cancelled' || data.saleId !== saleId) {
      throw new Error('Receipt cancellation was not confirmed. Refresh Sales before retrying.');
    }
    const current = readCachedWorkspace(tenantId) || emptyWorkspace();
    cacheWorkspace(tenantId, {
      ...current,
      sales: Array.isArray(data.sales) ? data.sales : sales,
      saleTombstones: (data.saleTombstones || saleTombstones) as Record<string, string>,
      products: Array.isArray(data.products) ? data.products : products,
      deliveries: Array.isArray(data.deliveries) ? data.deliveries : deliveries,
    });
  });
  const queued = task.then(() => true, () => false);
  workspaceSaveQueue.set(tenantId, queued);
  void queued.finally(() => {
    if (workspaceSaveQueue.get(tenantId) === queued) workspaceSaveQueue.delete(tenantId);
  });
  return task;
}

export function saveTenantSalesOnly(
  tenantId: string,
  sales: any[],
  saleTombstones: Record<string, string> = {},
  products?: Product[],
  deliveries?: Delivery[],
): Promise<boolean> {
  if (!tenantId) return Promise.resolve(false);
  const previous = workspaceSaveQueue.get(tenantId) || Promise.resolve(true);
  const next = previous
    .catch(() => false)
    .then(() => saveTenantSalesOnlyNow(tenantId, sales, saleTombstones, products, deliveries));
  workspaceSaveQueue.set(tenantId, next);
  void next.finally(() => {
    if (workspaceSaveQueue.get(tenantId) === next) workspaceSaveQueue.delete(tenantId);
  });
  return next;
}

/** One transaction posts the treasury debit and settles the purchase. Never fall back to a workspace-only write. */
export function addTenantPurchasePayment(
  tenantId: string,
  purchaseId: string,
  paymentId: string,
  amount: number,
  fundingType: 'registered' | 'external',
  sourceKey?: string,
): Promise<Purchase> {
  const previous = workspaceSaveQueue.get(tenantId) || Promise.resolve();
  const task = previous.catch(() => undefined).then(async () => {
    if (!tenantId || !canWriteBusinessDataOnline()) throw new Error('Connect to the internet to record a payment.');
    const client = await getConfiguredClient();
    if (!client) throw new Error('Payment service is unavailable. Please reconnect.');
    const result = await client.rpc('add_current_branch_purchase_payment', {
      p_purchase_id: purchaseId,
      p_payment_id: paymentId,
      p_amount: amount,
      p_funding_type: fundingType,
      p_source_key: fundingType === 'registered' ? sourceKey : null,
    });
    if (result.error || !result.data?.purchase?.id) {
      if (result.error?.code === '23514') throw new Error('Check the outstanding amount, account balance and account currency. No payment was recorded.');
      if (result.error?.code === '42501') throw new Error('Select the purchase branch and ask the owner to check Purchases and Supplier Bill Payments (Pay-Out) permissions.');
      throw new Error('Payment was not confirmed. Refresh purchase history before trying another payment.');
    }
    const purchase = result.data.purchase as Purchase;
    const base = readCachedWorkspace(tenantId) || emptyWorkspace();
    cacheWorkspace(tenantId, { ...base, purchases: mergeRecordsById([purchase], base.purchases) });
    return purchase;
  });
  const queued = task.then(() => true, () => false);
  workspaceSaveQueue.set(tenantId, queued);
  void queued.finally(() => {
    if (workspaceSaveQueue.get(tenantId) === queued) workspaceSaveQueue.delete(tenantId);
  });
  return task;
}

export type PurchaseStoreTransferResult = {
  status: 'transferred' | 'already_transferred';
  purchase: Purchase;
  products: Product[];
  branchStocks: BranchStock[];
};

/** Atomic server-derived movement. Never fall back to stale absolute stock saves. */
export function sendTenantPurchaseToShop(tenantId: string, purchaseId: string): Promise<PurchaseStoreTransferResult> {
  const previous = workspaceSaveQueue.get(tenantId) || Promise.resolve(true);
  const task = previous.catch(() => false).then(async () => {
    if (!tenantId || !purchaseId || !canWriteBusinessDataOnline()) throw new Error('Connect to the internet to send stock to Shop.');
    const client = await getConfiguredClient();
    if (!client) throw new Error('Stock service is unavailable. Please reconnect.');
    const result = await client.rpc('send_current_branch_purchase_to_shop', { p_purchase_id: purchaseId });
    if (result.error) {
      if (['23514','P0002','42501'].includes(String(result.error.code))) throw new Error(result.error.message || 'No items were moved.');
      throw new Error('Transfer was not confirmed. Retry safely; the same order cannot be sent twice.');
    }
    const data = result.data as PurchaseStoreTransferResult | undefined;
    if (!data || !['transferred','already_transferred'].includes(data.status)
      || data.purchase?.id !== purchaseId || data.purchase.destination !== 'shop' || !data.purchase.storeToShopTransferredAt
      || !Array.isArray(data.products) || !Array.isArray(data.branchStocks)) {
      throw new Error('Transfer was not confirmed. Retry safely; the same order cannot be sent twice.');
    }
    const base = readCachedWorkspace(tenantId) || emptyWorkspace();
    cacheWorkspace(tenantId, {
      ...base,
      purchases: mergeRecordsById([data.purchase], base.purchases),
      products: mergeRecordsById(data.products, base.products),
      branchStocks: mergeRecordsById(data.branchStocks, base.branchStocks || []),
    });
    return data;
  });
  const queued = task.then(() => true, () => false);
  workspaceSaveQueue.set(tenantId, queued);
  void queued.finally(() => {
    if (workspaceSaveQueue.get(tenantId) === queued) workspaceSaveQueue.delete(tenantId);
  });
  return task;
}

// Same narrow-save pattern, for Purchases. handleAddPurchase and
// handleDeletePurchase both adjust `products` (stock received/reversed)
// and `branchStocks` in the same save that adds/removes the purchase;
// handleUpdatePurchases only ever touches `purchases`. products/
// branchStocks are therefore optional, mirroring save_current_branch_purchases'
// RPC contract exactly.
async function saveTenantPurchasesOnlyNow(
  tenantId: string,
  purchases: Purchase[],
  products?: Product[],
  branchStocks?: BranchStock[],
  purchaseTombstones: Record<string, string> = {},
): Promise<boolean> {
  if (!canWriteBusinessDataOnline()) {
    warnOfflineWriteBlocked(`saveTenantPurchasesOnly:${tenantId}`);
    return false;
  }
  const client = await getConfiguredClient();
  if (!client) {
    warnOfflineWriteBlocked(`saveTenantPurchasesOnly:no-client:${tenantId}`);
    return false;
  }
  try {
    if (typeof client.rpc === 'function') {
      const result = await client.rpc('save_current_branch_purchases', {
        p_purchases: purchases,
        // Select the tombstone-aware overload explicitly; three keys are ambiguous.
        p_purchase_tombstones: purchaseTombstones,
        p_products: products ?? null,
        p_branch_stocks: branchStocks ?? null,
      });
      const missingRpc = ['PGRST202', '42883'].includes(String(result.error?.code || ''));
      if (!result.error) {
        const cached = readCachedWorkspace(tenantId);
        const base = cached || emptyWorkspace();
        cacheWorkspace(tenantId, {
          ...base,
          purchases: Array.isArray(result.data?.purchases) ? result.data.purchases as Purchase[] : purchases,
          products: Array.isArray(result.data?.products) ? result.data.products as Product[] : base.products,
          branchStocks: Array.isArray(result.data?.branchStocks)
            ? result.data.branchStocks as BranchStock[]
            : base.branchStocks,
        });
        return true;
      }
      if (!missingRpc) {
        console.warn('[workspace] purchases-only save error:', result.error.message);
        return false;
      }
    }
    const current = readCachedWorkspace(tenantId) || await loadTenantWorkspace(tenantId) || emptyWorkspace();
    return await saveTenantWorkspaceNow(tenantId, {
      ...current,
      purchases,
      ...(products ? { products } : {}),
      ...(branchStocks ? { branchStocks } : {}),
    });
  } catch (error: any) {
    console.warn('[workspace] purchases-only save exception:', error?.message || error);
    return false;
  }
}

export function saveTenantPurchasesOnly(
  tenantId: string,
  purchases: Purchase[],
  products?: Product[],
  branchStocks?: BranchStock[],
  purchaseTombstones: Record<string, string> = {},
): Promise<boolean> {
  if (!tenantId) return Promise.resolve(false);
  const previous = workspaceSaveQueue.get(tenantId) || Promise.resolve(true);
  const next = previous
    .catch(() => false)
    .then(() => saveTenantPurchasesOnlyNow(tenantId, purchases, products, branchStocks, purchaseTombstones));
  workspaceSaveQueue.set(tenantId, next);
  void next.finally(() => {
    if (workspaceSaveQueue.get(tenantId) === next) workspaceSaveQueue.delete(tenantId);
  });
  return next;
}

// ─── Flush pending (called when going online) ──────────────────────────────

export async function flushPendingTenantWorkspace(tenantId: string): Promise<void> {
  if (!tenantId) return;
  await runPendingWorkspaceAutoSave(tenantId);
  const queued = workspaceSaveQueue.get(tenantId);
  if (queued) await queued.catch(() => false);
}

// True while a save for this tenant is still debouncing (pendingWorkspaceAutoSaves),
// queued/in-flight on the network (workspaceSaveQueue), or a settings save (staff
// registration, roles, etc. — saveTenantSettings) is in flight on its own separate
// queue (settingsSaveQueue). Callers that apply incoming remote data (e.g. a
// realtime payload) should skip while this is true — otherwise a write that is
// still in flight can complete after the remote read was taken, and the remote
// payload (missing the not-yet-committed edit) would overwrite the fresher local
// state. Previously this only checked the workspace queues, not settingsSaveQueue —
// a staff member registered via Settings/Staff could be silently wiped from the
// screen once the fixed 10s LOCAL_WORKSPACE_PROTECTION_MS window in Dashboard.tsx
// expired, if the settings save was still in flight (or its write hadn't yet
// become visible to a subsequent read) when a realtime/poll refresh landed.
export function hasPendingTenantWorkspaceSave(tenantId: string): boolean {
  if (!tenantId) return false;
  return pendingWorkspaceAutoSaves.has(tenantId) || workspaceSaveQueue.has(tenantId) || settingsSaveQueue.has(tenantId);
}

// ─── Real-time subscription ─────────────────────────────────────────────────

export async function subscribeToTenantWorkspace(
  tenantId: string,
  onWorkspace: (workspace: TenantWorkspace) => void
): Promise<() => void> {
  const client = await getConfiguredClient();
  if (!client) return () => undefined;

  try {
    let stopped = false;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      if (stopped) return;
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(async () => {
        if (stopped) return;
        if (hasPendingTenantWorkspaceSave(tenantId)) { refresh(); return; }
        const workspace = await reloadTenantWorkspace(tenantId);
        if (!stopped && workspace) onWorkspace(workspace);
      }, 150);
    };
    const channelId = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const channel: RealtimeChannel = client
      .channel(`tenant-workspace:${tenantId}:${channelId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tenant_workspaces', filter: `tenant_id=eq.${tenantId}` },
        // Normalized writes publish a small revision row; fetch only the authorized branch payload.
        () => refresh()
      )
      .subscribe();

    return () => {
      stopped = true;
      clearTimeout(refreshTimer);
      try { client.removeChannel(channel); } catch { /* ignore */ }
    };
  } catch (e) {
    console.warn('[workspace] subscribe exception:', e);
    return () => undefined;
  }
}

// A tenant's business type (retail vs pharmacy) lives on the `tenants` row,
// not inside the workspace payload, so it needs its own lightweight
// subscription -- reuses the same realtime channel/client as the workspace
// subscription above, no polling added.
export async function subscribeToTenantBusinessType(
  tenantId: string,
  onBusinessType: (businessType: string) => void
): Promise<() => void> {
  const client = await getConfiguredClient();
  if (!client) return () => undefined;

  try {
    const channelId = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const channel: RealtimeChannel = client
      .channel(`tenant-business-type:${tenantId}:${channelId}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'tenants', filter: `id=eq.${tenantId}` },
        (event: any) => {
          const businessType = event.new?.business_type;
          if (typeof businessType === 'string' && businessType) {
            onBusinessType(businessType);
          }
        }
      )
      .subscribe();

    return () => {
      try { client.removeChannel(channel); } catch { /* ignore */ }
    };
  } catch (e) {
    console.warn('[workspace] business type subscribe exception:', e);
    return () => undefined;
  }
}

// ─── Initialize empty workspace for new tenants ────────────────────────────

export function emptyWorkspace(settings?: Partial<SystemSettings>): TenantWorkspace {
  return {
    branches: [],
    branchStocks: [],
    branchStaffAssignments: [],
    products: [],
    sales: [],
    expenses: [],
    settings: {
      company: { businessName: '', businessType: '', currency: 'TZS', currencySymbol: 'TSh', country: 'Tanzania', city: '', taxRate: 18, logoUrl: '' },
      business: {
        allowNegativeStock: false,
        defaultUnit: 'pcs',
        requireStockCheck: true,
        autoGenerateBarcode: false,
        paymentModes: [],
        deliveryPaymentModes: [],
        registeredStores: []
      },
      productStore: { showImages: true, compactView: false, categories: [], units: [], brands: [] },
      staffs: [],
      ...(settings || {}),
    } as SystemSettings,
    deliveries: [],
    pendingDeliveryNotes: [],
    purchases: [],
    productTombstones: {},
    saleTombstones: {},
  };
}

export async function initializeNewTenantWorkspace(tenantId: string, settings?: Partial<SystemSettings>): Promise<void> {
  const workspace = emptyWorkspace(settings);
  await saveTenantWorkspace(tenantId, workspace);
}




