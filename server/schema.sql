-- Safe to reapply to the original schema. Keep the grants and definitions atomic.
begin;
create table if not exists public.project_requests (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  requested_at timestamptz not null default now(),
  approval_hash text not null unique,
  approved_at timestamptz,
  consumed_at timestamptz
);
alter table public.project_requests enable row level security;
revoke all on public.project_requests from public, anon, authenticated;
grant select, insert, update, delete on public.project_requests to service_role;
create index if not exists project_requests_time on public.project_requests(requested_at);
create index if not exists project_requests_email_time on public.project_requests(email, requested_at);

create or replace function public.request_projects(recipient text, digest text) returns text
language plpgsql security invoker set search_path = '' as $$
begin
  if recipient is null or length(recipient) not between 3 and 254 or
     digest is null or digest !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid request' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(3496088);
  delete from public.project_requests where requested_at < now() - interval '14 days';
  -- At capacity every applicant sees the same response, including recent duplicates.
  if (select count(*) from public.project_requests where requested_at > now() - interval '1 hour') >= 30 then
    return 'busy';
  end if;
  if exists (select from public.project_requests where email = recipient and requested_at > now() - interval '15 minutes') then
    return 'duplicate';
  end if;
  insert into public.project_requests(email, approval_hash) values (recipient,digest);
  return 'created';
end;
$$;

-- Retrying delivery keeps the original deadline.
create or replace function public.approve_project_request(digest text)
returns table (id uuid, email text, approved_at timestamptz)
language sql security invoker set search_path = '' as $$
  update public.project_requests r set approved_at = coalesce(r.approved_at, now())
  where r.approval_hash = digest and r.consumed_at is null
    and ((r.approved_at is null and r.requested_at > now() - interval '7 days')
         or r.approved_at > now() - interval '3 hours')
  returning r.id, r.email, r.approved_at;
$$;

create or replace function public.consume_project_invite(request_id uuid) returns boolean
language sql security invoker set search_path = '' as $$
  with claimed as (
    update public.project_requests set consumed_at = now()
    where id = request_id and consumed_at is null and approved_at > now() - interval '3 hours'
    returning id
  ) select exists(select from claimed);
$$;
revoke all on function public.request_projects(text,text), public.approve_project_request(text), public.consume_project_invite(uuid) from public, anon, authenticated;
grant execute on function public.request_projects(text,text), public.approve_project_request(text), public.consume_project_invite(uuid) to service_role;
insert into storage.buckets(id,name,public) values ('projects','projects',false)
on conflict (id) do update set public = false where storage.buckets.public is distinct from false;
commit;
