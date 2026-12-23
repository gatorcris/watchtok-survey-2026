-- 032: Cloudflare daily pull fixes (Dec 23, 2026; build-queue item from Admin)
-- * Daily totals are now the sum of the path rows (Cloudflare's separate totals query returned 10 for
--   several days; the path/country/device breakdowns were right).
-- * Each run replaces all rows for the days it fetched, so stale rows from earlier partial pulls go away.
-- * The current UTC day is never stored (the 09:15 UTC run only fetches complete days); any partial
--   current-day rows are removed.
-- Called only by the cf-analytics-pull edge function (service role).
create or replace function public.cf_replace_days(p_days date[], p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare n integer;
begin
  delete from public.cf_web_analytics_daily
   where day = any (p_days) or day >= (now() at time zone 'UTC')::date;
  insert into public.cf_web_analytics_daily (day, dimension, value, page_views, visits, fetched_at)
  select (r->>'day')::date, r->>'dimension', r->>'value', (r->>'page_views')::int, (r->>'visits')::int, now()
    from jsonb_array_elements(p_rows) r
   where (r->>'day')::date = any (p_days);
  get diagnostics n = row_count;
  return n;
end
$$;
revoke all on function public.cf_replace_days(date[], jsonb) from public, anon, authenticated;
grant execute on function public.cf_replace_days(date[], jsonb) to service_role;
