// Authorized chapter uploads on Cloudflare: page images in a private R2 bucket, release metadata in D1. Routes live under /api/uploads (same shape as server.mjs).
//   Public (readers):  GET /titles · /titles/<anilistId>/releases · /releases/<id> · /pages/<id>/<n>
//   Admin (token):     GET /session · GET /releases · POST /releases (JSON: start a release) · PUT /releases/<id>/pages/<n> (one image) ·
//                      POST /releases/<id>/commit ({"pages":N}: publish) · PATCH /releases/<id> · DELETE /releases/<id> (also aborts an unfinished upload)
// Why page-by-page: a Worker has 128 MB of memory and a small CPU budget, so it does not unpack archives. The admin's browser opens the ZIP/CBZ and sends the pages
// one request each; this Worker validates every image it stores (type, structure, size) and never trusts a name, path or type sent by the client.
// R2 keys are generated here (uploads/<release id>/<page>.<ext>); the browser can only name a release id + page number, and a page is served only when D1 has a
// 'ready' release with that page. The admin token is the Worker secret POORU_ADMIN_TOKEN (wrangler secret put POORU_ADMIN_TOKEN), never sent to or stored by the page.
const ID = /^[0-9a-f]{16}$/, MAX_PAGES = 600, MAX_PAGE = 25 << 20, MAX_RELEASE = 400 << 20, PENDING_TTL = 2 * 36e5, MAX_PENDING = 25, MAX_JSON = 16384;
class Reject extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const rej = (s, m) => { throw new Reject(s, m); };
const clean = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const normG = (v) => String(v || "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");
const rid = () => hex(crypto.getRandomValues(new Uint8Array(8)));
const sha = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const TYPES = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif" };

