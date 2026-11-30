-- Decisions every 150 ms: a 120-second run can use at most 800, so the run cap
-- can no longer end a run early. The daily and lifetime budgets are removed.
-- Per-second rates still stop a runaway client: 10 per run allows one 150 ms
-- run with retries, and 20 project-wide allows two at once.
alter table jev_private.admissions
  drop constraint admissions_seq_check,
  add constraint admissions_seq_check check (seq between 1 and 800);

create or replace function public.jev_admit(p_digest text, p_run uuid, p_seq integer) returns text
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
  if n >= 800 then return 'run_budget'; end if;
  if p_seq is null or p_seq <> n + 1 then return 'sequence'; end if;
  if exists(select 1 from jev_private.admissions where run_id = p_run and not finished
            and admitted_at > t - interval '30 seconds') then return 'in_flight'; end if;
  if (select count(*) from jev_private.admissions where run_id = p_run and admitted_at > t - interval '1 second') >= 10
    or (select count(*) from jev_private.admissions where admitted_at > t - interval '1 second') >= 20
    then return 'rate'; end if;
  insert into jev_private.admissions(run_id,seq,admitted_at) values (p_run,p_seq,t);
  return 'ok';
end;
$$;
