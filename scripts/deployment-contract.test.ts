import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { isTenantPackageTabAllowed } from '../src/shared/utils/subscription';
import {
  attachPayloadSaleTombstones,
  extractPayloadSaleTombstones,
  mergeSalesForSync,
  reverseSaleInventory,
} from '../src/modules/sales/utils/saleSync';
import { protectTenantPayload } from '../src/shared/utils/dataSafety';
import type { Product, Sale } from '../src/types';
import { resolveProfileRolePermissions } from '../src/shared/utils/profilePermissions';

const projectRoot = resolve(import.meta.dirname, '..');
const read = (path: string) => readFile(join(projectRoot, path), 'utf8');

test('empty or malformed cloud role permissions fall back to the tenant named role after reload', () => {
  const fullPermissions = {
    pos: { read: true, write: true, edit: true },
    products: { read: true, write: true, edit: true },
    purchases: { read: true, write: true, edit: true },
    suppliers: { read: true, write: true, edit: true },
    expenses: { read: true, write: true, edit: true },
    reportsSalesExpenses: { read: true, write: true, edit: true },
    reportsProfitCogs: { read: true, write: true, edit: true },
    sync: { read: true, write: true, edit: true },
    settings: { read: true, write: true, edit: true },
  };
  assert.equal(resolveProfileRolePermissions(null), undefined);
  assert.equal(resolveProfileRolePermissions({}), undefined);
  // A partial object (missing module keys, e.g. from historical data
  // corruption) is functionally indistinguishable from empty -- every
  // missing module silently denies that module everywhere it's checked.
  // Falling back to the tenant's named role is safer than trusting it.
  assert.equal(
    resolveProfileRolePermissions({ pos: { read: false, write: false, edit: false } }),
    undefined,
  );
  assert.deepEqual(resolveProfileRolePermissions(fullPermissions), fullPermissions);
});

