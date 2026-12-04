// Authorized chapter uploads for Pooru Scans: validation, storage and the /api/uploads routes (Node built-ins only).
//   Public (readers):   GET /api/uploads/titles · /titles/<anilistId>/releases · /releases/<id> · /pages/<id>/<n>
//   Admin (token):      GET /api/uploads/session · POST /releases?al=&title=&ch=&vol=&lang=&group=&name= (body = the .zip/.cbz) · PATCH /releases/<id> · DELETE /releases/<id>
// Admin = Authorization: Bearer <POORU_ADMIN_TOKEN>. The token lives only in the server's environment; without it (or when the server is reachable from
// the network without POORU_ADMIN_ALLOW_NETWORK=1) every write route is off. Reading uploaded chapters needs no token: they are meant to be read.
// Storage: <data>/uploads/<release id>/{meta.json, 0001.<ext>, 0002.<ext>, ...}. Names are generated here (random hex id, page index, detected extension);
// nothing from the request or from the archive is ever used as a path. Pages are stored exactly as uploaded (no re-encoding) in the archive's natural filename order.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { readZip, ZipError, crc32 } from "./zip.mjs";

const LIM = { maxEntries: 1500, maxEntryBytes: 25 << 20, maxTotalBytes: 400 << 20 }, MAX_ARCHIVE = 200 << 20, MAX_PAGES = 600, MAX_RELEASES = 20000;
const ID = /^[0-9a-f]{16}$/, TYPES = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif" };
const EXT_OK = { png: "png", jpg: "jpg", jpeg: "jpg", webp: "webp", gif: "gif", avif: "avif" };
class Reject extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const rej = (s, m) => { throw new Reject(s, m); };
const clean = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const normG = (v) => String(v || "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const natural = (a, b) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" }) || (a < b ? -1 : a > b ? 1 : 0);

// ---- image validation: structure and checksums, no decoding library needed. Returns { ext, w, h } or throws a Reject ----
function image(buf) {
  const n = buf.length;
  const dims = (w, h) => { if (!(w > 0 && h > 0 && w <= 30000 && h <= 60000)) rej(422, "an image has implausible dimensions"); return { w, h }; };
  if (n > 8 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a) { // PNG: every chunk CRC, IHDR first, IEND last
    let p = 8, w = 0, h = 0, first = true, end = false;
    while (p + 12 <= n && !end) {
      const len = buf.readUInt32BE(p), type = buf.toString("latin1", p + 4, p + 8);
      if (p + 12 + len > n) rej(422, "a PNG image is truncated");
      if (crc32(buf, p + 4, p + 8 + len) !== buf.readUInt32BE(p + 8 + len)) rej(422, "a PNG image is corrupted (checksum)");
      if (first) { if (type !== "IHDR" || len !== 13) rej(422, "a PNG image has no valid header"); w = buf.readUInt32BE(p + 8); h = buf.readUInt32BE(p + 12); first = false; }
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
      const len = buf.readUInt16BE(p + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) { h = buf.readUInt16BE(p + 5); w = buf.readUInt16BE(p + 7); }
      p += 2 + len;
    }
    let e = n; while (e > 0 && buf[e - 1] === 0) e--;
    if (!w || !h) rej(422, "a JPEG image has no frame header");
    if (!(buf[e - 2] === 0xff && buf[e - 1] === 0xd9)) rej(422, "a JPEG image is truncated");
    return { ext: "jpg", ...dims(w, h) };
  }
  const h6 = buf.toString("latin1", 0, 6);
  if (h6 === "GIF87a" || h6 === "GIF89a") { if (n < 14 || buf[n - 1] !== 0x3b) rej(422, "a GIF image is truncated"); return { ext: "gif", ...dims(buf.readUInt16LE(6), buf.readUInt16LE(8)) }; }
  if (n > 30 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") { // WebP: RIFF size must match, dimensions from the first chunk
    if (buf.readUInt32LE(4) + 8 !== n && buf.readUInt32LE(4) + 9 !== n) rej(422, "a WebP image is truncated or corrupted");
    const k = buf.toString("latin1", 12, 16); let w, h;
    if (k === "VP8X") { w = 1 + buf.readUIntLE(24, 3); h = 1 + buf.readUIntLE(27, 3); }
    else if (k === "VP8L" && buf[20] === 0x2f) { const b = buf.readUInt32LE(21); w = 1 + (b & 0x3fff); h = 1 + ((b >> 14) & 0x3fff); }
    else if (k === "VP8 " && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) { w = buf.readUInt16LE(26) & 0x3fff; h = buf.readUInt16LE(28) & 0x3fff; }
    else rej(422, "a WebP image has an unsupported or invalid header");
    return { ext: "webp", ...dims(w, h) };
  }
  if (n > 16 && buf.toString("latin1", 4, 8) === "ftyp" && /^avi[fs]$/.test(buf.toString("latin1", 8, 12))) return { ext: "avif", w: 0, h: 0 }; // AVIF: brand only (no decoder here)
  return rej(422, "an entry is not a supported image (PNG, JPEG, WebP, GIF or AVIF)");
}
// Archive entry name -> allowed to use? Names are only validated and ordered; they never become paths.
function entryName(name) {
  if (!name || name.length > 1024 || /[\u0000-\u001f\u007f\\]/.test(name)) rej(422, "an archive entry has an invalid name");
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name) || name.split("/").some((s) => s === ".." || s === ".")) rej(422, "an archive entry has an unsafe path");
}

