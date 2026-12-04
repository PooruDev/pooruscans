/* js/providers/uploads.js — Authorized uploads provider adapter (chapters uploaded through the management screen; served by server.mjs). */
// ---- Pooru uploads adapter: chapters an authorized user uploaded as ZIP/CBZ (see server/uploads.mjs) ----
// An upload is tied to a title by its AniList id, chosen by the uploader from the catalog, so matching here is an exact id comparison and never a guess.
// Releases come from the server as metadata only; page images are same-origin URLs on /api/uploads/pages/<release>/<n>, in the order the archive was stored.
// Served by server.mjs (window.POORU_UPLOADS, local files) or by the Cloudflare Worker (POORU_PROXY + "/uploads", R2 + D1). Same routes either way.
// Release lists and page images are same-site paths locally and absolute Worker URLs when deployed; only that one configured base URL is ever used.
(() => {
  const C = window.POORU_UPLOADS && typeof window.POORU_UPLOADS === "object" ? window.POORU_UPLOADS : null,
    API = (C && cfgUrl(C.api)) || (PROXY ? PROXY + "/uploads" : "");
  if (!/^(?:\/[\w/-]*|https?:\/\/[\w.-]+(?::\d{1,5})?(?:\/[\w/-]*)?)$/.test(API)) return;
  const PAGE_URL = new RegExp("^" + API.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "/pages/[0-9a-f]{16}/[1-9]\\d{0,3}$");
  const bad = (m) => Object.assign(new Error("Uploads: " + m), { kind: "invalid" });
  const get = (path, pri) => pfetch("up", API + path, { headers: { Accept: "application/json" } }, { pri });
  const map = (r) => ({
    id: "up:" + r.id,
    pv: "up",
    pid: r.id,
    lang: String(r.lang || "").toLowerCase(),
    ch: r.ch != null && r.ch !== "" ? String(r.ch) : null,
    vol: r.vol || null,
    title: r.name || "",
    at: new Date(r.createdAt || 0).toISOString(),
    ts: +r.createdAt || 0,
    pages: +r.pages || 0,
    ext: "",
    groups: r.group ? [{ id: "up:" + r.group, name: r.group }] : [],
    group: r.group || "",
  });
  let off = false; // the server has no uploads route at all (an older Worker): stop asking, never report it as a failing source
  const memo = new Map(); // al -> { t, list }: resolve() and chapters() of one title load share a single request
  const releases = async (al, pri, fresh) => {
    const m = memo.get(al);
    if (m && !fresh && Date.now() - m.t < 8000) return m.list;
    let j;
    try { j = await get("/titles/" + encodeURIComponent(al) + "/releases", pri); }
    catch (e) { if (e.status === 404) off = true; throw e; }
    if (!j || !Array.isArray(j.releases)) throw bad("unexpected answer");
    memo.set(al, { t: Date.now(), list: j.releases });
    return j.releases;
  };
  registerProvider({
    id: "up",
    name: "Pooru uploads",
    priority: 3, // chapters the site's own staff uploaded are preferred when present; other sources stay selectable as alternative releases
    enabled: true,
    status: "active",
    gap: 50,
    langs: "all",
    local: true, // same-origin images: no part in the MangaDex direct-vs-proxy route choice
    caps: { search: false, chapters: true, pages: true },
    hosts: [],
    urlOk: (u) => typeof u === "string" && PAGE_URL.test(u),
    docs: "",
    async resolve(x, pri) {
      if (off) return null;
      return (await releases(String(x.id), pri, true)).length ? String(x.id) : null; // exact AniList id of the title the release was uploaded for
    },
    async chapters(x, al) {
      const list = (await releases(al, 0)).map(map).filter((c) => c.pages > 0);
      return { list, partial: false, diag: { raw: list.length, hosted: list.length, external: 0, removed: 0, empty: 0, incomplete: false } };
    },
    async pages(c) {
      const j = await get("/releases/" + encodeURIComponent(c.pid), 0);
      if (!j || !(j.pages > 0)) throw bad("release has no pages");
      return { urls: Array.from({ length: j.pages }, (_, i) => API + "/pages/" + c.pid + "/" + (i + 1)) };
    },
    async recent(x, al, o = {}) {
      const all = (await releases(al, o.pri, true)).map(map).filter((c) => c.pages > 0),
        langs = o.lang ? [].concat(o.lang).map((l) => String(l).toLowerCase()) : null,
        mine = langs ? all.filter((c) => langs.includes(c.lang)) : all,
        pick = !mine.length && langs && o.fallbackAll ? all : mine;
      return pick.sort((a, b) => (chNum(b.ch) || 0) - (chNum(a.ch) || 0) || b.ts - a.ts).slice(0, o.limit || 12);
    },
  });
})();
