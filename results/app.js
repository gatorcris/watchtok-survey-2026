// WatchTok Survey RESULTS — registration, sign-in, tiered content.
// Security lives in Supabase (row-level security + private storage). This file only
// asks for content; the database decides what each account may receive.

import { CHECKOUT_LIVE, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL, SUPPORT_EMAIL, TERMS_VERSION } from "../src/config.js";
import { captureRef, storedLastRef, storedRef } from "../src/ref.js";

// Kept separate from the survey's anonymous session so the two never mix.
const AUTH_KEY = "watchtok-results-auth-v1";
const BUCKET = "results-content";
const MEMBER_TYPES = [
  ["brand", "Watch brand (marketing / sales)"],
  ["creator", "WatchTok creator"],
  ["team", "Founding WatchTok team"],
  ["other", "Other"]
];

const app = document.getElementById("results-app");
const bar = document.getElementById("account-bar");
// Where confirmation and password-reset emails send people back to (this page, no hash or query).
const RETURN_URL = `${location.origin}${location.pathname}`;

// ------------------------------------------------------------------ helpers

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function friendlyError(error) {
  const msg = error?.message || "Something went wrong.";
  if (/invalid login credentials/i.test(msg)) return "That email and password don't match an account.";
  if (/already registered|already been registered/i.test(msg)) return "An account with that email already exists. Try signing in.";
  if (/password should be at least/i.test(msg)) return "Please use a password of at least 10 characters.";
  if (/email not confirmed/i.test(msg)) return "Please confirm your email first, then sign in. Use the button below if you need a new link.";
  if (/token has expired or is invalid|otp.*(expired|invalid)/i.test(msg)) return "That code is wrong or has expired. Use the code in the newest email, or resend it.";
  if (/signups? not allowed/i.test(msg)) return "We don't have an account for that email yet. Choose \u201cNew here\u201d to open the free preview.";
  const wait = msg.match(/after (\d+) seconds/i);
  if (wait) return `For security, please wait ${wait[1]} seconds before asking for another email.`;
  if (/rate limit/i.test(msg)) return "Too many attempts. Please wait a few minutes and try again.";
  if (/failed to fetch|network/i.test(msg)) return "Can't reach the server. Check your connection and try again.";
  return msg;
}

async function api(path, { method = "GET", body, token, headers = {} } = {}) {
  const response = await fetch(`${SUPABASE_URL}${path}`, {
    method,
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) {
    const error = new Error(data?.msg || data?.message || data?.error_description || data?.error || `Request failed (${response.status})`);
    error.status = response.status;
    error.code = data?.error_code || data?.code || "";
    throw error;
  }
  return data;
}

// ------------------------------------------------------------------ session

function loadSession() {
  try { return JSON.parse(localStorage.getItem(AUTH_KEY)); } catch { return null; }
}
function saveSession(session) {
  try { localStorage.setItem(AUTH_KEY, JSON.stringify(session)); } catch { /* private mode: session lasts this tab only */ }
  current.session = session;
}
function clearSession() {
  try { localStorage.removeItem(AUTH_KEY); } catch { /* ignore */ }
  current.session = null;
}

const current = { session: null, member: null };

async function validSession() {
  let session = current.session || loadSession();
  if (!session?.access_token) return null;
  const fresh = Number(session.expires_at || 0) > Math.floor(Date.now() / 1000) + 60;
  if (fresh) { current.session = session; return session; }
  try {
    session = await api("/auth/v1/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: session.refresh_token } });
    saveSession(session);
    return session;
  } catch {
    clearSession();
    return null;
  }
}

async function token() {
  const session = await validSession();
  if (!session) throw new Error("Your session has ended. Please sign in again.");
  return session.access_token;
}

async function loadMember() {
  const base = "email,full_name,organization,member_type,tier";
  const query = async (cols) => api(`/rest/v1/results_members?select=${cols}&user_id=eq.${current.session.user.id}`, { token: await token() });
  let rows;
  try {
    rows = await query(`${base},access_until`);
  } catch (error) {
    // Database not yet upgraded with access end dates (supabase/013): carry on without them.
    if (error.status !== 400) throw error;
    rows = await query(base);
  }
  current.member = withAccessEnd(rows?.[0] || null);
  return current.member;
}

// Full access can have an end date. The database enforces it (report files stop opening);
// here it only decides what the page shows.
function withAccessEnd(m) {
  if (!m) return m;
  m.accessUntil = m.access_until ? new Date(m.access_until) : null;
  m.accessEnded = m.tier === "full" && !!m.accessUntil && m.accessUntil.getTime() <= Date.now();
  if (m.accessEnded) m.tier = "sample";
  return m;
}

// The last full day of access, e.g. "Dec 31, 2026" (end dates are midnight US Eastern).
function accessDay(date) {
  return new Date(date.getTime() - 1000).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York"
  });
}

function logEvent(event, detail = null) {
  token()
    .then((t) => api("/rest/v1/results_events", { method: "POST", token: t, headers: { Prefer: "return=minimal" }, body: { user_id: current.session.user.id, event, detail } }))
    .catch(() => { /* usage logging must never block reading */ });
}

// ------------------------------------------------------------------ funnel + error log
// Anonymous steps (supabase/027 site_funnel_events): a random per-tab id, the page, the step,
// and the server's error code only. Never emails, names or anything typed into a form.
const JUNK_HINT = "Not in your inbox? Check Junk / Other. Outlook and Hotmail sometimes file us there.";
const JUNK_LINK_HINT = "Check Junk or Promotions (Outlook and Hotmail sometimes file us there), or resend below.";
const FUNNEL_SID_KEY = "watchtok-funnel-sid";
function funnelSession() {
  try {
    let sid = sessionStorage.getItem(FUNNEL_SID_KEY);
    if (!sid) { sid = crypto.randomUUID(); sessionStorage.setItem(FUNNEL_SID_KEY, sid); }
    return sid;
  } catch { return crypto.randomUUID(); }
}
function funnel(step, { outcome = null, code = "", detail = "" } = {}) {
  try {
    fetch(`${SUPABASE_URL}/rest/v1/site_funnel_events`, {
      method: "POST",
      keepalive: true,
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify({
        session_id: funnelSession(),
        page: location.pathname.slice(0, 60),
        step,
        outcome,
        error_code: String(code || "").slice(0, 60) || null,
        detail: String(detail || "").slice(0, 200) || null
      })
    }).catch(() => { /* logging must never block the visitor */ });
  } catch { /* ignore */ }
}
function errorCode(error) {
  return error?.code || (error?.status ? `http_${error.status}` : (/failed to fetch|network/i.test(error?.message || "") ? "network" : "unknown"));
}

