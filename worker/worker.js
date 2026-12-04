// Pooru Scans API proxy for Cloudflare Workers. Same routes and limits as server.mjs, but runs on Cloudflare's edge:
// nothing to start, nothing to keep running. Deploy once with `npx wrangler deploy` (see DEPLOY.md).
//   POST /api/al            temporary redirect to AniList GraphQL (AniList blocks Cloudflare Worker egress)
//   GET  /api/md/<path>     MangaDex API (read-only)  -> https://api.mangadex.org/<path>   (manga, chapter, cover, at-home/server, ping)
//   POST /api/report        MangaDex@Home report      -> https://api.mangadex.network/report  (best effort, always 204)
//   /api/uploads/...        authorized chapter uploads (R2 + D1), see uploads.js and UPLOADS.md
//   GET  /api/img?u=<url>   image proxy, approved hosts only (mangadex.org, *.mangadex.org, *.mangadex.network)
// Settings (wrangler.toml [vars]): ALLOWED_ORIGINS = comma-separated site origins allowed to call this Worker.
//   UA = optional User-Agent. MangaDex asks API clients to identify themselves.
//
// Diagnostics: every /api/md response carries  X-Pooru-Upstream  = what MangaDex itself answered ("200", "502", "429", "timeout", "network").
// A 502/503/504 from this Worker with X-Pooru-Upstream: 502 means MangaDex (or the CDN in front of it) failed, not this Worker.
import { handleUploads, sweepUploads } from "./uploads.js";
const IMG_HOSTS = ["mangadex.org", "mangadex.network"];
const MD_PATH = /^\/(manga|chapter|cover|at-home\/server|ping)(\/|$)/;
const MAX_IMG = 25 * 1024 * 1024, MAX_BODY = 64 * 1024, TIMEOUT = 15000;
// A chapter-feed page (up to 250 records with scanlation groups) can legitimately take MangaDex several seconds, so API calls get a longer
// per-attempt budget than images. The browser waits longer than this (see pfetch in index.html), otherwise it would give up first.
const MD_TIMEOUT = 20000, MD_BUDGET = 14000; // no new attempt is started once this much time has been spent on one request
const UP = { al: "https://graphql.anilist.co", md: "https://api.mangadex.org", report: "https://api.mangadex.network/report" };
const sleep = (ms) => new Promise((z) => setTimeout(z, ms));

// ---- MangaDex response cache ----------------------------------------------------------------------------------------
// MangaDex rate-limits per IP and every visitor shares this Worker's egress addresses, so identical reads are answered once and reused:
//   * in-isolate memory cache with TTL (works on every domain, including *.workers.dev);
//   * Cloudflare's own cache for the upstream subrequest (cf.cacheTtl) where the platform provides it;
//   * identical concurrent requests share one upstream call;
//   * on an upstream 5xx / timeout / 429 the last good copy (up to 1 h old) is served instead of an error, marked X-Pooru-Cache: stale.
// Never cached: /at-home/server (short-lived image hosts), /ping, errors.
const MEM = new Map(), INFL = new Map(), STALE_MAX = 36e5, MEM_MAX = 300;
function mdTtl(rest) {
  if (rest.startsWith("/at-home/") || rest === "/ping") return 0;
  if (/^\/manga\/[^/]+\/feed$/.test(rest)) return 90; // chapter lists: fresh within minutes
  if (rest === "/chapter") return 90; // Latest updates feed
  if (rest.startsWith("/chapter/")) return 600;
  if (rest === "/manga" || rest.startsWith("/manga/") || rest.startsWith("/cover")) return 3600; // title lookups and covers rarely change
  return 60;
}
// An approved image host. MangaDex@Home nodes are served from *.mangadex.network, usually on a non-standard port (e.g. :30000),
// so a port is allowed there; everything else must be a plain https URL on the default port.
const hostApproved = (h) => IMG_HOSTS.some((d) => h === d || h.endsWith("." + d));
const portApproved = (t) => !t.port || (t.hostname.endsWith(".mangadex.network") && /^\d{2,5}$/.test(t.port) && +t.port > 0 && +t.port < 65536);

