-- 028: Cloudflare Web Analytics pulled nightly into Supabase for the daily site report.
-- Applied Dec 9, 2026 as migrations 028_cloudflare_analytics + 028b_cloudflare_analytics_grants.
-- Token: read-only "Account Analytics: Read", stored as Edge Function secret CLOUDFLARE_ANALYTICS_TOKEN (1-year expiry).
create table public.cf_web_analytics_daily (
  day date not null,
  dimension text not null check (dimension in ('total','path','referrer','country','device')),
  value text not null,
  page_views integer not null default 0,
  visits integer not null default 0,
  fetched_at timestamptz not null default now(),
  primary key (day, dimension, value)
);
alter table public.cf_web_analytics_daily enable row level security;
revoke all on public.cf_web_analytics_daily from anon, authenticated;

create table public.cf_analytics_runs (
  id bigint generated always as identity primary key,
  ran_at timestamptz not null default now(),
  ok boolean not null,
  rows_written integer not null default 0,
  error text check (char_length(error) <= 500)
);
alter table public.cf_analytics_runs enable row level security;
revoke all on public.cf_analytics_runs from anon, authenticated;

-- Shared key so only the scheduled job can trigger the pull. Lives in Vault; never leaves the database.
select vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'), 'cf_pull_key', 'Header key for cf-analytics-pull');

create or replace function public.cf_pull_key_ok(p_key text)
returns boolean language sql security definer set search_path = '' as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'cf_pull_key' and decrypted_secret = p_key);
$$;
revoke all on function public.cf_pull_key_ok(text) from public, anon, authenticated;
grant execute on function public.cf_pull_key_ok(text) to service_role;

create or replace function public.cf_trigger_pull()
returns bigint language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://djupcnxgpueafhqcsmud.supabase.co/functions/v1/cf-analytics-pull',
    headers := jsonb_build_object('Content-Type','application/json',
      'x-pull-key', (select decrypted_secret from vault.decrypted_secrets where name = 'cf_pull_key')),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000);
$$;
revoke all on function public.cf_trigger_pull() from public, anon, authenticated;

-- 09:15 UTC = 4:15am ET, before the 6:33am ET daily report.
select cron.schedule('watchtok-cf-analytics-pull', '15 9 * * *', 'select public.cf_trigger_pull();');

-- 028b
grant select, insert, update on public.cf_web_analytics_daily to service_role;
grant select, insert on public.cf_analytics_runs to service_role;
