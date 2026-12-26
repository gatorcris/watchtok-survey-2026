-- 033: count opens of the new Field Note FN-H ("Borrow trust" box, report V185, full report only).
-- Same function as 027, with FN-H added to both lists. Grants are unchanged by create or replace.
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
  if v_note not in ('FN-A', 'FN-B', 'FN-D', 'FN-E', 'FN-F', 'FN-G', 'FN-H') then return false; end if;
  v_tier := public.results_current_tier();
  if v_tier is null then return false; end if;
  -- FN-A and FN-D are in the free preview; the rest are full-report only.
  if v_note in ('FN-B', 'FN-E', 'FN-F', 'FN-G', 'FN-H') and v_tier not in ('full', 'admin') then return false; end if;
  insert into public.results_events (user_id, event, detail)
  values (auth.uid(), 'field_note_open', 'field_note:' || v_note);
  return true;
end;
$function$;