// ---- image validation: structure and checksums, no decoding library. Returns { ext, w, h } or throws a Reject (same rules as server/uploads.mjs) ----
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b, s, e) { let c = -1; for (let i = s; i < e; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
const asc = (b, s, e) => { let o = ""; for (let i = s; i < e; i++) o += String.fromCharCode(b[i]); return o; };
export function image(buf) {
  const n = buf.length, dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const dims = (w, h) => { if (!(w > 0 && h > 0 && w <= 30000 && h <= 60000)) rej(422, "an image has implausible dimensions"); return { w, h }; };
  if (n > 8 && dv.getUint32(0) === 0x89504e47 && dv.getUint32(4) === 0x0d0a1a0a) { // PNG: every chunk CRC, IHDR first, IEND last
    let p = 8, w = 0, h = 0, first = true, end = false;
    while (p + 12 <= n && !end) {
      const len = dv.getUint32(p), type = asc(buf, p + 4, p + 8);
      if (p + 12 + len > n) rej(422, "a PNG image is truncated");
      if (crc32(buf, p + 4, p + 8 + len) !== dv.getUint32(p + 8 + len)) rej(422, "a PNG image is corrupted (checksum)");
      if (first) { if (type !== "IHDR" || len !== 13) rej(422, "a PNG image has no valid header"); w = dv.getUint32(p + 8); h = dv.getUint32(p + 12); first = false; }
      if (type === "IEND") end = true;
      p += 12 + len;
    }
    if (!end || p !== n) rej(422, "a PNG image is truncated or has trailing data");
    return { ext: "png", ...dims(w, h) };
  }
  if (n > 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) { // JPEG: SOF before the scan, EOI at the end
    let p = 2, w = 0, h = 0;
    while (p + 4 <= n) {
      if (buf[p] !== 0xff) rej(422, "a JPEG image is corrupted");
      const m = buf[p + 1]; if (m === 0xff) { p++; continue; }
      if (m === 0xd9 || m === 0xda) break;
      const len = dv.getUint16(p + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) { h = dv.getUint16(p + 5); w = dv.getUint16(p + 7); }
      p += 2 + len;
    }
    let e = n; while (e > 0 && buf[e - 1] === 0) e--;
    if (!w || !h) rej(422, "a JPEG image has no frame header");
    if (!(buf[e - 2] === 0xff && buf[e - 1] === 0xd9)) rej(422, "a JPEG image is truncated");
    return { ext: "jpg", ...dims(w, h) };
  }
  const h6 = asc(buf, 0, 6);
  if (h6 === "GIF87a" || h6 === "GIF89a") { if (n < 14 || buf[n - 1] !== 0x3b) rej(422, "a GIF image is truncated"); return { ext: "gif", ...dims(dv.getUint16(6, true), dv.getUint16(8, true)) }; }
  if (n > 30 && asc(buf, 0, 4) === "RIFF" && asc(buf, 8, 12) === "WEBP") { // WebP: RIFF size must match, dimensions from the first chunk
    const rs = dv.getUint32(4, true);
    if (rs + 8 !== n && rs + 9 !== n) rej(422, "a WebP image is truncated or corrupted");
    const k = asc(buf, 12, 16), u24 = (o) => buf[o] | (buf[o + 1] << 8) | (buf[o + 2] << 16); let w, h;
    if (k === "VP8X") { w = 1 + u24(24); h = 1 + u24(27); }
    else if (k === "VP8L" && buf[20] === 0x2f) { const b = dv.getUint32(21, true); w = 1 + (b & 0x3fff); h = 1 + ((b >> 14) & 0x3fff); }
    else if (k === "VP8 " && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) { w = dv.getUint16(26, true) & 0x3fff; h = dv.getUint16(28, true) & 0x3fff; }
    else rej(422, "a WebP image has an unsupported or invalid header");
    return { ext: "webp", ...dims(w, h) };
  }
  if (n > 16 && asc(buf, 4, 8) === "ftyp" && /^avi[fs]$/.test(asc(buf, 8, 12))) return { ext: "avif", w: 0, h: 0 }; // AVIF: brand only (no decoder here)
  return rej(422, "the file is not a supported image (PNG, JPEG, WebP, GIF or AVIF)");
}

function meta(src, cur) { // validated metadata; cur = the release being edited (then only the fields present are changed)
  const o = {}, has = (k) => src[k] !== undefined && src[k] !== null;
  if (has("al") || !cur) { const al = +src.al; if (!Number.isInteger(al) || al < 1 || al > 2147483647) rej(400, "choose the title (a valid AniList id) from the catalog"); o.al = al; }
  if (has("title") || !cur) { o.title = clean(src.title, 200); if (!o.title) rej(400, "title is required"); }
  if (has("ch") || !cur) { const ch = clean(src.ch, 12); if (!/^\d{1,5}(\.\d{1,3})?$/.test(ch)) rej(400, "chapter number must be a number such as 12 or 12.5"); o.ch = String(ch.includes(".") ? parseFloat(ch) : +ch); }
  if (has("vol")) { const v = clean(src.vol, 8); if (v && !/^\d{1,4}(\.\d{1,2})?$/.test(v)) rej(400, "volume must be a number"); o.vol = v || ""; }
  if (has("lang") || !cur) { const l = clean(src.lang, 12).toLowerCase(); if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(l)) rej(400, "language must be a code such as en, ko or pt-br"); o.lang = l; }
  if (has("group")) o.grp = clean(src.group, 80);
  if (has("name")) o.name = clean(src.name, 120);
  return o;
}
const pub = (r, admin) => { const o = { id: r.id, al: r.al, title: r.title, ch: r.ch, vol: r.vol || null, lang: r.lang, group: r.grp || "", name: r.name || "", pages: r.pages, createdAt: r.created_at, updatedAt: r.updated_at }; if (admin) o.status = r.status; return o; };

// CORS for these routes: the site's allowed origins only (ALLOWED_ORIGINS), with the extra methods and the Authorization header the admin calls need.
function cors(req, env) {
  const origin = req.headers.get("Origin") || "", list = String(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
  const h = { Vary: "Origin", "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS", "Access-Control-Allow-Headers": "Accept, Content-Type, Authorization", "Access-Control-Expose-Headers": "Retry-After" };
  if (origin && list.includes(origin)) h["Access-Control-Allow-Origin"] = origin;
  return { h, ok: !!origin && list.includes(origin) };
}
const json = (req, env, status, o, extra = {}) => new Response(status === 204 ? null : JSON.stringify(o), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...cors(req, env).h, ...extra } });