// Browser errors on this page: at most 5 per tab.
const JS_ERR_KEY = "watchtok-js-errors";
function logJsError(message, where = "") {
  try {
    const n = Number(sessionStorage.getItem(JS_ERR_KEY) || 0);
    if (n >= 5) return;
    sessionStorage.setItem(JS_ERR_KEY, String(n + 1));
  } catch { /* ignore */ }
  funnel("js_error", { outcome: "error", detail: `${String(message || "error")}${where ? ` @ ${where}` : ""}` });
}
window.addEventListener("error", (e) => {
  const file = String(e.filename || "").split("/").pop();
  logJsError(e.message, file ? `${file}:${e.lineno}` : "");
});
window.addEventListener("unhandledrejection", (e) => logJsError(e.reason?.message || e.reason, "promise"));

// Field Note opens (supabase/027 results_log_field_note): once per note per page load.
// The server checks the note id and the reader's tier; failures stay silent.
const loggedNotes = new Set();
function logFieldNote(hit) {
  const id = String(hit?.getAttribute("aria-controls") || "").replace(/^fn-/i, "").toUpperCase();
  if (!/^[A-Z]$/.test(id) || loggedNotes.has(id) || !current.session) return;
  loggedNotes.add(id);
  token()
    .then((t) => api("/rest/v1/rpc/results_log_field_note", { method: "POST", token: t, body: { p_note: `FN-${id}` } }))
    .catch(() => { /* usage logging must never block reading */ });
}
document.addEventListener("click", (e) => { const h = e.target.closest?.(".fn-hit"); if (h) logFieldNote(h); }, true);
document.addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && e.target.classList?.contains("fn-hit")) logFieldNote(e.target);
}, true);

// ------------------------------------------------------------------ views

function brandBlock() {
  return `<div class="gate-brand"><img src="../assets/watchtok-research-mark.svg" alt="" /> WATCHTOK SURVEY · RESULTS</div>`;
}

function setBusy(form, busy) {
  form.querySelectorAll("button, input, select").forEach((el) => { el.disabled = busy; });
}

function showMsg(form, text, kind = "error") {
  let el = form.querySelector(".gate-msg");
  if (!el) {
    el = document.createElement("p");
    el.setAttribute("role", "status");
    // On the tall buy form, show messages right above the button so they're seen on phones.
    const btn = form.id === "buy-form" ? form.querySelector('button[type="submit"]') : null;
    if (btn) btn.before(el); else form.prepend(el);
  }
  el.className = `gate-msg ${kind}`;
  el.textContent = text;
  const r = el.getBoundingClientRect();
  if (r.top < 0 || r.bottom > window.innerHeight) el.scrollIntoView({ block: "center", behavior: "smooth" });
}

// Access codes typed before the email round trip wait on this device until the first sign-in.
const PENDING_CODE_KEY = "watchtok-pending-passcode";
function setPendingCode(code) { try { if (code) localStorage.setItem(PENDING_CODE_KEY, code); } catch { /* ignore */ } }
function pendingCode() { try { return localStorage.getItem(PENDING_CODE_KEY) || ""; } catch { return ""; } }
function clearPendingCode() { try { localStorage.removeItem(PENDING_CODE_KEY); } catch { /* ignore */ } }

function accessCodeField(value = "") {
  return `<details class="code-details"${value ? " open" : ""}>
    <summary>Have an access code?</summary>
    <label>Access code <span class="hint">From your invitation. Discount codes go in the buy box after you sign in.</span><input name="passcode" autocomplete="off" autocapitalize="characters" spellcheck="false" value="${esc(value)}" /></label>
  </details>`;
}

function renderGate(mode = "register", notice = "", kind = "ok", pendingEmail = "") {
  bar.hidden = true;
  document.querySelector(".reader-watermark")?.remove();
  if (mode === "forgot") return renderForgot(notice, kind);
  const isRegister = mode === "register";
  app.innerHTML = `
    <div class="gate-shell">
      <section class="gate-card" aria-labelledby="gate-title">
        ${brandBlock()}
        <h1 id="gate-title">${isRegister ? "Open the free preview" : "Sign in"}</h1>
        <p class="gate-sub">${isRegister ? "See how WatchTok works and what the community spends. Free." : "We'll email you a sign-in link. No password needed."}</p>
        <div class="gate-tabs" role="tablist">
          <button type="button" role="tab" data-mode="register" aria-selected="${isRegister}">New here</button>
          <button type="button" role="tab" data-mode="signin" aria-selected="${!isRegister}">Sign in</button>
        </div>
        ${isRegister ? `
        <form class="gate-form" id="register-form" novalidate>
          <label>Full name<input name="full_name" autocomplete="name" required maxlength="120" /></label>
          <label>Email<input name="email" type="email" autocomplete="email" inputmode="email" required /></label>
          <label>Your watch brand <span class="hint">Optional</span><input name="organization" autocomplete="organization" maxlength="160" /></label>
          ${accessCodeField()}
          <button class="gate-btn" type="submit">Send my sign-in link</button>
        </form>` : `
        <form class="gate-form" id="signin-form" novalidate>
          <label>Email<input name="email" type="email" autocomplete="email" inputmode="email" required /></label>
          <label class="pw-field" hidden>Password<input name="password" type="password" autocomplete="current-password" /></label>
          <button class="gate-btn" type="submit" id="signin-btn">Email me a sign-in link</button>
        </form>
        <p class="gate-fine"><a href="#" id="pw-toggle">Use my password instead</a><span class="pw-only" hidden> · <a href="#" id="forgot-link">Forgot your password?</a></span></p>
        ${pendingEmail ? resendBlock(pendingEmail) : ""}`}
        <p class="gate-fine">${isRegister ? "We use your details only to manage access to these results, plus a few short emails about the report. Unsubscribe anytime." : "We use your details only to manage access to these results. Survey responses are shown only as anonymous totals."} <a href="../privacy.html">Privacy Statement</a></p>
      </section>
    </div>`;

  app.querySelectorAll("[data-mode]").forEach((btn) => btn.addEventListener("click", () => renderGate(btn.dataset.mode)));
  app.querySelector("#forgot-link")?.addEventListener("click", (e) => { e.preventDefault(); renderGate("forgot"); });
  app.querySelector("#pw-toggle")?.addEventListener("click", (e) => {
    e.preventDefault();
    const usePw = app.querySelector(".pw-field").hidden;
    app.querySelector(".pw-field").hidden = !usePw;
    app.querySelector(".pw-only").hidden = !usePw;
    app.querySelector("#signin-btn").textContent = usePw ? "Sign in" : "Email me a sign-in link";
    e.currentTarget.textContent = usePw ? "Email me a link instead" : "Use my password instead";
    if (usePw) app.querySelector('input[name="password"]').focus();
  });
  const form = app.querySelector("form");
  if (notice) showMsg(form, notice, kind);
  form.addEventListener("submit", isRegister ? onRegister : onSignIn);
  if (pendingEmail) {
    const emailInput = form.querySelector('input[name="email"]');
    if (emailInput && !emailInput.value) emailInput.value = pendingEmail;
    wireResend(pendingEmail);
    if (mode === "password") app.querySelector("#pw-toggle")?.click();
  }
  form.querySelector("input")?.focus();
}

