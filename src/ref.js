// Source tags (?ref=...) for the brand funnel: homepage → /findings/ → /results/.
// Kept on this device and saved on the account at sign-up:
//  - first ref: the first valid ref this device ever arrived with (never overwritten);
//  - last ref: the most recent ref, i.e. the visit that led to sign-up. The site's own button tags
//    (home, findings) only count when no outside ref has been seen yet, so clicking through the site
//    doesn't overwrite where the visitor actually came from.
// Same storage keys as /results/ (results/app.js).
export const REF_KEY = "watchtok-results-ref";
export const REF_LAST_KEY = "watchtok-results-ref-last";
export const INTERNAL_REFS = ["home", "findings"];
const VALID = /^[a-z0-9-]{1,32}$/;

export function captureRef() {
  try {
    const ref = (new URLSearchParams(location.search).get("ref") || "").toLowerCase().trim();
    if (!VALID.test(ref)) return;
    if (!localStorage.getItem(REF_KEY)) localStorage.setItem(REF_KEY, ref);
    const last = localStorage.getItem(REF_LAST_KEY);
    if (!(INTERNAL_REFS.includes(ref) && last)) localStorage.setItem(REF_LAST_KEY, ref);
  } catch { /* storage blocked: source just isn't recorded */ }
}

export function storedRef() {
  try { const r = localStorage.getItem(REF_KEY); return r && VALID.test(r) ? r : null; } catch { return null; }
}
export function storedLastRef() {
  try { const r = localStorage.getItem(REF_LAST_KEY); return r && VALID.test(r) ? r : null; } catch { return null; }
}

// Kept for pages that call it; links keep their own tags (storage carries the source).
export function carryRef() {}
