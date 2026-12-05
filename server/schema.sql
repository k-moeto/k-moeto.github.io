-- Run once in the Supabase SQL editor.
create table public.project_requests (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  requested_at timestamptz not null default now(),
  approval_hash text not null unique,
  approved_at timestamptz,
  consumed_at timestamptz
);
alter table public.project_requests enable row level security;
revoke all on public.project_requests from anon, authenticated;
create index project_requests_time on public.project_requests(requested_at);

create function public.request_projects(recipient text, digest text) returns text
language plpgsql as $$
begin
  perform pg_advisory_xact_lock(3496088);
  delete from public.project_requests where requested_at < now() - interval '14 days';
  if exists (select from public.project_requests where email = recipient and requested_at > now() - interval '15 minutes') then
    return 'duplicate';
  end if;
  if (select count(*) from public.project_requests where requested_at > now() - interval '1 hour') >= 30 then
    return 'busy';
  end if;
  insert into public.project_requests(email, approval_hash) values (recipient,digest);
  return 'created';
end;
$$;

-- Retrying delivery keeps the original deadline.
create function public.approve_project_request(digest text)
returns table (id uuid, email text, approved_at timestamptz)
language sql as $$
  update public.project_requests r set approved_at = coalesce(r.approved_at, now())
  where r.approval_hash = digest and r.consumed_at is null
    and r.requested_at > now() - interval '7 days'
    and (r.approved_at is null or r.approved_at > now() - interval '3 hours')
  returning r.id, r.email, r.approved_at;
$$;

create function public.consume_project_invite(request_id uuid) returns boolean
language sql as $$
  with claimed as (
    update public.project_requests set consumed_at = now()
    where id = request_id and consumed_at is null and approved_at > now() - interval '3 hours'
    returning id
  ) select exists(select from claimed);
$$;
revoke all on function public.request_projects(text,text), public.approve_project_request(text), public.consume_project_invite(uuid) from public, anon, authenticated;
grant execute on function public.request_projects(text,text), public.approve_project_request(text), public.consume_project_invite(uuid) to service_role;
insert into storage.buckets(id,name,public) values ('projects','projects',false);
