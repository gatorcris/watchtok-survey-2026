import test from "node:test";
import assert from "node:assert/strict";
import { captureRef, storedLastRef, storedRef, webLabel } from "../src/ref.js";

// Visits one device makes, in order: [referrer, query]. Returns [first source, latest source].
function visits(...list) {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  for (const [referrer, search = ""] of list) {
    globalThis.document = { referrer };
    globalThis.location = { search, hostname: "watchtoksurvey.com" };
    captureRef();
  }
  return [storedRef(), storedLastRef()];
}
const GOOGLE = "https://www.google.com/", OWN = "https://watchtoksurvey.com/findings/";

test("outside sites get a web- label", () => {
  const cases = {
    "https://www.google.com/": "web-google", "https://www.google.co.uk/": "web-google", "https://google.de/": "web-google",
    "android-app://com.google.android.googlequicksearchbox/": "web-google", "https://www.bing.com/": "web-bing",
    "https://chatgpt.com/": "web-chatgpt", "https://gemini.google.com/": "web-gemini", "https://www.tiktok.com/": "web-tiktok",
    "https://l.instagram.com/": "web-instagram", "https://lm.facebook.com/": "web-facebook", "https://t.co/abc": "web-x",
    "https://www.linkedin.com/": "web-linkedin", "https://horologius.com/reports/": "web-horologius-com",
    "https://notgoogle.com/": "web-notgoogle-com", "https://xn--caf-dma.example-with-a-very-long-name.com/": "web-xn-caf-dma-example-with-a-ve"
  };
  for (const [url, label] of Object.entries(cases)) assert.equal(webLabel(url), label, url);
  assert.ok(Object.values(cases).every((l) => /^[a-z0-9-]{1,32}$/.test(l)), "fits the database rule");
});

test("our own pages, sign-in, checkout and webmail aren't sources", () => {
  for (const url of ["", OWN, "https://djupcnxgpueafhqcsmud.supabase.co/", "https://checkout.stripe.com/", "https://checkout.link.com/",
    "https://accounts.google.com/", "https://mail.google.com/", "https://mail.yahoo.com/", "https://outlook.live.com/",
    "android-app://com.google.android.gm/"]) assert.equal(webLabel(url), null, url);
});

test("a Google visitor stays web-google through our own buttons", () => {
  assert.deepEqual(visits([GOOGLE], [OWN, "?ref=findings&via=web-google"]), ["web-google", "web-google"]);
});

test("tagged links win over the website they were opened from, before or after", () => {
  assert.deepEqual(visits([GOOGLE, "?ref=cold-ardio"]), ["cold-ardio", "cold-ardio"]);
  assert.deepEqual(visits(["", "?ref=cold-ardio"], [GOOGLE]), ["cold-ardio", "cold-ardio"]);
  assert.deepEqual(visits([GOOGLE], ["", "?ref=cold-ardio"]), ["web-google", "cold-ardio"]);
});

test("a copied address with our own button tag still shows the site it was posted on", () => {
  assert.deepEqual(visits(["https://www.facebook.com/", "?ref=home"]), ["web-facebook", "web-facebook"]);
});

test("no referrer and no tag records nothing; our own tags behave as before", () => {
  assert.deepEqual(visits([""]), [null, null]);
  assert.deepEqual(visits(["", "?ref=home"], [OWN, "?ref=findings"]), ["home", "home"]);
});