// ------------------------------------------------------------------ email sign-in link + code
// Passwordless: Supabase emails a one-time link (and the same code as digits). New people get the
// branded "Confirm signup" email, returning people the "Magic Link" email; both open this page signed in.
const LINK_KEY = "watchtok-link-at";
const LINK_WAIT = 60;
function linkWaitLeft() {
  try { return Math.max(0, LINK_WAIT - Math.floor((Date.now() - Number(sessionStorage.getItem(LINK_KEY) || 0)) / 1000)); } catch { return 0; }
}

async function sendLink(email, { create = false, data = null } = {}) {
  const body = { email, create_user: create };
  if (data) body.data = data;
  await api(`/auth/v1/otp?redirect_to=${encodeURIComponent(returnUrl())}`, { method: "POST", body });
  try { sessionStorage.setItem(LINK_KEY, String(Date.now())); } catch { /* ignore */ }
}

function renderLinkSent(email, opts = {}, notice = "", kind = "ok") {
  bar.hidden = true;
  app.innerHTML = `
    <div class="gate-shell">
      <section class="gate-card" aria-labelledby="gate-title">
        ${brandBlock()}
        <h1 id="gate-title">Check your email.</h1>
        <p class="gate-sub">We sent a sign-in link to <strong>${esc(email)}</strong>. It can take a minute. Not there? ${esc(JUNK_LINK_HINT)}</p>
        <form class="gate-form" id="code-form" novalidate>
          <label>Or type the code from the email<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" pattern="[0-9]*" /></label>
          <button class="gate-btn" type="submit">Sign in with the code</button>
        </form>
        <p class="gate-fine"><button class="gate-btn secondary" type="button" id="link-resend">Resend the email</button></p>
        <p class="gate-fine resend-note" role="status" aria-live="polite"></p>
        <p class="gate-fine"><a href="#" id="link-back">Use a different email</a></p>
      </section>
    </div>`;
  const form = app.querySelector("#code-form");
  if (notice) showMsg(form, notice, kind);
  form.addEventListener("submit", (e) => onVerifyCode(e, email));
  app.querySelector("#link-back").addEventListener("click", (e) => { e.preventDefault(); renderGate(opts.create ? "register" : "signin"); });
  const btn = app.querySelector("#link-resend");
  const note = app.querySelector(".resend-note");
  let timer = null;
  const tick = () => {
    const left = linkWaitLeft();
    btn.disabled = left > 0;
    btn.textContent = left > 0 ? `Resend in ${left}s` : "Resend the email";
    if (left <= 0 && timer) { clearInterval(timer); timer = null; }
  };
  const startTimer = () => { tick(); if (!timer) timer = setInterval(tick, 1000); };
  startTimer();
  btn.addEventListener("click", async () => {
    if (linkWaitLeft() > 0) return;
    try {
      await sendLink(email, opts);
      startTimer();
      funnel("resend_confirm", { outcome: "ok" });
      note.textContent = `A new email is on its way to ${email}. Use the newest one.`;
    } catch (error) {
      funnel("resend_confirm", { outcome: "error", code: errorCode(error) });
      note.textContent = /rate limit|seconds/i.test(error.message || "")
        ? "We just sent one. Please wait a minute before asking again."
        : `We couldn't send a new email just now. Write to ${SUPPORT_EMAIL} and we'll sort it out.`;
    }
  });
  form.querySelector("input")?.focus();
}

async function onVerifyCode(event, email) {
  event.preventDefault();
  const form = event.currentTarget;
  const code = readForm(form).code.replace(/\D/g, "");
  if (code.length < 6) return showMsg(form, "Enter the code from the email (numbers only).");
  setBusy(form, true);
  funnel("login_submit", { detail: "code" });
  try {
    const session = await api("/auth/v1/verify", { method: "POST", body: { type: "email", email, token: code } });
    if (!session?.access_token) throw new Error("Token has expired or is invalid");
    saveSession(session);
    await enter();
    logEvent("login");
  } catch (error) {
    setBusy(form, false);
    funnel("login_error", { outcome: "error", code: errorCode(error) || "otp" });
    showMsg(form, friendlyError(error));
  }
}

// ------------------------------------------------------------------ resend confirmation
const RESEND_KEY = "watchtok-resend-at";
const RESEND_WAIT = 60;
function resendBlock(email) {
  return `<div class="resend-box" id="resend-box">
    <p class="gate-fine"><strong>Didn't get the confirmation email?</strong> ${esc(JUNK_HINT)}</p>
    <p class="gate-fine"><button class="gate-btn secondary" type="button" id="resend-btn" data-email="${esc(email)}">Resend confirmation email</button></p>
    <p class="gate-fine resend-note" role="status" aria-live="polite"></p>
  </div>`;
}
function resendWaitLeft() {
  try { return Math.max(0, RESEND_WAIT - Math.floor((Date.now() - Number(sessionStorage.getItem(RESEND_KEY) || 0)) / 1000)); } catch { return 0; }
}
function wireResend(email) {
  const btn = app.querySelector("#resend-btn");
  const note = app.querySelector(".resend-note");
  if (!btn) return;
  let timer = null;
  const tick = () => {
    const left = resendWaitLeft();
    btn.disabled = left > 0;
    btn.textContent = left > 0 ? `Resend in ${left}s` : "Resend confirmation email";
    if (left <= 0 && timer) { clearInterval(timer); timer = null; }
  };
  const startTimer = () => { tick(); if (!timer) timer = setInterval(tick, 1000); };
  if (resendWaitLeft() > 0) startTimer();
  btn.addEventListener("click", async () => {
    if (resendWaitLeft() > 0) return;
    try { sessionStorage.setItem(RESEND_KEY, String(Date.now())); } catch { /* ignore */ }
    startTimer();
    try {
      await api(`/auth/v1/resend?redirect_to=${encodeURIComponent(returnUrl())}`, { method: "POST", body: { type: "signup", email } });
      funnel("resend_confirm", { outcome: "ok" });
      note.textContent = `If ${email} still needs confirming, a new link is on its way. It can take a few minutes.`;
    } catch (error) {
      funnel("resend_confirm", { outcome: "error", code: errorCode(error) });
      note.textContent = /rate limit|seconds/i.test(error.message || "")
        ? "We just sent one. Please wait a minute before asking again."
        : `We couldn't send a new link just now. Email ${SUPPORT_EMAIL} and we'll confirm your account by hand.`;
    }
  });
}

