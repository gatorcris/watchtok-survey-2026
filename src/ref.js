// First-touch source tag (?ref=...) for the brand funnel: homepage → /findings/ → /results/.
// The first valid ref a visitor arrives with is kept on this device (same key /results/ uses)
// and saved on their account at sign-up. Links marked data-ref-link carry it forward.
export const REF_KEY = "watchtok-results-ref";
const VALID = /^[a-z0-9-]{1,32}$/;

export function captureRef() {
  try {
    const ref = (new URLSearchParams(location.search).get("ref") || "").toLowerCase().trim();
    if (VALID.test(ref) && !localStorage.getItem(REF_KEY)) localStorage.setItem(REF_KEY, ref);
  } catch { /* storage blocked: source just isn't recorded */ }
}

export function storedRef() {
  try { const r = localStorage.getItem(REF_KEY); return r && VALID.test(r) ? r : null; } catch { return null; }
}

// Point every [data-ref-link] at the carried ref (falls back to the ref already in its href).
export function carryRef(root = document) {
  const ref = storedRef();
  if (!ref) return;
  root.querySelectorAll("a[data-ref-link]").forEach((a) => {
    const url = new URL(a.getAttribute("href"), location.href);
    url.searchParams.set("ref", ref);
    a.setAttribute("href", url.pathname + url.search + url.hash);
  });
}
