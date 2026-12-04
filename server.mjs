// Pooru Scans server: serves index.html and proxies the approved providers server-side.   Run:  node server.mjs   (Node 18+, no dependencies)
//
//   GET  /                  the page, with window.POORU_PROXY = "/api" injected (the page already reads this)
//   GET  /css/*.css  GET /js/**/*.js   the page's stylesheets and scripts
//   GET  /logoLIGHTmode.svg  GET /logoDARKmode.svg  theme-specific logo assets
//   POST /api/al            AniList GraphQL            -> https://graphql.anilist.co
//   GET  /api/md/<path>     MangaDex API (read-only)   -> https://api.mangadex.org/<path>   (paths: manga, chapter, cover, at-home/server, ping)
//   POST /api/report        MangaDex@Home image report -> https://api.mangadex.network/report
//   GET  /api/img?u=<url>   image proxy, approved hosts only (mangadex.org, *.mangadex.org, *.mangadex.network)
//
// Why an image proxy: MangaDex's API terms say hotlinked images from its domains are answered wrongly and that clients MUST proxy the requests
// their users make. Nothing else is proxied: unknown hosts, non-GET methods on MangaDex, private/loopback addresses and non-image
// responses are all refused, so this cannot be used as an open proxy.
//
// MangaDex terms to honour (https://api.mangadex.org/docs/): credit MangaDex and the scanlation groups (the reader does), no ads or paid
// services around this content, and honour group removal requests: list group ids or names in POORU_BLOCKED_GROUPS (comma separated).
//
// Optional Komga library (a self-hosted server holding content you have the rights to; REST API https://komga.org/docs/openapi/komga-api):
//   GET/POST /api/komga/...  fixed allow-list: series/list, books/list, books/{id}/pages, books/{id}/pages/{n}/raw. The API key stays in this process.
//   POORU_KOMGA_URL (e.g. http://localhost:25600) + POORU_KOMGA_KEY (an API key from Komga's account settings) switch it on; nothing else is needed.
//   POORU_KOMGA_NAME (shown as the source name) · POORU_KOMGA_LANG (language of books whose series has none, e.g. en) · POORU_KOMGA_LIBRARIES (comma separated
//   library ids to use; default all) · POORU_KOMGA_ALLOWED_HOSTS (extra Host names that may use the route; localhost/127.0.0.1/[::1] always may)
//   · POORU_KOMGA_ALLOW_NETWORK=1 (required to enable it while HOST is not loopback: otherwise anyone on your network could read the library)
// Authorized chapter uploads (server/uploads.mjs): set POORU_ADMIN_TOKEN (20+ characters) to enable uploading/editing/deleting; reading uploaded chapters is always on.
//   POORU_DATA (folder for uploads, default ./data) · POORU_ADMIN_HOSTS (extra Host names allowed for admin calls) · POORU_ADMIN_ALLOW_NETWORK=1 (admin while HOST is not loopback)
// Env: PORT (8787) · HOST (127.0.0.1; use 0.0.0.0 to expose) · POORU_UA (identify yourself to providers, e.g. "PooruScans/1.0 (you@example.com)")
//      POORU_HTML (path to the page) · POORU_BLOCKED_GROUPS · POORU_TRUST_PROXY=1 (use X-Forwarded-For for rate limiting behind a reverse proxy)
//      POORU_TEST (JSON, tests only: {"al","md","report","imgHost"} upstream overrides; never set in production)
import http from "node:http";
import fs from "node:fs";
import dns from "node:dns/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Readable, Transform } from "node:stream";
import { createUploads } from "./server/uploads.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = +process.env.PORT || 8787, HOST = process.env.HOST || "127.0.0.1";
const HTML = process.env.POORU_HTML || path.join(here, "index.html");
const UA = process.env.POORU_UA || "PooruScans/1.0 (self-hosted reader)";
const BLOCKED = (process.env.POORU_BLOCKED_GROUPS || "").split(",").map((s) => s.trim()).filter(Boolean);
const TEST = process.env.POORU_TEST ? JSON.parse(process.env.POORU_TEST) : null;
const UP = { al: (TEST && TEST.al) || "https://graphql.anilist.co", md: (TEST && TEST.md) || "https://api.mangadex.org", report: (TEST && TEST.report) || "https://api.mangadex.network/report" };
const IMG_HOSTS = ["mangadex.org", "mangadex.network"], MD_PATH = /^\/(manga|chapter|cover|at-home\/server|ping)(\/|$)/;
const MAX_IMG = 25 * 1024 * 1024, MAX_BODY = 64 * 1024, TIMEOUT = 15000;

