-- 027: site health tracking (claude/build-brief-site-health-fixes-2026-12-09.md).
-- 1. Field Note opens: new event 'field_note_open', logged only through a server-side RPC
--    that checks the note id and the reader's tier. The client insert policy is NOT widened.
-- 2. Funnel and error log: new table site_funnel_events. Anyone may insert whitelisted steps;
--    nobody can read it from the browser; at most 60 rows per session per hour.
-- 3. Hygiene: privacy_page_views keeps INSERT only for browser roles.
-- Safe to run more than once.

-- 1. Field Note opens --------------------------------------------------------------
alter table public.results_events drop constraint if exists results_events_event_check;
alter table public.results_events add constraint results_events_event_check
  check (event = any (array['login', 'view_sample', 'view_full', 'passcode_redeemed', 'registered', 'field_note_open']));

create or replace function public.results_log_field_note(p_note text)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_note text := upper(trim(coalesce(p_note, '')));
  v_tier text;
begin
  -- Signed-in, real users only (anonymous JWTs and tokenless calls get nothing).
  if auth.uid() is null or not public.results_is_real_user() then return false; end if;
  if v_note not in ('FN-A', 'FN-B', 'FN-D', 'FN-E', 'FN-F', 'FN-G') then return false; end if;

  v_tier := public.results_current_tier();
  if v_tier is null then return false; end if;
  -- FN-A and FN-D are in the free preview; the rest are full-report only.
  if v_note in ('FN-B', 'FN-E', 'FN-F', 'FN-G') and v_tier not in ('full', 'admin') then return false; end if;

  insert into public.results_events (user_id, event, detail)
  values (auth.uid(), 'field_note_open', 'field_note:' || v_note);
  return true;
end;
$function$;

revoke all on function public.results_log_field_note(text) from public, anon;
grant execute on function public.results_log_field_note(text) to authenticated;

-- 2. Funnel and error log -------------------------------------------------------------
create table if not exists public.site_funnel_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  session_id uuid not null,
  page text not null check (char_length(page) <= 60),
  step text not null check (step in (
    'register_submit', 'register_error', 'confirm_pending_shown', 'resend_confirm',
    'login_submit', 'login_error', 'passcode_error',
    'checkout_start', 'checkout_return_success', 'checkout_return_cancel', 'js_error')),
  outcome text check (outcome in ('ok', 'error', 'shown')),
  error_code text check (char_length(error_code) <= 60),
  detail text check (char_length(detail) <= 200)
);
comment on table public.site_funnel_events is
  'Anonymous sign-in / checkout funnel and browser errors. session_id is a random per-tab id, not linked to any account. No emails, names or form text.';

create index if not exists site_funnel_events_session_idx on public.site_funnel_events (session_id, created_at);
create index if not exists site_funnel_events_created_idx on public.site_funnel_events (created_at);

alter table public.site_funnel_events enable row level security;

-- Per-session cap: rows past 60 in the last hour are dropped silently.
create or replace function public.site_funnel_events_cap()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if (select count(*) from public.site_funnel_events
       where session_id = new.session_id and created_at > now() - interval '1 hour') >= 60 then
    return null;
  end if;
  return new;
end;
$function$;
revoke all on function public.site_funnel_events_cap() from public, anon, authenticated;

drop trigger if exists site_funnel_events_cap on public.site_funnel_events;
create trigger site_funnel_events_cap before insert on public.site_funnel_events
  for each row execute function public.site_funnel_events_cap();

revoke all on public.site_funnel_events from anon, authenticated;
grant insert (session_id, page, step, outcome, error_code, detail) on public.site_funnel_events to anon, authenticated;

drop policy if exists "Anyone may log a funnel step" on public.site_funnel_events;
create policy "Anyone may log a funnel step" on public.site_funnel_events
  for insert to anon, authenticated with check (true);

-- 3. privacy_page_views hygiene ---------------------------------------------------------
revoke truncate, references, trigger on public.privacy_page_views from anon, authenticated;

-- Reporting (SQL Editor) -------------------------------------------------------------------
-- Field Note opens:   select detail, count(*) from results_events where detail like 'field_note:%' group by 1 order by 1;
-- Funnel by step:      select step, outcome, error_code, count(*) from site_funnel_events
--                      where created_at > now() - interval '7 days' group by 1,2,3 order by 1,2,3;