function corsHeaders(req, env) {
  const origin = req.headers.get("Origin") || "";
  const list = String(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
  const h = {
    Vary: "Origin",
    "Access-Control-Expose-Headers": "Retry-After, X-Pooru-Upstream, X-Pooru-Cache",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Accept, Content-Type",
  };
  if (origin && list.includes(origin)) h["Access-Control-Allow-Origin"] = origin;
  return h;
}
function reply(req, env, status, body, type = "text/plain; charset=utf-8", extra = {}) {
  return new Response(status === 204 ? null : body, { status, headers: { "Content-Type": type, "X-Content-Type-Options": "nosniff", ...corsHeaders(req, env), ...extra } });
}
async function upstream(env, url, init = {}, timeout = TIMEOUT) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeout);
  try { return await fetch(url, { redirect: "manual", signal: ctl.signal, ...init, headers: { "User-Agent": env.UA || "PooruScans/1.0 (+edge proxy)", ...init.headers } }); }
  finally { clearTimeout(t); }
}
function relayHeaders(r) {
  const h = {};
  let ra = r.headers.get("retry-after"); const rl = +r.headers.get("x-ratelimit-retry-after");
  if (!ra && rl) ra = String(Math.max(1, Math.ceil(rl - Date.now() / 1000)));
  if (ra) h["Retry-After"] = ra;
  return h;
}
async function readBody(req) {
  const len = +req.headers.get("content-length") || 0;
  if (len > MAX_BODY) throw Object.assign(new Error("body too large"), { status: 413 });
  const buf = await req.arrayBuffer();
  if (buf.byteLength > MAX_BODY) throw Object.assign(new Error("body too large"), { status: 413 });
  return buf;
}
// What we tell the browser when MangaDex failed: a small JSON error, never the upstream's HTML error page.
const failBody = (status, title, detail) => JSON.stringify({ result: "error", errors: [{ status, title, detail: String(detail || "").slice(0, 200) }] });

async function imageProxy(req, env, u) {
  let target; try { target = new URL(u); } catch (_) { return reply(req, env, 400, "bad url"); }
  if (target.protocol !== "https:" || target.username || target.password || !portApproved(target) || !hostApproved(target.hostname)) return reply(req, env, 403, "host not approved");
  let r;
  try { r = await upstream(env, target.href, { headers: { Accept: "image/*" }, cf: { cacheTtl: 86400, cacheEverything: true, cacheTtlByStatus: { "200-299": 86400, "404": 60, "500-599": 0 } } }); }
  catch (e) { return reply(req, env, 504, "upstream timeout or failure", "text/plain", { "X-Pooru-Upstream": e && e.name === "AbortError" ? "timeout" : "network" }); }
  const up = { "X-Pooru-Upstream": String(r.status) };
  if (r.status >= 300 && r.status < 400) return reply(req, env, 502, "redirects are not followed", "text/plain", up);
  if (!r.ok) return reply(req, env, r.status === 404 ? 404 : 502, "upstream status " + r.status, "text/plain", { ...up, ...relayHeaders(r) });
  const type = (r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!/^image\/(png|jpe?g|gif|webp|avif)$/.test(type)) return reply(req, env, 502, "not an image", "text/plain", up);
  const len = +r.headers.get("content-length") || 0; if (len > MAX_IMG) return reply(req, env, 502, "image too large");
  let seen = 0;
  const cap = new TransformStream({ transform(c, ctl) { seen += c.byteLength; if (seen > MAX_IMG) ctl.error(new Error("too large")); else ctl.enqueue(c); } });
  return new Response(r.body.pipeThrough(cap), { status: 200, headers: { "Content-Type": type, "Cache-Control": "public, max-age=86400, immutable", "X-Content-Type-Options": "nosniff", ...up, ...corsHeaders(req, env) } });
}

