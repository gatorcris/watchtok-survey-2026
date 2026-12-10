-- 029: free-preview sign-up funnel (claude/build-brief-signup-funnel-2026-12-10.md)
-- (1) First-touch source saved on sign-up: results_members.signup_ref
-- (2) Marketing opt-out + unsubscribe token on every member
-- (3) Follow-up ("nurture") emails: settings, send log, eligibility, copy, sender
-- Safe to apply before the site change: results_register keeps working for the old page,
-- and sending stays OFF (nurture_settings.enabled = false) until Cris approves the copy.

-- ---------------------------------------------------------------- members
alter table public.results_members
  add column if not exists signup_ref text check (signup_ref ~ '^[a-z0-9-]{1,32}$'),
  add column if not exists marketing_opt_out_at timestamptz,
  add column if not exists unsub_token uuid not null default gen_random_uuid();
create unique index if not exists results_members_unsub_token_idx on public.results_members (unsub_token);

-- results_register gains p_signup_ref (first touch: only set once). Old 4-argument calls still match.
drop function if exists public.results_register(text, text, text, text);
create or replace function public.results_register(p_full_name text, p_organization text, p_member_type text,
  p_passcode text default null, p_signup_ref text default null)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_new boolean;
  v_redeem json;
  v_tier text;
  v_ref text := lower(btrim(coalesce(p_signup_ref, '')));
begin
  if not public.results_is_real_user() then
    raise exception 'Please sign in with an email account.' using errcode = '42501';
  end if;
  if v_ref !~ '^[a-z0-9-]{1,32}$' then v_ref := null; end if;

  select u.email into v_email from auth.users u where u.id = v_uid;
  v_new := not exists (select 1 from public.results_members where user_id = v_uid);

  insert into public.results_members (user_id, email, full_name, organization, member_type, signup_ref)
  values (v_uid, v_email, btrim(p_full_name), nullif(btrim(p_organization), ''), p_member_type, v_ref)
  on conflict (user_id) do update
    set full_name = excluded.full_name,
        organization = excluded.organization,
        member_type = excluded.member_type,
        email = excluded.email,
        signup_ref = coalesce(public.results_members.signup_ref, excluded.signup_ref),
        updated_at = now();

  if v_new then
    insert into public.results_events (user_id, event, detail) values (v_uid, 'registered', case when v_ref is null then null else 'ref:' || v_ref end);
  end if;

  if nullif(btrim(coalesce(p_passcode, '')), '') is not null then
    v_redeem := public.results_redeem_passcode(p_passcode);
  end if;

  select public.results_effective_tier(tier, access_until) into v_tier
  from public.results_members where user_id = v_uid;
  return json_build_object('ok', true, 'tier', v_tier, 'passcode', v_redeem);
end;
$$;
revoke all on function public.results_register(text, text, text, text, text) from public, anon;
grant execute on function public.results_register(text, text, text, text, text) to authenticated;

-- ---------------------------------------------------------------- internal / test accounts
-- One definition for "ours, not a customer" (same list the daily report uses).
create or replace function public.results_is_internal(p_email text, p_org text, p_member_type text, p_name text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_member_type, '') = 'team'
      or lower(coalesce(p_email, '')) ~ '(bjelajac\.cristopher|gatorcris|pwjones81\+test|watchtoksurvey|\+buyer|\+test)'
      or lower(btrim(coalesce(p_org, ''))) in ('watchtok survey', 'watchtok team', 'rolex', 'brolex', 'hrolex')
      or lower(coalesce(p_org, '')) like 'test brand%'
      or coalesce(p_name, '') ~ '(CrisTest|\mTest\M)';
$$;

