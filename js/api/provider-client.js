/* js/api/provider-client.js — Provider endpoints, request gates, circuit breaker, pfetch, self-healing, alQuery and mdGet. */
// ---- providers -------------------------------------------------------------------------
// AniList (GraphQL)  = metadata + discovery: titles, descriptions, genres, tags, staff, popularity / trending / score, recommendations, covers.
// MangaDex (REST)    = chapters + reading: chapter lists, scanlation groups, release times, page images.
// Each provider has its own request spacing, 429 handling and circuit breaker, so one provider being down never blocks the other.
// Set POORU_PROXY before this script to proxy MangaDex and its images. AniList
// uses the same-origin Vercel function by default, avoiding both direct-error
// CORS omissions and AniList's block on Cloudflare Worker egress.
const cfgUrl = (v) =>
  typeof v === "string" && v ? v.replace(/\/+$/, "") : "";
const PROXY = cfgUrl(window.POORU_PROXY);
const AL =
  cfgUrl(window.POORU_AL_API) ||
  (PROXY ? PROXY + "/al" : "https://graphql.anilist.co");
const MD =
  cfgUrl(window.POORU_MD_API) ||
  (PROXY ? PROXY + "/md" : "https://api.mangadex.org");
const MD_REPORT = PROXY
  ? PROXY + "/report"
  : "https://api.mangadex.network/report";
const viaProxy = !!(
  PROXY ||
  cfgUrl(window.POORU_AL_API) ||
  cfgUrl(window.POORU_MD_API)
);
// Image URL through the proxy's /img route (when there is one). Declared here, not in the reader script further down: MD_COVER below reaches it
// from mdId() during start-up, and that chain can finish (cached data) before the second <script> block has run.
const imgSrc = (u) =>
  PROXY && /^https?:\/\//.test(u)
    ? new URL(PROXY + "/img?u=" + encodeURIComponent(u), location.href)
        .href
    : u;
const PN = { al: "AniList", md: "MangaDex" };
const gates = {
    al: { gap: 2100, next: 0, q: [], run: false },
    md: { gap: 280, next: 0, q: [], run: false },
  },
  pfails = { al: 0, md: 0 }, // consecutive failed calls (each already retried) per provider
  ptrips = { al: 0, md: 0 }; // consecutive breaker trips; makes the cooldown back off, reset by a verified success
// AniList currently advertises 30 req/min, so requests are spaced 2.1 s apart; MangaDex allows 5 req/s.
const mdFile = location.protocol === "file:" && !viaProxy; // MangaDex answers HTTP 403 to the "null" origin of a file:// page, so it is never called from one
const MD_HELP =
  "Chapters need the included server: run `node server.mjs` and open http://localhost:8787 (opening the HTML file directly can't reach MangaDex).";
const pdown = (p) =>
  (p === "md" && mdFile) ||
  !!(S.pd && S.pd[p] && Date.now() < S.pd[p].until);
const pwhy = (p) =>
  p === "md" && mdFile ? "page opened from file://" : S.pd[p].why;
if (mdFile) console.warn("MangaDex chapters are skipped: " + MD_HELP);
const offline = () =>
  typeof navigator !== "undefined" && navigator.onLine === false;
const cooldownLeft = () =>
  Math.max(
    0,
    ...Object.keys(gates).map((p) =>
      S.pd && S.pd[p] ? S.pd[p].until - Date.now() : 0,
    ),
  );
// Breaker cooldown: base * 2^(consecutive trips), capped. A tripped provider is probed again automatically when the cooldown ends.
const coolFor = (p, base, cap) =>
  Math.min(cap, base * 2 ** Math.min(ptrips[p] || 0, 6));
