-- Run ONLY against a fresh disposable PostgreSQL database, never production.
\set ON_ERROR_STOP on
begin;
do $$ begin
 if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
 if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
 if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end $$;
-- The earlier disposable security fixture creates service_role without BYPASSRLS.
-- Match production here, inside the rolled-back test transaction.
alter role service_role bypassrls;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$
 select nullif(current_setting('test.uid',true),'')::uuid
$$;
create function private.is_platform_admin() returns boolean language sql stable as $$
 select auth.uid()='00000000-0000-0000-0000-000000000099'::uuid
   and current_setting('test.aal',true)='aal2'
$$;
create function auth.jwt() returns jsonb language sql stable as $$
 select jsonb_build_object('aal', current_setting('test.aal',true))
$$;
-- Production has no private-schema USAGE for authenticated; model that.
grant usage on schema auth to authenticated;
create table public.users (
 id uuid primary key, is_active boolean, account_type text, tenant_id uuid, active_tenant uuid
);
alter table public.users enable row level security;
grant select on public.users to authenticated;
create policy user_self on public.users for select to authenticated using (id=auth.uid());
insert into public.users values
 ('00000000-0000-0000-0000-000000000001',true,'affiliate',null,null),
 ('00000000-0000-0000-0000-000000000003',true,'partner',null,null),
 ('00000000-0000-0000-0000-000000000099',true,'super_admin',null,null);
create table public.affiliates (
 id uuid primary key,user_id uuid not null, display_name text, phone_whatsapp text,
 payout_method text,payout_account text,country text,region text,district text,location text,
 promo_code text,referral_code text,referral_slug text,profile_image_url text,
 promo_code_changed_at timestamptz, updated_at timestamptz default now(),
 parent_super_agent_id text, status text, is_disabled boolean default false,
 gross_commission numeric default 0, net_payout numeric default 0, tin_status text default 'not_submitted'
);
create table public.affiliate_partners (
 id uuid primary key,user_id uuid not null, display_name text, phone_whatsapp text,
 payout_method text,payout_account text,country text,region text,district text,location text,
 promo_code text,referral_slug text,promo_code_locked boolean default false,
 updated_at timestamptz default now(), status text, is_disabled boolean default false,
 manager_commission numeric default 0, net_payout numeric default 0, tin_status text default 'not_submitted'
);
alter table public.affiliates enable row level security;
alter table public.affiliate_partners enable row level security;
grant select,insert,update on public.affiliates,public.affiliate_partners to authenticated,service_role;
create policy affiliates_self on public.affiliates for all to authenticated
 using (user_id=auth.uid() or private.is_platform_admin())
 with check (user_id=auth.uid() or private.is_platform_admin());
create policy partner_self on public.affiliate_partners for all to authenticated
 using (user_id=auth.uid() or private.is_platform_admin())
 with check (user_id=auth.uid() or private.is_platform_admin());
-- Use the original production promo trigger, not a reimplementation.
\ir ../../supabase/migrations/20261109170000_affiliate_promo_change_once.sql
\ir ../../supabase/migrations/20261227185556_affiliate_profile_write_guard.sql

insert into public.affiliates(id,user_id,display_name,promo_code,referral_code,referral_slug,status,parent_super_agent_id)
 values ('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000001','Affiliate A','FIRST','FIRST','first','active','partner1'),
 ('00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000002','Affiliate B','OTHER','OTHER','other','active','partner1');
insert into public.affiliate_partners(id,user_id,display_name,promo_code,referral_slug,status)
 values ('00000000-0000-0000-0000-000000000021','00000000-0000-0000-0000-000000000003','Partner A','PARTNER','partner','active');

