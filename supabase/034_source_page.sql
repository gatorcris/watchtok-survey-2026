-- 034 (Dec 27, 2026): which page each outside site sent people to.
-- cf-analytics-pull now also writes dimension 'source_page', value '<referring site> <page>',
-- e.g. 'www.google.com /findings/'. Existing dimensions and totals are unchanged.
alter table public.cf_web_analytics_daily drop constraint cf_web_analytics_daily_dimension_check;
alter table public.cf_web_analytics_daily add constraint cf_web_analytics_daily_dimension_check
  check (dimension = any (array['total', 'path', 'referrer', 'country', 'device', 'source_page']));

-- Reporting:
--   select split_part(value, ' ', 1) site, split_part(value, ' ', 2) page, sum(visits) visits
--     from cf_web_analytics_daily where dimension = 'source_page' and day > current_date - 30 group by 1, 2 order by 3 desc;
--   Sign-ups by source: tagged links as before (cold-, windup-, warm-); 'web-<site>' = arrived from that site without
--   a tagged link (web-google, web-tiktok ...). signup_ref = first source, signup_ref_last = latest:
--   select signup_ref, signup_ref_last, count(*) from results_members group by 1, 2 order by 3 desc;