// ---- per-client rate limits for this proxy itself (providers have their own limits, which the page also respects) ----
const buckets = new Map();
function limited(ip, kind, max) { const k = kind + ip, now = Date.now(); let b = buckets.get(k); if (!b || now > b.reset) { b = { n: 0, reset: now + 60000 }; buckets.set(k, b); } return ++b.n > max; }
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (now > b.reset) buckets.delete(k); }, 60000).unref();
const clientIp = (req) => (process.env.POORU_TRUST_PROXY === "1" && String(req.headers["x-forwarded-for"] || "").split(",")[0].trim()) || req.socket.remoteAddress || "?";

const log = (...a) => console.log(new Date().toISOString(), ...a);
function send(res, status, body, type = "text/plain; charset=utf-8", extra = {}) { res.writeHead(status, Object.assign({ "Content-Type": type, "X-Content-Type-Options": "nosniff" }, extra)); res.end(body); }
const sendJSON = (res, status, o) => send(res, status, JSON.stringify(o), "application/json");

async function upstream(url, init = {}, timeout = TIMEOUT) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeout);
  try { return await fetch(url, Object.assign({ redirect: "manual", signal: ctl.signal }, init, { headers: Object.assign({ "User-Agent": UA }, init.headers) })); }
  finally { clearTimeout(t); }
}
// Forward status + the rate-limit hint the page understands (Retry-After, in seconds).
function relayHeaders(r) {
  const h = { "Content-Type": r.headers.get("content-type") || "application/json", "X-Content-Type-Options": "nosniff" };
  let ra = r.headers.get("retry-after"); const rl = +r.headers.get("x-ratelimit-retry-after");
  if (!ra && rl) ra = String(Math.max(1, Math.ceil(rl - Date.now() / 1000)));
  if (ra) h["Retry-After"] = ra;
  return h;
}
async function readBody(req) { let n = 0; const parts = []; for await (const c of req) { n += c.length; if (n > MAX_BODY) throw Object.assign(new Error("body too large"), { status: 413 }); parts.push(c); } return Buffer.concat(parts); }

const isPrivate = (ip) => { // loopback, private, link-local, unique-local, unspecified
  if (net.isIPv4(ip)) { const [a, b] = ip.split(".").map(Number); return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127); }
  const v = ip.toLowerCase(); if (v.startsWith("::ffff:")) return isPrivate(v.slice(7)); return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb");
};
const hostApproved = (h) => IMG_HOSTS.some((d) => h === d || h.endsWith("." + d));

async function imageProxy(req, res, u) {
  let target; try { target = new URL(u); } catch (_) { return send(res, 400, "bad url"); }
  const testHost = TEST && TEST.imgHost && target.host === TEST.imgHost;
  if (!testHost) {
    if (target.protocol !== "https:" || target.username || target.password || !hostApproved(target.hostname)) return send(res, 403, "host not approved");
    try { const addrs = await dns.lookup(target.hostname, { all: true }); if (!addrs.length || addrs.some((a) => isPrivate(a.address))) return send(res, 403, "address not allowed"); } catch (_) { return send(res, 502, "dns failure"); }
  }
  let r; try { r = await upstream(target, { headers: { Accept: "image/*" } }); } catch (e) { return send(res, 504, "upstream timeout or failure"); }
  if (r.status >= 300 && r.status < 400) return send(res, 502, "redirects are not followed");
  if (!r.ok) return send(res, r.status === 404 ? 404 : 502, "upstream status " + r.status, "text/plain", relayHeaders(r));
  const type = (r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!/^image\/(png|jpe?g|gif|webp|avif)$/.test(type)) return send(res, 502, "not an image");
  const len = +r.headers.get("content-length") || 0; if (len > MAX_IMG) return send(res, 502, "image too large");
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "public, max-age=86400, immutable", "X-Content-Type-Options": "nosniff", ...(len ? { "Content-Length": len } : {}) });
  let seen = 0; const cap = new Transform({ transform(c, _e, cb) { seen += c.length; seen > MAX_IMG ? cb(new Error("too large")) : cb(null, c); } });
  Readable.fromWeb(r.body).on("error", () => res.destroy()).pipe(cap).on("error", () => res.destroy()).pipe(res);
}

