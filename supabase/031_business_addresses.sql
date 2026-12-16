-- 031: business addresses moved to the watchtoksurvey.com Workspace (Dec 16, 2026)
-- See claude/handoff-account-move-2026-12-16.md (BUILD items 1-3).
--   * Internal alerts (access request, consulting request, "New sale") go to cris@watchtoksurvey.com.
--   * Every address a buyer or reader sees (email footer, welcome-email reply-to,
--     passcode messages) becomes hello@watchtoksurvey.com (alias of the cris@ inbox).
--   * Welcome-email walkthrough booking link moves to the cris@ calendar.
-- The weekly backup recipient (results_weekly_backup) is NOT changed (Cris to decide).
-- Rewrites the live function definitions in place, so later edits to these functions
-- (e.g. 022-030) are kept. CREATE OR REPLACE keeps existing grants.
do $$
declare
  f record;
  d text;
begin
  for f in
    select p.oid
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('wt_email_html', 'results_redeem_passcode', 'results_order_paid_email',
                        'results_notify_access_request', 'results_notify_consulting_request')
  loop
    d := pg_get_functiondef(f.oid);
    d := replace(d, $q$'to', jsonb_build_array('watchtoksurvey@gmail.com')$q$,
                    $q$'to', jsonb_build_array('cris@watchtoksurvey.com')$q$);
    d := replace(d, 'watchtoksurvey@gmail.com', 'hello@watchtoksurvey.com');
    d := replace(d, 'https://calendar.app.google/bgZMVqnmMMFhTGcu5',
                    'https://calendar.app.google/vCLUTitAF5cXy2T29');
    execute d;
  end loop;
end
$$;