-- ---------------------------------------------------------------- unsubscribe
-- Called by watchtoksurvey.com/unsubscribe.html (the person clicks Confirm; link scanners don't).
create or replace function public.results_unsubscribe(p_token uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_found boolean;
begin
  update public.results_members set marketing_opt_out_at = coalesce(marketing_opt_out_at, now()), updated_at = now()
  where unsub_token = p_token;
  v_found := found;
  return v_found;
end;
$$;
revoke all on function public.results_unsubscribe(uuid) from public;
grant execute on function public.results_unsubscribe(uuid) to anon, authenticated;

-- ---------------------------------------------------------------- nurture settings + log
create table if not exists public.nurture_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,          -- master switch
  test_only boolean not null default true,         -- true: send only to test_emails
  test_emails text[] not null default '{}',
  gap interval not null default '1 day',           -- one "day" of the Day 0/2/6/12 schedule; shorten for tests
  enroll_from timestamptz not null default now(),  -- members who registered before this are not enrolled
  backfill_at_step smallint check (backfill_at_step between 1 and 4), -- Cris's call on the 10 pre-launch accounts
  updated_at timestamptz not null default now()
);
insert into public.nurture_settings (id) values (true) on conflict do nothing;
alter table public.nurture_settings enable row level security;
revoke all on public.nurture_settings from anon, authenticated;

create table if not exists public.nurture_sends (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  step smallint not null check (step between 1 and 4),
  sent_at timestamptz not null default now(),
  request_id bigint,              -- net.http_post id (status in net._http_response for ~6h)
  test boolean not null default false,
  unique (user_id, step)
);
create index if not exists nurture_sends_sent_at_idx on public.nurture_sends (sent_at);
alter table public.nurture_sends enable row level security;
revoke all on public.nurture_sends from anon, authenticated;

-- ---------------------------------------------------------------- copy (DRAFT, copy pack §D; final copy follows Cris's markup)
create or replace function public.results_nurture_email(p_step int, p_first text, p_brand text, p_token uuid)
returns table (subject text, html text) language plpgsql stable set search_path = '' as $$
declare
  v_hi text := '<p style="margin:0 0 12px">Hi ' || public.wt_esc(coalesce(nullif(p_first, ''), 'there')) || ',</p>';
  v_p text := '<p style="margin:0 0 12px">';
  v_sig_full text := '<p style="margin:16px 0 0">Cris Bjelajac<br><span style="color:#6B7280">Research Lead, WatchTok Survey</span></p>';
  v_sig text := '<p style="margin:16px 0 0">Cris</p>';
  v_unsub text := '<p style="margin:18px 0 0;font-size:12px;color:#6B7280">You''re getting this because you opened the free preview of the 2026 WatchTok Report. '
    || '<a href="https://watchtoksurvey.com/unsubscribe.html?t=' || p_token || '" style="color:#6B7280">Unsubscribe</a> from these emails.</p>';
  u text := 'https://watchtoksurvey.com/results/';
begin
  if p_step = 1 then
    subject := 'Your WatchTok preview is open';
    html := public.wt_email_html('Start with the price chart. It takes two minutes.', 'Your preview is open',
      v_hi || v_p || 'Your free preview of the 2026 WatchTok Report is ready. Two places to start:</p>'
      || v_p || '<strong>What It''s Worth.</strong> Find your price on the chart. Under $2,000, Microbrands are WatchTok''s first choice.</p>'
      || v_p || '<strong>How WatchTok Works.</strong> Four steps from a ten-second wristcheck to a sale, and why peers, not ads, do the selling.</p>',
      'Open the preview →', u || '?ref=nurture1', v_sig_full || v_unsub);
  elsif p_step = 2 then
    subject := 'Why Instagram tactics don''t work on WatchTok';
    html := public.wt_email_html('One founder nearly quit. Then he showed up.', 'Why Instagram tactics don''t work on WatchTok',
      v_hi || v_p || 'Most watch brands treat TikTok like Instagram: post the professional photos and wait. On WatchTok that barely registers. Only 0.7% of the community say a big following raises their confidence in a creator. What moves them is people they <strong>trust</strong>.</p>'
      || v_p || 'Before TikTok, one Microbrand founder had a month with negative sales and seriously thought about shutting down his watch brand. This year he''s on pace for about 190 watches a month. He didn''t buy ads. He answered questions, put watches in the right hands, and let the community carry the brand.</p>'
      || v_p || 'Your preview shows how that loop works.</p>',
      'See how WatchTok works →', u || '?ref=nurture2#community', v_sig || v_unsub);
  elsif p_step = 3 then
    subject := 'The four buyers on WatchTok';
    html := public.wt_email_html('Each one needs a different first move.', 'The four buyers on WatchTok',
      v_hi || v_p || 'Four kinds of buyers make up WatchTok:</p>'
      || '<ul style="margin:0 0 12px;padding-left:20px">'
      || '<li style="margin:0 0 6px"><strong>The Brand Backer</strong> lives in the community, happily pre-orders from founders they trust and loves trying new brands.</li>'
      || '<li style="margin:0 0 6px"><strong>The Studious Shopper</strong> does the homework, then buys what they love.</li>'
      || '<li style="margin:0 0 6px"><strong>The Incognito Influencer</strong> is quiet online, but the people around them listen. Tends to buy higher-priced pieces.</li>'
      || '<li style="margin:0 0 6px"><strong>The Content Catalyst</strong> posts for the love of it and craves hands-on reviews.</li></ul>'
      || v_p || 'And one hidden group decides what the others buy. They aren''t the biggest accounts.</p>'
      || v_p || 'The full report shows what each Persona spends a year, what they buy, how to win them over, and how to find the hidden group.</p>',
      'See the full report →', u || '?buy=1&ref=nurture3', v_sig || v_unsub);
  elsif p_step = 4 then
    subject := 'A question about ' || coalesce(nullif(btrim(p_brand), ''), 'your brand');
    html := public.wt_email_html('Where are you starting on WatchTok?', 'Where are you starting?',
      v_hi || v_p || 'I''m Cris. I spend a lot of my time on WatchTok, and I ran this research because I kept seeing small brands do well there that were invisible on Instagram.</p>'
      || v_p || 'Most brands I talk to are in one of three places: not on TikTok yet, posting but not getting through, or already in the conversation and ready to widen it. The full report has a first-30-days plan for each.</p>'
      || v_p || 'It''s $1,299 for 12 months, about the price of two watches.</p>',
      'Get the full report →', u || '?buy=1&ref=nurture4',
      v_p || 'If you have a question first, just reply. It comes straight to me.</p>' || v_sig || v_unsub);
  end if;
  return next;
end;
$$;

-- ---------------------------------------------------------------- who is due, and the sender
-- Schedule: Day 0 / 2 / 6 / 12 after registration (first sign-in). With gap = 1 day, steps 2-4 go out
-- at 10am US Eastern on their day; with a shorter test gap they go out at registration + gap x offset.
create or replace function public.results_nurture_due()
returns table (user_id uuid, email text, full_name text, organization text, unsub_token uuid, step int, is_test boolean)
language sql stable security definer set search_path = '' as $$
  with s as (select * from public.nurture_settings where id),
  m as (
    select rm.*, (select max(ns.step) from public.nurture_sends ns where ns.user_id = rm.user_id) as last_step,
           (select max(ns.sent_at) from public.nurture_sends ns where ns.user_id = rm.user_id) as last_sent
    from public.results_members rm, s
    where public.results_effective_tier(rm.tier, rm.access_until) = 'sample'
      and rm.marketing_opt_out_at is null
      and not exists (select 1 from public.results_orders o where (o.user_id = rm.user_id or lower(o.email) = lower(rm.email)) and o.status = 'paid')
      and (case when s.test_only then lower(rm.email) = any (select lower(x) from unnest(s.test_emails) x)
                else not public.results_is_internal(rm.email, rm.organization, rm.member_type, rm.full_name)
                     and (rm.created_at >= s.enroll_from or s.backfill_at_step is not null) end)
  ),
  nxt as (
    select m.*, case
      when m.last_step is not null then m.last_step + 1
      when m.created_at < s.enroll_from and not s.test_only then s.backfill_at_step
      else 1 end as next_step,
      -- Day 0 for the schedule. Backfilled accounts (registered before enroll_from) are shifted so their first
      -- email (backfill_at_step) lands on the start date and later ones keep the same gaps (Email 2 → +4 → +10 days).
      case when m.created_at < s.enroll_from and not s.test_only and s.backfill_at_step is not null
           then s.enroll_from - (array[0,2,6,12])[s.backfill_at_step] * s.gap
           else greatest(m.created_at, s.enroll_from) end as base_at
    from m, s
  )
  select n.user_id, n.email, n.full_name, n.organization, n.unsub_token, n.next_step, s.test_only
  from nxt n, s
  where n.next_step between 1 and 4
    and now() >= case
      when n.last_step is null then greatest(n.created_at, s.enroll_from)   -- first email: right away
      when s.gap >= interval '1 day' then
        ((date_trunc('day', n.base_at at time zone 'America/New_York')
          + (array[0,2,6,12])[n.next_step] * s.gap + interval '10 hours') at time zone 'America/New_York')
      else n.base_at + (array[0,2,6,12])[n.next_step] * s.gap
    end
    -- never two emails to one person within half a gap (covers backfill and catch-up)
    and (n.last_sent is null or now() >= n.last_sent + s.gap / 2);
$$;
revoke all on function public.results_nurture_due() from public, anon, authenticated;

create or replace function public.results_nurture_run()
returns int language plpgsql security definer set search_path = '' as $$
declare
  v_key text; r record; c record; v_req bigint; v_n int := 0; v_on boolean;
begin
  select enabled into v_on from public.nurture_settings where id;
  if not coalesce(v_on, false) then return 0; end if;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'resend_api_key' limit 1;
  if v_key is null then raise warning 'results_nurture_run: no resend_api_key'; return 0; end if;

  for r in select * from public.results_nurture_due() limit 50 loop
    -- claim the step first so a slow or repeated run can never send it twice
    insert into public.nurture_sends (user_id, step, test) values (r.user_id, r.step, r.is_test)
      on conflict (user_id, step) do nothing;
    if not found then continue; end if;
    select * into c from public.results_nurture_email(r.step, split_part(btrim(r.full_name), ' ', 1), r.organization, r.unsub_token);
    select net.http_post(url := 'https://api.resend.com/emails',
      headers := jsonb_build_object('Authorization', 'Bearer ' || v_key, 'Content-Type', 'application/json'),
      body := jsonb_build_object(
        'from', 'Cris at WatchTok Survey <results@watchtoksurvey.com>',
        'to', jsonb_build_array(r.email),
        'reply_to', 'cris@watchtoksurvey.com',
        'subject', c.subject,
        'html', c.html,
        'headers', jsonb_build_object('List-Unsubscribe',
          '<https://watchtoksurvey.com/unsubscribe.html?t=' || r.unsub_token || '>, <mailto:cris@watchtoksurvey.com?subject=unsubscribe>'),
        'tags', jsonb_build_array(jsonb_build_object('name', 'nurture_step', 'value', r.step::text))))
      into v_req;
    update public.nurture_sends set request_id = v_req where user_id = r.user_id and step = r.step;
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke all on function public.results_nurture_run() from public, anon, authenticated;

-- Every 15 minutes; does nothing while nurture_settings.enabled is false.
select cron.schedule('watchtok-nurture', '*/15 * * * *', 'select public.results_nurture_run();');

-- Reporting (SQL Editor / daily report):
--   select step, count(*) filter (where not test) real, count(*) filter (where test) test from public.nurture_sends group by 1 order by 1;
--   select signup_ref, count(*) from public.results_members where signup_ref is not null group by 1 order by 2 desc;

-- 029b (applied Dec 10): copy swap in results_nurture_email + backfill spacing (Email 2 on start, then +4 and +10 days).
-- 029c (applied Dec 10): nurture_settings.backfill_start, so existing accounts start at a set time (10am ET next morning)
--   instead of the moment sending is switched on. results_nurture_due() as live:
alter table public.nurture_settings add column if not exists backfill_start timestamptz;
-- (results_nurture_due() redefined to use coalesce(backfill_start, enroll_from) as the backfill start and the
--  backfilled first-email due time; see the live definition in the database.)

-- 029d (applied Dec 10): last-touch source + Email 2 wording.
alter table public.results_members
  add column if not exists signup_ref_last text check (signup_ref_last ~ '^[a-z0-9-]{1,32}$');
-- results_register(p_full_name, p_organization, p_member_type, p_passcode, p_signup_ref, p_signup_ref_last):
--   signup_ref = first ref this device arrived with; signup_ref_last = the most recent outside ref (the visit that
--   led to sign-up; the site's own home/findings tags don't overwrite an outside ref). Both set once, at sign-up.
--   Live definition in the database; replaces the 5-argument version above.
-- Reporting: select coalesce(signup_ref,'(none)') first_ref, coalesce(signup_ref_last,'(none)') last_ref, count(*)
--   from public.results_members group by 1,2 order by 3 desc;