// ---- optional Komga library: server-side proxy with a fixed upstream and a fixed route table ----
// Komga needs credentials that a browser <img> cannot send and that must never reach the browser, so every Komga request goes through here.
// The upstream is exactly the configured server (never a URL from the request); only the four documented routes below are forwarded; redirects are not
// followed; ids and page numbers are matched against strict patterns before they are placed in a path. The configured server may be on a private
// address (a library on your own machine or LAN is the normal case), which is why the target is operator-configured instead of address-filtered.
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const KOMGA = (() => {
  const warn = (m) => { console.warn("Komga disabled: " + m); return null; };
  const raw = (process.env.POORU_KOMGA_URL || "").trim(), key = (process.env.POORU_KOMGA_KEY || "").trim();
  if (!raw && !key) return null;
  if (!raw || !key) return warn("set both POORU_KOMGA_URL and POORU_KOMGA_KEY");
  let u; try { u = new URL(raw); } catch (_) { return warn("POORU_KOMGA_URL is not a valid URL"); }
  if (!/^https?:$/.test(u.protocol)) return warn("POORU_KOMGA_URL must be http:// or https://");
  if (u.username || u.password || u.search || u.hash) return warn("POORU_KOMGA_URL must not contain credentials, a query or a fragment (use POORU_KOMGA_KEY)");
  if (!/^[\x21-\x7e]{8,512}$/.test(key)) return warn("POORU_KOMGA_KEY looks malformed (expected a printable API key without spaces)");
  if (!LOOPBACK.has(HOST) && process.env.POORU_KOMGA_ALLOW_NETWORK !== "1") return warn("HOST is " + HOST + ", so the route would expose your library to the network; set POORU_KOMGA_ALLOW_NETWORK=1 if that is intended");
  const list = (v) => String(v || "").split(",").map((s) => s.trim()).filter(Boolean);
  const libs = list(process.env.POORU_KOMGA_LIBRARIES);
  if (libs.some((l) => !/^[A-Za-z0-9_-]{1,64}$/.test(l))) return warn("POORU_KOMGA_LIBRARIES holds an invalid library id");
  const lang = (process.env.POORU_KOMGA_LANG || "").trim().toLowerCase();
  if (lang && !/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(lang)) return warn("POORU_KOMGA_LANG is not a language code");
  return {
    base: u.origin + u.pathname.replace(/\/+$/, ""), key, libs, lang,
    name: (process.env.POORU_KOMGA_NAME || "Komga library").trim().slice(0, 40) || "Komga library",
    hosts: new Set(["localhost", "127.0.0.1", "[::1]", ...list(process.env.POORU_KOMGA_ALLOWED_HOSTS).map((h) => h.toLowerCase())]),
  };
})();
const KG_ID = "[A-Za-z0-9_-]{1,64}";
const KG_ROUTES = [
  { m: "POST", re: /^\/series\/list$/, to: () => "/api/v1/series/list", list: true },
  { m: "POST", re: /^\/books\/list$/, to: () => "/api/v1/books/list", list: true },
  { m: "GET", re: new RegExp("^/books/(" + KG_ID + ")/pages$"), to: (g) => "/api/v1/books/" + g[1] + "/pages" },
  { m: "GET", re: new RegExp("^/books/(" + KG_ID + ")/pages/(\\d{1,5})/raw$"), to: (g) => "/api/v1/books/" + g[1] + "/pages/" + g[2] + "/raw", image: true },
];
const kgFail = (res, status, msg, up, detail) => send(res, status, JSON.stringify({ error: msg, detail: detail ? String(detail).slice(0, 200) : undefined }), "application/json", { "Cache-Control": "no-store", ...(up ? { "X-Pooru-Upstream": String(up) } : {}) });
async function komgaRoute(req, res, url, ip) {
  const sub = url.pathname.slice("/api/komga".length), route = KOMGA && KG_ROUTES.map((r) => [r, r.re.exec(sub)]).find(([r, g]) => g && r.m === req.method);
  if (!KOMGA || !route) return kgFail(res, KOMGA && KG_ROUTES.some((r) => r.re.test(sub)) ? 405 : 404, KOMGA ? "not found" : "Komga is not configured");
  // only this page, served from this machine, may use the route: a foreign website open in the same browser (or a DNS-rebinding name) gets nothing
  const host = String(req.headers.host || "").toLowerCase().replace(/:\d+$/, ""), site = req.headers["sec-fetch-site"];
  if (!KOMGA.hosts.has(host) || (site && site !== "same-origin" && site !== "none")) return kgFail(res, 403, "forbidden");
  if (limited(ip, "komga", route[0].image ? 3000 : 600)) return send(res, 429, "slow down", "text/plain", { "Retry-After": "15" });
  const [r, g] = route, q = new URLSearchParams(); let body;
  if (r.list) {
    const pg = url.searchParams.get("page"), sz = url.searchParams.get("size"), so = url.searchParams.get("sort");
    if (pg != null) { if (!/^\d{1,5}$/.test(pg)) return kgFail(res, 400, "bad page"); q.set("page", pg); }
    if (sz != null) { if (!/^\d{1,4}$/.test(sz) || +sz < 1 || +sz > 1000) return kgFail(res, 400, "bad size"); q.set("size", sz); }
    if (so != null) { if (!/^[A-Za-z.]{1,40},(asc|desc)$/.test(so)) return kgFail(res, 400, "bad sort"); q.set("sort", so); }
    let j; try { j = JSON.parse((await readBody(req)).toString("utf8") || "{}"); } catch (e) { if (e.status) throw e; return kgFail(res, 400, "bad body"); }
    if (!j || typeof j !== "object" || Array.isArray(j)) return kgFail(res, 400, "bad body");
    const out = {}; // only the documented search fields are forwarded
    if (j.condition && typeof j.condition === "object") out.condition = j.condition;
    if (typeof j.fullTextSearch === "string" && j.fullTextSearch.length <= 200) out.fullTextSearch = j.fullTextSearch;
    body = JSON.stringify(out);
  }
  let up;
  try {
    up = await upstream(KOMGA.base + r.to(g) + (q.size ? "?" + q : ""), {
      method: r.m, body,
      headers: { "X-API-Key": KOMGA.key, Accept: r.image ? "image/*" : "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    }, r.image ? 20000 : 30000);
  } catch (e) { return kgFail(res, 504, "Komga did not answer", e && e.name === "AbortError" ? "timeout" : "network"); }
  if (up.status >= 300 && up.status < 400) return kgFail(res, 502, "Komga answered with a redirect (check POORU_KOMGA_URL)", up.status);
  if (!up.ok) {
    let detail = ""; try { detail = (await up.text()).replace(/\s+/g, " ").trim(); } catch (_) {}
    if (up.status === 401 || up.status === 403) return kgFail(res, 502, "Komga refused the API key (HTTP " + up.status + ")", up.status);
    return kgFail(res, up.status === 404 ? 404 : up.status === 400 ? 400 : 502, "Komga HTTP " + up.status, up.status, detail);
  }
  const type = (up.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (r.image) {
    if (!/^image\/(png|jpe?g|gif|webp|avif)$/.test(type)) return kgFail(res, 415, "page format not supported by browsers: " + (type || "unknown"), up.status);
    const len = +up.headers.get("content-length") || 0; if (len > MAX_IMG) return kgFail(res, 502, "image too large", up.status);
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff", ...(len ? { "Content-Length": len } : {}) });
    let seen = 0; const cap = new Transform({ transform(c, _e, cb) { seen += c.length; seen > MAX_IMG ? cb(new Error("too large")) : cb(null, c); } });
    return void Readable.fromWeb(up.body).on("error", () => res.destroy()).pipe(cap).on("error", () => res.destroy()).pipe(res);
  }
  if (!/json/.test(type)) return kgFail(res, 502, "Komga sent a non-JSON answer", up.status);
  const buf = Buffer.from(await up.arrayBuffer()); if (buf.length > 16 * 1024 * 1024) return kgFail(res, 502, "answer too large", up.status);
  return send(res, 200, buf, "application/json", { "Cache-Control": "no-store" });
}

// ---- authorized chapter uploads (see server/uploads.mjs): public reads, token-protected writes, files under POORU_DATA (default ./data) ----
const UPLOADS = createUploads({ dir: process.env.POORU_DATA || path.join(here, "data"), host: HOST, env: process.env, limited, log });

function page() {
  let h; try { h = fs.readFileSync(HTML, "utf8"); } catch (_) { return null; }
  const cfg = "window.POORU_PROXY=\"/api\";" + (BLOCKED.length ? "window.POORU_BLOCKED_GROUPS=" + JSON.stringify(BLOCKED).replace(/</g, "\\u003c") + ";" : "");
  const kg = KOMGA ? "window.POORU_KOMGA=" + JSON.stringify({ api: "/api/komga", name: KOMGA.name, lang: KOMGA.lang, libraries: KOMGA.libs }).replace(/</g, "\\u003c") + ";" : ""; // no credentials, no address
  const up = "window.POORU_UPLOADS=" + JSON.stringify({ api: "/api/uploads", admin: UPLOADS.admin }) + ";";
  return h.replace(/<head>/i, "<head><script>" + cfg + kg + up + "</script>");
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x"), p = url.pathname, ip = clientIp(req);
  try {
    if (p === "/pooruscanslogo.svg") {
      if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "method not allowed");
      return send(res, 200, fs.readFileSync(path.join(here, "pooruscanslogo.svg")), "image/svg+xml", { "Cache-Control": "public, max-age=86400" });
    }
    if (p === "/logoLIGHTmode.svg" || p === "/logoDARKmode.svg") {
      if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "method not allowed");
      return send(res, 200, fs.readFileSync(path.join(here, p.slice(1))), "image/svg+xml", { "Cache-Control": "public, max-age=86400, immutable" });
    }
    if (/^\/(css|js)\/[\w./-]+\.(css|js)$/.test(p) && !p.includes("..")) { // the page's stylesheets and scripts (css/, js/), nothing else on disk
      if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "method not allowed");
      let body; try { body = fs.readFileSync(path.join(here, p.slice(1))); } catch (_) { return send(res, 404, "not found"); }
      return send(res, 200, body, p.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8", { "Cache-Control": "no-cache" });
    }
    if (p === "/" || p === "/index.html") { if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "method not allowed"); const h = page(); return h ? send(res, 200, h, "text/html; charset=utf-8", { "Cache-Control": "no-cache" }) : send(res, 500, "index.html not found next to server.mjs"); }
    if (p === "/api/img") { if (req.method !== "GET") return send(res, 405, "method not allowed"); if (limited(ip, "img", 1500)) return send(res, 429, "slow down", "text/plain", { "Retry-After": "30" }); return await imageProxy(req, res, url.searchParams.get("u") || ""); }
    if (p.startsWith("/api/komga/")) return await komgaRoute(req, res, url, ip);
    if (p === "/api/uploads" || p.startsWith("/api/uploads/")) {
      if (req.method === "GET" && limited(ip, "upread", 3000)) return send(res, 429, "slow down", "text/plain", { "Retry-After": "15" });
      return await UPLOADS.handle(req, res, url, ip);
    }
    if (p.startsWith("/api/")) {
      if (limited(ip, "api", 300)) return send(res, 429, "slow down", "text/plain", { "Retry-After": "30" });
      if (p === "/api/al") {
        if (req.method !== "POST") return send(res, 405, "method not allowed");
        const body = await readBody(req); const r = await upstream(UP.al, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body });
        return send(res, r.status, Buffer.from(await r.arrayBuffer()), r.headers.get("content-type") || "application/json", relayHeaders(r));
      }
      if (p.startsWith("/api/md/")) {
        const rest = p.slice(7); if (req.method !== "GET" || !MD_PATH.test(rest)) return send(res, 403, "endpoint not approved");
        const r = await upstream(UP.md + rest + url.search, { headers: { Accept: "application/json" } });
        const h = relayHeaders(r); if (rest.startsWith("/at-home/")) h["Cache-Control"] = "no-store"; // the returned image host is only valid briefly
        return send(res, r.status, Buffer.from(await r.arrayBuffer()), h["Content-Type"], h);
      }
      if (p === "/api/report") { // best effort; never an error for the reader
        if (req.method !== "POST") return send(res, 405, "method not allowed");
        try { const body = await readBody(req); await upstream(UP.report, { method: "POST", headers: { "Content-Type": "application/json" }, body }); } catch (_) {}
        return send(res, 204, "");
      }
      return send(res, 404, "not found");
    }
    return send(res, 404, "not found");
  } catch (e) { log("error", req.method, p, e.message); if (!res.headersSent) sendJSON(res, e.status || 502, { error: e.status === 413 ? "body too large" : "upstream failure" }); else res.destroy(); }
});
export { server };
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(PORT, HOST, () => log(`Pooru Scans on http://${HOST}:${PORT}  ·  providers proxied: AniList, MangaDex  ·  blocked groups: ${BLOCKED.length}  ·  Uploads: ${UPLOADS.admin ? "admin on" : "read-only"} (${UPLOADS.count()})  ·  Komga: ${KOMGA ? KOMGA.name + " (" + KOMGA.base + ")" : "off"}`));
}
