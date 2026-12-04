/* js/pages/account-auth.js — Profile, account panel, authentication and plans pages. */
// ---- Profile / account: guest and signed-in states ----
// This page has no login system of its own. Sign-in comes from the site's auth service, exposed as window.POORU_AUTH:
//   user() -> { name, email?, avatar? } | null,  login(),  signup(),  logout(),  optional onChange(cb)
// Without it, everyone is a guest and the buttons say sign-in isn't available yet.
const authApi = () =>
  window.POORU_AUTH && typeof window.POORU_AUTH === "object" ? window.POORU_AUTH : null;
function authUser() {
  const a = authApi();
  if (!a) return null;
  let u = null;
  try {
    u = typeof a.user === "function" ? a.user() : a.user;
  } catch (_) {}
  return u && typeof u === "object" && (u.name || u.email) ? u : null;
}
function paintAvatar() {
  const el = $(".avatar"),
    u = authUser();
  if (!el) return;
  const img = u && /^https:\/\//.test(u.avatar || "") ? u.avatar : "";
  el.style.background = img ? cssUrl(img) + " center/cover" : "";
  if (u) el.textContent = img ? "" : ([...String(u.name || u.email)][0] || "?").toUpperCase();
  else if (!el.querySelector("svg"))
    el.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.6"/><path d="M5 20c.7-3.7 3.6-5.6 7-5.6s6.3 1.9 7 5.6"/></svg>';
  el.setAttribute(
    "aria-label",
    u ? "Account menu for " + (u.name || u.email) : "Sign in or create an account",
  );
  el.setAttribute("aria-haspopup", "false");
  if (typeof view !== "undefined" && view === "Account" && page === "home" && typeof refresh === "function") refresh();
}
paintAvatar();
window.addEventListener("load", paintAvatar);
window.addEventListener("pooru:auth", paintAvatar);
try {
  const a0 = authApi();
  if (a0 && typeof a0.onChange === "function") a0.onChange(paintAvatar);
} catch (_) {}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-auth]");
  if (!b) return;
  const a = authApi(),
    fn = a && a[b.dataset.auth];
  if (typeof fn !== "function") return toast("Sign-in isn't available on this site yet");
  closeM();
  try {
    const r = fn.call(a);
    if (r && typeof r.then === "function") r.then(paintAvatar, () => toast("That didn't work. Please try again."));
    else paintAvatar();
  } catch (_) {
    toast("That didn't work. Please try again.");
  }
});
// ---- Account panel: desktop dropdown anchored to the profile icon, bottom sheet below 1024px ----
const acSvg = (p) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
function importInput() {
  let el = $("#acctImp");
  if (el) return el;
  el = Object.assign(document.createElement("input"), { type: "file", accept: "application/json", id: "acctImp", hidden: true });
  el.addEventListener("change", (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (f) importLibFile(f);
  });
  document.body.appendChild(el);
  return el;
}
// ---- Authentication + Plans pages: the Profile icon opens a dedicated full-screen view (no popup). ----
// Integration points (all supplied by the site, none invented here):
//   window.POORU_AUTH   : sendCode(email) | requestCode(email) | login(email), verifyCode(email, code), user(), logout(), onChange(cb),
//                         migrateGuestData(snapshot)  (optional, called once after successful activation)
//   window.POORU_PLANS  : { member: { price, checkoutUrl, payment }, premium: { price, checkoutUrl, payment }, payment }
//                         price/payment are display strings; leave unset until finalized.
//   window.POORU_PAYMENTS.checkout(planId, { email })  : optional; used instead of checkoutUrl when present.
// verifyCode must succeed only for emails with a payment record validated on the server. Email verification alone never grants membership.
let authPrev = null;
const authS = { step: "email", email: "", busy: false };
const AX_BACK = acSvg('<path d="M15 18l-6-6 6-6"/>');
const AX_OK = acSvg('<path d="M5 12.5l4.5 4.5L19 7.5"/>');
const AX_NO = acSvg('<path d="M6 12h12"/>');
const plansCfg = () => (window.POORU_PLANS && typeof window.POORU_PLANS === "object" ? window.POORU_PLANS : {});
function authBrand() {
  return `<div class="auth-brand ax-in" style="--i:0"><img class="for-dark" src="logoDARKmode.svg" alt="" width="64" height="42" decoding="async" /><img class="for-light" src="logoLIGHTmode.svg" alt="" width="64" height="42" decoding="async" /><span class="auth-name display">pooruscans<i>.</i></span></div>`;
}
const backBtn = (k) => `<button class="auth-back ax-in" style="--i:0" type="button" data-ax="${k}">${AX_BACK}<span>Back</span></button>`;
function guestSnapshot() {
  const has = Object.keys(S.lib || {}).length || Object.keys(S.hist || {}).length;
  return has ? { lib: S.lib, hist: S.hist, last: S.last, meta: S.meta } : null;
}
function accountBody(u) {
  const ids = Object.keys(S.lib),
    ch = ids.reduce((a, i) => a + (S.lib[i].read || 0), 0),
    av = /^https:\/\//.test(u.avatar || ""),
    row = (k, t, cls) => `<button class="acc-row${cls ? " " + cls : ""}" type="button" data-ax="${k}"><span>${t}</span><span aria-hidden="true">›</span></button>`;
  return `<div class="acc-me ax-in" style="--i:1"><span class="acc-av"${av ? ` style="background-image:${cssUrl(u.avatar)}"` : ""}>${av ? "" : esc(([...String(u.name || u.email)][0] || "?").toUpperCase())}</span><div><div class="acc-name">${esc(u.name || u.email)}</div><div class="acc-mail">${esc(u.name && u.email ? u.email : "Signed in")}</div></div></div><div class="acc-stats ax-in" style="--i:2"><div class="acc-stat"><b>${ids.length}</b><span>Titles tracked</span></div><div class="acc-stat"><b>${ch}</b><span>Chapters read</span></div></div><div class="acc-rows ax-in" style="--i:3">${row("lib", "Library")}${row("hist", "Reading history")}${row("settings", "Settings")}${row("export", "Export library")}${row("import", "Import library")}${row("logout", "Sign out", "danger")}</div>`;
}
function authPageHTML() {
  const u = authUser(),
    em = esc(authS.email);
  let body;
  if (u) body = accountBody(u);
  else if (authS.step === "code") {
    body = `<h2 class="auth-h display ax-in" style="--i:1" id="authH">Check your email</h2><p class="auth-sub ax-in" style="--i:2">We sent a code to <b>${em}</b>. Enter it below to continue.</p><form class="auth-form ax-in" style="--i:3" data-ax-form="code" novalidate><label class="auth-lbl" for="authCode">Verification code</label><input class="auth-in code" id="authCode" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" placeholder="Enter code" aria-describedby="authErr" /><div class="auth-err" id="authErr" role="alert" aria-live="polite"></div><button class="auth-btn" type="submit">Verify and continue</button></form><button class="auth-link ax-in" style="--i:4" type="button" data-ax="reset">Use a different email</button>`;
  } else if (authS.step === "sent") {
    body = `<h2 class="auth-h display ax-in" style="--i:1" id="authH">Check your email</h2><p class="auth-sub ax-in" style="--i:2">We sent a sign-in message to <b>${em}</b>. Follow the instructions in it to continue.</p><button class="auth-link ax-in" style="--i:3" type="button" data-ax="reset">Use a different email</button>`;
  } else {
    body = `<h2 class="auth-h display ax-in" style="--i:1" id="authH"><span class="shine">Welcome to Pooru Scans</span></h2><p class="auth-sub ax-in" style="--i:2">Access your membership and continue your reading journey.</p><form class="auth-form ax-in" style="--i:3" data-ax-form="email" novalidate><label class="auth-lbl" for="authEmail">Email address</label><input class="auth-in" id="authEmail" name="email" type="email" inputmode="email" autocomplete="email" autocapitalize="none" spellcheck="false" placeholder="Email address" value="${em}" aria-describedby="authErr" /><div class="auth-err" id="authErr" role="alert" aria-live="polite"></div><button class="auth-btn" type="submit">Email me a code</button></form><p class="auth-hint ax-in" style="--i:4">Use the email address you purchased with.</p><button class="auth-link ax-in" style="--i:5" type="button" data-ax="plans">View Membership Plans</button>`;
  }
  return `<section class="auth-wrap" aria-labelledby="authH">${backBtn("back")}<div class="ax-main"><div class="auth-card${u ? " glass spot" : " flat"}">${authBrand()}${body}</div></div></section>`;
}
function planHTML(id, i, o) {
  const cfg = plansCfg()[id] || {},
    price = id === "guest" ? "Free" : typeof cfg.price === "string" ? cfg.price.trim() : "",
    pay = id === "guest" ? "No payment required." : cfg.payment || plansCfg().payment || "Payment details are shown at checkout.",
    can = id === "guest" || typeof (window.POORU_PAYMENTS || {}).checkout === "function" || /^https:\/\//.test(cfg.checkoutUrl || ""),
    li = (t, no) => `<li${no ? ' class="no"' : ""}>${no ? AX_NO : AX_OK}<span>${t}</span></li>`,
    cta =
      id === "guest"
        ? `<button class="auth-btn ghost" type="button" data-ax="guest">Continue as guest</button>`
        : `<button class="auth-btn${id === "member" ? " ghost" : ""}" type="button" data-ax="buy" data-plan="${id}"${can ? "" : " disabled"}>${can ? o.cta : "Purchase not available yet"}</button>`;
  return `<article class="plan ${id} glass spot ax-in" style="--i:${i}"><span class="plan-tag">${o.tag}</span><h3 class="plan-name display">${o.name}</h3>${price ? `<div class="plan-price">${esc(price)}</div>` : `<div class="plan-price tbd">Pricing to be announced</div>`}<p class="plan-sub">${o.sub}</p><ul class="plan-list">${o.items.map((t) => li(t[0], t[1])).join("")}</ul><div class="plan-pay">${esc(pay)}</div>${cta}</article>`;
}
function plansPageHTML() {
  const guest = {
      name: "Guest",
      tag: "Free",
      sub: "No account needed",
      cta: "",
      items: [
        ["Browse and read available titles"],
        ["Reading progress saved locally on this device"],
        ["No account-based reading history or cloud sync", 1],
        ["No Community Ranking participation", 1],
      ],
    },
    member = {
      name: "Registered Member",
      tag: "One-time payment",
      sub: "Permanent membership",
      cta: "Get Registered Member",
      items: [
        ["Permanent account-based membership"],
        ["Synced reading history and progress"],
        ["Personal library and bookmarks"],
        ["Personalized recommendations"],
        ["Community Ranking participation and Aura points"],
      ],
    },
    premium = {
      name: "Premium",
      tag: "Optional upgrade",
      sub: "Everything in Registered Member, plus more",
      cta: "Upgrade to Premium",
      items: [
        ["All Registered Member benefits"],
        ["Exclusive profile customization"],
        ["Special badges and profile frames"],
        ["Additional premium perks"],
      ],
    };
  return `<section class="auth-wrap plans" aria-labelledby="authH">${backBtn("toauth")}<div class="ax-main"><div class="plans-head">${authBrand()}<h2 class="plans-h display ax-in" style="--i:1" id="authH"><span class="shine">Membership Plans</span></h2><p class="auth-sub ax-in" style="--i:2" style="margin-inline:auto">Start reading as a guest, or become a member to sync your progress and join the community.</p></div><div class="plan-grid">${planHTML("guest", 4, guest)}${planHTML("member", 5, member)}${planHTML("premium", 6, premium)}</div><div class="auth-err" id="planErr" role="alert" aria-live="polite" style="text-align:center"></div><p class="plans-foot">Membership activates only after your payment is confirmed and your email is verified.<br />Already purchased? <button class="auth-link" style="margin:0" type="button" data-ax="toauth">Email me a code</button></p></div></section>`;
}
function openAuth() {
  if (view === "Account" && page === "home") return;
  if (view !== "Account" && view !== "Plans") authPrev = page === "home" ? { view } : { hash: location.hash };
  authS.step = "email";
  authS.busy = false;
  go("Account");
  setTimeout(() => {
    const i = $("#authEmail");
    if (i && matchMedia("(hover: hover)").matches) i.focus({ preventScroll: true });
  }, 60);
}
function authBack() {
  const p = authPrev;
  authPrev = null;
  if (p && p.hash) {
    location.hash = p.hash;
    return;
  }
  go(p && p.view && p.view !== "Account" && p.view !== "Plans" ? p.view : "Home");
}
function authErr(m, id) {
  const e = $("#" + (id || "authErr"));
  if (e) e.textContent = m || "";
}
function authBusy(b) {
  authS.busy = b;
  const btn = $(".auth-form .auth-btn");
  if (btn) btn.disabled = b;
}
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
async function authSubmit(kind, form) {
  if (authS.busy) return;
  const a = authApi();
  authErr("");
  if (kind === "email") {
    const email = form.elements.email.value.trim();
    if (!validEmail(email)) return authErr("Enter a valid email address.");
    const fn = a && (a.sendCode || a.requestCode || a.login);
    if (typeof fn !== "function") return authErr("Sign-in isn't available on this site yet.");
    authS.email = email;
    authBusy(true);
    try {
      await fn.call(a, email);
      authS.step = typeof a.verifyCode === "function" ? "code" : "sent";
      refresh();
      const c = $("#authCode");
      if (c) c.focus({ preventScroll: true });
    } catch (err) {
      authBusy(false);
      authErr((err && err.message) || "We couldn't send a code to that email. Check the address and try again.");
    }
  } else {
    const code = form.elements.code.value.trim();
    if (!code) return authErr("Enter the code from your email.");
    if (!a || typeof a.verifyCode !== "function") return authErr("Sign-in isn't available on this site yet.");
    authBusy(true);
    try {
      const r = await a.verifyCode(authS.email, code);
      // Membership is decided by the server from verified payment records; a verified email without one must not sign in.
      if (r && typeof r === "object" && (r.member === false || r.membership === false || r.active === false)) {
        try {
          if (typeof a.logout === "function") await a.logout();
        } catch (_) {}
        authBusy(false);
        paintAvatar();
        return authErr("No active membership was found for this email. Purchase a membership first, or use the email you purchased with.");
      }
      authBusy(false);
      paintAvatar();
      if (!authUser()) return authErr("That code didn't work. Please try again.");
      const snap = guestSnapshot();
      if (snap && typeof a.migrateGuestData === "function") {
        try {
          await a.migrateGuestData(snap);
          toast("Signed in. Your reading data from this device was added to your account.");
        } catch (_) {
          toast("Signed in, but this device's reading data couldn't be synced yet.");
        }
      } else toast("Signed in");
      authBack();
    } catch (err) {
      authBusy(false);
      authErr((err && err.message) || "That code didn't work. Please try again.");
    }
  }
}
async function authBuy(plan) {
  // The purchaser's email is collected by the payment system at checkout; verification happens later, in Email me a code.
  const email = authS.email || "";
  authErr("", "planErr");
  const pay = window.POORU_PAYMENTS,
    cfg = plansCfg()[plan] || {};
  try {
    if (pay && typeof pay.checkout === "function") await pay.checkout(plan, email ? { email } : {});
    else if (/^https:\/\//.test(cfg.checkoutUrl || "")) {
      const u = new URL(cfg.checkoutUrl);
      if (email) u.searchParams.set("email", email);
      location.assign(u.href);
    } else authErr("Purchase isn't available yet.", "planErr");
  } catch (err) {
    authErr((err && err.message) || "We couldn't start checkout. Please try again.", "planErr");
  }
}
grid.addEventListener("submit", (e) => {
  const f = e.target.closest("[data-ax-form]");
  if (!f) return;
  e.preventDefault();
  authSubmit(f.dataset.axForm, f);
});
grid.addEventListener("click", (e) => {
  const b = e.target.closest("[data-ax]");
  if (!b) return;
  const k = b.dataset.ax;
  if (k === "back") authBack();
  else if (k === "plans") go("Plans");
  else if (k === "toauth") go("Account");
  else if (k === "guest") authBack();
  else if (k === "buy") authBuy(b.dataset.plan);
  else if (k === "reset") {
    authS.step = "email";
    authBusy(false);
    refresh();
    const i = $("#authEmail");
    if (i) i.focus({ preventScroll: true });
  } else if (k === "lib") go("Library");
  else if (k === "settings") go("Settings");
  else if (k === "export") exportLib();
  else if (k === "import") {
    importInput().click();
  } else if (k === "hist") {
    go("Library");
    setTimeout(() => {
      const h = $("#lib-hist"),
        sec = h && (h.closest(".lib-sec") || h);
      if (!sec) return;
      sec.style.scrollMarginTop = ($(".topbar") || { offsetHeight: 0 }).offsetHeight + 24 + "px";
      sec.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 80);
  } else if (k === "logout") {
    const a = authApi();
    if (!a || typeof a.logout !== "function") return toast("Sign-in isn't available on this site yet");
    Promise.resolve()
      .then(() => a.logout())
      .then(paintAvatar, () => toast("That didn't work. Please try again."));
  }
});
grid.addEventListener("pointermove", (e) => {
  const c = e.target.closest(".spot");
  if (!c) return;
  const r = c.getBoundingClientRect();
  c.style.setProperty("--mx", e.clientX - r.left + "px");
  c.style.setProperty("--my", e.clientY - r.top + "px");
});
function profile() {
  openAuth(); // signed-in members see their account on the same page; there is no popup
}
$(".avatar").setAttribute("aria-haspopup", "false");
$(".avatar").setAttribute("aria-expanded", "false");
