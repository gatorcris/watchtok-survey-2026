// Source tags (?ref=...) for the brand funnel: homepage → /findings/ → /results/.
// Kept on this device and saved on the account at sign-up:
//  - first ref: the first valid ref this device ever arrived with (never overwritten);
//  - last ref: the most recent ref, i.e. the visit that led to sign-up. The site's own button tags
//    (home, findings) only count when no outside ref has been seen yet, so clicking through the site
//    doesn't overwrite where the visitor actually came from.
//  - web label (Dec 27, 2026): a visitor who arrives from another site without a tagged link gets a label
//    made from that site: web-google, web-tiktok, web-<site>. It never replaces a tagged link's ref.
// Used by the homepage, /findings/, /b/<batch>/ and /results/.
export const REF_KEY = "watchtok-results-ref";
export const REF_LAST_KEY = "watchtok-results-ref-last";
export const INTERNAL_REFS = ["home", "findings"];
const VALID = /^[a-z0-9-]{1,32}$/;

// `via` = the outside ref our own buttons carry forward (see carryRef). It is read before `ref`, so the
// source survives a switch of browser between pages (e.g. Outlook for iOS opening the email link in its
// built-in browser and the visitor continuing in Safari, which has separate storage).
function saveRef(raw) {
  const ref = (raw || "").toLowerCase().trim();
  if (!VALID.test(ref)) return;
  const isWeb = ref.startsWith("web-");
  if (!localStorage.getItem(REF_KEY)) localStorage.setItem(REF_KEY, ref);
  const last = localStorage.getItem(REF_LAST_KEY);
  if (INTERNAL_REFS.includes(ref) && last) return;
  if (isWeb && last && !INTERNAL_REFS.includes(last) && !last.startsWith("web-")) return; // a tagged link wins
  localStorage.setItem(REF_LAST_KEY, ref);
}

// Sites that send visitors under several addresses share one label.
const KNOWN_SITES = [
  [/^(gemini|bard)\.google\.com$/, "gemini"],
  [/^(www\.|news\.|images\.)?google\.(com?\.)?[a-z]{2,3}$|googlequicksearchbox$/, "google"],
  [/(^|\.)bing\.com$/, "bing"], [/(^|\.)duckduckgo\.com$/, "duckduckgo"], [/(^|\.)search\.yahoo\.(com|co\.[a-z]{2})$/, "yahoo"],
  [/(^|\.)search\.brave\.com$/, "brave"], [/(^|\.)ecosia\.org$/, "ecosia"],
  [/(^|\.)(chatgpt|chat\.openai)\.com$/, "chatgpt"], [/(^|\.)perplexity\.ai$/, "perplexity"], [/(^|\.)claude\.ai$/, "claude"],
  [/^copilot\.microsoft\.com$/, "copilot"],
  [/(^|\.)tiktok\.com$/, "tiktok"], [/(^|\.)instagram\.com$/, "instagram"], [/(^|\.)(facebook|fb)\.com$/, "facebook"],
  [/(^|\.)linkedin\.com$|^lnkd\.in$|^com\.linkedin\.android$/, "linkedin"], [/(^|\.)(youtube\.com|youtu\.be)$/, "youtube"],
  [/(^|\.)reddit\.com$/, "reddit"], [/^t\.co$|(^|\.)(x|twitter)\.com$/, "x"], [/(^|\.)threads\.(net|com)$/, "threads"]
];
// Not sources: our own pages, sign-in and checkout round trips, and webmail (email links carry their own tag).
const NOT_A_SOURCE = /(^|\.)(watchtoksurvey\.com|supabase\.co|stripe\.com|link\.com)$|^(accounts|calendar|docs|drive)\.google\.|^(e|web)?mail\.|\.mail\.|^outlook\.|^com\.google\.android\.gm$|^com\.microsoft\.office\.outlook$|^(localhost|[\d.]+)$/;

export function webLabel(referrer, ownHost = "") {
  let host;
  try { host = new URL(referrer).hostname.toLowerCase(); } catch { return null; } // no referrer
  if (!host || host === ownHost || NOT_A_SOURCE.test(host)) return null;
  const known = KNOWN_SITES.find(([site]) => site.test(host));
  const name = known ? known[1] : host.replace(/^www\./, "").replace(/[^a-z0-9]+/g, "-");
  return `web-${name}`.slice(0, 32).replace(/-+$/, "");
}

export function captureRef() {
  try {
    const q = new URLSearchParams(location.search);
    const via = (q.get("via") || "").toLowerCase().trim();
    const ref = (q.get("ref") || "").toLowerCase().trim();
    const tagged = [via, ref].some((r) => VALID.test(r) && !INTERNAL_REFS.includes(r));
    if (!tagged) saveRef(webLabel(document.referrer, location.hostname));
    if (!INTERNAL_REFS.includes(via)) saveRef(via);
    saveRef(ref);
  } catch { /* storage blocked: source just isn't recorded */ }
}

export function storedRef() {
  try { const r = localStorage.getItem(REF_KEY); return r && VALID.test(r) ? r : null; } catch { return null; }
}
export function storedLastRef() {
  try { const r = localStorage.getItem(REF_LAST_KEY); return r && VALID.test(r) ? r : null; } catch { return null; }
}

// Our own buttons (data-ref-link) keep their own ref tag (home, findings) and also carry the visitor's
// outside source as `via`, so it isn't lost if the next page opens in a different browser.
export function carryRef(root = document) {
  try {
    const via = storedLastRef();
    if (!via || INTERNAL_REFS.includes(via)) return;
    for (const a of root.querySelectorAll("a[data-ref-link]")) {
      const url = new URL(a.href); // resolved against <base> on /b/<batch>/ pages
      url.searchParams.set("via", via);
      a.setAttribute("href", url.pathname + url.search + url.hash);
    }
  } catch { /* leave links as they are */ }
}