function ptrip(p, why, ms) {
  S.pd = S.pd || {};
  S.pd[p] = { until: Date.now() + ms, why };
  ptrips[p] = (ptrips[p] || 0) + 1;
  save();
  const alProxy = p === "al" && !/^https:\/\/graphql\.anilist\.co\/?$/i.test(AL);
  const hint = (p === "al" ? alProxy : viaProxy)
    ? " The server-side endpoint could not reach it; check its deployment log."
    : location.protocol === "file:"
      ? ' This page was opened from file:// (origin "null"); run `node server.mjs` and open http://localhost:8787 instead.'
      : " If this persists in your browser, run `node server.mjs` (a server-side proxy) or set window.POORU_PROXY.";
  warnOnce(
    p + ":" + why,
    PN[p] +
      " is unavailable (" +
      why +
      "). Using cached data; it is retried automatically in " +
      (ms < 6e4 ? Math.round(ms / 1e3) + " s" : Math.round(ms / 6e4) + " min") +
      "." +
      (/403|CORS/.test(why) ? hint : ""),
  );
}
function resetProviders() {
  S.pd = {};
  Object.keys(pfails).forEach((k) => {
    pfails[k] = 0;
    ptrips[k] = 0;
  });
  save();
}
const gseq = { n: 0 };
// Requests to one provider leave through a priority queue: lower pri first (0 = what the first screen needs, 1 = normal, 2 = background),
// with ageing so background work is delayed but never starved. Spacing between requests is unchanged.
function gate(p, pri = 1) {
  const g = gates[p];
  if (!g.q) g.q = [];
  return new Promise((res) => {
    g.q.push({ pri, n: ++gseq.n, t: Date.now(), res });
    gpump(p);
  });
}
function gpump(p) {
  const g = gates[p];
  if (g.run || !g.q.length) return;
  g.run = true;
  setTimeout(() => {
    g.run = false;
    if (!g.q.length) return;
    const now = Date.now();
    g.q.sort((a, b) => a.pri * 2e4 - (now - a.t) - (b.pri * 2e4 - (now - b.t)) || a.n - b.n);
    const it = g.q.shift();
    g.next = Date.now() + g.gap;
    it.res();
    gpump(p);
  }, Math.max(0, g.next - Date.now()));
}
const downErr = (p) => {
  const e = new Error(PN[p] + " unavailable (" + pwhy(p) + ")");
  e.kind = "down";
  return e;
};
const isTransient = (e) =>
  e.kind === "timeout" ||
  e.kind === "network" ||
  e.kind === "invalid" ||
  e.status === 429 ||
  e.status === 408 ||
  (e.status >= 500 && e.status <= 599);
// One logical request: up to 3 attempts (2 after a timeout) with exponential backoff + jitter, honouring Retry-After.
// The circuit breaker only opens after whole calls keep failing, never on a single blip, and it closes by itself.
async function pfetch(p, url, init, opts = {}) {
  const pri = opts.pri == null ? 1 : opts.pri,
    maxTry = opts.tries || 3;
  let last;
  for (let attempt = 0; attempt < maxTry; attempt++) {
    if (pdown(p)) throw downErr(p);
    await gate(p, pri);
    if (pdown(p)) throw downErr(p); // the breaker may have tripped while this request was queued
    try {
      const j = await fetchJSON(url, {
        timeout: opts.timeout || (p === "md" ? 30000 : 12000), // the Worker allows MangaDex up to ~20 s per attempt
        label: PN[p],
        init,
      });
      pfails[p] = 0;
      ptrips[p] = 0;
      if (S.pd && S.pd[p]) {
        delete S.pd[p]; // an expired cooldown must not survive a verified recovery
        save();
      }
      return j;
    } catch (e) {
      last = e;
      if (e.status === 401 || e.status === 403) {
        ptrip(p, "access refused (HTTP " + e.status + ")", coolFor(p, 6e5, 18e5));
        throw e;
      }
      if (!isTransient(e) || offline()) break;
      if (e.kind === "timeout" && attempt >= 1) break;
      if (attempt === maxTry - 1) break;
      let wait = Math.min(8000, 700 * 2 ** attempt) * (0.75 + Math.random() * 0.5);
      if (e.status === 429 || e.status === 503) {
        const ra = (e.retryAfter || 0) * 1000;
        if (ra > 20000) break; // asked to wait long: stop here, the breaker + auto-retry honour it
        wait = Math.max(wait, ra, e.status === 429 ? 3000 : 0);
        gates[p].next = Math.max(gates[p].next, Date.now() + wait);
      }
      await sleep(wait);
    }
  }
  if (!offline()) {
    if (last.status === 429) {
      const ra = (last.retryAfter || 0) * 1000;
      ptrip(p, "rate limited", Math.max(ra, coolFor(p, 6e4, 3e5)));
    } else if (++pfails[p] >= (p === "md" ? 4 : 2))
      ptrip(
        p,
        last.kind === "timeout" ? "timing out" : last.kind === "network" ? "network error or blocked by CORS" : "server errors",
        coolFor(p, 3e4, 3e5),
      );
  }
  throw last;
}
// ---- self-healing: a failed load retries itself with backoff (and sooner when the network returns or the tab is shown again) ----
// The page never waits for a manual Retry button. Attempts stop after HEAL_MAX until the network/visibility events restart them.
const HEAL_DELAYS = [2500, 6000, 15000, 30000, 60000, 120000],
  HEAL_MAX = 8,
  heals = new Map();