function renderForgot(notice = "", kind = "ok") {
  app.innerHTML = `
    <div class="gate-shell">
      <section class="gate-card" aria-labelledby="gate-title">
        ${brandBlock()}
        <h1 id="gate-title">Reset your password</h1>
        <p class="gate-sub">Enter the email you registered with and we'll send you a link to choose a new password.</p>
        <form class="gate-form" id="forgot-form" novalidate>
          <label>Email<input name="email" type="email" autocomplete="email" required /></label>
          <button class="gate-btn" type="submit">Send reset link</button>
          <button class="gate-btn secondary" type="button" id="back-signin">Back to sign in</button>
        </form>
        <p class="gate-fine">No email after a few minutes? Check your Updates or Spam folder, or write to <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</p>
      </section>
    </div>`;
  const form = app.querySelector("form");
  if (notice) showMsg(form, notice, kind);
  form.addEventListener("submit", onForgot);
  app.querySelector("#back-signin").addEventListener("click", () => renderGate("signin"));
  form.querySelector("input")?.focus();
}

function renderNewPassword(notice = "") {
  bar.hidden = true;
  app.innerHTML = `
    <div class="gate-shell">
      <section class="gate-card" aria-labelledby="gate-title">
        ${brandBlock()}
        <h1 id="gate-title">Choose a new password</h1>
        <form class="gate-form" id="newpw-form" novalidate>
          <label>New password <span class="hint">At least 10 characters</span><input name="password" type="password" autocomplete="new-password" minlength="10" required /></label>
          <label>Type it again<input name="password2" type="password" autocomplete="new-password" minlength="10" required /></label>
          <button class="gate-btn" type="submit">Save password</button>
        </form>
      </section>
    </div>`;
  const form = app.querySelector("form");
  if (notice) showMsg(form, notice, "error");
  form.addEventListener("submit", onNewPassword);
  form.querySelector("input")?.focus();
}

function renderProfileForm(notice = "") {
  // After an email confirmation, prefill what the person already typed when they signed up.
  const meta = current.session?.user?.user_metadata || {};
  bar.hidden = true;
  app.innerHTML = `
    <div class="gate-shell">
      <section class="gate-card">
        ${brandBlock()}
        <h1>Finish your registration</h1>
        <p class="gate-sub">A few details before we open the results.</p>
        <form class="gate-form" id="profile-form" novalidate>
          <label>Full name<input name="full_name" autocomplete="name" required maxlength="120" value="${esc(meta.full_name)}" /></label>
          <label>Your watch brand <span class="hint">Optional</span><input name="organization" maxlength="160" value="${esc(meta.organization)}" /></label>
          <input type="hidden" name="member_type" value="${esc(MEMBER_TYPES.some(([v]) => v === meta.member_type) ? meta.member_type : "brand")}" />
          ${accessCodeField(pendingCode())}
          <button class="gate-btn" type="submit">Continue</button>
          <button class="gate-btn secondary" type="button" id="profile-signout">Sign out</button>
        </form>
      </section>
    </div>`;
  const form = app.querySelector("form");
  if (notice) showMsg(form, notice, "error");
  form.addEventListener("submit", onProfile);
  app.querySelector("#profile-signout").addEventListener("click", signOut);
}

function renderAccountBar() {
  const m = current.member;
  const label = m.tier === "sample" ? "Preview access" : m.tier === "admin" ? "Admin"
    : m.accessUntil ? `Full access through ${accessDay(m.accessUntil)}` : "Full access";
  const buyLink = m.tier === "sample" && checkoutOn() ? `<a class="bar-buy" href="#locked">Get full access · $1,299</a>` : "";
  bar.innerHTML = `<span>${esc(m.full_name)} · ${esc(m.email)}</span><span class="tier-pill">${label}</span>${buyLink}<button type="button" id="signout-btn">Sign out</button>`;
  bar.hidden = false;
  bar.querySelector("#signout-btn").addEventListener("click", signOut);
}

// ------------------------------------------------------------------ actions

function readForm(form) {
  return Object.fromEntries([...new FormData(form).entries()].map(([k, v]) => [k, String(v).trim()]));
}

async function register(profile) {
  return api("/rest/v1/rpc/results_register", {
    method: "POST",
    token: await token(),
    body: {
      p_full_name: profile.full_name,
      p_organization: profile.organization || null,
      p_member_type: profile.member_type,
      p_passcode: profile.passcode || null,
      p_signup_ref: profile.signup_ref || storedRef(),
      p_signup_ref_last: profile.signup_ref_last || storedLastRef()
    }
  });
}

function missingProfileField(v) {
  if (!v.full_name) return "Please enter your name.";
  return "";
}

async function onRegister(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const v = readForm(form);
  const problem = missingProfileField(v) || (!/^\S+@\S+\.\S+$/.test(v.email) ? "Please enter a valid email." : "");
  if (problem) return showMsg(form, problem);

  setBusy(form, true);
  funnel("register_submit");
  // The source tags travel with the sign-up (account details), so they survive the email link opening
  // in a different browser or device, where this device's stored tags aren't available.
  const opts = { create: true, data: { full_name: v.full_name, organization: v.organization, member_type: "brand",
    signup_ref: storedRef(), signup_ref_last: storedLastRef() } };
  try {
    setPendingCode(v.passcode);
    await sendLink(v.email, opts);
    funnel("confirm_pending_shown", { outcome: "shown" });
    renderLinkSent(v.email, opts);
  } catch (error) {
    setBusy(form, false);
    funnel("register_error", { outcome: "error", code: errorCode(error) });
    showMsg(form, friendlyError(error));
  }
}

async function onSignIn(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const v = readForm(form);
  const usePassword = !form.querySelector(".pw-field").hidden;
  if (!/^\S+@\S+\.\S+$/.test(v.email)) return showMsg(form, "Please enter a valid email.");
  if (usePassword && !v.password) return showMsg(form, "Enter your password, or use the email link instead.");
  setBusy(form, true);
  funnel("login_submit", { detail: usePassword ? "password" : "link" });
  try {
    if (!usePassword) {
      await sendLink(v.email, { create: false });
      renderLinkSent(v.email, { create: false });
      return;
    }
    const session = await api("/auth/v1/token?grant_type=password", { method: "POST", body: { email: v.email, password: v.password } });
    saveSession(session);
    await enter();
    logEvent("login");
  } catch (error) {
    setBusy(form, false);
    funnel("login_error", { outcome: "error", code: errorCode(error) });
    if (error.code === "email_not_confirmed" || /email not confirmed/i.test(error.message || "")) {
      return renderGate("password", friendlyError(error), "error", v.email);
    }
    showMsg(form, friendlyError(error));
  }
}