async function mdCached(env, rest, search) {
  const ttl = mdTtl(rest), key = rest + search, now = Date.now(), hit = MEM.get(key);
  if (ttl && hit && now - hit.t < ttl * 1000) return { ...hit, how: "hit", ttl };
  if (INFL.has(key)) return INFL.get(key);
  const run = (async () => {
    const init = { headers: { Accept: "application/json" } };
    if (ttl) init.cf = { cacheTtl: ttl, cacheEverything: true, cacheTtlByStatus: { "200-299": ttl, "404": 10, "429": 0, "500-599": 0 } };
    // Up to 3 attempts for a 5xx or a network failure (backoff ~0.3 s, ~1 s). A 429 is never hammered: the browser honours Retry-After.
    // Attempts stop early once MD_BUDGET is spent, so the browser is never left waiting past its own timeout.
    let r = null, why = "";
    const t0 = Date.now();
    for (let a = 0; a < 3; a++) {
      try { r = await upstream(env, UP.md + rest + search, init, MD_TIMEOUT); why = ""; }
      catch (e) { r = null; why = e && e.name === "AbortError" ? "timeout" : "network"; }
      if (r && r.status < 500) break;
      if (r) { why = String(r.status); try { r.body && r.body.cancel(); } catch (_) {} }
      if (a === 2 || Date.now() - t0 > MD_BUDGET) break;
      await sleep(300 * 3 ** a + Math.random() * 250);
    }
    const failed = !r || r.status >= 500 || r.status === 429;
    if (failed && hit && ttl && now - hit.t < STALE_MAX) return { ...hit, how: "stale", ttl, up: "stale (" + (r ? r.status : why) + ")" };
    if (!r) return { status: 504, body: failBody(504, "MangaDex did not answer", why), type: "application/json", extra: {}, how: "miss", ttl, up: why };
    if (r.status >= 500) {
      // Relay the upstream status, but replace its (often HTML) error page with a short JSON error saying who failed.
      let snippet = ""; try { snippet = (await r.text()).replace(/\s+/g, " ").trim(); } catch (_) {}
      return { status: r.status, body: failBody(r.status, "MangaDex upstream error " + r.status, snippet), type: "application/json", extra: relayHeaders(r), how: "miss", ttl, up: String(r.status) };
    }
    const out = { status: r.status, body: await r.arrayBuffer(), type: r.headers.get("content-type") || "application/json", extra: relayHeaders(r), t: Date.now(), up: String(r.status) };
    if (ttl && r.ok) {
      MEM.delete(key); MEM.set(key, out);
      while (MEM.size > MEM_MAX) MEM.delete(MEM.keys().next().value);
    }
    return { ...out, how: "miss", ttl };
  })().finally(() => INFL.delete(key));
  INFL.set(key, run);
  return run;
}

export default {
  async fetch(req, env) {
    try {
      const url = new URL(req.url), p = url.pathname;
      if (p === "/api/uploads" || p.startsWith("/api/uploads/")) return await handleUploads(req, env, url);
      if (req.method === "OPTIONS") return reply(req, env, 204, "", "text/plain", { "Access-Control-Max-Age": "86400" });
      if (p === "/api/img") { if (req.method !== "GET") return reply(req, env, 405, "method not allowed"); return await imageProxy(req, env, url.searchParams.get("u") || ""); }
      if (p === "/api/al") {
        if (req.method !== "POST") return reply(req, env, 405, "method not allowed");
        // AniList's edge blocks this Worker's outbound IP range (HTTP 403).  Do not
        // relay the request server-side: its GraphQL endpoint permits browser CORS.
        // Keeping this route as a 307 makes older page deployments recover too.
        await readBody(req); // retain the public route's request-size limit before redirecting
        return new Response(null, { status: 307, headers: { Location: UP.al, ...corsHeaders(req, env) } });
      }
      if (p.startsWith("/api/md/")) {
        const rest = p.slice(7);
        if (req.method !== "GET" || !MD_PATH.test(rest)) return reply(req, env, 403, "endpoint not approved");
        const o = await mdCached(env, rest, url.search);
        const extra = { ...o.extra, "X-Pooru-Cache": o.how, "X-Pooru-Upstream": o.up || "" };
        if (rest.startsWith("/at-home/")) extra["Cache-Control"] = "no-store";
        else if (o.ttl >= 3600 && o.status === 200) extra["Cache-Control"] = "public, max-age=300";
        return reply(req, env, o.status, o.body, o.type, extra);
      }
      if (p === "/api/report") {
        if (req.method !== "POST") return reply(req, env, 405, "method not allowed");
        try { const body = await readBody(req); await upstream(env, UP.report, { method: "POST", headers: { "Content-Type": "application/json" }, body }); } catch (_) {}
        return reply(req, env, 204, "");
      }
      return reply(req, env, 404, "not found");
    } catch (e) {
      const s = e.status === 413 ? 413 : (e.name === "AbortError" ? 504 : 502);
      return reply(req, env, s, JSON.stringify({ error: s === 413 ? "body too large" : "worker failure" }), "application/json", { "X-Pooru-Upstream": "worker-error" });
    }
  },
  async scheduled(_event, env, ctx) { ctx.waitUntil(sweepUploads(env).catch((e) => console.log("sweep failed", e && e.message))); }, // clears unfinished uploads (see wrangler.toml [triggers])
};
