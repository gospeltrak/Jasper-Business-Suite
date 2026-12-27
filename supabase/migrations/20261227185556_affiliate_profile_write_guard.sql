SET LOCAL lock_timeout = '5s';
-- Draft migration for isolated review. Do not apply to production before approval.
-- Restricts browser writes while preserving trusted registration, ledger and admin flows.
-- No data rewriting, no new dependencies, no new network calls.
create or replace function private.enforce_affiliate_profile_write_guard()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $guard$
declare
  v_allowed text[];
  v_code_changed boolean;
begin
  -- SECURITY DEFINER accounting RPCs and the trusted backend write under
  -- their database role, not a browser-supplied JWT claim.
  if current_user in ('postgres', 'service_role') then
    return new;
  end if;

  -- Match the existing platform-admin predicate without granting private-schema
  -- USAGE to browser roles. RLS already permits a user to read their own
  -- public.users row. The assurance level comes from the verified JWT.
  if current_user = 'authenticated' and exists (
    select 1 from public.users as app_user
    where app_user.id = auth.uid()
      and app_user.is_active
      and app_user.account_type = 'super_admin'
      and app_user.tenant_id is null
      and app_user.active_tenant is null
      and coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
  ) then
    return new;
  end if;

  -- Registration is performed by the verified server endpoint. No arbitrary
  -- client insert (including an upsert that creates a new profile) is allowed.
  if tg_op = 'INSERT' then
    raise exception using errcode = '42501',
      message = 'Affiliate and Partner registration must use the verified server.';
  end if;
  if current_user <> 'authenticated' or auth.uid() is null
     or old.user_id is distinct from auth.uid() then
    raise exception using errcode = '42501', message = 'Profile access denied.';
  end if;

  -- Only the fields actually used by the existing profile forms may change.
  -- Anything new/unknown, including status, identity, hierarchy, financial
  -- totals or verification, is implicitly protected.
  v_allowed := array['display_name','phone_whatsapp','payout_method','payout_account',
    'country','region','district','location','promo_code','referral_slug','updated_at'];
  if tg_table_schema = 'public' and tg_table_name = 'affiliates' then
    v_allowed := v_allowed || array['referral_code','profile_image_url'];
  elsif tg_table_schema = 'public' and tg_table_name = 'affiliate_partners' then
    v_allowed := v_allowed || array['promo_code_locked'];
  else
    raise exception using errcode = '42501', message = 'Unexpected profile type.';
  end if;
  if (to_jsonb(new) - v_allowed) is distinct from (to_jsonb(old) - v_allowed) then
    raise exception using errcode = '42501', message = 'Protected profile fields cannot be edited.';
  end if;

  -- Affiliate code validation/one-time marker remains enforced by the
  -- existing trigger. This trigger must run before it, so a caller cannot
  -- send their own change marker. Partner locking is now enforced at DB level.
  if tg_table_name = 'affiliate_partners' then
    v_code_changed := (new.promo_code, new.referral_slug)
      is distinct from (old.promo_code, old.referral_slug);
    if v_code_changed then
      if coalesce(old.promo_code_locked, false) then
        raise exception using errcode = '42501', message = 'Promo code is locked.';
      end if;
      if new.promo_code is null or new.promo_code !~ '^[A-Z0-9_-]{3,20}$'
        or new.referral_slug is distinct from lower(new.promo_code) then
        raise exception using errcode = '22023', message = 'Invalid promo code format.';
      end if;
      new.promo_code_locked := true;
    elsif new.promo_code_locked is distinct from old.promo_code_locked then
      raise exception using errcode = '42501', message = 'Promo code lock cannot be edited.';
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$guard$;

-- Alphabetical trigger order preserves the existing validated affiliate promo
-- marker update. Trigger execution is not a public RPC.
drop trigger if exists a00_affiliate_profile_write_guard on public.affiliates;
create trigger a00_affiliate_profile_write_guard
before insert or update on public.affiliates
for each row execute function private.enforce_affiliate_profile_write_guard();

drop trigger if exists a00_partner_profile_write_guard on public.affiliate_partners;
create trigger a00_partner_profile_write_guard
before insert or update on public.affiliate_partners
for each row execute function private.enforce_affiliate_profile_write_guard();

revoke execute on function private.enforce_affiliate_profile_write_guard() from public, anon, authenticated;
-- Existing trigger routine is not intended as an API endpoint.
revoke execute on function public.enforce_affiliate_promo_change_once() from public, anon, authenticated;
