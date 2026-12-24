import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resetExistingStaffPassword, type StaffPasswordResetActor, type StaffPasswordResetTarget } from '../src/server/staffPasswordReset.ts';

const server = fs.readFileSync('server.ts', 'utf8');
const login = fs.readFileSync('src/modules/auth/LoginPage.tsx', 'utf8');
const staff = fs.readFileSync('src/modules/staff/DashboardStaff.tsx', 'utf8');
const app = fs.readFileSync('src/App.tsx', 'utf8');
const dashboard = fs.readFileSync('src/components/Dashboard.tsx', 'utf8');
const migration = fs.readFileSync('supabase/migrations/20260812000200_staff_google_invitations.sql', 'utf8');

test('staff invitation stores only a hash and is time-limited and single-use', () => {
  assert.match(server, /randomBytes\(32\)/);
  assert.match(server, /createHash\('sha256'\)\.update\(rawToken\)/);
  assert.match(server, /24 \* 60 \* 60 \* 1000/);
  assert.match(server, /\.eq\('status', 'pending'\).*select\('id'\)/s);
  assert.doesNotMatch(migration, /raw_token/i);
});

test('Google acceptance enforces exact invited email and server-owned access', () => {
  assert.match(server, /normalizeEmail\(authUser\.email\) !== normalizeEmail\(invitation\.email\)/);
  assert.match(server, /tenant_id: invitation\.tenant_id/);
  assert.match(server, /branch_id: invitation\.branch_id/);
  assert.match(server, /role_permissions: resolveRolePermissionsForResponse\(invitation\.permissions\)/);
  assert.match(server, /rolePermissions: resolveRolePermissionsForResponse\(invitation\.permissions\)/);
  assert.match(server, /role: invitation\.role_key/);
});

test('staff role, permissions, and branch survive registration and reload', () => {
  assert.match(staff, /branchId: regBranchId \|\| activeBranchId \|\| activeBranchContext\?\.id/);
  assert.match(app, /rolePermissions: profileRolePermissions/);
  assert.match(app, /resolveProfileRolePermissions\(userProfile\.role_permissions\)/);
  assert.match(app, /isBusinessStaff && staffRoleKey/);
  assert.match(server, /const resolvedRole = isBusinessStaff && userProfile\.role_key/);
  assert.match(dashboard, /mergeSettingsForSync\(updated, systemSettings\)/);
});

test('staff form collects an email and password for the admin-set login', () => {
  assert.match(staff, /Staff Password/);
  assert.match(staff, /type="email" required/);
  assert.match(login, /accept-staff-invitation/);
  assert.match(login, /callback\.searchParams\.set\('staffInvite', staffInvite\)/);
});

test('invitation table is inaccessible to browser roles', () => {
  assert.match(migration, /force row level security/i);
  assert.match(migration, /revoke all on public\.staff_google_invitations from anon, authenticated/i);
});

