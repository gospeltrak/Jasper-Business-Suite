// Tenant-scoped staff password change. Dependencies are injected so this
// sensitive operation can be tested without touching production Auth.
export type StaffPasswordResetActor = {
  authUser: { id: string };
  tenantId: string;
  profile: { tenant_id?: string | null; role?: string | null; role_key?: string | null; is_active?: boolean | null };
};

export type StaffPasswordResetTarget = {
  id: string; tenant_id: string; account_type: string; is_active: boolean | null; email: string;
};

type ResetDependencies = {
  findTarget: (tenantId: string, id: string) => Promise<StaffPasswordResetTarget | null>;
  updatePassword: (id: string, password: string) => Promise<void>;
};

export async function resetExistingStaffPassword(
  actor: StaffPasswordResetActor | null,
  id: string,
  email: string,
  password: string,
  dependencies: ResetDependencies,
): Promise<'updated' | 'forbidden' | 'invalid'> {
  const role = String(actor?.profile?.role_key || actor?.profile?.role || '').trim().toLowerCase();
  if (!actor || actor.profile.is_active === false || actor.profile.tenant_id !== actor.tenantId ||
      !['admin', 'owner', 'superadmin', 'super_admin'].includes(role)) return 'forbidden';
  if (id === actor.authUser.id) return 'forbidden';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ||
      !email.includes('@') || password.length < 10 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) return 'invalid';

  const target = await dependencies.findTarget(actor.tenantId, id);
  if (!target || target.id !== id || target.tenant_id !== actor.tenantId ||
      target.account_type !== 'business_staff' || target.is_active !== true ||
      target.email.trim().toLowerCase() !== email.trim().toLowerCase()) return 'forbidden';

  // Never create, delete, reassign or update the business profile here.
  await dependencies.updatePassword(target.id, password);
  return 'updated';
}
