// Pulls Cloudflare Web Analytics (read-only token) for the last 3 UTC days into cf_web_analytics_daily.
// Triggered nightly by pg_cron; requires the x-pull-key header stored in Vault.
// Deployed with verify_jwt=false (auth is the x-pull-key check below).
import { createClient } from "npm:@supabase/supabase-js@2";

const ACCOUNT = "25807ea3fee4753d8decf4bdf1705ce8";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const Q = `query($a: string!, $s: Date!, $e: Date!) { viewer { accounts(filter: {accountTag: $a}) {
  total: rumPageloadEventsAdaptiveGroups(limit: 50, filter: {date_geq: $s, date_leq: $e}) { count sum { visits } dimensions { date } }
  path: rumPageloadEventsAdaptiveGroups(limit: 500, filter: {date_geq: $s, date_leq: $e}, orderBy: [count_DESC]) { count sum { visits } dimensions { date v: requestPath } }
  referrer: rumPageloadEventsAdaptiveGroups(limit: 500, filter: {date_geq: $s, date_leq: $e}, orderBy: [count_DESC]) { count sum { visits } dimensions { date v: refererHost } }
  country: rumPageloadEventsAdaptiveGroups(limit: 500, filter: {date_geq: $s, date_leq: $e}, orderBy: [count_DESC]) { count sum { visits } dimensions { date v: countryName } }
  device: rumPageloadEventsAdaptiveGroups(limit: 100, filter: {date_geq: $s, date_leq: $e}, orderBy: [count_DESC]) { count sum { visits } dimensions { date v: deviceType } }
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

  const day = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  const body = JSON.stringify({ query: Q, variables: { a: ACCOUNT, s: day(3), e: day(0) } });
  try {
    const r = await fetch("https://api.cloudflare.com/client/v4/graphql", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body });
    const j = await r.json();
    if (!r.ok || j.errors?.length) throw new Error(`CF ${r.status}: ${JSON.stringify(j.errors ?? j).slice(0, 400)}`);
    const acct = j.data?.viewer?.accounts?.[0];
    if (!acct) throw new Error("no account data returned");
    const rows: Record<string, unknown>[] = [];
    const now = new Date().toISOString();
    for (const dim of ["total", "path", "referrer", "country", "device"]) {
      for (const g of acct[dim] ?? []) {
        const value = dim === "total" ? "all" : (g.dimensions.v || "(none)").slice(0, 300);
        rows.push({ day: g.dimensions.date, dimension: dim, value, page_views: g.count, visits: g.sum?.visits ?? 0, fetched_at: now });
      }
    }
    if (rows.length) {
      const { error } = await db.from("cf_web_analytics_daily").upsert(rows, { onConflict: "day,dimension,value" });
      if (error) throw new Error(`db: ${error.message}`);
    }
    const le = await logRun(true, rows.length);
    return new Response(JSON.stringify({ ok: true, rows: rows.length, log: le }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    const le = await logRun(false, 0, String(e));
    return new Response(`pull failed: ${String(e).slice(0, 450)} ${le}`, { status: 502 });
  }
});
