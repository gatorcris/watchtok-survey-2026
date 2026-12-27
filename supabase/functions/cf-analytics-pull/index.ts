// Pulls Cloudflare Web Analytics (read-only token) into cf_web_analytics_daily.
// Triggered nightly by pg_cron; requires the x-pull-key header stored in Vault.
// Dec 23, 2026 (supabase/032):
//  - fetches the last 3 COMPLETE UTC days only (the current, partial day is never stored);
//  - the daily 'total' row is the sum of that day's path rows, so it always matches the page breakdown
//    (Cloudflare's separate date-only totals query returned wrong counts);
//  - each run replaces every row for the days it fetched (cf_replace_days), so stale rows can't linger.
// Dec 27, 2026 (supabase/034): also stores dimension 'source_page', value "<referring site> <page>"
// (e.g. "www.google.com /findings/"): which page each outside site sent people to.
// Optional JSON body {"days": N} (1-14) re-pulls a longer window, e.g. to repair history.
import { createClient } from "npm:@supabase/supabase-js@2";

const ACCOUNT = "25807ea3fee4753d8decf4bdf1705ce8";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const Q = `query($a: string!, $s: Date!, $e: Date!) { viewer { accounts(filter: {accountTag: $a}) {
  path: rumPageloadEventsAdaptiveGroups(limit: 5000, filter: {date_geq: $s, date_leq: $e}, orderBy: [count_DESC]) { count sum { visits } dimensions { date v: requestPath } }
  referrer: rumPageloadEventsAdaptiveGroups(limit: 5000, filter: {date_geq: $s, date_leq: $e}, orderBy: [count_DESC]) { count sum { visits } dimensions { date v: refererHost } }
  source_page: rumPageloadEventsAdaptiveGroups(limit: 5000, filter: {date_geq: $s, date_leq: $e}, orderBy: [count_DESC]) { count sum { visits } dimensions { date r: refererHost p: requestPath } }
  country: rumPageloadEventsAdaptiveGroups(limit: 5000, filter: {date_geq: $s, date_leq: $e}, orderBy: [count_DESC]) { count sum { visits } dimensions { date v: countryName } }
  device: rumPageloadEventsAdaptiveGroups(limit: 1000, filter: {date_geq: $s, date_leq: $e}, orderBy: [count_DESC]) { count sum { visits } dimensions { date v: deviceType } }
} } }`;

async function logRun(ok: boolean, rows: number, error?: string) {
  const { error: e } = await db.from("cf_analytics_runs").insert({ ok, rows_written: rows, error: error?.slice(0, 500) ?? null });
  return e ? `log failed: ${e.message}` : "";
}

Deno.serve(async (req) => {
  const key = req.headers.get("x-pull-key") ?? "";
  const { data: okKey, error: keyErr } = await db.rpc("cf_pull_key_ok", { p_key: key });
  if (keyErr) return new Response(`key check failed: ${keyErr.message}`, { status: 500 });
  if (!okKey) return new Response("forbidden", { status: 403 });

  const token = Deno.env.get("CLOUDFLARE_ANALYTICS_TOKEN");
  if (!token) { await logRun(false, 0, "CLOUDFLARE_ANALYTICS_TOKEN not set"); return new Response("no token", { status: 500 }); }

  let span = 3;
  try { const b = await req.json(); if (Number.isInteger(b?.days) && b.days >= 1 && b.days <= 14) span = b.days; } catch { /* no body */ }
  const day = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  const days: string[] = [];
  for (let n = span; n >= 1; n--) days.push(day(n)); // complete UTC days only, never today
  try {
    // One request per day: Cloudflare samples adaptive groups more coarsely over longer ranges
    // (a 10-day query returned counts in steps of 10), so each complete day is fetched on its own.
    const rows: Record<string, unknown>[] = [];
    const totals = new Map<string, { page_views: number; visits: number }>();
    for (const d of days) {
      const body = JSON.stringify({ query: Q, variables: { a: ACCOUNT, s: d, e: d } });
      const r = await fetch("https://api.cloudflare.com/client/v4/graphql", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body });
      const j = await r.json();
      if (!r.ok || j.errors?.length) throw new Error(`CF ${r.status} (${d}): ${JSON.stringify(j.errors ?? j).slice(0, 400)}`);
      const acct = j.data?.viewer?.accounts?.[0];
      if (!acct) throw new Error(`no account data returned (${d})`);
      for (const dim of ["path", "referrer", "country", "device"]) {
        for (const g of acct[dim] ?? []) {
          if (g.dimensions.date !== d) continue;
          const pv = g.count ?? 0, visits = g.sum?.visits ?? 0;
          rows.push({ day: d, dimension: dim, value: (g.dimensions.v || "(none)").slice(0, 300), page_views: pv, visits });
          if (dim === "path") {
            const t = totals.get(d) ?? { page_views: 0, visits: 0 };
            t.page_views += pv; t.visits += visits; totals.set(d, t);
          }
        }
      }
      for (const g of acct.source_page ?? []) {
        const { date, r: site, p: page } = g.dimensions;
        if (date !== d || !site || /(^|\.)watchtoksurvey\.com$/.test(site)) continue; // outside sites only
        rows.push({ day: d, dimension: "source_page", value: `${site} ${page}`.slice(0, 300), page_views: g.count ?? 0, visits: g.sum?.visits ?? 0 });
      }
    }
    // One total row per fetched day, including days with no traffic (0).
    for (const d of days) {
      const t = totals.get(d) ?? { page_views: 0, visits: 0 };
      rows.push({ day: d, dimension: "total", value: "all", ...t });
    }
    const { data: n, error } = await db.rpc("cf_replace_days", { p_days: days, p_rows: rows });
    if (error) throw new Error(`db: ${error.message}`);
    const le = await logRun(true, n ?? rows.length);
    return new Response(JSON.stringify({ ok: true, days, rows: n ?? rows.length, log: le }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    const le = await logRun(false, 0, String(e));
    return new Response(`pull failed: ${String(e).slice(0, 450)} ${le}`, { status: 502 });
  }
});
