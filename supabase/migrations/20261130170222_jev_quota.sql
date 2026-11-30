create schema jev_private;
revoke all on schema jev_private from public, anon, authenticated;
grant usage on schema jev_private to service_role;

create table jev_private.operator_pass (
  digest text primary key,
  expires_at timestamptz not null
);
create table jev_private.admissions (
  run_id uuid not null,
  seq integer not null check (seq between 1 and 48),
  admitted_at timestamptz not null,
  finished boolean not null default false,
  primary key (run_id, seq)
);
create index admissions_time on jev_private.admissions (admitted_at);
alter table jev_private.operator_pass enable row level security;
alter table jev_private.admissions enable row level security;
revoke all on all tables in schema jev_private from public, anon, authenticated;
grant select on jev_private.operator_pass to service_role;
grant select, insert, update on jev_private.admissions to service_role;

-- Run in the owner's SQL Editor. Only the digest is stored.
create function jev_private.issue_operator_pass() returns text
language plpgsql security invoker set search_path = '' as $$
declare
  pass text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  delete from jev_private.operator_pass where expires_at <= now();
  insert into jev_private.operator_pass values
    (encode(sha256(convert_to(pass,'UTF8')), 'hex'), now() + interval '24 hours');
  return pass;
end;
$$;
revoke all on function jev_private.issue_operator_pass() from public, anon, authenticated, service_role;

create function public.jev_operator_ok(p_digest text) returns boolean
language sql stable security invoker set search_path = '' as $$
  select exists(select 1 from jev_private.operator_pass where digest = p_digest and expires_at > now())
$$;

create function public.jev_admit(p_digest text, p_run uuid, p_seq integer) returns text
language plpgsql volatile security invoker set search_path = '' as $$
declare
  t timestamptz;
  n integer;
begin
  if not public.jev_operator_ok(p_digest) then return 'locked'; end if;
  -- Serialize short admission transactions across all Edge instances and tabs.
  perform pg_advisory_xact_lock(169072511, 7538201);
  t := clock_timestamp();
  select count(*) into n from jev_private.admissions where run_id = p_run;
  if n >= 48 then return 'run_budget'; end if;
  if p_seq is null or p_seq <> n + 1 then return 'sequence'; end if;
  if exists(select 1 from jev_private.admissions where run_id = p_run and not finished
            and admitted_at > t - interval '30 seconds') then return 'in_flight'; end if;
  if (select count(*) from jev_private.admissions where run_id = p_run and admitted_at > t - interval '1 second') >= 4
    or (select count(*) from jev_private.admissions where admitted_at > t - interval '1 second') >= 8
    then return 'rate'; end if;
  if (select count(*) from jev_private.admissions where admitted_at >= date_trunc('day',t,'UTC')) >= 400
    or (select count(*) from jev_private.admissions) >= 2000 then return 'total_budget'; end if;
  insert into jev_private.admissions(run_id,seq,admitted_at) values (p_run,p_seq,t);
  return 'ok';
end;
$$;
create function public.jev_finish(p_run uuid, p_seq integer) returns void
language sql volatile security invoker set search_path = '' as $$
  update jev_private.admissions set finished = true where run_id = p_run and seq = p_seq
$$;
revoke all on function public.jev_operator_ok(text), public.jev_admit(text,uuid,integer),
  public.jev_finish(uuid,integer) from public, anon, authenticated;
grant execute on function public.jev_operator_ok(text), public.jev_admit(text,uuid,integer),
  public.jev_finish(uuid,integer) to service_role;
