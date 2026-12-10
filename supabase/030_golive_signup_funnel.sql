-- 030: run AFTER the sign-up funnel site change is live (PR for 029). Not before.
-- (1) The purchase welcome email stops pointing people to "Forgot your password?" (new accounts have no password).
-- (2) Follow-up emails go live: new sign-ups from now on, plus the existing preview accounts starting at Email 2
--     (Cris, Dec 10). Only once the Privacy Statement sentence and final email copy are live.

do $$ declare d text; begin
  d := pg_get_functiondef('public.results_order_paid_email()'::regprocedure);
  d := replace(d, 'Forgot your password? Use “Forgot your password?” on the sign-in page.',
                  'On the sign-in page, choose “Email me a sign-in link”. No password needed.');
  execute d;
end $$;

-- New sign-ups from now on get Email 1 right away. The existing preview accounts get Email 2 at 10am ET the next
-- morning (not the moment this runs), then Email 3 and 4 four and ten days later.
update public.nurture_settings
   set enroll_from = now(), backfill_at_step = 2, test_only = false, test_emails = '{}', gap = '1 day',
       backfill_start = ((date_trunc('day', now() at time zone 'America/New_York') + interval '1 day 10 hours') at time zone 'America/New_York'),
       enabled = true, updated_at = now();
