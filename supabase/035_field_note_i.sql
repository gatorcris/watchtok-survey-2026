-- 035 (Dec 30, 2026)
-- 1. Count opens of the new Field Note FN-I (30-day plan, path C; report V186, full report only).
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
  if auth.uid() is null or not public.results_is_real_user() then return false; end if;
  if v_note not in ('FN-A', 'FN-B', 'FN-D', 'FN-E', 'FN-F', 'FN-G', 'FN-H', 'FN-I') then return false; end if;
  v_tier := public.results_current_tier();
  if v_tier is null then return false; end if;
  -- FN-A and FN-D are in the free preview; the rest are full-report only.
  if v_note in ('FN-B', 'FN-E', 'FN-F', 'FN-G', 'FN-H', 'FN-I') and v_tier not in ('full', 'admin') then return false; end if;
  insert into public.results_events (user_id, event, detail)
  values (auth.uid(), 'field_note_open', 'field_note:' || v_note);
  return true;
end;
$function$;

-- 2. Allow the anonymous step 'plan_sample_click': the button under the free preview's 30-day plan sample.
alter table public.site_funnel_events drop constraint site_funnel_events_step_check;
alter table public.site_funnel_events add constraint site_funnel_events_step_check
  check (step in ('register_submit', 'register_error', 'confirm_pending_shown', 'resend_confirm',
    'login_submit', 'login_error', 'passcode_error',
    'checkout_start', 'checkout_return_success', 'checkout_return_cancel', 'js_error', 'plan_sample_click'));