async function onForgot(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const v = readForm(form);
  if (!/^\S+@\S+\.\S+$/.test(v.email)) return showMsg(form, "Please enter a valid email.");
  setBusy(form, true);
  try {
    await api(`/auth/v1/recover?redirect_to=${encodeURIComponent(returnUrl())}`, { method: "POST", body: { email: v.email } });
    renderForgot(`If ${v.email} has an account, a reset link is on its way. It works once and expires after a while.`);
  } catch (error) {
    setBusy(form, false);
    showMsg(form, friendlyError(error));
  }
}

async function onNewPassword(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const v = readForm(form);
  if (v.password.length < 10) return showMsg(form, "Please use a password of at least 10 characters.");
  if (v.password !== v.password2) return showMsg(form, "The two passwords don't match.");
  setBusy(form, true);
  try {
    await api("/auth/v1/user", { method: "PUT", token: await token(), body: { password: v.password } });
    await enter();
  } catch (error) {
    setBusy(form, false);
    showMsg(form, friendlyError(error));
  }
}

async function onProfile(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const v = readForm(form);
  const problem = missingProfileField(v);
  if (problem) return showMsg(form, problem);
  setBusy(form, true);
  try {
    const reg = await register(v);
    clearPendingCode();
    await enter(reg?.passcode && !reg.passcode.ok ? reg.passcode.message : "");
  } catch (error) {
    setBusy(form, false);
    showMsg(form, friendlyError(error));
  }
}

async function onRedeem(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const v = readForm(form);
  if (!v.passcode) return showMsg(form, "Enter your passcode.");
  setBusy(form, true);
  try {
    const result = await api("/rest/v1/rpc/results_redeem_passcode", { method: "POST", token: await token(), body: { p_code: v.passcode } });
    if (result?.ok) return enter();
    setBusy(form, false);
    funnel("passcode_error", { outcome: "error", code: "redeem" });
    showMsg(form, result?.message || "That passcode is not valid.");
  } catch (error) {
    setBusy(form, false);
    showMsg(form, friendlyError(error));
  }
}

// Where a visitor came from: captureRef/storedRef/storedLastRef are shared with the other pages (src/ref.js).

async function loadAccessRequest() {
  try {
    const rows = await api(`/rest/v1/results_access_requests?select=first_requested_at&user_id=eq.${current.session.user.id}`, { token: await token() });
    return rows?.[0] || null;
  } catch {
    return null; // never block the report over this
  }
}

function requestedNote(email) {
  return `<p class="gate-msg ok" role="status">Request received. We'll reach out to <strong>${esc(email)}</strong> about full access.</p>`;
}

async function onRequestAccess(event) {
  const btn = event.currentTarget;
  const box = btn.closest(".access-request");
  btn.disabled = true;
  btn.textContent = "Sending…";
  try {
    const result = await api("/rest/v1/rpc/results_request_access", {
      method: "POST",
      token: await token(),
      body: { p_source: storedRef(), p_results_version: current.version || null }
    });
    if (result?.already_full) return enter();
    box.innerHTML = requestedNote(result?.email || current.member.email);
  } catch (error) {
    btn.disabled = false;
    btn.textContent = "Request full access";
    let msg = box.querySelector(".gate-msg");
    if (!msg) { msg = document.createElement("p"); msg.setAttribute("role", "status"); box.appendChild(msg); }
    msg.className = "gate-msg error";
    msg.textContent = `${friendlyError(error)} You can also email ${SUPPORT_EMAIL}.`;
  }
}

// "Talk to Our Analysts" (Next Steps section, full-access readers only).
// Records the request and emails the team; if that fails, the link's mailto still opens.
async function onRequestConsulting(event) {
  const link = event.currentTarget;
  if (link.dataset.state === "sent") return event.preventDefault();
  if (link.dataset.state === "fallback") return; // let the mailto open
  event.preventDefault();
  const label = link.textContent;
  link.setAttribute("aria-disabled", "true");
  link.textContent = "Sending…";
  try {
    const result = await api("/rest/v1/rpc/results_request_consulting", {
      method: "POST",
      token: await token(),
      body: { p_results_version: current.version || null }
    });
    link.dataset.state = "sent";
    const note = document.createElement("p");
    note.className = "gate-msg ok consult-msg";
    note.setAttribute("role", "status");
    note.innerHTML = `Request received. We'll reach out to <strong>${esc(result?.email || current.member.email)}</strong> to scope it.`;
    (link.closest(".offer-cta") || link.parentElement).replaceWith(note);
  } catch {
    link.removeAttribute("aria-disabled");
    link.textContent = label;
    link.dataset.state = "fallback";
    window.location.href = link.getAttribute("href");
  }
}

async function signOut() {
  const session = current.session;
  clearSession();
  current.member = null;
  if (session?.access_token) api("/auth/v1/logout", { method: "POST", token: session.access_token }).catch(() => {});
  renderGate("signin", "You're signed out.");
}

// ------------------------------------------------------------------ content

