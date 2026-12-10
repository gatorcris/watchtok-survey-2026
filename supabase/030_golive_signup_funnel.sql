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

update public.nurture_settings
   set enroll_from = now(), backfill_at_step = 2, test_only = false, test_emails = '{}', gap = '1 day',
       enabled = true, updated_at = now();
