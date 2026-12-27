import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const sql = readFileSync(new URL('../supabase/migrations/20261227185556_affiliate_profile_write_guard.sql', import.meta.url), 'utf8');
const smoke = readFileSync(new URL('../tests/sql/affiliate_profile_write_guard_smoke.sql', import.meta.url), 'utf8');
test('profile guard uses caller role, MFA admin predicate and own identity', () => {
  assert.match(sql,/security invoker/i);
  assert.match(sql,/current_user in \('postgres', 'service_role'\)/);
  assert.match(sql,/current_user = 'authenticated' and exists/);
  assert.match(sql,/app_user\.id = auth\.uid\(\)/);
  assert.match(sql,/app_user\.account_type = 'super_admin'/);
  assert.match(sql,/app_user\.tenant_id is null/);
  assert.match(sql,/app_user\.active_tenant is null/);
  assert.match(sql,/auth\.jwt\(\) ->> 'aal'/);
  assert.doesNotMatch(sql,/grant usage on schema private/i);
  assert.match(sql,/old\.user_id is distinct from auth\.uid\(\)/);
  assert.match(sql,/if tg_op = 'INSERT' then\s+raise exception/);
});
test('only self-service fields are allowed; all other fields fail closed', () => {
  const allow = sql.match(/v_allowed := array\[([^;]+)\]/)[1];
  for (const field of ['display_name','phone_whatsapp','payout_method','payout_account','country','region','district','location','promo_code','referral_slug']) assert.ok(allow.includes("'" + field + "'"),field);
  for (const field of ['status','is_disabled','user_id','parent_super_agent_id','tin_status','gross_commission','net_payout','manager_commission','promo_code_changed_at']) assert.ok(!allow.includes("'" + field + "'"),field);
  assert.match(sql,/to_jsonb\(new\) - v_allowed\) is distinct from \(to_jsonb\(old\) - v_allowed/);
});
test('both guarded tables have early triggers and partner lock is server-enforced', () => {
  assert.match(sql,/create trigger a00_affiliate_profile_write_guard\s+before insert or update on public\.affiliates/);
  assert.match(sql,/create trigger a00_partner_profile_write_guard\s+before insert or update on public\.affiliate_partners/);
  assert.match(sql,/coalesce\(old\.promo_code_locked, false\)/);
  assert.match(sql,/new\.promo_code_locked := true/);
  assert.match(sql,/new\.promo_code_locked is distinct from old\.promo_code_locked/);
  assert.match(sql,/revoke execute on function public\.enforce_affiliate_promo_change_once\(\) from public, anon, authenticated/);
});
test('migration draft is additive and isolated smoke exercises permissions', () => {
  assert.doesNotMatch(sql,/\b(?:delete from|truncate|drop table)\b/i);
  assert.match(smoke,/fresh disposable PostgreSQL database/);
  assert.match(smoke,/begin;/i);
  assert.match(smoke,/rollback;/i);
  for(const label of ['Cross-affiliate write succeeded','MFA admin operation failed','Trusted onboarding failed','Protected commission update succeeded','Partner commission update succeeded','Partner second code change succeeded']) assert.ok(smoke.includes(label),label);
});