set local role authenticated;
select set_config('test.uid','00000000-0000-0000-0000-000000000001',true);
select set_config('test.aal','aal1',true);
do $$ 
declare changed int; blocked boolean := false;
begin
 update public.affiliates set display_name='Updated',payout_method='m-pesa',country='Tanzania';
 get diagnostics changed=row_count;
 if changed <> 1 then raise exception 'Self-update must update one affiliate'; end if;
 update public.affiliates set promo_code='NEWCODE', referral_code='NEWCODE',referral_slug='newcode';
 if not exists(select 1 from public.affiliates where promo_code='NEWCODE' and promo_code_changed_at is not null) then
   raise exception 'Promo code should still work once';
 end if;
 begin
   update public.affiliates set promo_code='SECOND',referral_code='SECOND',referral_slug='second';
 exception when raise_exception then blocked := true;
 end;
 if not blocked then raise exception 'Second affiliate code change succeeded'; end if;
 begin update public.affiliates set gross_commission=999; raise exception 'Protected commission update succeeded'; exception when insufficient_privilege then null; end;
 begin update public.affiliates set status='suspended'; raise exception 'Protected status update succeeded'; exception when insufficient_privilege then null; end;
 begin update public.affiliates set parent_super_agent_id='other'; raise exception 'Protected hierarchy update succeeded'; exception when insufficient_privilege then null; end;
 begin update public.affiliates set tin_status='verified'; raise exception 'Protected verification update succeeded'; exception when insufficient_privilege then null; end;
 begin update public.affiliates set promo_code_changed_at=null; raise exception 'Protected marker update succeeded'; exception when insufficient_privilege then null; end;
 begin insert into public.affiliates(id,user_id) values ('00000000-0000-0000-0000-000000000013',auth.uid());
   raise exception 'Direct client registration succeeded'; exception when insufficient_privilege then null; end;
 update public.affiliates set display_name='Cross row' where id='00000000-0000-0000-0000-000000000012';
 get diagnostics changed=row_count;
 if changed <> 0 then raise exception 'Cross-affiliate write succeeded'; end if;
end $$;
select set_config('test.uid','00000000-0000-0000-0000-000000000003',true);
do $$ begin
 update public.affiliate_partners set display_name='Updated Partner', payout_account='test-account';
 update public.affiliate_partners set promo_code='PNEW',referral_slug='pnew',promo_code_locked=true;
 if not exists(select 1 from public.affiliate_partners where promo_code='PNEW' and promo_code_locked) then
   raise exception 'Partner code should still work once';
 end if;
 begin update public.affiliate_partners set promo_code_locked=false; raise exception 'Partner lock reset succeeded'; exception when insufficient_privilege then null; end;
 begin update public.affiliate_partners set manager_commission=999; raise exception 'Partner commission update succeeded'; exception when insufficient_privilege then null; end;
 begin update public.affiliate_partners set tin_status='verified'; raise exception 'Partner verification update succeeded'; exception when insufficient_privilege then null; end;
 begin update public.affiliate_partners set promo_code='SECOND',referral_slug='second'; raise exception 'Partner second code change succeeded'; exception when insufficient_privilege then null; end;
end $$;
select set_config('test.uid','00000000-0000-0000-0000-000000000099',true);
select set_config('test.aal','aal1',true);
do $$ declare changed int; begin
 update public.affiliates set status='inactive';
 get diagnostics changed=row_count;
 if changed<>0 then raise exception 'Admin without MFA wrote data'; end if;
end $$;
select set_config('test.aal','aal2',true);
update public.affiliates set status='inactive',gross_commission=25
where id='00000000-0000-0000-0000-000000000011';
do $$ begin
 if not exists(select 1 from public.affiliates where id='00000000-0000-0000-0000-000000000011' and status='inactive' and gross_commission=25) then
  raise exception 'MFA admin operation failed';
 end if;
end $$;
reset role;
set local role service_role;
update public.affiliate_partners set manager_commission=10;
insert into public.affiliates(id,user_id,status)
 values ('00000000-0000-0000-0000-000000000014','00000000-0000-0000-0000-000000000004','active');
reset role;
do $$ begin
 if not exists(select 1 from public.affiliate_partners where manager_commission=10) then raise exception 'Trusted ledger update failed'; end if;
 if not exists(select 1 from public.affiliates where id='00000000-0000-0000-0000-000000000014') then raise exception 'Trusted onboarding failed'; end if;
 if has_function_privilege('anon','public.enforce_affiliate_promo_change_once()','EXECUTE') or
    has_function_privilege('authenticated','public.enforce_affiliate_promo_change_once()','EXECUTE') then
    raise exception 'Public trigger entrypoint remains callable';
 end if;
end $$;
rollback;