test('staff and custom roles survive stale realtime payloads and database writes', async () => {
  const dashboardSource = await read('src/components/Dashboard.tsx');
  const migrationSource = await read('supabase/migrations/20260822000100_protect_staff_settings_from_stale_writes.sql');
  assert.match(
    dashboardSource,
    /setSystemSettings\(current => normalizeSystemSettings\([\s\S]{0,180}mergeSettingsForSync\(workspace\.settings, current\)/,
  );
  assert.match(migrationSource, /for update/);
  assert.match(migrationSource, /array\['staffs', 'customRoles'\]/);
  assert.match(migrationSource, /v_incoming_sync <= v_existing_sync/);
  assert.match(migrationSource, /v_existing_settings -> v_protected_key/);
});

test('the general branch workspace autosave cannot erase staff with a stale snapshot', async () => {
  const migrationSource = await read('supabase/migrations/20260926000100_protect_staff_settings_in_branch_workspace_save.sql');
  assert.match(migrationSource, /array\['staffs', 'customRoles'\]/);
  assert.match(migrationSource, /v_incoming_sync <= v_existing_sync/);
  assert.match(migrationSource, /v_existing_settings -> v_protected_key/);
  // Both write paths (the admin all_branches full replace, and the
  // branch-scoped replace_branch_json_array merge) must consume the
  // guarded settings, not the raw, possibly-stale caller payload.
  assert.match(migrationSource, /v_next := p_workspace \|\| jsonb_build_object\('settings', v_effective_settings\)/);
  assert.match(migrationSource, /v_effective_settings \|\| jsonb_build_object\(\s*'staffs', private\.replace_branch_json_array\(\s*v_existing_settings -> 'staffs',\s*v_effective_settings -> 'staffs'/);
});

test('a branch switch cannot erase a branch\'s sales/expenses/deliveries/purchases with an incomplete snapshot', async () => {
  const migrationSource = await read('supabase/migrations/20260929000100_protect_branch_ledgers_from_incomplete_autosave.sql');
  // Branch-scoped path: never replace a branch's ledger with an empty
  // incoming snapshot when the database still holds real records for it.
  assert.match(
    migrationSource,
    /v_key in \('sales', 'expenses', 'deliveries', 'pendingDeliveryNotes', 'purchases'\)\s*\n\s*and jsonb_array_length\(private\.filter_branch_json_array\(v_existing -> v_key, v_branch_id, v_key_include_unassigned\)\) > 0\s*\n\s*and jsonb_array_length\(private\.filter_branch_json_array\(p_workspace -> v_key, v_branch_id, v_key_include_unassigned\)\) = 0/,
  );
  assert.match(migrationSource, /continue;/);
  // All_branches admin path: same guard, applied per key since this path
  // has no per-branch scoping to filter through at all.
  assert.match(
    migrationSource,
    /foreach v_key in array array\[\s*\n\s*'products', 'sales', 'expenses', 'deliveries', 'pendingDeliveryNotes', 'purchases'\s*\n\s*\]/,
  );
  assert.match(
    migrationSource,
    /jsonb_array_length\(coalesce\(v_existing -> v_key, '\[\]'::jsonb\)\) > 0\s*\n\s*and jsonb_array_length\(coalesce\(p_workspace -> v_key, '\[\]'::jsonb\)\) = 0/,
  );
});

test('a large-but-not-total branch ledger shrink is logged, not silently accepted or blocked', async () => {
  const migrationSource = await read('supabase/migrations/20260929010000_warn_on_suspicious_branch_ledger_shrink.sql');
  assert.match(migrationSource, /v_incoming_count < \(v_existing_count \* 0\.5\)/);
  assert.match(migrationSource, /raise warning using message = format\(/);
  // Both write paths get the canary, matching the existing empty-vs-
  // non-empty guard's coverage.
  assert.match(migrationSource, /scope=all_branches key=%s existing=%s incoming=%s/);
  assert.match(migrationSource, /branch=%s key=%s existing=%s incoming=%s/);
  // A partial shrink is only ever logged, never used to change v_next --
  // the save must still proceed with the caller's data either way.
  assert.doesNotMatch(migrationSource, /elsif v_existing_count > 0 and v_incoming_count > 0[\s\S]{0,80}continue;/);
});

test('tenant login bootstrap displays only the tenant logo without restoration copy', async () => {
  const dashboardSource = await read('src/components/Dashboard.tsx');
  assert.match(dashboardSource, /function WorkspaceBootstrapScreen\(\)[\s\S]{0,260}const \{ getLogoUrl \} = useTenantLogo\(\)/);
  assert.match(dashboardSource, /src=\{getLogoUrl\(isDark\) \|\| '\/icon-512\.png'\}/);
  assert.doesNotMatch(dashboardSource, /Restoring your menus, roles, products and business records/);
  assert.doesNotMatch(dashboardSource, /Restoring your branch, menus and permissions/);
});

test('tenant package navigation contract remains centralized and correct', () => {
  assert.equal(isTenantPackageTabAllowed('ruby', 'deliveries'), false);
  assert.equal(isTenantPackageTabAllowed('ruby', 'forecasting'), false);
  assert.equal(isTenantPackageTabAllowed('diamond', 'deliveries'), true);
  assert.equal(isTenantPackageTabAllowed('diamond', 'forecasting'), false);
  assert.equal(isTenantPackageTabAllowed('tanzanite', 'forecasting'), true);
  assert.equal(isTenantPackageTabAllowed('tanzanite', 'whitelabel'), true);
});

test('lazy screens recover safely after a deployment changes chunk filenames', async () => {
  const dashboardSource = await read('src/components/Dashboard.tsx');
  const appSource = await read('src/App.tsx');
  const boundarySource = await read('src/shared/components/DashboardScreenErrorBoundary.tsx');
  const lazyLoaderSource = await read('src/shared/utils/lazyWithReload.ts');

  assert.match(dashboardSource, /lazyWithReload\('DashboardCashBank'/);
  assert.match(appSource, /lazyWithReload\('Dashboard'/);
  // A code-update chunk failure must never restart an active sale or form;
  // the cashier decides when to use the explicitly labeled Refresh button.
  assert.match(boundarySource, /Hakuna kujireload au kuhamishwa kiotomatiki/);
  assert.doesNotMatch(boundarySource, /SystemErrorPage status=\{500\}/);
  assert.match(boundarySource, /onClick=\{this\.reloadUpdatedApp\}/);
  assert.match(boundarySource, /window\.location\.reload\(\)/);
  assert.match(lazyLoaderSource, /=> lazy\(importer\)/);
  assert.doesNotMatch(lazyLoaderSource, /window\.setTimeout\(\(\) => window\.location\.reload\(\), 0\)/);
});

test('login always returns to the canonical Jasper landing hub', async () => {
  const appSource = await read('src/App.tsx');
  const loginSource = await read('src/modules/auth/LoginPage.tsx');
  assert.match(appSource, /JASPER_PUBLIC_LANDING_URL\s*=\s*['"]https:\/\/jasper-business-suite\.vercel\.app\/['"]/);
  assert.match(appSource, /JASPER_PUBLIC_LANDING_HOST\s*=\s*new URL\(JASPER_PUBLIC_LANDING_URL\)\.hostname/);
  assert.match(appSource, /const publicLandingUrl = JASPER_PUBLIC_LANDING_URL/);
  assert.match(appSource, /window\.location\.hostname === JASPER_PUBLIC_LANDING_HOST/);
  assert.match(loginSource, /targetUrl\.origin !== window\.location\.origin/);
  assert.match(loginSource, /window\.location\.assign\(targetUrl\.toString\(\)\)/);
  assert.match(loginSource, /onNavigate\(targetUrl\.pathname \|\| '\/'\)/);
  assert.doesNotMatch(appSource, /publicLandingUrl\s*=\s*tenantDomainContext\.baseDomain/);
});

test('optional tenant branding and workspace hydration never block a successful login', async () => {
  const appSource = await read('src/App.tsx');
  const loginHandler = appSource.slice(
    appSource.indexOf('const handleLoginSuccess ='),
    appSource.indexOf('useEffect(() => {', appSource.indexOf('const handleLoginSuccess =')),
  );
  assert.match(loginHandler, /void fetchLogoUrl\(storageTenantId\)/);
  assert.match(loginHandler, /setUser\(authenticatedUser\)/);
  assert.doesNotMatch(loginHandler, /await configureOnlineStorage/);
  assert.doesNotMatch(loginHandler, /await fetchLogoUrl/);
  assert.doesNotMatch(loginHandler, /Promise\.race/);
  assert.doesNotMatch(appSource, /await configureOnlineStorage\(restoredStorageTenantId\)/);
});

test('workspace entry and branch switching stay fast and non-blocking', async () => {
  const appSource = await read('src/App.tsx');
  const splashSource = await read('src/shared/components/JasperSplashScreen.tsx');
  const branchContextSource = await read('src/modules/branches/BranchContext.tsx');
  const dashboardSource = await read('src/components/Dashboard.tsx');

  const markSource = await read('src/shared/components/OrvixSplashMark.tsx');
  assert.match(appSource, /duration=\{splashRequest\.mode === 'tenant' \? 490 : undefined\}/);
  assert.match(appSource, /ready=\{!rendersLanding \|\| landingReady\}/);
  assert.match(appSource, /const navigateTo = commitNavigation;/);
  assert.match(splashSource, /if \(!minimumDone \|\| !ready\) return;/);
  assert.match(markSource, /ORVIX_SPLASH_MS = 740/);
  assert.match(branchContextSource, /branchSnapshotCache/);
  assert.match(branchContextSource, /optimisticSnapshot/);
  assert.match(branchContextSource, /publishBranchContext\(optimisticSnapshot\)/);
  assert.match(dashboardSource, /branchWorkspaceCacheRef/);
  assert.match(dashboardSource, /cachedWorkspace/);
  assert.doesNotMatch(dashboardSource, /Switching branch workspace/);
});

test('branch contact settings are tenant-scoped and non-destructive', async () => {
  const serverSource = await read('server.ts');
  const branchSettingsSource = await read('src/modules/branches/components/DashboardBranchesSettings.tsx');
  const brandingSource = await read('src/shared/utils/businessBranding.ts');
  const salesSource = await read('src/modules/sales/DashboardSalesList.tsx');
  const posSource = await read('src/modules/pos/DashboardPOS.tsx');
  const migrationSource = await read('supabase/migrations/20260824170138_branch_contact_settings.sql');
  assert.match(serverSource, /app\.get\('\/api\/branches\/:branchId\/profile'/);
  assert.match(serverSource, /app\.patch\('\/api\/branches\/:branchId\/profile'/);
  assert.match(serverSource, /update_current_tenant_branch_profile/);
  assert.match(branchSettingsSource, /Address & contacts/);
  assert.match(branchSettingsSource, /Save branch contacts/);
  assert.match(serverSource, /enrichBranchContacts/);
  assert.match(brandingSource, /getActiveBranchAddress/);
  assert.match(brandingSource, /getActiveBranchPhone/);
  assert.match(salesSource, /getActiveBranchAddress\(systemSettings, activeBranch\)/);
  assert.match(posSource, /getActiveBranchPhone\(systemSettings, activeBranch\)/);
  assert.match(migrationSource, /private\.can_write_branch\(v_tenant_id, p_branch_id, 'branches\.manage'\)/);
  assert.match(migrationSource, /where branch\.tenant_id = v_tenant_id[\s\S]*branch\.id = p_branch_id/);
  assert.doesNotMatch(migrationSource, /\b(delete|truncate|drop table)\b/i);
});

test('subscription checkout uses the native plan summary without inline mobile-money fields', async () => {
  const dashboardSource = await read('src/components/Dashboard.tsx');
  const serverSource = await read('server.ts');
  assert.match(dashboardSource, /Choose your plan/);
  assert.match(dashboardSource, /Payment method/);
  // Mobile renders package selection and checkout as distinct steps.
  // Desktop continues presenting both at once, and existing handlers stay.
  assert.match(dashboardSource, /checkoutStep: 'plan' \| 'payment'/);
  assert.match(dashboardSource, /setCheckoutStep\('payment'\)/);
  assert.match(dashboardSource, /setCheckoutStep\('plan'\)/);
  assert.match(dashboardSource, /Continue with \{SUBSCRIPTION_PLANS\[selectedPlanId\]\.name\}/);
  assert.match(dashboardSource, /hidden md:block/);
  assert.match(dashboardSource, /startOnlineSubscriptionPayment\(selectedPlanId/);
  assert.match(dashboardSource, /submitManualActivationRequest\(selectedPlanId\)/);
  // Example payment details are unmistakably marked DEMO, not a live
  // destination. Never silently turn a placeholder into a payable number.
  assert.match(dashboardSource, /Mixx by Yas · Lipa Namba/);
  assert.match(dashboardSource, /Orvix Pos/);
  assert.match(dashboardSource, /Demo only/);
  assert.match(dashboardSource, /Example only — do not pay this number/);
  assert.match(dashboardSource, />000000<\/p>/);
  assert.doesNotMatch(dashboardSource, /Lipa Namba — mfano|>123456</);
  // The checkout has ONE final action, shared by all viewports. Both the
  // visible label and its handler derive from the SAME selected paymentMode.
  const checkout = dashboardSource.slice(dashboardSource.indexOf('{/* Live Premium Subscription upgrade popups */}'), dashboardSource.indexOf('{/* 🔒 Sign Out Confirmation Modal */}'));
  const footerStart = checkout.indexOf('<footer className="subscription-checkout-footer');
  assert.ok(footerStart >= 0, 'final checkout footer must exist');
  const checkoutFooter = checkout.slice(footerStart, checkout.indexOf('</footer>', footerStart));
  assert.equal((checkout.match(/data-testid="subscription-final-payment"/g) || []).length, 1);
  assert.doesNotMatch(checkout, /subscription-desktop-action|subscription-mobile-action/);
  assert.match(checkoutFooter, /data-payment-mode=\{paymentMode\}/);
  assert.match(checkoutFooter, /if \(paymentMode === 'offline'\)/);
  assert.match(checkoutFooter, /manualActivationSubmittedProofId \? 'Request sent' : manualActivationSubmitting \? 'Sending…' : 'Pay'/);
  assert.match(checkoutFooter, /onlinePaymentSubmitting \? 'Opening checkout…' : 'Pay'/);
  assert.match(checkoutFooter, /void submitManualActivationRequest\(selectedPlanId\)/);
  assert.match(checkoutFooter, /void startOnlineSubscriptionPayment\(selectedPlanId\)/);
  assert.match(checkoutFooter, /manualActivationSubmittedProofId/);
  assert.doesNotMatch(checkoutFooter, /manualActivationMessage \: onlinePaymentMessage/);
  assert.doesNotMatch(checkoutFooter, /role="status"/);
  assert.match(dashboardSource, /compressPaymentReceipt\(manualActivationReceipt, 14 \* 1024\)/);
  assert.match(dashboardSource, /Your request is being processed\./);
  assert.doesNotMatch(dashboardSource, /contact Orvix Deployments using the WhatsApp button below/);
  assert.match(dashboardSource, /if \(!manualActivationReceipt\) \{[\s\S]*?Attach a payment receipt image before submitting/);
  // A failed online payment may show offline as an option, but cannot switch
  // the user's chosen payment method without a selection.
  assert.doesNotMatch(checkoutFooter, /setPaymentMode\('offline'\)/);
  // Plan cards: no generated-looking gem/crown/sparkle illustrations or
  // large mint background for selected plans, only a slim brand border.
  assert.doesNotMatch(checkout, /<PlanIcon/);
  assert.match(checkout, /border-emerald-600 shadow-\[0_0_0_1px/);
  assert.doesNotMatch(checkout, /bg-\[#eefbf5\]/);
  assert.match(dashboardSource, /checkoutStep === 'plan' \? 'h-auto' : 'h-\[92dvh\]'/);
  const checkoutStyles = await read('src/index.css');
  assert.match(checkoutStyles, /#dashboard-scaffold \.subscription-checkout-footer \{[\s\S]*?display: block/);
  assert.match(dashboardSource, /Order summary/);
  // Pay offline still shows the actual plan amount. The Lipa Namba is explicitly
  // a non-payable example. Accessibility feedback and receipts are essential.
  assert.match(dashboardSource, /Amount due · monthly/);
  assert.match(dashboardSource, /Selected package/);
  assert.match(dashboardSource, /aria-live="polite"/);
  assert.match(dashboardSource, /aria-describedby="receipt-upload-hint"/);
  assert.match(dashboardSource, /accept="image\/png,image\/jpeg,image\/webp"/);
  assert.match(dashboardSource, /Secure payment\. Access activates after payment confirmation\./);
  assert.match(dashboardSource, /Need help\? Contact deployments/);
  assert.doesNotMatch(dashboardSource, /Secure mobile-money checkout/);
  assert.doesNotMatch(dashboardSource, /subscriptionPaymentProvider/);
  assert.doesNotMatch(dashboardSource, /subscriptionPaymentPhone/);
  assert.doesNotMatch(serverSource, /Choose a supported mobile-money provider/);
  assert.doesNotMatch(serverSource, /Enter a valid mobile-money phone number/);
});

test('critical sale actions remain wired to visible controls', async () => {
  const salesSource = await read('src/modules/sales/DashboardSalesList.tsx');
  const dashboardSource = await read('src/components/Dashboard.tsx');
  for (const action of [
    'Payment In',
    'Payments Log',
    'View Sale',
    'Edit Sale',
    'POS Receipt',
    'Send via WhatsApp',
    'Cancel Receipt',
    'Record as Sale',
  ]) {
    assert.match(salesSource, new RegExp(action), `Missing sale action: ${action}`);
  }
  assert.match(salesSource, /setSaleToDelete\(sale\)/);
  assert.match(salesSource, /setEditingSale\(sale\)/);
  assert.match(salesSource, /setViewPaymentsOpen\(true\)/);
  assert.doesNotMatch(salesSource, />\s*Thermal Receipt\s*</);
  assert.match(dashboardSource, /saveData\(\s*(?:activeTenant\.id|tid|tenantId),\s*'sales_map'/);
});

test('expired Tanzanite tenants save quotes through the standard tenant document flow', async () => {
  const salesSource = await read('src/modules/sales/DashboardSalesList.tsx');
  assert.match(
    salesSource,
    /const canUseCrossBranchDocuments = activePlanId === 'tanzanite' && !subscriptionStatus\?\.isExpired/,
  );
  // effectiveUseCrossBranch additionally falls back to the standard flow
  // when a staff member lacks the owner-only consolidated-branches
  // permission (crossBranchSourcesError), not just when the plan itself
  // doesn't qualify.
  assert.match(
    salesSource,
    /const effectiveUseCrossBranch = canUseCrossBranchDocuments && !crossBranchSourcesError/,
  );
  assert.match(salesSource, /if \(!effectiveUseCrossBranch\) \{[\s\S]*setDocuments/);
});

test('commercial document product search follows the active branch and recognizes location stock', async () => {
  const salesSource = await read('src/modules/sales/DashboardSalesList.tsx');
  const migrationSource = await read('supabase/migrations/20260824095954_fix_cross_branch_invoice_product_sources.sql');

  assert.match(salesSource, /setNewDocIssuingBranchId\(preferredBranch\?\.id \|\| ''\)/);
  assert.match(salesSource, /setDocWizardSourceBranchId\(preferredBranch\?\.id \|\| ''\)/);
  // The selected branch still uses the authoritative catalogue, but only sellable SKUs.
  assert.match(salesSource, /const sellableProducts = products\.filter\(product => !product\.isVariationParent\)/);
  assert.match(salesSource, /docWizardSourceBranchId === activeBranchId\) return sellableProducts/);
  assert.match(migrationSource, /create or replace function public\.list_cross_branch_document_sources\(\)/);
  assert.match(migrationSource, /coalesce\(stock\.shop_stock_qty, 0\) \+ coalesce\(stock\.store_stock_qty, 0\)/);
  assert.match(migrationSource, /where stock\.tenant_id = v_tenant_id/);
  assert.match(migrationSource, /grant execute on function public\.list_cross_branch_document_sources\(\) to authenticated/);
});

test('header uses active business profile and has no decorative workspace search box', async () => {
  const dashboardSource = await read('src/components/Dashboard.tsx');
  const branchContextSource = await read('src/modules/branches/BranchContext.tsx');
  assert.match(dashboardSource, /const businessDisplayName = branchContextBusinessName/);
  assert.match(dashboardSource, /branchContextBusinessName[\s\S]{0,100}activeBranchBusinessName[\s\S]{0,100}activeProfileBusinessName/);
  assert.match(dashboardSource, /useOptionalBranchContext/);
  assert.match(dashboardSource, /setDatabaseBusinessName\(String\(syncedSettings\.business\?\.businessName/);
  assert.match(dashboardSource, /<BranchProvider\s+tenantKey=/);
  assert.match(dashboardSource, /jasper_branch_context_changed/);
  assert.match(branchContextSource, /loadBranchWorkspace\(controller\.signal\)/);
  assert.match(branchContextSource, /jasper_branch_context_changed/);
  assert.doesNotMatch(dashboardSource, /placeholder="Search workspace\.\.\."/);
  assert.doesNotMatch(dashboardSource, /const businessDisplayName[\s\S]{0,240}activeTenant\.name/);
});

test('branch bootstrap uses one authenticated HTTP request and one directory calculation', async () => {
  const branchApiSource = await read('src/modules/branches/branchApi.ts');
  const serverSource = await read('server.ts');
  const migrationSource = await read('supabase/migrations/20260729000200_branch_bootstrap_rpc.sql');
  assert.match(branchApiSource, /requestBranchApi<BranchWorkspaceSnapshot>\('\/api\/branches\/bootstrap'/);
  assert.doesNotMatch(branchApiSource, /Promise\.all\(\[\s*requestBranchApi/);
  assert.match(serverSource, /app\.get\('\/api\/branches\/bootstrap'/);
  assert.match(migrationSource, /get_current_branch_bootstrap/);
  assert.match(migrationSource, /v_context := public\.get_current_branch_context\(\)/);
  assert.doesNotMatch(migrationSource, /list_current_user_branches\(\)/);
});

test('workspace sync uses realtime with a low-frequency recovery poll and coalesced autosaves', async () => {
  const dashboardSource = await read('src/components/Dashboard.tsx');
  const workspaceSource = await read('src/shared/utils/tenantWorkspace.ts');
  assert.match(dashboardSource, /scheduleTenantWorkspaceSave\(activeTenant\.id, workspace\)/);
  assert.match(dashboardSource, /MIN_RECOVERY_REFRESH_MS = 3 \* 60 \* 1000/);
  assert.match(dashboardSource, /5 \* 60 \* 1000/);
  assert.match(dashboardSource, /if \(!force && Date\.now\(\) - lastFullRefreshAt < MIN_RECOVERY_REFRESH_MS\) return/);
  assert.match(dashboardSource, /const handleFocus = \(\) => \{[\s\S]{0,210}refreshWorkspaceFromDatabase\(\)/);
  assert.doesNotMatch(dashboardSource, /setInterval\(refreshWorkspaceFromDatabase,\s*5000\)/);
  assert.match(workspaceSource, /AUTO_SAVE_DELAY_MS = 1000/);
  assert.match(workspaceSource, /pendingWorkspaceAutoSaves/);
  assert.match(workspaceSource, /await runPendingWorkspaceAutoSave\(tenantId\)/);
});

test('legacy hydration excludes backups and protected saves reuse one guard read', async () => {
  const syncSource = await read('src/shared/utils/dbSync.ts');
  const storageSource = await read('src/shared/utils/onlineStorage.ts');
  const migrationSource = await read('supabase/migrations/20260729000300_runtime_load_indexes_rls.sql');
  assert.match(syncSource, /\.not\('data_key', 'like', 'workspace_backup_%'\)/);
  assert.match(syncSource, /\.not\('data_key', 'like', 'data_backup_%'\)/);
  assert.match(syncSource, /data_backup_latest_\$\{dataKey\}/);
  assert.match(await read('src/shared/utils/tenantWorkspace.ts'), /data_key: 'workspace_backup_latest'/);
  assert.doesNotMatch(syncSource, /data_backup_\$\{dataKey\}_\$\{stamp\}/);
  assert.doesNotMatch(syncSource, /const \{ data: remoteData, error: remoteError \}/);
  assert.match(storageSource, /PERSIST_DEBOUNCE_MS = 1000/);
  assert.match(storageSource, /serialized === lastPersistedSnapshot/);
  assert.match(migrationSource, /branches_directory_active_idx/);
  assert.match(migrationSource, /replica identity default/);
  assert.match(migrationSource, /tenant_id = \(select private\.current_tenant_id\(\)\)/);
});

test('Super Admin overview deduplicates requests and never amplifies backend outages', async () => {
  const source = await read('src/modules/platform-admin/utils/superAdminData.ts');
  assert.match(source, /OVERVIEW_CACHE_TTL_MS = 10_000/);
  assert.match(source, /if \(overviewRequest\) return overviewRequest/);
  assert.match(source, /if \(status !== 401 && status !== 403\) throw apiError/);
  assert.match(source, /AbortSignal\.timeout\(API_REQUEST_TIMEOUT_MS\)/);
  assert.doesNotMatch(source, /client\.from\('user_sessions'\)\.select\('\*'\)\.order\('last_activity_at', \{ ascending: false \}\),/);
});

test('sale tombstones prevent stale database records from reappearing', () => {
  const deletedAt = '2026-07-27T10:00:00.000Z';
  const staleSale = {
    id: 'sale-1',
    tenantId: 'tenant-a',
    timestamp: '2026-07-26T10:00:00.000Z',
    syncUpdatedAt: '2026-07-26T10:00:00.000Z',
    items: [],
    total: 100,
    tax: 0,
    paymentMethod: 'Cash',
    reference: 'A-1',
    syncStatus: 'synced',
    cashierName: 'Cashier',
  } as Sale;
  const payload = attachPayloadSaleTombstones(
    { 'tenant-a': [] as Sale[] },
    'tenant-a',
    { 'sale-1': deletedAt },
  );
  assert.deepEqual(extractPayloadSaleTombstones(payload, 'tenant-a'), { 'sale-1': deletedAt });
  assert.deepEqual(mergeSalesForSync([], [staleSale], { 'sale-1': deletedAt }), []);

  const protectedResult = protectTenantPayload(
    'tenant-a',
    'sales_map',
    payload,
    { 'tenant-a': [staleSale] },
  );
  assert.deepEqual((protectedResult.payload as any)['tenant-a'], []);
  assert.equal(protectedResult.blockedEmptyOverwrite, false);
});

test('sale tombstones remain authoritative across refresh, realtime, and later cloud timestamps', () => {
  const tombstones = { 'sale-deleted': '2026-07-27T10:00:00.000Z' };
  const resurrectedByRealtime = {
    id: 'sale-deleted',
    tenantId: 'tenant-a',
    timestamp: '2026-07-26T10:00:00.000Z',
    syncUpdatedAt: '2026-07-27T10:05:00.000Z',
    items: [],
    total: 100,
    tax: 0,
    paymentMethod: 'Cash',
    reference: 'A-2',
    syncStatus: 'synced',
    cashierName: 'Cashier',
  } as Sale;
  const legitimateSale = {
    ...resurrectedByRealtime,
    id: 'sale-legitimate',
    reference: 'A-3',
  } as Sale;

  assert.deepEqual(
    mergeSalesForSync([], [resurrectedByRealtime, legitimateSale], tombstones),
    [legitimateSale],
  );
  assert.deepEqual(
    mergeSalesForSync([resurrectedByRealtime, legitimateSale], [], tombstones),
    [legitimateSale],
  );
});

test('sale deletion inventory reversal restores exact base and batch quantities', () => {
  const product = {
    id: 'product-1',
    name: 'Measured product',
    sku: 'SKU-1',
    barcode: '1001',
    category: 'General',
    costPrice: 10,
    sellingPrice: 20,
    stockQty: 8,
    shopStockQty: 5,
    storeStockQty: 3,
    alertQty: 1,
    batches: [{
      id: 'batch-1',
      productId: 'product-1',
      batchNumber: 'B-1',
      purchaseDate: '2026-07-01',
      quantityPurchased: 10,
      quantityRemaining: 1,
      quantityPurchasedBase: 10,
      quantityRemainingBase: 1,
      buyingPrice: 10,
      status: 'active',
      createdBy: 'user-1',
      createdAt: '2026-07-01T00:00:00.000Z',
    }],
  } as Product;
  const sale = {
    id: 'sale-1',
    tenantId: 'tenant-a',
    timestamp: '2026-07-27T09:00:00.000Z',
    items: [{
      productId: 'product-1',
      productName: 'Measured product',
      qty: 1,
      price: 20,
      discount: 0,
      baseQuantityDeducted: 2.5,
      batchesUsed: [{
        batchId: 'batch-1',
        batchNumber: 'B-1',
        qty: 2.5,
        baseQty: 2.5,
        buyingPrice: 10,
      }],
    }],
    total: 20,
    tax: 0,
    paymentMethod: 'Cash',
    reference: 'A-1',
    syncStatus: 'synced',
    cashierName: 'Cashier',
  } as Sale;

  const [restored] = reverseSaleInventory(sale, [product], '2026-07-27T10:00:00.000Z');
  assert.equal(restored.shopStockQty, 7.5);
  assert.equal(restored.stockQty, 10.5);
  assert.equal(restored.batches?.[0].quantityRemaining, 3.5);
  assert.equal(restored.batches?.[0].quantityRemainingBase, 3.5);
});

test('receipt cancellation is tenant scoped, atomic with treasury and idempotent on rapid taps', async () => {
  const dashboardSource = await read('src/components/Dashboard.tsx');
  const salesSource = await read('src/modules/sales/DashboardSalesList.tsx');
  const workspaceSource = await read('src/shared/utils/tenantWorkspace.ts');
  const migration = await read('supabase/migrations/20261102005500_atomic_cancel_receipt_and_treasury.sql');
  const cancelHandler = dashboardSource.slice(
    dashboardSource.indexOf('  const handleDeleteSale = async'),
    dashboardSource.indexOf('  const handleSendToDeliveryNote ='),
  );
  assert.match(cancelHandler, /saleHasTenantConflict\(sale,\s*persistedSale,\s*tenantId\)/);
  assert.match(cancelHandler, /recordBelongsToActiveBranch\(persistedSale, activeBranchSelection\)/);
  assert.match(cancelHandler, /reverseSaleInventory\(persistedSale,\s*currentProducts/);
  assert.match(cancelHandler, /filter\(delivery => delivery\.saleId !== sale\.id\)/);
  assert.match(cancelHandler, /await cancelTenantSaleAtomically\(/);
  assert.match(cancelHandler, /markLocalSaleTombstone\(tenantId, sale\.id/);
  assert.doesNotMatch(cancelHandler, /reverseTreasuryEntry\(/);
  assert.doesNotMatch(cancelHandler, /await saveTenantSalesOnly\(/);
  assert.match(workspaceSource, /client\.rpc\('cancel_current_branch_sale'/);
  assert.match(workspaceSource, /workspaceSaveQueue\.set\(tenantId, queued\)/);
  assert.match(workspaceSource, /if \(!data \|\| data\.status !== 'cancelled'/);
  assert.match(salesSource, /await onDeleteSale\(saleToDelete\)/);
  assert.match(salesSource, /deletingSaleInFlightRef\.current = true/);
  assert.match(salesSource, /setDeleteSaleError\(error\?\.message/);
  assert.match(salesSource, /Cancelling…/);
  assert.match(migration, /create or replace function public\.cancel_current_branch_sale\(/i);
  assert.match(migration, /perform 1 from public\.tenant_workspaces where tenant_id=v_tenant for update/);
  assert.match(migration, /v_saved:=public\.save_current_branch_sales\(/);
  assert.match(migration, /j\.reversal_of_journal_id=v_journal::uuid/);
  assert.match(migration, /public\.reverse_current_tenant_treasury_journal\(/);
  assert.match(migration, /d\.value->>'saleId'=p_sale_id/); // database targets linked deliveries only
  assert.match(migration, /grant execute on function public\.cancel_current_branch_sale\(text,jsonb,jsonb,jsonb,jsonb\) to authenticated/);
  assert.doesNotMatch(migration, /\b(?:delete from|truncate table|drop table)\b/i);
});

test('delivery notes load tenant-scoped source records without manual item editing', async () => {
  const dashboardSource = await read('src/components/Dashboard.tsx');
  const deliverySource = await read('src/modules/deliveries/DashboardDeliveries.tsx');
  assert.match(dashboardSource, /deliveries=\{activeDeliveries\}/);
  assert.match(dashboardSource, /sales=\{activeSales\}/);
  assert.match(dashboardSource, /pendingNotes=\{activePendingDeliveryNotes\}/);
  assert.match(deliverySource, /Invoice \/ Sales \/ Delivery \/ Dispatch Number/);
  assert.match(deliverySource, /const handleLoadFromDelivery = \(delivery: Delivery\)/);
  assert.match(deliverySource, /const applyDeliveryDriver = \(delivery: Delivery\)/);
  assert.match(deliverySource, /const noteDriverOptions: DeliveryRider\[\]/);
  assert.match(deliverySource, /Source-linked items are intentionally read-only/);
  assert.doesNotMatch(deliverySource, /onClick=\{\(\) => handleDeleteNoteItem\(item\.id\)\}/);
});

test('delivery note WhatsApp sharing mounts the selected note and shares its PDF', async () => {
  const deliverySource = await read('src/modules/deliveries/DashboardDeliveries.tsx');
  const pdfSource = await read('src/shared/utils/pdfShare.ts');
  assert.match(deliverySource, /flushSync\(\(\) => \{\s*handleLoadFromOrder\(del\);\s*setActiveSubTab\('notes'\);\s*\}\)/);
  assert.match(deliverySource, /shareElementPdfToWhatsApp\(\{\s*elementId: 'delivery-note-print-area'/);
  assert.match(deliverySource, /fileName: `delivery-note-\$\{dnNo\}\.pdf`/);
  assert.match(pdfSource, /const pdfFile = await createPdfFromElement\(options\)/);
  assert.match(pdfSource, /navigator\.share\(\{ files, title: pdfFile\.name, text: message \}\)/);
  assert.match(pdfSource, /downloadBlob\(pdfFile, pdfFile\.name\)/);
});

test('POS receipt preview, print, download and WhatsApp all capture the same on-screen template', async () => {
  // POS receipt moved from a separately-maintained ReceiptData object fed
  // to a standalone jsPDF text-redraw generator (which could silently drift
  // from the on-screen preview) to a screenshot-based capture of the actual
  // #pos-receipt-pdf-template DOM node — the same technique
  // DashboardSalesList's POS Receipt viewer uses. The guarantee this test
  // protects is unchanged (preview/download/share/print can never disagree
  // with each other), just enforced by every path reading the one DOM
  // element instead of every path reading one shared data object.
  const posSource = await read('src/modules/pos/DashboardPOS.tsx');
  assert.match(posSource, /id="pos-receipt-pdf-template"/);
  assert.match(posSource, /shareElementPdfToWhatsApp\(\{\s*elementId: 'pos-receipt-pdf-template'/);
  assert.match(posSource, /downloadPdfFromElement\(\{\s*elementId: 'pos-receipt-pdf-template'/);
  assert.match(posSource, /document\.getElementById\('pos-receipt-pdf-template'\)/);
  assert.match(posSource, /format: 'receipt'/);
});

test('A4 sales invoice preview, download and WhatsApp use one template', async () => {
  // Print was replaced by Download on the A4 invoice toolbar (compact
  // Send/Download/Close action bar) — POS receipt keeps its own Print.
  const salesSource = await read('src/modules/sales/DashboardSalesList.tsx');
  assert.match(salesSource, /id="sales-invoice-a4-pdf-template"/);
  assert.match(salesSource, /downloadPdfFromElement\(\{\s*elementId: 'sales-invoice-a4-pdf-template'/);
  assert.match(salesSource, /elementId: format === 'a4' \? 'sales-invoice-a4-pdf-template' : 'sales-receipt-pdf-template'/);
  assert.equal(
    (salesSource.match(/elementId: format === 'a4' \? 'sales-invoice-a4-pdf-template' : 'sales-receipt-pdf-template'/g) || []).length,
    1,
  );
});

test('quotation and proforma preview, download and WhatsApp share one A4 template and footer', async () => {
  // Print was replaced by Download on the quotation/document viewer toolbar.
  const salesSource = await read('src/modules/sales/DashboardSalesList.tsx');
  assert.match(salesSource, /id="sales-document-a4-pdf-template"/);
  assert.match(salesSource, /shareElementPdfToWhatsApp\(\{\s*elementId: 'sales-document-a4-pdf-template'/);
  assert.match(salesSource, /downloadPdfFromElement\(\{\s*elementId: 'sales-document-a4-pdf-template'/);
  assert.match(salesSource, /\{invoiceFooter\.mainMessage\}/);
  assert.match(salesSource, /\{invoiceFooter\.poweredBy\}/);
});

test('commercial documents persist in authoritative tenant tables and reload across devices', async () => {
  const salesSource = await read('src/modules/sales/DashboardSalesList.tsx');
  const branchApiSource = await read('src/modules/branches/branchApi.ts');
  const serverSource = await read('server.ts');
  const migrationSource = await read('supabase/migrations/20260824103801_persist_and_load_commercial_documents.sql');
  const updateTimeMigration = await read('supabase/migrations/20260826000100_include_document_update_time.sql');

  assert.match(salesSource, /await createStandardCommercialDocument\(localDocument\)/);
  assert.match(salesSource, /const remoteDocuments = await loadCommercialDocuments\(\)/);
  assert.doesNotMatch(salesSource, /\.from\('tenant_data'\)[\s\S]{0,240}application_state/);
  assert.match(branchApiSource, /export const loadCommercialDocuments/);
  assert.match(branchApiSource, /export const createStandardCommercialDocument/);
  assert.match(serverSource, /app\.get\('\/api\/sales\/documents'/);
  assert.match(serverSource, /app\.post\('\/api\/sales\/documents'/);
  assert.match(serverSource, /app\.patch\('\/api\/sales\/documents\/:documentId'/);
  assert.match(migrationSource, /create or replace function public\.save_current_sales_document/);
  assert.match(migrationSource, /create or replace function public\.list_current_commercial_documents/);
  assert.match(migrationSource, /where document\.tenant_id = tenant\.id/);
  assert.match(updateTimeMigration, /'updatedAt', document\.updated_at/);
  assert.match(salesSource, /serverUpdatedAt = parse\(\(doc as SalesDocument & \{ updatedAt\?: string \}\)\.updatedAt\)/);
});

test('Safari keyboard layout never hides the app or lifts navigation by keyboard height', async () => {
  const cssSource = await read('src/index.css');
  const mainSource = await read('src/main.tsx');
  const htmlSource = await read('index.html');
  assert.doesNotMatch(cssSource, /#jasper-app-root > \*\s*\{\s*display:\s*none\s*!important/);
  assert.match(mainSource, /keyboardActive \? 0 : Math\.min\(obscuredHeight, 80\)/);
  assert.doesNotMatch(htmlSource, /function setViewportVars\(\)/);
});

test('navigation tolerates transient permission hydration without ejecting active work', async () => {
  const dashboardSource = await read('src/components/Dashboard.tsx');
  assert.match(dashboardSource, /const redirectTimer = window\.setTimeout/);
  assert.match(dashboardSource, /if \(isTabAllowed\(activeTab\)\) return;[\s\S]{0,260}800/);
});

test('POS completion atomically saves paid sales and retains unpaid-sale safeguards', async () => {
  const dashboardSource = await read('src/components/Dashboard.tsx');
  const treasurySource = await read('src/modules/cash-bank/utils/treasuryApi.ts');
  const saleHandler = dashboardSource.slice(
    dashboardSource.indexOf('const handleAddSale = async'),
    dashboardSource.indexOf('const handleAddRider =', dashboardSource.indexOf('const handleAddSale = async')),
  );
  assert.match(saleHandler, /sale: saleToStore/);
  assert.match(saleHandler, /saleSavedAtomically = true/);
  assert.match(saleHandler, /const saleSaved = saleSavedAtomically \|\| await saveTenantSalesOnly/);
  assert.match(treasurySource, /post_current_branch_pos_sale/);
  assert.match(saleHandler, /if \(!saleSaved\)[\s\S]{0,700}return false/);
});

test('standard invoices and quotations retry idempotently with a stable UUID', async () => {
  const salesSource = await read('src/modules/sales/DashboardSalesList.tsx');
  const branchApiSource = await read('src/modules/branches/branchApi.ts');
  const migrationSource = await read('supabase/migrations/20260825190000_idempotent_standard_sales_documents.sql');
  assert.match(salesSource, /id: crypto\.randomUUID\(\)/);
  assert.match(branchApiSource, /for \(let attempt = 0; attempt < 2/);
  assert.match(branchApiSource, /\[502, 503, 504\]\.includes\(status\)/);
  assert.match(migrationSource, /coalesce\(private\.safe_uuid\(p_document ->> 'id'\), gen_random_uuid\(\)\)/);
  assert.match(migrationSource, /where document\.id = v_id[\s\S]{0,100}document\.tenant_id = v_tenant_id/);
  assert.doesNotMatch(migrationSource, /\b(delete|truncate|drop table)\b/i);
});

test('branch logos upload through the authenticated backend instead of browser storage RLS', async () => {
  const serverSource = await read('server.ts');
  const branchApiSource = await read('src/modules/branches/branchApi.ts');
  const settingsSource = await read('src/modules/branches/components/DashboardBranchesSettings.tsx');
  assert.match(serverSource, /\/api\/branches\/:branchId\/logo-upload/);
  assert.match(serverSource, /update_current_tenant_branch_logo[\s\S]{0,1600}tenant-logos/);
  assert.match(branchApiSource, /export const uploadBranchLogoAsset/);
  assert.match(settingsSource, /uploadBranchLogoAsset\(branch\.id, variant, logoBase64\)/);
  assert.doesNotMatch(settingsSource, /uploadBranchLogo\(file, activeTenant\.id, branch\.id/);
});

test('editing a sale persists the chosen local calendar date without UTC day rollback', async () => {
  const salesSource = await read('src/modules/sales/DashboardSalesList.tsx');
  const dateSource = await read('src/shared/utils/localDate.ts');
  assert.match(salesSource, /localDateToIso\(editFormFields\.saleDate, original\)/);
  assert.match(dateSource, /new Date\([\s\S]{0,180}Number\(month\) - 1/);
  assert.match(salesSource, /timestamp: updatedTimestamp/);
  assert.doesNotMatch(salesSource, /new Date\(`\$\{editFormFields\.saleDate\}T\$\{hh\}:\$\{mm\}:\$\{ss\}\.000Z`\)/);
});

test('tenant operational dates use local calendar helpers instead of UTC date slicing', async () => {
  const sources = await Promise.all([
    read('src/modules/pos/DashboardPOS.tsx'),
    read('src/modules/expenses/DashboardExpenses.tsx'),
    read('src/modules/reports/DashboardReports.tsx'),
    read('src/modules/overview/DashboardOverview.tsx'),
  ]);
  assert.match(sources[0], /localDateToIso\(saleDate, now\)/);
  assert.match(sources[1], /localDateToIso\(cleanDate, new Date\(\), 12\)/);
  assert.match(sources[2], /filteredSales\.forEach\(s => \{[\s\S]{0,120}const dStr = timestampToLocalDate\(s\.timestamp\)/);
  assert.match(sources[3], /timestampToLocalDate\(sale\.timestamp\)/);
  for (const source of sources) {
    assert.doesNotMatch(source, /new Date\(\)\.toISOString\(\)\.(?:split\('T'\)\[0\]|slice\(0,\s*10\))/);
  }
});

test('authenticated branch reads can execute their tenant-scoped RLS predicate', async () => {
  const migration = await read('supabase/migrations/20260826083904_grant_authenticated_can_read_branch.sql');
  assert.match(migration, /grant execute on function private\.can_read_branch\(uuid, uuid\) to authenticated/i);
  assert.doesNotMatch(migration, /grant .* to anon/i);
});

test('Recent Sales status is derived from persisted payment state, never random sale IDs', async () => {
  const overviewSource = await read('src/modules/overview/DashboardOverview.tsx');
  assert.match(overviewSource, /sale\.paymentStatus === 'partial'/);
  assert.match(overviewSource, /sale\.paymentStatus === 'unpaid'/);
  assert.match(overviewSource, /return 'Completed'/);
  assert.doesNotMatch(overviewSource, /const lastChar = saleId/);
  assert.doesNotMatch(overviewSource, /localCancelledIds|Refund \/ Cancel|Refund Issue/);
});

test('sales invoice and receipt exports use recognizable document filenames', async () => {
  const salesSource = await read('src/modules/sales/DashboardSalesList.tsx');
  assert.equal(
    (salesSource.match(/fileName: format === 'a4' \? buildInvoiceFileName\(sale\) : buildReceiptFileName\(sale\)/g) || []).length,
    1,
  );
  assert.match(salesSource, /return `sales-invoice-\$\{safeBusiness\}-\$\{safeReference\}\.pdf`/);
  assert.match(salesSource, /return `receipt-\$\{safeBusiness\}-\$\{safeReference\}\.pdf`/);
});

test('expense deletion requires an inspectable in-app confirmation', async () => {
  const expenseSource = await read('src/modules/expenses/DashboardExpenses.tsx');
  assert.doesNotMatch(expenseSource, /window\.confirm\(['"]Delete this expense/);
  assert.match(expenseSource, /Delete expense record\?/);
  assert.match(expenseSource, /Keep Expense/);
  assert.match(expenseSource, /Confirm Delete Expense/);
});

test('product action menus cannot delete catalogue records in one click', async () => {
  const productSource = await read('src/modules/products/DashboardProducts.tsx');
  assert.match(productSource, /setProductToDelete\(prod\)/);
  assert.match(productSource, /setProductToDelete\(mobileProductMenu\)/);
  assert.equal((productSource.match(/onDeleteProduct\(productToDelete\.id\)/g) || []).length, 1);
  assert.match(productSource, /Delete product from catalogue\?/);
  assert.match(productSource, /Keep Product/);
  assert.match(productSource, /Confirm Delete Product/);
  assert.match(productSource, /Transfer Stock/);
  assert.match(productSource, /aria-label="Transfer stock"/);
});

test('bulk product imports persist the complete batch in one parent update', async () => {
  const productSource = await read('src/modules/products/DashboardProducts.tsx');
  const dashboardSource = await read('src/components/Dashboard.tsx');
  assert.match(productSource, /onAddProducts\(summary\.readyProducts\)/);
  assert.match(productSource, /onAddProducts\(importedItems\)/);
  assert.match(dashboardSource, /const handleCreateProducts = \(newProducts: Product\[\]\)/);
  assert.match(dashboardSource, /const updatedProducts = \[\.\.\.branchScopedProducts, \.\.\.\(productsMap\[activeTenant\.id\] \|\| \[\]\)\]/);
  assert.match(dashboardSource, /onAddProducts=\{handleCreateProducts\}/);
});

test('Add and Edit Product show native selling-channel checkboxes on desktop', async () => {
  const productSource = await read('src/modules/products/DashboardProducts.tsx');
  assert.equal((productSource.match(/appearance-auto/g) || []).length, 2);
  assert.match(productSource, /checked=\{sellInRetail\}/);
  assert.match(productSource, /checked=\{sellInWholesale\}/);
  assert.match(productSource, /checked=\{editForm\.sellInRetail !== false\}/);
  assert.match(productSource, /checked=\{!!editForm\.sellInWholesale\}/);
});

test('pharmacy hierarchy is medicine-only and product edits wait for durable persistence', async () => {
  const productSource = await read('src/modules/products/DashboardProducts.tsx');
  const dashboardSource = await read('src/components/Dashboard.tsx');

  assert.match(productSource, /isPharmacyLike && productType === 'medicine' \? \(/);
  assert.match(productSource, /activeTenant\.businessType === 'pharmacy' && editForm\.productType === 'medicine'/);
  assert.match(productSource, /let changedProductIds = \[editingProduct\.id\]/);
  assert.match(productSource, /const saved = await onUpdateProducts\(updatedWithVariations, changedProductIds\)/);
  assert.match(productSource, /if \(!saved\) \{\s*setEditSaveError\([^;]+;\s*return;\s*\}\s*setEditingProduct\(null\)/);
  assert.match(dashboardSource, /const handleUpdateActiveStocks = async/);
  assert.match(dashboardSource, /options: \{ suppressSuccessToast\?: boolean; stockAudit\?: ManualStockAudit \} = \{\}/);
  assert.match(dashboardSource, /persistTenantProductsNow\(nextTenantProducts, branchStockUpdates, changedProductIds, branchScopedAudit\)/);
  assert.match(dashboardSource, /const didSave = await saved;/);
  assert.match(dashboardSource, /if \(!didSave\) return false;[\s\S]*const durable = readCachedWorkspace\(activeTenant\.id\)/);
});

test('cloud product tombstones survive core and branch workspace hydration', async () => {
  const dashboardSource = await read('src/components/Dashboard.tsx');
  assert.match(dashboardSource, /const workspaceProductTombstones = mergeProductTombstones\(/g);
  assert.equal((dashboardSource.match(/writeLocalProductTombstones\(activeTenant\.id, workspaceProductTombstones\)/g) || []).length, 2);
  assert.equal((dashboardSource.match(/workspaceProductTombstones,\n\s*\)/g) || []).length, 2);
});

test('purchase edit and delete actions call tenant-scoped persistence callbacks', async () => {
  const purchaseSource = await read('src/modules/purchases/DashboardPurchases.tsx');
  const dashboardSource = await read('src/components/Dashboard.tsx');
  assert.doesNotMatch(purchaseSource, /In a real app: call onDeletePurchase/);
  assert.match(purchaseSource, /onUpdatePurchases\(\s*purchases\.map/);
  assert.match(purchaseSource, /onDeletePurchase\(id\)/);
  assert.match(dashboardSource, /const handleUpdatePurchases/);
  assert.match(dashboardSource, /const handleDeletePurchase/);
  assert.match(dashboardSource, /onUpdatePurchases=\{handleUpdatePurchases\}/);
  assert.match(dashboardSource, /onDeletePurchase=\{handleDeletePurchase\}/);
});

test('staff removal requires an inspectable in-app confirmation', async () => {
  const staffSource = await read('src/modules/staff/DashboardStaff.tsx');
  assert.doesNotMatch(staffSource, /\bconfirm\(['"]Are you sure you want to remove this staff member/);
  assert.match(staffSource, /Remove staff account\?/);
  assert.match(staffSource, /Keep Staff/);
  assert.match(staffSource, /Confirm Remove Staff/);
});

test('staff salary payments are wired into the shared expense and reporting ledger', async () => {
  const staffSource = await read('src/modules/staff/DashboardStaff.tsx');
  const dashboardSource = await read('src/components/Dashboard.tsx');
  assert.match(staffSource, /:\s*'Wages & Salary'/);
  assert.match(staffSource, /onPayStaff\(/);
  assert.match(dashboardSource, /onPayStaff=\{handleAddExpense\}/);
  for (const paymentType of ['salary', 'wages', 'allowance', 'bonus', 'overtime', 'advance_recovery', 'other']) {
    assert.match(staffSource, new RegExp(`value="${paymentType}"`));
  }
  assert.match(staffSource, /payrollEnabled/);
  assert.match(staffSource, /canPayPayroll/);
  assert.match(staffSource, /Optional Attachment/);
  assert.match(staffSource, /Recent Payment History/);
  assert.match(dashboardSource, /payrollEnabled=\{subStatus\.plan\.id === 'tanzanite'\}/);
  assert.match(dashboardSource, /saveExpensePayment\(expense\)/);
  const expensePayment = await read('supabase/migrations/20261026040333_operation_payment_consistency_and_balance_privacy.sql');
  assert.match(expensePayment, /case when nullif\(p_expense->>'payrollPaymentType',''\) is null then 'expense' else 'payroll' end/);
});

test('branch stock transfer is atomic and exposed through authenticated API wiring', async () => {
  const migrationSource = await read('supabase/migrations/20260724000200_atomic_branch_stock_transfer.sql');
  const apiSource = await read('src/modules/branches/branchApi.ts');
  const serverSource = await read('server.ts');
  assert.match(migrationSource, /for update/);
  assert.match(migrationSource, /transfer_stock_between_current_tenant_branches/);
  assert.match(migrationSource, /private\.can_operate_additional_branches/);
  assert.doesNotMatch(migrationSource, /\bDELETE\s+FROM\b/i);
  assert.match(apiSource, /transferStockBetweenBranches/);
  assert.match(serverSource, /\/api\/branches\/stock-transfers/);
});

test('Tanzanite branch navigation uses the database entitlement workspace', async () => {
  const dashboardSource = await read('src/components/Dashboard.tsx');
  const branchSettingsSource = await read('src/modules/branches/components/DashboardBranchesSettings.tsx');
  const subscriptionSource = await read('src/shared/utils/subscription.ts');
  assert.match(dashboardSource, /label:\s*'Branches'.*tabId:\s*'branches'.*plans:\s*\['tanzanite'\]/);
  assert.match(dashboardSource, /activeTab === 'branches'/);
  assert.match(subscriptionSource, /TANZANITE_ONLY_TABS[\s\S]*'branches'/);
  assert.match(dashboardSource, /<BranchProvider tenantKey=\{tenantKey\}>/);
  assert.doesNotMatch(branchSettingsSource, /<BranchProvider/);
  assert.doesNotMatch(branchSettingsSource, /const hasActiveTanzanite/);
});

test('Branch eligibility uses authoritative expiry, normalized package values, and separate permissions', async () => {
  const migrationSource = await read('supabase/migrations/20260728000100_branch_entitlement_expiry.sql');
  const branchSettingsSource = await read('src/modules/branches/components/DashboardBranchesSettings.tsx');
  assert.match(migrationSource, /private\.normalized_tenant_package_id/);
  assert.match(migrationSource, /tenant\.subscription_end_date > now\(\)/);
  assert.match(migrationSource, /private\.is_tenant_subscription_current/);
  assert.match(migrationSource, /'canManageBranches', v_can_manage/);
  assert.doesNotMatch(migrationSource, /\b(?:delete\s+from|truncate|drop\s+table)\b/i);
  assert.match(branchSettingsSource, /entitlement\?\.subscriptionCurrent === true/);
  assert.match(branchSettingsSource, /entitlement\?\.canManageBranches === true/);
  assert.match(branchSettingsSource, /Branch workspace could not be loaded/);
  assert.doesNotMatch(branchSettingsSource, /Branches is not available in this app build yet/);
});

test('package activation uses one authoritative database-time transaction', async () => {
  const serverSource = await read('server.ts');
  const migration = await read('supabase/migrations/20260728000200_authoritative_subscription_activation.sql');
  const subscriptionSource = await read('src/shared/utils/subscription.ts');
  assert.match(serverSource, /\.rpc\('activate_tenant_package_period'/);
  assert.doesNotMatch(serverSource, /expiresAt = new Date\(now\.getTime\(\) \+ durationDays/);
  assert.match(migration, /transaction_timestamp\(\)/);
  assert.match(migration, /make_interval\(days => p_duration_days\)/);
  assert.match(migration, /for update/);
  assert.match(migration, /get_current_subscription_status/);
  assert.match(subscriptionSource, /subscriptionEndAt/);
  assert.match(subscriptionSource, /Math\.ceil\(\(authoritativeEndMs - estimatedNowMs\)/);
});

test('Tanzanite reminders are limited to 3/2/1 days and are session-deduplicated', async () => {
  const reminderSource = await read('src/shared/utils/subscriptionReminder.ts');
  const dashboardSource = await read('src/components/Dashboard.tsx');
  assert.match(reminderSource, /if \(daysRemaining > 3\) return null/);
  assert.match(reminderSource, /expires in 3 days/);
  assert.match(reminderSource, /expires in 2 days/);
  assert.match(reminderSource, /expires tomorrow/);
  assert.match(reminderSource, /remain safely preserved/);
  assert.match(dashboardSource, /sessionStorage\.getItem\(subscriptionReminderKey\)/);
  assert.match(dashboardSource, /sessionStorage\.setItem\(subscriptionReminderKey, 'dismissed'\)/);
});

test('a branch switch retries a failed reload before showing an error toast', async () => {
  const workspaceSource = await read('src/shared/utils/tenantWorkspace.ts');
  assert.match(workspaceSource, /RELOAD_RETRY_ATTEMPTS = 2/);
  assert.match(
    workspaceSource,
    /for \(let attempt = 0; !core && attempt < RELOAD_RETRY_ATTEMPTS; attempt\+\+\)/,
  );
});

test('renewals preserve unused time and reject duplicate grants atomically', async () => {
  const serverSource = await read('server.ts');
  const migration = await read('supabase/migrations/20260728000300_subscription_renewal_preservation.sql');
  const adminSource = await read('src/modules/platform-admin/components/SaaSStatusAndRequests.tsx');
  assert.match(migration, /tenant_subscription_renewals/);
  assert.match(migration, /unique \(tenant_id, idempotency_key\)/);
  assert.match(migration, /subscription_end_date > v_now/);
  assert.match(migration, /v_base_at := v_current\.subscription_end_date/);
  assert.match(migration, /v_base_at := v_now/);
  assert.match(migration, /v_end_at := v_base_at \+ make_interval\(days => p_duration_days\)/);
  assert.match(migration, /Recheck after obtaining the tenant lock/);
  assert.match(serverSource, /p_idempotency_key: idempotencyKey/);
  assert.match(serverSource, /payment-proof:\$\{paymentProofId\}/);
  assert.match(adminSource, /admin-grant:\$\{crypto\.randomUUID\(\)\}/);
  assert.match(adminSource, /activation\?\.endAt/);
});

test('branch workspace data is filtered at the database boundary, not only in React', async () => {
  const migration = await read('supabase/migrations/20260728000400_branch_scoped_workspace_security.sql');
  const workspaceSource = await read('src/shared/utils/tenantWorkspace.ts');
  const dashboardSource = await read('src/components/Dashboard.tsx');
  assert.match(migration, /get_current_branch_workspace/);
  assert.match(migration, /save_current_branch_workspace/);
  assert.match(migration, /private\.can_read_branch\(v_tenant_id, v_branch_id\)/);
  assert.match(migration, /tenant_workspace_admin_isolation/);
  assert.match(migration, /tenant_data_admin_read/);
  assert.match(migration, /filter_branch_json_array/);
  assert.doesNotMatch(migration, /\b(?:truncate|delete\s+from|drop\s+table)\b/i);
  assert.match(workspaceSource, /client\.rpc\('get_current_branch_workspace'\)/);
  assert.match(workspaceSource, /client\.rpc\('save_current_branch_workspace'/);
  assert.match(dashboardSource, /handleBranchContextChanged = async/);
  assert.match(dashboardSource, /await loadTenantWorkspace\(activeTenant\.id\)/);
});

test('Global branch switcher uses the one authenticated Branch context on desktop and mobile', async () => {
  const dashboardSource = await read('src/components/Dashboard.tsx');
  const settingsSource = await read('src/modules/branches/components/DashboardBranchesSettings.tsx');
  const contextSource = await read('src/modules/branches/BranchContext.tsx');
  const switcherSource = await read('src/modules/branches/components/GlobalBranchSwitcher.tsx');
  assert.match(dashboardSource, /<BranchProvider tenantKey=\{tenantKey\}>/);
  assert.equal((dashboardSource.match(/<GlobalBranchSwitcher/g) || []).length, 2);
  assert.doesNotMatch(settingsSource, /<BranchProvider/);
  assert.match(contextSource, /jasper_branch_switch_started/);
  assert.match(contextSource, /jasper_branch_switch_failed/);
  assert.match(contextSource, /switchingBranch/);
  assert.match(switcherSource, /Switch branch/);
  assert.match(switcherSource, /Main Branch/);
  assert.match(switcherSource, /pb-\[calc\(0\.75rem\+env\(safe-area-inset-bottom\)\)\]/);
  assert.match(switcherSource, /Only branches assigned to your account are shown/);
});

test('affiliate workspace uses affiliate-scoped source tracking without querying tenant promo columns', async () => {
  const workspaceSource = await read('src/modules/affiliate/utils/affiliateWorkspace.ts');
  assert.match(workspaceSource, /subscriber_source_tracking/);
  assert.match(workspaceSource, /optionalQuery\('referred_customers'/);
  assert.doesNotMatch(workspaceSource, /client\.from\('tenants'\)\.select\('\*'\)\.or/);
});

test('Forecasting remains authenticated and functional without conversational Lucy AI', async () => {
  const serverSource = await read('server.ts');
  const forecastingSource = await read('src/modules/forecasting/DashboardForecasting.tsx');
  assert.match(serverSource, /app\.post\('\/api\/forecast'/);
  assert.match(serverSource, /await requireTenantUser\(req, String\(tenant\?\.id \|\| ''\)\)/);
  assert.match(serverSource, /generateLocalForecast\(products, salesHistory \|\| \[\], tenant \|\| \{\}\)/);
  assert.match(forecastingSource, /fetch\(`\/api\/forecast`/);
  assert.match(forecastingSource, /Authorization:\s*`Bearer \$\{accessToken\}`/);
  assert.match(forecastingSource, /Run Lucy Projections/);
  assert.match(forecastingSource, /Timeline Cashflow Forecasts/);
  assert.match(forecastingSource, /Predicted 30D/);
  for (const source of [serverSource, forecastingSource]) {
    assert.doesNotMatch(source, /\/api\/lucy(?:\/speech)?|\/api\/copilot|speakWithGeminiLucy|lucyHandler|handleSendLucyMessage/);
  }
  assert.doesNotMatch(forecastingSource, /chatMessages|chatInput|Business Copilot · Online|Ask Lucy anything/);
});

test('Forecast engine retains current Gemini model and health checks', async () => {
  const serverSource = await read('server.ts');
  assert.match(serverSource, /model:\s*'gemini-3\.5-flash-lite'/);
  assert.match(serverSource, /app\.get\('\/api\/health\/gemini'/);
  assert.match(serverSource, /await ai\.models\.get\(\{ model: 'gemini-3\.6-flash' \}\)/);
  assert.doesNotMatch(serverSource, /\/api\/health\/gemini[\s\S]{0,1200}(error\?\.message|error\.stack)/);
});

test('reports use branded, searchable, multi-page PDF mode', async () => {
  const reportsSource = await read('src/modules/reports/DashboardReports.tsx');
  const pdfSource = await read('src/shared/utils/pdfShare.ts');
  assert.match(reportsSource, /visual:\s*false/);
  assert.match(reportsSource, /branding:\s*\{/);
  assert.match(pdfSource, /Page \$\{pageNumber\} of \$\{pageCount\}/);
  assert.match(pdfSource, /pdf\.addPage\(\)/);
  assert.match(pdfSource, /orientation: format === 'a4'.*'landscape'/s);
});

test('branch migrations never contain destructive tenant-data DML', async () => {
  const migrationDir = join(projectRoot, 'supabase', 'migrations');
  const migrationFiles = (await readdir(migrationDir))
    .filter((name) => /multibranch|tanzanite_cross_branch|atomic_branch/.test(name) && name.endsWith('.sql'));
  assert.ok(migrationFiles.length > 0, 'No branch migrations found.');
  for (const name of migrationFiles) {
    const sql = await readFile(join(migrationDir, name), 'utf8');
    assert.doesNotMatch(sql, /\bTRUNCATE\b/i, `${name} contains TRUNCATE`);
    assert.doesNotMatch(sql, /\bDELETE\s+FROM\b/i, `${name} contains DELETE FROM`);
  }
});

test('tenant settings can only change through the explicit authoritative save path', async () => {
  const dashboardSource = await read('src/components/Dashboard.tsx');
  const settingsSource = await read('src/modules/settings/DashboardSettings.tsx');
  const workspaceSource = await read('src/shared/utils/tenantWorkspace.ts');
  const migrationSource = await read('supabase/migrations/20260728000500_authoritative_tenant_settings.sql');

  assert.match(dashboardSource, /saveTenantSettings\(activeTenant\.id,\s*syncedSettings\)/);
  assert.doesNotMatch(
    dashboardSource,
    /saveData\(activeTenant\.id,\s*['"]settings['"]/,
    'Settings must not race the authoritative RPC through the legacy writer.',
  );
  assert.match(dashboardSource, /\}, \[activeTenant\.id\]\);/);
  assert.doesNotMatch(settingsSource, /settingsDraftReadyRef/);
  assert.match(settingsSource, /const buildSettingsSnapshot/);
  assert.match(settingsSource, /\.\.\.systemSettings/);
  assert.match(workspaceSource, /options\.allowSettingsWrite[\s\S]*mergeSettingsForSync/);
  assert.match(workspaceSource, /client\.rpc\('save_current_tenant_settings'/);
  assert.match(migrationSource, /preserve_tenant_settings_on_workspace_update/);
  assert.match(migrationSource, /create or replace function public\.save_current_tenant_settings/);
  assert.match(migrationSource, /current_setting\('app\.jasper_explicit_settings_tenant'/);
  assert.doesNotMatch(
    migrationSource,
    /\b(delete\s+from|truncate\s+table|drop\s+table)\s+public\.(tenant_workspaces|tenant_data)\b/i,
  );
});

test('tenant hydration never opens an empty workspace after a transient load failure', async () => {
  const appSource = await read('src/App.tsx');
  const dashboardSource = await read('src/components/Dashboard.tsx');
  const branchContextSource = await read('src/modules/branches/BranchContext.tsx');

  assert.match(dashboardSource, /if \(workspace\) \{[\s\S]*applyWorkspace\(workspace\);[\s\S]*return;/);
  assert.match(dashboardSource, /setWorkspaceLoadFailed\(true\)/);
  assert.match(dashboardSource, /void loadInitialWorkspace\(attempt \+ 1\)/);
  assert.match(dashboardSource, /user\.role !== 'SuperAdmin' && !workspaceReady/);
  assert.match(dashboardSource, /if \(!branchContext\.snapshot\)/);
  assert.match(branchContextSource, /if \(!error \|\| snapshot \|\| isLoading\) return;/);
  assert.match(branchContextSource, /void refresh\(\)/);
  assert.match(appSource, /localStorage is only a UI cache, never proof of authentication/);
  assert.match(appSource, /client\.auth\.getSession\(\)/);
  assert.match(appSource, /!authenticatedSessionReady \|\| !workspaceStorageReady/);
  assert.match(appSource, /Your secure session ended/);
});

test('tenant wildcard domains have an additive immutable database contract', async () => {
  const migrationSource = await read('supabase/migrations/20260729000400_tenant_wildcard_domains.sql');
  const serverSource = await read('server.ts');
  const slugApiSource = serverSource.slice(serverSource.indexOf("app.post('/api/tenant/slug'"), serverSource.indexOf("app.get('/api/super-admin/overview'"));

  for (const column of [
    'business_name',
    'business_name_slug',
    'subdomain_slug',
    'custom_domain',
    'primary_domain',
    'domain_status',
    'is_domain_active',
  ]) {
    assert.match(migrationSource, new RegExp(`add column if not exists ${column}`));
  }
  assert.match(migrationSource, /tenants_subdomain_slug_unique_idx/);
  assert.match(migrationSource, /enforce_immutable_tenant_domain/);
  assert.match(slugApiSource, /\.select\('id, name, business_name, business_name_slug, subdomain_slug'\)/);
  assert.doesNotMatch(
    migrationSource,
    /\b(delete\s+from|truncate\s+table|drop\s+table|update\s+public\.tenants)\b/i,
  );
});

test('all user-editable Settings modules use the authoritative tenant settings payload', async () => {
  const dashboardSource = await read('src/components/Dashboard.tsx');
  const settingsSource = await read('src/modules/settings/DashboardSettings.tsx');
  const notificationsSource = await read('src/modules/notifications-settings/DashboardNotificationsSettings.tsx');
  const notificationContextSource = await read('src/shared/contexts/JasperNotificationContext.tsx');
  const expensesSource = await read('src/modules/expenses/DashboardExpenses.tsx');
  const reportsSource = await read('src/modules/reports/DashboardReports.tsx');
  const typesSource = await read('src/types.ts');

  assert.match(settingsSource, /setInvoiceSettingsForm\(systemSettings\?\.invoiceSettings/);
  assert.match(settingsSource, /setPosSettingsForm\(/);
  assert.match(settingsSource, /notificationModuleSettings/);
  assert.match(notificationsSource, /onPersistSettings/);
  // Every Sale must persist at the first tap, confirm the database result,
  // and roll back the checkbox when that write fails.
  assert.match(notificationsSource, /key === 'enableSaleNotifications'/);
  assert.match(notificationsSource, /void persistSettings\(next, previous\)/);
  assert.match(notificationsSource, /saved !== true/);
  assert.match(notificationsSource, /rollbackSaleTo !== undefined/);
  assert.match(notificationsSource, /disabled=\{isSaving\}/);
  assert.doesNotMatch(notificationsSource, /Optional and OFF by default/);
  assert.match(dashboardSource, /return persistSystemSettingsNow\(updated\)\.saved/);
  assert.match(notificationsSource, /Save Alert Settings/);
  assert.match(notificationContextSource, /hydrateTenantModuleSettings/);
  assert.match(dashboardSource, /systemSettings\.notificationModuleSettings/);
  assert.match(typesSource, /expenseCategories\?: string\[\]/);
  assert.match(typesSource, /notificationModuleSettings\?: JasperModuleNotificationSettings\[\]/);
  assert.match(expensesSource, /systemSettings\.expenseCategories/);
  assert.match(expensesSource, /onUpdateSystemSettings/);
  assert.match(reportsSource, /new Set\(expenses\.map\(e => e\.category\)\.filter\(Boolean\)\)/);
  assert.match(reportsSource, /categoryMatch = selectedCategory === 'All' \|\| e\.category === selectedCategory/);
  assert.match(dashboardSource, /onUpdateSystemSettings=\{persistSystemSettingsNow\}/);
});

test('GitHub CI runs tests and a production frontend build', async () => {
  const workflowSource = await read('.github/workflows/ci.yml');
  assert.match(workflowSource, /run:\s*npm test/);
  assert.match(workflowSource, /run:\s*(?:npm run build|npx vite build)/);
});




test('Adjust Stock writes a durable atomic audit with the product change before closing modal', async () => {
  const productSource = await read('src/modules/products/DashboardProducts.tsx');
  const dashboardSource = await read('src/components/Dashboard.tsx');
  const start = productSource.indexOf('const handleAdjustStock = async');
  const end = productSource.indexOf('const handleBrandLogoUpload', start);
  assert.ok(start >= 0 && end > start);
  const handler = productSource.slice(start, end);
  assert.match(handler, /adjustSaveInFlightRef\.current/);
  assert.match(handler, /prepareManualStockAdjustment\(freshProduct, type, qty\)/);
  assert.match(handler, /const saved = await onUpdateProducts\(/);
  assert.match(handler, /\[freshProduct\.id\]/);
  assert.match(handler, /if \(!saved\) \{[\s\S]*?setAdjustSaveError\([\s\S]*?return;/);
  assert.ok(handler.indexOf('const audit: ManualStockAudit') < handler.indexOf('const saved = await onUpdateProducts'));
  assert.match(handler, /\{ stockAudit: audit \}/);
  assert.doesNotMatch(handler, /safeSetJsonItem|jasper_stock_adjustments/);
  assert.match(handler, /finally \{[\s\S]*adjustSaveInFlightRef\.current = false/);
  assert.match(productSource, /disabled=\{qty <= 0 \|\| isSavingAdjustment\}/);
  assert.match(dashboardSource, /branchScopedAudit/);
  assert.match(dashboardSource, /const didSave = await saved;/);
});

test('product edits have one queued authoritative RPC rather than racing legacy products_map writes', async () => {
  const dashboardSource = await read('src/components/Dashboard.tsx');
  const start = dashboardSource.indexOf('const persistTenantProductsNow =');
  const end = dashboardSource.indexOf('const persistSystemSettingsNow =', start);
  assert.ok(start >= 0 && end > start);
  const mutation = dashboardSource.slice(start, end);
  assert.match(mutation, /saveTenantProductsOnly\(activeTenant\.id, productsToSave/);
  assert.match(mutation, /skipNextWorkspaceSaveRef\.current = true;/);
  assert.doesNotMatch(mutation, /saveData\(/);
  const workspaceSource = await read('src/shared/utils/tenantWorkspace.ts');
  const narrowStart = workspaceSource.indexOf('async function saveTenantProductsOnlyNow(');
  const narrowEnd = workspaceSource.indexOf('export function saveTenantProductsOnly(', narrowStart);
  assert.ok(narrowStart >= 0 && narrowEnd > narrowStart);
  assert.match(workspaceSource.slice(narrowStart, narrowEnd), /if \(!Array\.isArray\(result\.data\?\.products\)\)/);
});

test('barcode actions stay side-by-side and product forms check duplicate codes before upload', async () => {
  const source = await read('src/modules/products/DashboardProducts.tsx');
  const parent = await read('src/components/Dashboard.tsx');
  const migration = await read('supabase/migrations/20261030150717_prevent_new_duplicate_product_barcodes_without_touching_legacy.sql');
  assert.match(source, /findProductBarcodeConflict\(products, finalizedBarcode\)/);
  assert.match(source, /findProductBarcodeConflict\(products, finalizedEditBarcode, editingProduct\.id\)/);
  assert.match(source, /findBatchBarcodeConflict\(products, importedItems\)/);
  assert.match(parent, /findBatchBarcodeConflict\(productsMap\[activeTenant\.id\] \|\| \[\], newProducts\)/);
  const barcodes = source.match(/className="orvix-barcode-actions"/g) || [];
  assert.equal(barcodes.length, 2, 'Create and Edit barcode action groups must share a compact horizontal layout');
  const barcodeCss = await read('src/index.css');
  assert.match(barcodeCss, /#dashboard-scaffold \.orvix-barcode-actions\s*\{\s*display: grid !important;\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\) !important/);
  assert.match(barcodeCss, /#dashboard-scaffold \.orvix-barcode-action\s*\{[^}]*min-height: 40px;[^}]*height: 40px/s);
  assert.match(migration, /products_reject_new_duplicate_barcodes/);
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.doesNotMatch(migration, /delete from public\.products|truncate table public\.products/i);
});

test('POS checkout keeps customer and optional payment inputs in balanced mobile rows', async () => {
  const source = await read('src/modules/pos/DashboardPOS.tsx');
  const css = await read('src/index.css');
  const customerStart = source.indexOf('<div className="pos-checkout-customer-grid">');
  const customerEnd = source.indexOf('</div>', customerStart);
  const paymentStart = source.indexOf('<div className="pos-checkout-payment-grid">');
  const paymentEnd = source.indexOf('</div>', paymentStart);
  assert.ok(customerStart > -1 && customerEnd > customerStart);
  assert.ok(paymentStart > -1 && paymentEnd > paymentStart);
  const customerRow = source.slice(customerStart, customerEnd);
  const paymentRow = source.slice(paymentStart, paymentEnd);
  assert.match(customerRow, /value={customerName}/);
  assert.match(customerRow, /value={customerPhone}/);
  assert.match(paymentRow, /value={referenceCode}/);
  assert.match(paymentRow, /value={paymentNote}/);
  assert.doesNotMatch(paymentRow, /value={amountPaid}/);
  assert.match(source.slice(paymentStart - 1000, paymentStart), /pos-checkout-amount-field/);
  const narrowPhoneCss = css.slice(css.lastIndexOf('@media (max-width: 479px)'));
  assert.match(narrowPhoneCss, /\.pos-checkout-customer-grid,/);
  assert.match(narrowPhoneCss, /\.pos-checkout-payment-grid\s*\{\s*display: grid !important;\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\) !important;/);
  assert.doesNotMatch(narrowPhoneCss, /\.pos-checkout-payment-grid\s*\{\s*grid-template-columns: minmax\(0, 1fr\)/);
});

test('POS payment options remain three readable columns on small phones', async () => {
  const css = await read('src/index.css');
  const source = await read('src/modules/pos/DashboardPOS.tsx');
  const gridStart = css.indexOf('#dashboard-scaffold .pos-checkout-method-grid {\n  display: grid !important;');
  assert.ok(gridStart > -1, 'POS checkout needs a specifically scoped grid rule');
  const gridRules = css.slice(gridStart, css.indexOf('}', gridStart) + 1);
  assert.match(gridRules, /grid-template-columns: repeat\(3, minmax\(0, 1fr\)\) !important/);
  const phoneStart = css.indexOf('@media (max-width: 639px)');
  const phoneRules = css.slice(phoneStart, css.indexOf('@media (max-width: 479px)', phoneStart));
  assert.match(phoneRules, /grid-template-columns: repeat\(3, minmax\(0, 1fr\)\) !important/);
  assert.match(phoneRules, /flex-direction: row/);
  assert.match(phoneRules, /text-align: left/);
  assert.match(phoneRules, /min-height: 56px/);
  assert.match(phoneRules, /\.pos-checkout-method-icon\s*\{\s*width: 25px;\s*height: 25px/);
  assert.match(phoneRules, /\.pos-checkout-method-check\s*\{\s*position: absolute/);
  assert.match(source, /aria-pressed={isSelected}/);
  assert.match(source, /onClick={\(\) => \{\s*setPaymentMethod\(mode\)/);
});

test('POS sale emits one localized confirmation while keeping audit and manual stock feedback', async () => {
  const source = await read('src/components/Dashboard.tsx');
  const posStart = source.indexOf("activeTab === 'pos' &&");
  const posEnd = source.indexOf("activeTab === 'products' &&", posStart);
  assert.ok(posStart >= 0 && posEnd > posStart);
  const pos = source.slice(posStart, posEnd);
  assert.match(pos, /onAddSale={handleAddSale}/);
  assert.match(pos, /onUpdateStocks={\(updatedProducts\) => handleUpdateActiveStocks\(/);
  assert.match(pos, /suppressSuccessToast: true/);
  const stockStart = source.indexOf('const handleUpdateActiveStocks = async');
  const stockEnd = source.indexOf('const handleUpdateSales = async', stockStart);
  assert.ok(stockStart >= 0 && stockEnd > stockStart);
  const stock = source.slice(stockStart, stockEnd);
  assert.match(stock, /if \(!options\.suppressSuccessToast\) \{/);
  assert.match(stock, /type: 'product_update'/);
  assert.match(stock, /persistTenantProductsNow\(/);
  const saleStart = source.indexOf('const handleAddSale = async');
  const saleEnd = source.indexOf('const handleAddRider =', saleStart);
  assert.ok(saleStart >= 0 && saleEnd > saleStart);
  const sale = source.slice(saleStart, saleEnd);
  assert.match(sale, /type: 'sale'/);
  assert.match(sale, /saved as a manual/);
  assert.match(sale, /setLogs\(prev => \[newLog, \.\.\.prev\]\)/);
  const toastWatcher = source.slice(source.indexOf('const savedPosSale = latest.type'), source.indexOf('// Load and cache branch specific Settings'));
  assert.match(toastWatcher, /confirmedPosSaleNoticeIdsRef\.current\.has\(saleId\)/);
  assert.match(toastWatcher, /Mauzo yamekamilika na kuhifadhiwa\./);
  assert.match(toastWatcher, /Sale completed and saved\./);
  const match = /^Sale \(Ref: ([^)]+)\) saved as a manual /i.exec('Sale (Ref: POS-42) saved as a manual Cash record.');
  assert.equal(match?.[1], 'POS-42');
});

test('web and remote-URL Android WebView detect releases without reloading an active sale', async () => {
  const html = await read('index.html');
  const client = await read('src/shared/utils/orvixWebRelease.ts');
  const main = await read('src/main.tsx');
  const stamp = await read('scripts/stamp-service-worker.mjs');
  const verifier = await read('scripts/verify-deploy.mjs');
  const vercel = JSON.parse(await read('vercel.json'));

  assert.match(html, /name="orvix-web-release" content="__ORVIX_BUILD_VERSION__"/);
  assert.match(main, /startOrvixWebReleaseChecks\(\)/);
  assert.match(stamp, /dist\/orvix-release\.json/);
  assert.match(stamp, /dist\/index\.html/);
  assert.match(verifier, /release\.webVersion !== htmlVersion/);
  assert.match(verifier, /release\.webVersion !== swVersion/);
  assert.match(client, /cache: 'no-store'/);
  assert.match(client, /credentials: 'omit'/);
  assert.match(client, /visibilitychange/);
  assert.match(client, /orvix:web-release-available/);
  assert.doesNotMatch(client, /location\.(?:reload|replace|assign)|window\.open|caches\.open/);
  const rule = vercel.headers.find((item: { source: string }) => item.source === '/orvix-release.json');
  assert.ok(rule, 'A release manifest must never be served from stale cache.');
  assert.ok(rule.headers.some((item: { key: string; value: string }) =>
    item.key.toLowerCase() === 'cache-control' && item.value.includes('no-store')));
});

test('Android beta release manifest stays disabled until a verified signed APK is published', async () => {
  const manifest = JSON.parse(await read('public/android-beta-release.json'));
  const vercel = JSON.parse(await read('vercel.json'));
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.packageName, 'africa.orvix.app');
  assert.equal(manifest.versionCode, 0, 'No update should be offered without a signed release');
  assert.equal(manifest.apkUrl, '');
  assert.equal(manifest.sha256, '');
  const headers = vercel.headers.find((rule: { source: string }) => rule.source === '/android-beta-release.json');
  assert.ok(headers);
  assert.ok(headers.headers.some((entry: { key: string; value: string }) =>
    entry.key.toLowerCase() === 'cache-control' && entry.value.includes('no-store')));
});

test('browser gets a fresh service worker and dashboard shell after each deployment', async () => {
  const pkg = JSON.parse(await read('package.json'));
  const verifier = await read('scripts/verify-deploy.mjs');
  const stamp = await read('scripts/stamp-service-worker.mjs');
  const sw = await read('public/sw.js');
  const html = await read('index.html');
  const vercel = JSON.parse(await read('vercel.json'));
  assert.match(pkg.scripts.build, /vite build && node scripts\/stamp-service-worker\.mjs && esbuild/);
  assert.match(stamp, /VERCEL_GIT_COMMIT_SHA/);
  assert.match(stamp, /replaceAll\(marker, version\)/);
  assert.match(verifier, /dist\/sw\.js/);
  assert.match(verifier, /__ORVIX_BUILD_VERSION__/);
  assert.match(sw, /const ORVIX_BUILD_VERSION = '__ORVIX_BUILD_VERSION__'/);
  assert.match(sw, /self\.skipWaiting\(\)/);
  assert.match(sw, /self\.clients\.claim\(\)/);
  assert.match(html, /registration\.update\(\)/);
  assert.match(html, /controllerchange/);
  for (const route of ['/sw.js', '/index.html', '/dashboard', '/dashboard/:path*']) {
    const rule = vercel.headers.find((item: { source: string }) => item.source === route);
    assert.ok(rule, `Missing no-store header for ${route}`);
    assert.ok(rule.headers.some((item: { key: string, value: string }) =>
      item.key.toLowerCase() === 'cache-control' && item.value.includes('no-store')));
  }
});

test('web barcode scanning recovers from a dismissed camera permission prompt', async () => {
  const scanner = await read('src/shared/components/DashboardBarcodeScanner.tsx');
  assert.match(scanner, /setCameraErrorCode\('permission'\)/);
  assert.match(scanner, /queueCameraOp\(async \(\) =>/);
  assert.match(scanner, /scannerRef\.current\.clear\(\)/);
  assert.match(scanner, /navigator\.permissions\.query/);
  assert.match(scanner, /visibilitychange/);
  assert.match(scanner, /permission\.state === 'granted'/);
  assert.match(scanner, /void startCamera\(\)/);
  assert.match(scanner, /Jaribu tena/);
  assert.match(scanner, /Try again/);
  assert.match(scanner, /cameraRetrying/);
  assert.match(scanner, /USB or Bluetooth scanner/);
  assert.match(scanner, /getBarcodeScanBox/);
  assert.match(scanner, /findBarcodeProduct/);
});

test('product exports and import templates produce true XLSX workbooks, not renamed CSV files', async () => {
  const productSource = await read('src/modules/products/DashboardProducts.tsx');
  const exporterSource = await read('src/shared/utils/excelExport.ts');
  assert.match(productSource, /orvix_bulk_products_template\.xlsx/);
  assert.match(productSource, /orvix_universal_products_template\.xlsx/);
  assert.match(productSource, /orvix-product-catalogue-[^\n]+\.xlsx/);
  assert.match(exporterSource, /XLSX\.utils\.aoa_to_sheet/);
  assert.match(exporterSource, /bookType: 'xlsx'/);
  assert.match(productSource, /readExcelFileAsCsvText\(file\)/);
});

test('reports use tenant-scoped normalized treasury and stock-adjustment RPCs', async () => {
  const report = await read('src/modules/reports/DashboardReports.tsx');
  const source = await read('src/modules/reports/utils/useAuthoritativeReportData.ts');
  const migration = await read('supabase/migrations/20261031110000_reports_treasury_stock_adjustment.sql');
  const workspace = await read('src/shared/utils/tenantWorkspace.ts');
  assert.doesNotMatch(report, /deriveLedgerEntries|jasper_stock_adjustments/);
  assert.match(source, /get_current_tenant_treasury_report/);
  assert.match(source, /get_current_tenant_stock_adjustments/);
  assert.match(migration, /private\.can_read_branch/);
  assert.match(migration, /private\.has_branch_permission/);
  assert.match(migration, /create table if not exists public\.stock_adjustments/);
  assert.match(workspace, /save_current_branch_products_with_adjustment/);
  assert.match(workspace, /if \(stockAudit \|\| !missingRpc\)/);
});

test('camera scanner and Excel engine load on demand rather than with the POS/products screen', async () => {
  const pos = await read('src/modules/pos/DashboardPOS.tsx');
  const products = await read('src/modules/products/DashboardProducts.tsx');
  const lazyScanner = await read('src/shared/components/LazyDashboardBarcodeScanner.tsx');
  assert.match(pos, /from '\.\.\/\.\.\/shared\/components\/LazyDashboardBarcodeScanner'/);
  assert.match(products, /from '\.\.\/\.\.\/shared\/components\/LazyDashboardBarcodeScanner'/);
  assert.match(lazyScanner, /lazy\(\(\) => import\('\.\/DashboardBarcodeScanner'\)\)/);
  assert.match(lazyScanner, /if \(!props\.isOpen\) return null/);
  assert.doesNotMatch(products, /^import\s+\{[^\n]+\}\s+from '\.\.\/\.\.\/shared\/utils\/excelExport'/m);
  assert.match(products, /await import\('\.\.\/\.\.\/shared\/utils\/excelExport'\)/);
});

test('product catalogue search is memoized instead of re-running on unrelated UI state updates', async () => {
  const products = await read('src/modules/products/DashboardProducts.tsx');
  assert.match(products, /const filteredProducts = useMemo\(\(\) => \{/);
  assert.match(products, /\}, \[products, searchTerm\]\);/);
});