function healSet(key, fn) {
  let h = heals.get(key);
  if (!h) heals.set(key, (h = { n: 0, t: 0, fn, at: 0 }));
  h.fn = fn;
  if (h.t || h.n >= HEAL_MAX || offline()) return;
  const base = HEAL_DELAYS[Math.min(h.n, HEAL_DELAYS.length - 1)] * (0.85 + Math.random() * 0.3),
    wait = Math.max(base, cooldownLeft() + 400);
  h.at = Date.now() + wait;
  h.t = setTimeout(() => healRun(key), wait);
}
function healRun(key) {
  const h = heals.get(key);
  if (!h) return;
  h.t = 0;
  h.n++;
  Promise.resolve()
    .then(h.fn)
    .catch(() => {});
}
function healOk(key) {
  const h = heals.get(key);
  if (h) clearTimeout(h.t);
  heals.delete(key);
}
const healing = (key) => heals.has(key);
let healAllAt = 0;
function healAll() {
  if (Date.now() - healAllAt < 10000) return;
  healAllAt = Date.now();
  let i = 0;
  heals.forEach((h, k) => {
    clearTimeout(h.t);
    h.n = Math.min(h.n, 2);
    h.t = setTimeout(() => healRun(k), 300 * i++ + cooldownLeft());
  });
}
window.addEventListener("online", healAll);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) healAll();
});
function alQuery(query, variables, o = {}) {
  const key = "al:" + hash(query + JSON.stringify(variables || {}));
  return cachedCall(key, o, async () => {
    const j = await pfetch(
      "al",
      AL,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ query, variables }),
      },
      { pri: o.pri },
    );
    if (!j || typeof j !== "object" || !j.data) {
      const er = new Error(
        "AniList: " +
          ((j && j.errors && j.errors[0] && j.errors[0].message) ||
            "empty response"),
      );
      er.kind = "graphql";
      throw er;
    }
    return j.data;
  });
}
function mdGet(path, params, o = {}) {
  const url = MD + path + (params ? "?" + qs(params) : "");
  return cachedCall(
    "md:" + path.split("/")[1] + ":" + hash(url),
    o,
    async () => {
      const j = await pfetch("md", url, undefined, { pri: o.pri });
      if (!j || typeof j !== "object" || j.result === "error") {
        const er = new Error(
          "MangaDex: " +
            ((j && j.errors && j.errors[0] && j.errors[0].title) ||
              "invalid response"),
        );
        er.kind = "invalid";
        throw er;
      }
      return j;
    },
  );
}