test('a staff member can be granted All Branches access with matching write permissions everywhere', () => {
  const accessScopeMigration = fs.readFileSync(
    'supabase/migrations/20260926010000_staff_invitation_branch_access_scope.sql',
    'utf8',
  );
  assert.match(accessScopeMigration, /access_scope in \('assigned_branches', 'all_branches'\)/);

  // The invitation carries the chosen scope through to acceptance, where it
  // is applied to both the read-side profile and the tenant-wide write grants
  // -- read access alone would leave an "All Branches" staff unable to
  // actually record a sale/expense/etc on any branch but their original one.
  assert.match(server, /access_scope: accessScope, created_by: admin\.authUser\.id/);
  assert.match(server, /const syncStaffBranchAccessScope = async/);
  assert.match(server, /branch_staff_access_profiles/);
  assert.match(server, /branch_permission_grants/);
  assert.match(server, /await syncStaffBranchAccessScope\(\{/);
  assert.match(server, /app\.get\('\/api\/staff\/branch-access'/);
  assert.match(server, /app\.post\('\/api\/staff\/branch-access'/);

  // The Staff tab lets an admin pick which branch and All-Branches-vs-single
  // for both a brand-new hire (registration form) and an existing one
  // (profile), instead of silently defaulting to whichever branch the admin
  // happened to be viewing.
  assert.match(staff, /const \[availableBranches, setAvailableBranches\]/);
  assert.match(staff, /createStaffCredentials\(newStaff, registerPassword, regAccessScope\)/);
  assert.match(staff, /createStaffCredentials\(selectedStaff, profilePassword, profileAccessScope\)/);
  assert.match(staff, /changeStaffPassword\(profileAuthUserId, profileLoginEmail, profilePassword\)/);
  assert.match(staff, /const saveStaffBranchAccess = async/);
});

const tenantA = '10000000-1000-4000-8000-000000000001';
const tenantB = '10000000-1000-4000-8000-000000000002';
const actorId = '20000000-2000-4000-8000-000000000001';
const staffId = '20000000-2000-4000-8000-000000000002';
const email = 'staff@example.test';
const actor: StaffPasswordResetActor = { authUser: { id: actorId }, tenantId: tenantA,
  profile: { tenant_id: tenantA, role: 'Admin', is_active: true } };
const target: StaffPasswordResetTarget = { id: staffId, tenant_id: tenantA, account_type: 'business_staff', is_active: true, email };

test('existing staff reset updates only the same Auth identity; old password fails in a simulated Auth service', async () => {
  let current = 'OldPassword123!';
  const profile = { ...target, role: 'Cashier', branchId: 'branch-one', permissions: { pos: true } };
  const before = structuredClone(profile);
  const calls: string[] = [];
  const dependencies = {
    async findTarget(tenantId: string, id: string) { assert.equal(tenantId, tenantA); assert.equal(id, staffId); return profile; },
    async updatePassword(id: string, password: string) { calls.push(id); current = password; },
  };
  assert.equal(await resetExistingStaffPassword(actor, staffId, email, 'NewPassword456!', dependencies), 'updated');
  assert.deepEqual(calls, [staffId]);
  assert.equal(current === 'OldPassword123!', false);
  assert.equal(current === 'NewPassword456!', true);
  assert.deepEqual(profile, before);
});

test('staff reset denies anonymous, cashier, role substring, inactive actor, other tenant actor and self reset before lookup', async () => {
  const noCall = { async findTarget() { assert.fail('lookup must not run'); }, async updatePassword() { assert.fail('update must not run'); } };
  for (const unauthorized of [
    null,
    { ...actor, profile: { ...actor.profile, role: 'Cashier' } },
    { ...actor, profile: { ...actor.profile, role_key: 'Admin Assistant' } },
    { ...actor, profile: { ...actor.profile, is_active: false } },
    { ...actor, tenantId: tenantB },
  ]) assert.equal(await resetExistingStaffPassword(unauthorized, staffId, email, 'NewPassword456!', noCall), 'forbidden');
  assert.equal(await resetExistingStaffPassword(actor, actorId, email, 'NewPassword456!', noCall), 'forbidden');
  assert.equal(await resetExistingStaffPassword(actor, staffId, email, 'short', noCall), 'invalid');
});

test('reset fails closed for another tenant, owner account, disabled staff, wrong email, missing account and mismatched ID', async () => {
  for (const wrong of [
    { ...target, tenant_id: tenantB },
    { ...target, account_type: 'business_user' },
    { ...target, is_active: false },
    { ...target, email: 'other@example.test' },
    { ...target, id: actorId },
    null,
  ]) {
    const dependencies = { async findTarget() { return wrong; }, async updatePassword() { assert.fail('must not change unrelated account'); } };
    assert.equal(await resetExistingStaffPassword(actor, staffId, email, 'NewPassword456!', dependencies), 'forbidden');
  }
});

test('Auth failure is not acknowledged as success and never creates another account', async () => {
  const dependencies = { async findTarget() { return target; }, async updatePassword() { throw new Error('mock Auth failure'); } };
  await assert.rejects(resetExistingStaffPassword(actor, staffId, email, 'NewPassword456!', dependencies), /mock Auth failure/);
});

test('password reset route keeps create-only duplicate protection, scopes target, sends only password and requires Auth confirmation', () => {
  const create = server.slice(server.indexOf("app.post('/api/staff/create-credentials'"), server.indexOf("app.post('/api/staff/reset-password'"));
  const reset = server.slice(server.indexOf("app.post('/api/staff/reset-password'"), server.indexOf("// Removing a staff member from the Staff menu's HR list"));
  assert.match(create, /if \(existing\).*DUPLICATE_ERROR/);
  assert.match(create, /auth.admin.createUser/);
  assert.match(reset, /getTenantAdminRequestProfile\(req\)/);
  assert.match(reset, /\.eq\('id', id\)\.eq\('tenant_id', tenantId\)/);
  assert.match(reset, /\.eq\('account_type', 'business_staff'\)\.eq\('is_active', true\)/);
  assert.match(reset, /updateUserById\(id, \{ password \}\)/);
  assert.match(reset, /data\?\.user\?\.id !== id/);
  assert.doesNotMatch(reset, /createUser|deleteUser|upsert|syncStaffBranchAccessScope/);
  assert.match(staff, /fetch\('\/api\/staff\/reset-password'/);
  assert.match(staff, /result.status !== 'updated'/);
  assert.match(staff, /profileAuthUserId \? 'Changing password…' : 'Creating…'/);
  assert.match(staff, /setProfileLoginEmail\(staff.email\?\.trim\(\).toLowerCase\(\)/);
  assert.match(staff, /currentEmail !== profileLoginEmail/);
});