async function fetchBundle(tier) {
  const t = await token();
  const response = await fetch(`${SUPABASE_URL}/storage/v1/object/authenticated/${BUCKET}/${tier}/content.json`, {
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${t}` },
    cache: "no-store"
  });
  if (!response.ok) throw new Error(`The ${tier} results aren't available yet (${response.status}).`);
  return response.json();
}

async function signAssets(paths) {
  if (!paths.length) return {};
  const rows = await api(`/storage/v1/object/sign/${BUCKET}`, { method: "POST", token: await token(), body: { expiresIn: 3600, paths } });
  const map = {};
  for (const row of rows || []) {
    if (row.signedURL && row.path) map[row.path.split("/").pop()] = `${SUPABASE_URL}/storage/v1${row.signedURL}`;
  }
  return map;
}

function withAssets(text, urls) {
  return text.replace(/assets\/([\w.-]+\.(?:png|jpe?g|svg|webp))/g, (match, name) => urls[name] || match);
}

function buildNav(toc, unlocked) {
  const links = toc.map((s) => {
    const open = unlocked.has(s.id);
    return `<a href="#${open ? esc(s.id) : "locked"}" class="${open ? "" : "locked"}">${esc(s.title)}</a>`;
  }).join("");
  return `
    <nav class="top">
      <div class="inner">
        <span class="brand">2026 WatchTok Report</span>
        <div class="nav-links" id="navLinks">${links}</div>
        <button class="nav-toggle" id="navToggle" aria-expanded="false" aria-controls="navLinks">Sections ▾</button>
        <div class="nav-fade" id="navFade"></div>
      </div>
    </nav>`;
}

// ------------------------------------------------------------------ paid checkout

const BUY_KEY = "watchtok-results-buy";
// Soft launch: ?buy=1 turns the buy box on. Remembered in this browser (not just this tab)
// so the confirm-email and reset links, which open a new tab, keep it.
function checkoutOn() {
  if (CHECKOUT_LIVE) return true;
  const q = new URLSearchParams(location.search);
  try {
    if (q.get("buy") === "1") localStorage.setItem(BUY_KEY, "1");
    return localStorage.getItem(BUY_KEY) === "1" || sessionStorage.getItem(BUY_KEY) === "1";
  } catch { return q.get("buy") === "1"; }
}
// Where confirm and reset emails send people back to; carries ?buy=1 during the soft launch.
function returnUrl() {
  return !CHECKOUT_LIVE && checkoutOn() ? `${RETURN_URL}?buy=1` : RETURN_URL;
}

// TikTok, Instagram and Facebook open links in their own browsers, where sign-in links and
// Apple Pay often fail. Suggest the phone's real browser before paying.
function inAppBrowser() {
  return /BytedanceWebview|musical_ly|TikTok|Instagram|FBAN|FBAV/i.test(navigator.userAgent || "");
}

function buyBlock(email) {
  return `
    <div class="buy-box">
      <p class="price-line"><span class="price">$1,299</span> <span class="price-note">+ applicable tax · one-time payment</span></p>
      <ul class="buy-facts">
        <li>12-month membership: full access starting right away, including new findings we add during that time</li>
        <li>No automatic renewal: you renew only if you choose to</li>
        <li>For a brand: you plus 2 colleagues on your company email domain, each with their own sign-in. They register free; after purchase, reply to your welcome email with their addresses</li>
      </ul>
      ${inAppBrowser() ? `<p class="gate-msg warn" role="note">You're in an in-app browser. For a smooth checkout, tap <strong>•••</strong> and choose <strong>Open in browser</strong> first.</p>` : ""}
      <form class="gate-form buy-form" id="buy-form" novalidate>
        <label><span>Brand or company name <span class="optional">(optional)</span></span>
          <input name="brand_name" maxlength="160" autocomplete="organization" placeholder="Leave blank if buying for yourself" />
        </label>
        <label><span>Discount or referral code <span class="optional">(optional)</span></span>
          <input name="code" maxlength="40" autocomplete="off" spellcheck="false" autocapitalize="characters" />
        </label>
        <p class="code-note" id="code-note" aria-live="polite">No code: you'll pay $1,299 + applicable tax.</p>
        <label class="check-row">
          <input type="checkbox" name="terms" value="yes" />
          <span>I agree to the <a href="../terms.html" target="_blank" rel="noopener">Terms of Sale &amp; License</a> for myself or, if I named a brand above, on behalf of that brand. I ask for access to start right away, and I understand that once it starts I can't cancel for a change of mind; refunds work as described in section 7 of the Terms.</span>
        </label>
        <button class="gate-btn access-btn" type="submit">Continue to secure checkout</button>
        <p class="gate-fine">Payment is handled by Link, Stripe's checkout service; your card statement will show LINK.COM* WATCHTOK SUR. You'll be buying as <strong>${esc(email)}</strong>; the receipt goes there.</p>
      </form>
    </div>`;
}

const BUY_ERRORS = {
  terms: "Please tick the box to agree to the terms.",
  code_invalid: "That code isn't valid. Check it, or leave the box empty.",
  code_used: "That code has already been used.",
  code_in_use: "That code is being used in another checkout right now. Try again in 30 minutes, or leave it empty.",
  already_has_access: "You already have full access. Reload the page to see the full report.",
  sign_in: "Please sign in again, then try once more.",
  register: "Please finish your profile first.",
  payment_processing: "Your earlier payment went through and is still being processed. Please don't pay again: reload this page in a minute and your full report will open."
};

// Shows, before checkout, whether the code was recognized and what the buyer will pay.
let codeTimer = 0;
function money(cents) {
  return "$" + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });
}
function onCodeInput(event) {
  const note = document.getElementById("code-note");
  if (!note) return;
  const code = event.target.value.trim().toUpperCase();
  clearTimeout(codeTimer);
  note.className = "code-note";
  if (!code) { note.textContent = "No code: you'll pay $1,299 + applicable tax."; return; }
  note.textContent = "Checking code…";
  codeTimer = setTimeout(async () => {
    try {
      const r = await api("/rest/v1/rpc/results_code_preview", { method: "POST", token: await token(), body: { p_code: code } });
      if (event.target.value.trim().toUpperCase() !== code) return;
      if (r?.ok && r.kind === "discount" && r.off_cents > 0) {
        note.className = "code-note good";
        note.textContent = `✓ Code ${code}: ${money(r.off_cents)} off. You'll pay ${money(129900 - r.off_cents)} + applicable tax.`;
      } else if (r?.ok) {
        note.className = "code-note good";
        note.textContent = `✓ Code ${code} recorded. You'll pay $1,299 + applicable tax.`;
      } else {
        note.className = "code-note bad";
        note.textContent = r?.reason === "used" ? `Code ${code} has already been used.` : `We don't recognize code ${code}. Check it, or leave the box empty.`;
      }
    } catch { note.textContent = ""; }
  }, 450);
}

async function onBuy(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const v = readForm(form);
  if (!form.terms.checked) return showMsg(form, BUY_ERRORS.terms);
  setBusy(form, true);
  try {
    const response = await fetch(`${SUPABASE_URL}/functions/v1/create-checkout`, {
      method: "POST",
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${await token()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ brand_name: v.brand_name, code: v.code, terms_accepted: true, terms_version: TERMS_VERSION })
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && data.url) {
      funnel("checkout_start", { outcome: "ok", detail: v.code ? "with_code" : "" });
      location.assign(data.url);
      return;
    }
    funnel("checkout_start", { outcome: "error", code: data.error || `http_${response.status}` });
    showMsg(form, BUY_ERRORS[data.error] || `Checkout couldn't start. Please try again, or email ${SUPPORT_EMAIL}.`);
  } catch (error) {
    funnel("checkout_start", { outcome: "error", code: errorCode(error) });
    showMsg(form, friendlyError(error));
  }
  setBusy(form, false);
}