export function createUploads({ dir, host, env, limited, log }) {
  const root = path.join(dir, "uploads"), index = new Map();
  let names = []; try { names = fs.readdirSync(root); } catch (_) {} // the folder is created by the first upload
  for (const d of names) { // rebuild the index from disk; anything that is not a complete release is ignored
    if (!ID.test(d)) continue;
    try { const m = JSON.parse(fs.readFileSync(path.join(root, d, "meta.json"), "utf8")); if (m && m.id === d && m.files && m.files.length === m.pages) index.set(d, m); } catch (_) {}
  }
  const loop = new Set(["127.0.0.1", "::1", "localhost"]), token = String(env.POORU_ADMIN_TOKEN || "").trim();
  let admin = false;
  if (token) {
    if (token.length < 20) console.warn("Uploads: admin disabled: POORU_ADMIN_TOKEN must be at least 20 characters");
    else if (!loop.has(host) && env.POORU_ADMIN_ALLOW_NETWORK !== "1") console.warn("Uploads: admin disabled: HOST is " + host + "; set POORU_ADMIN_ALLOW_NETWORK=1 only behind HTTPS and a trusted network");
    else admin = true;
  }
  const hosts = new Set(["localhost", "127.0.0.1", "[::1]", ...String(env.POORU_ADMIN_HOSTS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)]);
  const tokDigest = crypto.createHash("sha256").update(token).digest();
  let busy = false;
  const fails = new Map(); // ip -> { n, reset }: failed token attempts in the last minute

  const pub = (m) => ({ id: m.id, al: m.al, title: m.title, ch: m.ch, vol: m.vol || null, lang: m.lang, group: m.group || "", name: m.name || "", pages: m.pages, createdAt: m.createdAt, updatedAt: m.updatedAt });
  const json = (res, status, o, extra = {}) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra }); res.end(JSON.stringify(o)); };
  const err = (res, e) => {
    if (e instanceof Reject) return json(res, e.status, { error: e.message });
    if (e instanceof ZipError) return json(res, 422, { error: e.message });
    log("uploads error", e && e.message); return json(res, 500, { error: "upload failed" });
  };
  const authed = (req, res, ip) => {
    if (!admin) { json(res, 403, { error: "uploads are not enabled on this server (set POORU_ADMIN_TOKEN)" }); return false; }
    const hh = String(req.headers.host || "").toLowerCase().replace(/:\d+$/, ""), site = req.headers["sec-fetch-site"];
    if (!hosts.has(hh) || (site && site !== "same-origin" && site !== "none")) { json(res, 403, { error: "forbidden" }); return false; }
    const f = fails.get(ip);
    if (f && f.reset > Date.now() && f.n >= 10) { json(res, 429, { error: "too many failed attempts; wait a minute" }, { "Retry-After": "60" }); return false; }
    if (limited(ip, "upadmin", 300)) { json(res, 429, { error: "slow down" }, { "Retry-After": "15" }); return false; }
    const m = /^Bearer (\S{1,256})$/.exec(String(req.headers.authorization || ""));
    const ok = !!m && crypto.timingSafeEqual(crypto.createHash("sha256").update(m[1]).digest(), tokDigest);
    if (!ok) { const e = f && f.reset > Date.now() ? f : { n: 0, reset: Date.now() + 60000 }; e.n++; fails.set(ip, e); if (fails.size > 500) for (const [k, v] of fails) if (v.reset < Date.now()) fails.delete(k); json(res, 401, { error: "invalid admin token" }, { "WWW-Authenticate": "Bearer" }); return false; } // only failures count toward the lockout
    fails.delete(ip);
    return true;
  };
  function meta(src, cur) { // validated metadata; cur = the release being edited
    const o = {}, has = (k) => src[k] !== undefined && src[k] !== null;
    if (has("al") || !cur) { const al = +src.al; if (!Number.isInteger(al) || al < 1 || al > 2147483647) rej(400, "choose the title (a valid AniList id) from the catalog"); o.al = al; }
    if (has("title") || !cur) { o.title = clean(src.title, 200); if (!o.title) rej(400, "title is required"); }
    if (has("ch") || !cur) { const ch = clean(src.ch, 12); if (!/^\d{1,5}(\.\d{1,3})?$/.test(ch)) rej(400, "chapter number must be a number such as 12 or 12.5"); o.ch = String(ch.includes(".") ? parseFloat(ch) : +ch); }
    if (has("vol")) { const v = clean(src.vol, 8); if (v && !/^\d{1,4}(\.\d{1,2})?$/.test(v)) rej(400, "volume must be a number"); o.vol = v || null; }
    if (has("lang") || !cur) { const l = clean(src.lang, 12).toLowerCase(); if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(l)) rej(400, "language must be a code such as en, ko or pt-br"); o.lang = l; }
    if (has("group")) o.group = clean(src.group, 80);
    if (has("name")) o.name = clean(src.name, 120);
    return o;
  }
  const dupOf = (m, skip) => [...index.values()].find((r) => r.id !== skip && r.al === m.al && r.ch === m.ch && (r.vol || "") === (m.vol || "") && r.lang === m.lang && normG(r.group) === normG(m.group));
  const releaseDir = (id) => { if (!ID.test(id)) rej(404, "not found"); const d = path.join(root, id); if (path.dirname(d) !== root) rej(404, "not found"); return d; };

  async function readBody(req, cap) {
    const len = +req.headers["content-length"] || 0;
    if (!len) rej(411, "a Content-Length header is required");
    if (len > cap) rej(413, "file is larger than " + (cap >> 20) + " MB");
    const parts = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > cap) rej(413, "file is larger than " + (cap >> 20) + " MB"); parts.push(c); }
    return Buffer.concat(parts);
  }
  function build(buf) { // archive -> ordered validated pages [{ ext, data }]
    const entries = readZip(buf, LIM), pages = [], seen = new Set();
    for (const e of entries) {
      if (e.dir) { entryName(e.name.slice(0, -1) || "x"); continue; }
      entryName(e.name);
      const base = e.name.split("/").pop(), low = e.name.toLowerCase();
      if (/(^|\/)__macosx\//.test(low) || /^(\.ds_store|thumbs\.db)$/.test(base.toLowerCase()) || base.startsWith("._")) continue; // OS metadata, never stored
      if (base.toLowerCase() === "comicinfo.xml") continue; // read by some readers, ignored here (the form is the source of metadata)
      const k = low; if (seen.has(k)) rej(422, "the archive has two entries with the same name");
      seen.add(k);
      const ext = EXT_OK[(base.split(".").pop() || "").toLowerCase()];
      if (!ext || !base.includes(".")) rej(422, 'the archive contains a file that is not an image ("' + clean(base, 60) + '"); only PNG, JPEG, WebP, GIF and AVIF pages are accepted');
      pages.push({ name: e.name, e, ext });
    }
    if (!pages.length) rej(422, "the archive contains no images");
    if (pages.length > MAX_PAGES) rej(422, "too many pages (limit " + MAX_PAGES + ")");
    pages.sort((a, b) => natural(a.name, b.name));
    return pages.map((p) => {
      const data = p.e.extract(), im = image(data);
      if (im.ext !== p.ext) rej(422, 'an entry\'s file type does not match its content ("' + clean(p.name.split("/").pop(), 60) + '")');
      return { ext: im.ext, data };
    });
  }
  function save(m, pages) { // write to a temp dir, then rename: a release is either complete or absent
    const tmp = path.join(root, ".tmp-" + m.id), fin = releaseDir(m.id);
    try {
      fs.mkdirSync(root, { recursive: true });
      fs.mkdirSync(tmp);
      m.files = pages.map((p, i) => String(i + 1).padStart(4, "0") + "." + p.ext);
      pages.forEach((p, i) => fs.writeFileSync(path.join(tmp, m.files[i]), p.data, { mode: 0o600 }));
      fs.writeFileSync(path.join(tmp, "meta.json"), JSON.stringify(m), { mode: 0o600 });
      fs.renameSync(tmp, fin);
    } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e; }
  }
  const writeMeta = (m) => { const d = releaseDir(m.id), t = path.join(d, "meta.tmp"); fs.writeFileSync(t, JSON.stringify(m), { mode: 0o600 }); fs.renameSync(t, path.join(d, "meta.json")); };

  async function handle(req, res, url, ip) {
    const sub = url.pathname.slice("/api/uploads".length) || "/";
    try {
      let g;
      if (req.method === "GET" && sub === "/titles") {
        const m = new Map(); for (const r of index.values()) { const e = m.get(r.al) || m.set(r.al, { al: r.al, title: r.title, count: 0 }).get(r.al); e.count++; }
        return json(res, 200, { admin, titles: [...m.values()] });
      }
      if (req.method === "GET" && (g = /^\/titles\/(\d{1,10})\/releases$/.exec(sub))) return json(res, 200, { releases: [...index.values()].filter((r) => r.al === +g[1]).map(pub) });
      if (req.method === "GET" && (g = /^\/releases\/([0-9a-f]{16})$/.exec(sub))) { const m = index.get(g[1]); return m ? json(res, 200, pub(m)) : json(res, 404, { error: "not found" }); }
      if (req.method === "GET" && (g = /^\/pages\/([0-9a-f]{16})\/(\d{1,4})$/.exec(sub))) {
        const m = index.get(g[1]), n = +g[2], f = m && n >= 1 && n <= m.pages ? m.files[n - 1] : null;
        if (!f || !/^\d{4}\.(png|jpg|webp|gif|avif)$/.test(f)) return json(res, 404, { error: "not found" });
        let body; try { body = fs.readFileSync(path.join(releaseDir(m.id), f)); } catch (_) { return json(res, 404, { error: "not found" }); }
        res.writeHead(200, { "Content-Type": TYPES[f.split(".")[1]], "Content-Length": body.length, "Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" });
        return void res.end(body);
      }
      if (req.method === "GET" && sub === "/session") return authed(req, res, ip) ? json(res, 200, { ok: true, releases: index.size }) : undefined;
      if (req.method === "GET" && sub === "/releases") return authed(req, res, ip) ? json(res, 200, { releases: [...index.values()].sort((a, b) => b.createdAt - a.createdAt).map(pub) }) : undefined;
      if (req.method === "POST" && sub === "/releases") {
        if (!authed(req, res, ip)) return;
        if (index.size >= MAX_RELEASES) rej(507, "storage limit reached");
        if (busy) rej(429, "another upload is being processed; try again in a moment");
        busy = true;
        try {
          const q = url.searchParams, m = meta({ al: q.get("al"), title: q.get("title"), ch: q.get("ch"), vol: q.get("vol"), lang: q.get("lang"), group: q.get("group"), name: q.get("name") });
          m.group = m.group || ""; m.vol = m.vol || null; m.name = m.name || "";
          const ct = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
          if (!/^(application\/(zip|x-zip-compressed|x-cbz|vnd\.comicbook\+zip|octet-stream))$/.test(ct)) rej(415, "send the archive as application/zip or application/octet-stream");
          const d = dupOf(m); if (d) rej(409, "this release already exists (same title, chapter, volume, language and group): edit or delete " + d.id + " instead");
          const buf = await readBody(req, MAX_ARCHIVE), pages = build(buf);
          m.id = crypto.randomBytes(8).toString("hex"); m.pages = pages.length; m.createdAt = m.updatedAt = Date.now();
          save(m, pages); index.set(m.id, m);
          log("upload", m.id, "al", m.al, "ch", m.ch, m.lang, pages.length + " pages");
          return json(res, 201, pub(m));
        } finally { busy = false; }
      }
      if (req.method === "PATCH" && (g = /^\/releases\/([0-9a-f]{16})$/.exec(sub))) {
        if (!authed(req, res, ip)) return;
        const cur = index.get(g[1]); if (!cur) rej(404, "not found");
        let b; try { b = JSON.parse((await readBody(req, 16384)).toString("utf8")); } catch (e) { if (e instanceof Reject) throw e; rej(400, "bad JSON"); }
        if (!b || typeof b !== "object" || Array.isArray(b)) rej(400, "bad JSON");
        const next = { ...cur, ...meta({ al: b.al, title: b.title, ch: b.ch, vol: b.vol, lang: b.lang, group: b.group, name: b.name }, cur) };
        const d = dupOf(next, cur.id); if (d) rej(409, "another release already has these details: " + d.id);
        next.updatedAt = Date.now(); writeMeta(next); index.set(next.id, next);
        return json(res, 200, pub(next));
      }
      if (req.method === "DELETE" && (g = /^\/releases\/([0-9a-f]{16})$/.exec(sub))) {
        if (!authed(req, res, ip)) return;
        const cur = index.get(g[1]); if (!cur) rej(404, "not found");
        index.delete(cur.id); fs.rmSync(releaseDir(cur.id), { recursive: true, force: true }); log("upload deleted", cur.id);
        res.writeHead(204, { "Cache-Control": "no-store" }); return void res.end();
      }
      return json(res, 404, { error: "not found" });
    } catch (e) { return err(res, e); }
  }
  return { admin, handle, count: () => index.size };
}
