-- Request intake / review only. No account, tenant or business records are deleted.
create table public.orvix_account_deletion_requests (
 id uuid primary key default gen_random_uuid(),
 requester_user_id uuid not null,
 tenant_id uuid not null,
 scope text not null check(scope in ('own_account','business_closure')),
 status text not null default 'submitted' check(status in ('submitted','verifying','pending_execution','needs_verification')),
 review_code text check(review_code in ('identity_review_started','identity_scope_verified','identity_or_scope_unverified')),
 last_actor_user_id uuid not null,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(requester_user_id,tenant_id,scope)
);
create index orvix_deletion_status_idx on public.orvix_account_deletion_requests(status,created_at);
create table public.orvix_account_deletion_audit (
 id uuid primary key default gen_random_uuid(),
 request_id uuid not null references public.orvix_account_deletion_requests(id),
 actor_user_id uuid not null,
 previous_status text,
 new_status text not null,
 review_code text,
 created_at timestamptz not null default now()
);
alter table public.orvix_account_deletion_requests enable row level security;
alter table public.orvix_account_deletion_requests force row level security;
alter table public.orvix_account_deletion_audit enable row level security;
alter table public.orvix_account_deletion_audit force row level security;
revoke all on public.orvix_account_deletion_requests, public.orvix_account_deletion_audit from public, anon, authenticated, service_role;
grant select,insert,update on public.orvix_account_deletion_requests to service_role;
grant select,insert on public.orvix_account_deletion_audit to service_role;
-- No direct client policies or SECURITY DEFINER privilege elevation.
create function public.orvix_deletion_request_guard() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op='INSERT' then
    if new.status <> 'submitted' or new.review_code is not null or new.last_actor_user_id <> new.requester_user_id then
      raise exception 'Invalid deletion request';
    end if;
    if not exists(select 1 from public.users u where u.id=new.requester_user_id and u.tenant_id=new.tenant_id and u.is_active is true and coalesce(u.is_saas_staff,false)=false and (
      (new.scope='own_account' and u.account_type='business_staff' and not exists(select 1 from public.subscriber_source_tracking s where s.tenant_id=u.tenant_id and s.subscriber_user_id=u.id and s.registration_source='business_registration')) or
      (new.scope='business_closure' and u.account_type='business_user' and (lower(u.role) in ('admin','owner','tenant_admin') or lower(u.role_key) in ('admin','owner','tenant_admin'))
       and (select count(*) from public.subscriber_source_tracking s where s.tenant_id=u.tenant_id and s.registration_source='business_registration')=1
       and exists(select 1 from public.subscriber_source_tracking s where s.tenant_id=u.tenant_id and s.subscriber_user_id=u.id and s.registration_source='business_registration'))
    )) then raise exception 'Invalid requester scope'; end if;
    new.created_at=now();new.updated_at=new.created_at;
  else
    if (new.id,new.requester_user_id,new.tenant_id,new.scope,new.created_at) is distinct from (old.id,old.requester_user_id,old.tenant_id,old.scope,old.created_at) then raise exception 'Immutable request identity'; end if;
    if not exists(select 1 from public.users u where u.id=new.last_actor_user_id and u.is_active is true and u.account_type='super_admin' and u.tenant_id is null and u.active_tenant is null) then raise exception 'Invalid review actor'; end if;
    if not ((old.status in ('submitted','needs_verification') and new.status='verifying' and new.review_code='identity_review_started') or
      (old.status='verifying' and new.status='pending_execution' and new.review_code='identity_scope_verified') or
      (old.status='verifying' and new.status='needs_verification' and new.review_code='identity_or_scope_unverified')) then raise exception 'Invalid review transition'; end if;
    if new.review_code is null then raise exception 'Review code required'; end if;
    if new.status='pending_execution' then
    if not exists(select 1 from public.users u where u.id=new.requester_user_id and u.tenant_id=new.tenant_id and u.is_active is true and coalesce(u.is_saas_staff,false)=false and (
      (new.scope='own_account' and u.account_type='business_staff' and not exists(select 1 from public.subscriber_source_tracking s where s.tenant_id=u.tenant_id and s.subscriber_user_id=u.id and s.registration_source='business_registration')) or
      (new.scope='business_closure' and u.account_type='business_user' and (lower(u.role) in ('admin','owner','tenant_admin') or lower(u.role_key) in ('admin','owner','tenant_admin'))
       and (select count(*) from public.subscriber_source_tracking s where s.tenant_id=u.tenant_id and s.registration_source='business_registration')=1
       and exists(select 1 from public.subscriber_source_tracking s where s.tenant_id=u.tenant_id and s.subscriber_user_id=u.id and s.registration_source='business_registration'))
    )) then raise exception 'Invalid requester scope'; end if;
    end if;
    new.updated_at=now();
  end if;
  return new;
end $$;
revoke all on function public.orvix_deletion_request_guard() from public, anon, authenticated;
grant execute on function public.orvix_deletion_request_guard() to service_role;
create trigger orvix_deletion_guard before insert or update on public.orvix_account_deletion_requests for each row execute function public.orvix_deletion_request_guard();
create function public.orvix_deletion_request_audit() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.orvix_account_deletion_audit(request_id,actor_user_id,previous_status,new_status,review_code)
    values(new.id,new.last_actor_user_id,case when tg_op='UPDATE' then old.status else null end,new.status,new.review_code);
  return new;
end $$;
revoke all on function public.orvix_deletion_request_audit() from public, anon, authenticated;
grant execute on function public.orvix_deletion_request_audit() to service_role;
create trigger orvix_deletion_audit after insert or update on public.orvix_account_deletion_requests for each row execute function public.orvix_deletion_request_audit();