// Back from Stripe: the payment message reaches our server separately, usually within seconds.
async function afterCheckout() {
  const q = new URLSearchParams(location.search);
  const result = q.get("checkout");
  if (!result) return "";
  history.replaceState(null, "", RETURN_URL);
  funnel(result === "cancel" ? "checkout_return_cancel" : "checkout_return_success", { outcome: "ok" });
  if (result === "cancel") return "Checkout canceled. Nothing was charged.";
  app.innerHTML = `<div class="gate-shell"><section class="gate-card">${brandBlock()}<h1>Payment received</h1><p class="gate-loading">Unlocking your full report…</p></section></div>`;
  const started = Date.now();
  for (let i = 0; i < 15; i += 1) {
    const m = await loadMember();
    if (m && (m.tier === "full" || m.tier === "admin")) {
      const until = m.accessUntil ? accessDay(m.accessUntil) : "";
      app.querySelector(".gate-loading").textContent =
        `You're all set. Full access${until ? ` runs through ${until}` : " is on"}. A welcome email and your receipt from Link are on their way.`;
      // Keep this confirmation on screen for at least 4 seconds before opening the report.
      await new Promise((r) => setTimeout(r, Math.max(4000, 6000 - (Date.now() - started))));
      return "";
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  app.innerHTML = `<div class="gate-shell"><section class="gate-card">${brandBlock()}<h1>Payment received</h1><p class="gate-loading">We're still unlocking your full report. This usually takes less than a minute. Please don't pay again.</p><p class="gate-fine"><button class="gate-btn" id="reload-btn" type="button">Reload</button></p><p class="gate-fine">Still locked after a few minutes? Email ${esc(SUPPORT_EMAIL)} and we'll fix it right away. Your receipt from Link is on its way.</p></section></div>`;
  app.querySelector("#reload-btn").addEventListener("click", () => location.reload());
  return STOP;
}
const STOP = Symbol("stop");

// Reader watermark: the signed-in email, faint and repeated, on full-report pages.
function addWatermark(email) {
  document.querySelector(".reader-watermark")?.remove();
  const text = String(email).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="220"><text x="20" y="130" transform="rotate(-24 210 110)" font-family="Arial, sans-serif" font-size="15" fill="#7F8A99" fill-opacity="0.13">${text}</text></svg>`;
  const el = document.createElement("div");
  el.className = "reader-watermark";
  el.setAttribute("aria-hidden", "true");
  el.style.backgroundImage = `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
  document.body.appendChild(el);
  const tag = document.createElement("p");
  tag.className = "reader-licensed";
  tag.textContent = `Licensed to ${email}. Please don't share.`;
  app.appendChild(tag);
}

// What the full report gives a brand (copy approved by Cris, Dec 30, 2026). Never name Trusted Tokkers here.
const FULL_REPORT_GIVES = [
  ["Your first 30 days.", "A week-by-week plan for where you are today, and six things to count each week so you know it’s working."],
  ["How to get your watch reviewed.", "Who to pick, how to approach them and when to send it. You also get a first message to copy, a press kit checklist and a loaner agreement checklist."],
  ["Three brand stories.", "Two founders tell you how WatchTok turned their sales around. A third brand hired the wrong voices, and you’ll see how it won people back."],
  ["The four kinds of buyers.", "What each one spends, what earns their trust and how to approach them. You’ll also meet the inner circle WatchTok listens to before it buys."],
  ["What works on WatchTok and what wastes your money.", "Three rules to follow, and the tactics to skip."],
  ["Every answer to all 43 questions.", "Look up anything we didn’t cover."]
];

function lockedPanel(toc, unlocked, request) {
  if (!toc.some((s) => !unlocked.has(s.id))) return "";
  const { email, accessEnded, accessUntil } = current.member;
  const heading = accessEnded
    ? `Your full access ended on ${accessDay(accessUntil)}`
    : "The preview shows you the market. The full report shows you how to sell to it.";
  const lead = accessEnded
    ? (checkoutOn() ? "You're back on the free preview. Buy full access again below. Full access includes:"
      : "You're back on the free preview. Request full access again, or use an access code. Full access includes:")
    : "";
  return `
    <section class="locked-panel" id="locked">
      <div class="wrap">
        <div class="locked-card">
          <div class="kicker">Full report</div>
          <h2 class="section-title">${esc(heading)}</h2>
          ${lead ? `<p class="lead-text">${lead}</p>` : ""}
          <ul class="gives">${FULL_REPORT_GIVES.map(([name, text]) => `<li><strong>${esc(name)}</strong> ${esc(text)}</li>`).join("")}</ul>
          ${checkoutOn() ? buyBlock(email) : `
          <div class="access-request">
            ${request ? requestedNote(email) : `
            <button class="gate-btn access-btn" type="button" id="request-access-btn">Request full access</button>
            <p class="gate-fine">One tap. We'll contact you at <strong>${esc(email)}</strong>, no forms.</p>`}
          </div>`}
          <p class="gate-fine">Questions: <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a></p>
          <details class="passcode-details">
            <summary>Have an access code?</summary>
            <form class="gate-form" id="redeem-form" novalidate>
              <label>Access code<input name="passcode" autocomplete="off" spellcheck="false" /></label>
              <button class="gate-btn secondary" type="submit">Use access code</button>
            </form>
          </details>
        </div>
      </div>
    </section>`;
}

async function renderReport(notice = "") {
  renderAccountBar();
  app.innerHTML = `<div class="gate-shell"><p class="gate-loading">Opening the results…</p></div>`;
  const hasFull = current.member.tier === "full" || current.member.tier === "admin";

  const [sample, full, request] = await Promise.all([
    fetchBundle("sample"),
    hasFull ? fetchBundle("full") : Promise.resolve(null),
    hasFull ? Promise.resolve(null) : loadAccessRequest()
  ]);
  current.version = (full || sample).version;
  const urls = await signAssets(hasFull && full ? full.assets : sample.assets);
  const toc = sample.toc || sample.sections;
  const unlocked = new Set([...sample.sections, ...(full?.sections || [])].map((s) => s.id));

  // Put sections back in report order.
  app.dataset.tier = hasFull ? "full" : "preview"; // report.css shows .only-preview / .only-full text by this
  const holder = document.createElement("div");
  holder.innerHTML = withAssets(sample.html, urls) + (full ? withAssets(full.html, urls) : "");
  const hero = holder.querySelector("header.hero");
  const footer = holder.querySelector("footer");
  const ordered = toc.map((s) => holder.querySelector(`section#${CSS.escape(s.id)}`)).filter(Boolean);

  app.innerHTML = buildNav(toc, unlocked);
  if (hero) app.appendChild(hero);
  ordered.forEach((el) => app.appendChild(el));
  const planSample = hasFull ? null : holder.querySelector("#plan-sample");
  if (planSample) {
    app.appendChild(planSample);
    const cta = planSample.querySelector("#plan-sample-cta");
    if (cta && checkoutOn()) {
      cta.hidden = false;
      cta.addEventListener("click", () => funnel("plan_sample_click"));
    }
  }
  app.insertAdjacentHTML("beforeend", lockedPanel(toc, unlocked, request));
  if (footer) app.appendChild(footer);
  // In-report links to locked sections (e.g. the hero's "In this report" list) go to the full-access panel.
  const lockedIds = new Set(toc.filter((s) => !unlocked.has(s.id)).map((s) => s.id));
  app.querySelectorAll('a[href^="#"]').forEach((a) => {
    if (lockedIds.has(a.getAttribute("href").slice(1))) a.setAttribute("href", "#locked");
  });
  app.insertAdjacentHTML("beforeend", `<p class="version-note">Results version ${esc((full || sample).version)}</p>`);

  app.querySelector("#request-access-btn")?.addEventListener("click", onRequestAccess);
  app.querySelector("#buy-form")?.addEventListener("submit", onBuy);
  app.querySelector('#buy-form input[name="code"]')?.addEventListener("input", onCodeInput);
  if (hasFull && full) addWatermark(current.member.email);
  if (hasFull) app.querySelectorAll('[data-request="consulting"]').forEach((a) => a.addEventListener("click", onRequestConsulting));
  const buy = app.querySelector("#buy-form");
  const backFromStripe = Boolean(buy && current.buyNotice);
  if (backFromStripe) showMsg(buy, current.buyNotice, /canceled/.test(current.buyNotice) ? "ok" : "error");
  current.buyNotice = "";
  const redeem = app.querySelector("#redeem-form");
  if (redeem) {
    redeem.addEventListener("submit", onRedeem);
    if (notice) {
      redeem.closest("details").open = true;
      showMsg(redeem, notice);
    }
  } else if (notice && buy) showMsg(buy, notice);

  // Draw charts: the chart code comes from the private bundles, drawn with the public library.
  const chartCode = [sample.charts, full?.charts].filter(Boolean).map((c) => withAssets(c, urls)).join("\n");
  try {
    if (chartCode && window.WTCharts) new Function("WTCharts", chartCode)(window.WTCharts);
  } catch (error) {
    console.error("Chart drawing failed", error);
  }
  if (typeof window.WTReportUI === "function") window.WTReportUI();

  logEvent(hasFull ? "view_full" : "view_sample", (full || sample).version);
  // The report's nav highlighter can nudge the page on first paint; start at the top unless a section was linked.
  let target = null;
  try { target = location.hash && location.hash !== "#" ? document.querySelector(location.hash) : null; } catch { /* not a section link */ }
  if (backFromStripe) target = buy.querySelector(".gate-msg");
  setTimeout(() => (target ? target.scrollIntoView({ block: backFromStripe ? "center" : "start" }) : window.scrollTo(0, 0)), 150);
}

async function enter(notice = "") {
  try {
    current.buyNotice = await afterCheckout();
    if (current.buyNotice === STOP) { current.buyNotice = ""; return; }
    let member = await loadMember();
    if (!member) {
      // First sign-in from the emailed link: the name and brand typed at sign-up are on the account.
      const meta = current.session?.user?.user_metadata || {};
      if (!meta.full_name) return renderProfileForm(notice);
      const reg = await register({ full_name: meta.full_name, organization: meta.organization || "",
        signup_ref: meta.signup_ref || null, signup_ref_last: meta.signup_ref_last || null,
        member_type: MEMBER_TYPES.some(([v]) => v === meta.member_type) ? meta.member_type : "brand", passcode: pendingCode() });
      clearPendingCode();
      if (reg?.passcode && !reg.passcode.ok) {
        funnel("passcode_error", { outcome: "error", code: "register" });
        notice = `${reg.passcode.message} Email ${SUPPORT_EMAIL} and we'll sort it out.`;
      }
      member = await loadMember();
      if (!member) return renderProfileForm(notice);
    }
    await renderReport(notice);
  } catch (error) {
    if (/session has ended/i.test(error.message)) return renderGate("signin", "Please sign in again.");
    app.innerHTML = `<div class="gate-shell"><section class="gate-card">${brandBlock()}<h1>Something went wrong</h1><p class="gate-msg error">${esc(friendlyError(error))}</p><p class="gate-fine"><button class="gate-btn secondary" id="retry">Try again</button></p></section></div>`;
    app.querySelector("#retry").addEventListener("click", () => enter());
  }
}

// ------------------------------------------------------------------ start

// Links in confirmation and password-reset emails come back here with the result in the
// address (#access_token=...&type=signup|recovery, or #error=...). Sign the person in and
// clean the address so the tokens don't linger in history or get shared.
async function handleAuthRedirect() {
  const raw = location.hash.startsWith("#") ? location.hash.slice(1) : "";
  if (!/(^|&)(access_token|error|error_description)=/.test(raw)) return false;
  const p = new URLSearchParams(raw);
  history.replaceState(null, "", RETURN_URL);
  if (p.get("error") || p.get("error_description")) {
    const expired = /expired|invalid/i.test(`${p.get("error_code")} ${p.get("error_description")}`);
    renderGate("signin", expired
      ? "That link has expired or was already used. Enter your email below and we'll send a new one."
      : (p.get("error_description") || "That link didn't work. Please sign in."), "error");
    return true;
  }
  const expiresIn = Number(p.get("expires_in") || 3600);
  const session = {
    access_token: p.get("access_token"),
    refresh_token: p.get("refresh_token"),
    token_type: p.get("token_type") || "bearer",
    expires_in: expiresIn,
    expires_at: Number(p.get("expires_at") || Math.floor(Date.now() / 1000) + expiresIn)
  };
  try {
    session.user = await api("/auth/v1/user", { token: session.access_token });
  } catch {
    renderGate("signin", "That link didn't work. Enter your email below and we'll send a new one.", "error");
    return true;
  }
  saveSession(session);
  if (p.get("type") === "recovery") renderNewPassword();
  else { await enter(); if (p.get("type") === "magiclink") logEvent("login"); }
  return true;
}

(async function start() {
  // report-lib.js is deferred; make sure it has run before drawing.
  if (document.readyState === "loading") await new Promise((r) => document.addEventListener("DOMContentLoaded", r, { once: true }));
  captureRef();
  checkoutOn(); // remember ?buy=1 for this tab before any redirect cleans the address
  if (await handleAuthRedirect()) return;
  const session = await validSession();
  if (session) return enter();
  const q = new URLSearchParams(location.search);
  if (q.has("checkout")) return renderGate("signin", "Sign in with the email you used at checkout to open your report.");
  if (q.get("buy") === "1") return renderGate("signin", "Already registered? Sign in below. First time? Choose \u201cNew here\u201d.");
  renderGate("register");
})();