async function readCapped(req, cap) { // the body, refusing more than cap bytes whatever Content-Length claims
  const len = +req.headers.get("content-length") || 0;
  if (!len) rej(411, "a Content-Length header is required");
  if (len > cap) rej(413, "larger than " + (cap >> 20) + " MB");
  const out = new Uint8Array(len); let n = 0;
  if (!req.body) rej(400, "empty body");
  const rd = req.body.getReader();
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    if (n + value.length > len) { try { await rd.cancel(); } catch (_) {} rej(413, "the body is longer than its Content-Length"); }
    out.set(value, n); n += value.length;
  }
  if (n !== len) rej(400, "the body is shorter than its Content-Length");
  return out;
}

async function admin(req, env) { // throws a Reject unless the request is an authorized admin call
  const token = String(env.POORU_ADMIN_TOKEN || "").trim();
  if (token.length < 20) rej(403, "uploads are not enabled on this Worker (set the POORU_ADMIN_TOKEN secret, 20+ characters)");
  if (!cors(req, env).ok) rej(403, "forbidden origin");
  const hosts = String(env.ADMIN_HOSTS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (hosts.length && !hosts.includes(new URL(req.url).hostname.toLowerCase())) rej(403, "forbidden host");
  const ip = hex((await sha(req.headers.get("CF-Connecting-IP") || "unknown")).slice(0, 8)), win = Math.floor(Date.now() / 6e4), db = env.UPLOADS_DB;
  if (env.UPLOAD_LIMITER && typeof env.UPLOAD_LIMITER.limit === "function") { // optional Rate Limiting binding (see UPLOADS.md)
    const r = await env.UPLOAD_LIMITER.limit({ key: ip }); if (!r.success) rej(429, "slow down");
  }
  const f = await db.prepare("SELECT n FROM auth_fails WHERE ip = ? AND win = ?").bind(ip, win).first();
  if (f && f.n >= 10) throw Object.assign(new Reject(429, "too many failed attempts; wait a minute"), { retry: 60 });
  const m = /^Bearer (\S{1,256})$/.exec(req.headers.get("Authorization") || "");
  let ok = false;
  if (m) { const a = await sha(m[1]), b = await sha(token); let d = 0; for (let i = 0; i < 32; i++) d |= a[i] ^ b[i]; ok = d === 0; }
  if (!ok) { // only failures count toward the lockout
    await db.prepare("INSERT INTO auth_fails (ip, win, n) VALUES (?, ?, 1) ON CONFLICT (ip, win) DO UPDATE SET n = n + 1").bind(ip, win).run();
    await db.prepare("DELETE FROM auth_fails WHERE win < ?").bind(win - 5).run();
    throw Object.assign(new Reject(401, "invalid admin token"), { www: true });
  }
}

// Remove every trace of a release: R2 objects (the keys D1 knows plus anything under its prefix), then its D1 rows. Safe to repeat.
async function purge(env, id) {
  const db = env.UPLOADS_DB, bucket = env.UPLOADS_BUCKET, keys = new Set();
  const rows = await db.prepare("SELECT key FROM pages WHERE release_id = ?").bind(id).all();
  (rows.results || []).forEach((r) => keys.add(r.key));
  let cursor;
  do { const l = await bucket.list({ prefix: "uploads/" + id + "/", cursor }); l.objects.forEach((o) => keys.add(o.key)); cursor = l.truncated ? l.cursor : undefined; } while (cursor);
  const all = [...keys];
  for (let i = 0; i < all.length; i += 1000) await bucket.delete(all.slice(i, i + 1000));
  await db.batch([db.prepare("DELETE FROM pages WHERE release_id = ?").bind(id), db.prepare("DELETE FROM releases WHERE id = ?").bind(id)]);
}
export async function sweepUploads(env) { // unfinished uploads older than PENDING_TTL and releases left half-deleted
  if (!env.UPLOADS_DB || !env.UPLOADS_BUCKET) return 0;
  const r = await env.UPLOADS_DB.prepare("SELECT id FROM releases WHERE status = 'deleting' OR (status = 'pending' AND created_at < ?) LIMIT 5").bind(Date.now() - PENDING_TTL).all();
  for (const x of r.results || []) await purge(env, x.id);
  return (r.results || []).length;
}
const uniq = (e) => /UNIQUE/i.test(String((e && e.message) || e));
const COLS = "id, al, title, ch, vol, lang, grp, name, pages, status, created_at, updated_at";

export async function handleUploads(req, env, url) {
  const sub = url.pathname.slice("/api/uploads".length) || "/", method = req.method;
  try {
    if (method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors(req, env).h, "Access-Control-Max-Age": "86400" } });
    if (!env.UPLOADS_DB || !env.UPLOADS_BUCKET) { // not set up: readers just see no uploaded releases, the rest of the Worker is unaffected
      if (method === "GET" && /^\/(titles|titles\/\d{1,10}\/releases)$/.test(sub)) return json(req, env, 200, sub === "/titles" ? { enabled: false, titles: [] } : { enabled: false, releases: [] });
      return json(req, env, sub.startsWith("/pages/") || sub.startsWith("/releases/") && method === "GET" ? 404 : 503, { error: "uploads are not configured on this Worker (see UPLOADS.md)" });
    }
    const db = env.UPLOADS_DB, bucket = env.UPLOADS_BUCKET;
    let g;
    // ---- public ----
    if (method === "GET" && sub === "/titles") {
      const r = await db.prepare("SELECT al, MIN(title) AS title, COUNT(*) AS count FROM releases WHERE status = 'ready' GROUP BY al ORDER BY al").all();
      return json(req, env, 200, { enabled: true, titles: r.results || [] });
    }
    if (method === "GET" && (g = /^\/titles\/(\d{1,10})\/releases$/.exec(sub))) {
      const r = await db.prepare("SELECT " + COLS + " FROM releases WHERE al = ? AND status = 'ready' ORDER BY created_at DESC LIMIT 2000").bind(+g[1]).all();
      return json(req, env, 200, { enabled: true, releases: (r.results || []).map((x) => pub(x)) });
    }
    if (method === "GET" && (g = /^\/releases\/([0-9a-f]{16})$/.exec(sub))) {
      const r = await db.prepare("SELECT " + COLS + " FROM releases WHERE id = ? AND status = 'ready'").bind(g[1]).first();
      return r ? json(req, env, 200, pub(r)) : json(req, env, 404, { error: "not found" });
    }
    if (method === "GET" && (g = /^\/pages\/([0-9a-f]{16})\/([1-9]\d{0,3})$/.exec(sub))) {
      const row = await db.prepare("SELECT p.key AS key, p.type AS type FROM pages p JOIN releases r ON r.id = p.release_id WHERE p.release_id = ? AND p.n = ? AND r.status = 'ready'").bind(g[1], +g[2]).first();
      const o = row && /^uploads\/[0-9a-f]{16}\/\d{4}\.(png|jpg|webp|gif|avif)$/.test(row.key) ? await bucket.get(row.key) : null;
      if (!o) return json(req, env, 404, { error: "not found" });
      return new Response(o.body, { status: 200, headers: { "Content-Type": row.type, "Content-Length": String(o.size), "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'", "Cross-Origin-Resource-Policy": "cross-origin", ...cors(req, env).h } });
    }
    if (method === "GET" && /^\/(pages|titles)(\/|$)/.test(sub)) return json(req, env, 404, { error: "not found" }); // public namespaces never fall through to the admin check
    // ---- admin ----
    await admin(req, env);
    if (method === "GET" && sub === "/session") { const c = await db.prepare("SELECT COUNT(*) AS n FROM releases WHERE status = 'ready'").first(); return json(req, env, 200, { ok: true, releases: c.n, mode: "pages" }); }
    if (method === "GET" && sub === "/releases") {
      const r = await db.prepare("SELECT " + COLS + " FROM releases WHERE status IN ('ready', 'pending') ORDER BY created_at DESC LIMIT 500").all();
      return json(req, env, 200, { releases: (r.results || []).map((x) => pub(x, true)) });
    }
    if (method === "POST" && sub === "/releases") { // start a release: validated metadata, duplicate check, an invisible 'pending' row
      const ct = String(req.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (ct !== "application/json") rej(415, "send the release details as application/json");
      let b; try { b = JSON.parse(new TextDecoder().decode(await readCapped(req, MAX_JSON))); } catch (e) { if (e instanceof Reject) throw e; rej(400, "bad JSON"); }
      if (!b || typeof b !== "object" || Array.isArray(b)) rej(400, "bad JSON");
      const m = meta(b); m.grp = m.grp || ""; m.vol = m.vol || ""; m.name = m.name || "";
      await sweepUploads(env);
      const np = await db.prepare("SELECT COUNT(*) AS n FROM releases WHERE status = 'pending'").first();
      if (np.n >= MAX_PENDING) rej(429, "too many unfinished uploads; finish or delete them first");
      const id = rid(), now = Date.now(), key = normG(m.grp);
      const ins = () => db.prepare("INSERT INTO releases (id, al, title, ch, vol, lang, grp, grp_key, name, pages, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'pending', ?, ?)").bind(id, m.al, m.title, m.ch, m.vol, m.lang, m.grp, key, m.name, now, now).run();
      try { await ins(); } catch (e) {
        if (!uniq(e)) throw e;
        const d = await db.prepare("SELECT id, status FROM releases WHERE al = ? AND ch = ? AND vol = ? AND lang = ? AND grp_key = ?").bind(m.al, m.ch, m.vol, m.lang, key).first();
        if (!d) throw e;
        rej(409, d.status === "ready" ? "this release already exists (same title, chapter, volume, language and group): edit or delete " + d.id + " instead" : "an upload of this release is already in progress or was left unfinished (" + d.id + "): delete it from the list, or wait for it to be cleaned up");
      }
      return json(req, env, 201, pub({ id, ...m, grp: m.grp, pages: 0, status: "pending", created_at: now, updated_at: now }, true));
    }
    if (method === "PUT" && (g = /^\/releases\/([0-9a-f]{16})\/pages\/(\d{1,3})$/.exec(sub))) { // one page image
      const id = g[1], n = +g[2];
      if (n < 1 || n > MAX_PAGES) rej(400, "page number must be 1 to " + MAX_PAGES);
      const cur = await db.prepare("SELECT status, (SELECT COALESCE(SUM(bytes), 0) FROM pages WHERE release_id = ?1) AS used, (SELECT key FROM pages WHERE release_id = ?1 AND n = ?2) AS oldkey, (SELECT bytes FROM pages WHERE release_id = ?1 AND n = ?2) AS oldbytes FROM releases WHERE id = ?1").bind(id, n).first();
      if (!cur) rej(404, "not found");
      if (cur.status !== "pending") rej(409, "this release is not accepting pages");
      const data = await readCapped(req, MAX_PAGE), im = image(data);
      if (cur.used - (cur.oldbytes || 0) + data.length > MAX_RELEASE) rej(413, "the release is larger than " + (MAX_RELEASE >> 20) + " MB in total");
      const key = "uploads/" + id + "/" + String(n).padStart(4, "0") + "." + im.ext;
      await bucket.put(key, data, { httpMetadata: { contentType: TYPES[im.ext] } });
      let changed = 0;
      try {
        const r = await db.prepare("INSERT INTO pages (release_id, n, key, type, bytes) SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (SELECT 1 FROM releases WHERE id = ?1 AND status = 'pending') ON CONFLICT (release_id, n) DO UPDATE SET key = excluded.key, type = excluded.type, bytes = excluded.bytes").bind(id, n, key, TYPES[im.ext], data.length).run();
        changed = (r.meta && r.meta.changes) || 0;
      } catch (e) { if (cur.oldkey !== key) await bucket.delete(key).catch(() => {}); throw e; }
      if (!changed) { await bucket.delete(key).catch(() => {}); rej(409, "this release is not accepting pages"); } // it was deleted or published while this page was in flight: no orphan is left
      if (cur.oldkey && cur.oldkey !== key) await bucket.delete(cur.oldkey).catch(() => {});
      return json(req, env, 200, { n, type: TYPES[im.ext], bytes: data.length });
    }
    if (method === "POST" && (g = /^\/releases\/([0-9a-f]{16})\/commit$/.exec(sub))) { // publish: every page 1..N must be present
      let b; try { b = JSON.parse(new TextDecoder().decode(await readCapped(req, MAX_JSON))); } catch (e) { if (e instanceof Reject) throw e; rej(400, "bad JSON"); }
      const N = b && b.pages;
      if (!Number.isInteger(N) || N < 1 || N > MAX_PAGES) rej(400, "pages must be a number from 1 to " + MAX_PAGES);
      const c = await db.prepare("SELECT COUNT(*) AS c, COALESCE(MAX(n), 0) AS m FROM pages WHERE release_id = ?").bind(g[1]).first();
      if (c.c !== N || c.m !== N) rej(422, "the stored pages do not match: expected " + N + ", have " + c.c + ". Upload again.");
      const r = await db.prepare("UPDATE releases SET status = 'ready', pages = ?, updated_at = ? WHERE id = ? AND status = 'pending'").bind(N, Date.now(), g[1]).run();
      if (!(r.meta && r.meta.changes)) rej(409, "this release is not an unfinished upload");
      const row = await db.prepare("SELECT " + COLS + " FROM releases WHERE id = ?").bind(g[1]).first();
      return json(req, env, 201, pub(row, true));
    }
    if (method === "PATCH" && (g = /^\/releases\/([0-9a-f]{16})$/.exec(sub))) {
      let b; try { b = JSON.parse(new TextDecoder().decode(await readCapped(req, MAX_JSON))); } catch (e) { if (e instanceof Reject) throw e; rej(400, "bad JSON"); }
      if (!b || typeof b !== "object" || Array.isArray(b)) rej(400, "bad JSON");
      const cur = await db.prepare("SELECT " + COLS + " FROM releases WHERE id = ? AND status IN ('ready', 'pending')").bind(g[1]).first();
      if (!cur) rej(404, "not found");
      const next = { ...cur, ...meta({ al: b.al, title: b.title, ch: b.ch, vol: b.vol, lang: b.lang, group: b.group, name: b.name }, { ...cur, group: cur.grp }) };
      try {
        await db.prepare("UPDATE releases SET al = ?, title = ?, ch = ?, vol = ?, lang = ?, grp = ?, grp_key = ?, name = ?, updated_at = ? WHERE id = ?").bind(next.al, next.title, next.ch, next.vol || "", next.lang, next.grp || "", normG(next.grp), next.name || "", next.updated_at = Date.now(), g[1]).run();
      } catch (e) { if (uniq(e)) rej(409, "another release already has these details"); throw e; }
      return json(req, env, 200, pub(next, true));
    }
    if (method === "DELETE" && (g = /^\/releases\/([0-9a-f]{16})$/.exec(sub))) { // hidden first, then storage, then the rows: a failure part-way can be repeated
      const cur = await db.prepare("SELECT id FROM releases WHERE id = ?").bind(g[1]).first();
      if (!cur) rej(404, "not found");
      await db.prepare("UPDATE releases SET status = 'deleting' WHERE id = ?").bind(g[1]).run();
      await purge(env, g[1]);
      return json(req, env, 204, null);
    }
    return json(req, env, 404, { error: "not found" });
  } catch (e) {
    if (e instanceof Reject) return json(req, env, e.status, { error: e.message }, { ...(e.retry ? { "Retry-After": String(e.retry) } : {}), ...(e.www ? { "WWW-Authenticate": "Bearer" } : {}) });
    console.log("uploads error", e && e.message);
    return json(req, env, 500, { error: "upload failed" });
  }
}
