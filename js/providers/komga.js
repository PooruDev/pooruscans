/* js/providers/komga.js — Komga library provider adapter (optional: registered only when server.mjs has a Komga library configured). */
// ---- Komga adapter (documented REST API, https://komga.org/docs/openapi/komga-api), reached through the server-side proxy /api/komga ----
// Komga is not a public catalog: it supplies only what the configured library holds, so a title gets chapters here only if that library has a series for it.
// The browser never sees the Komga address or API key; page images are same-origin URLs on the proxy (no credentials, no other host).
// Matching, never guessed:
//   1. a series whose Komga links include https://anilist.co/manga/<id> IS that title (several linked series are all used);
//   2. otherwise only a series with NO AniList link, by an exact (Unicode-normalised) title or alias, and only when exactly one series qualifies.
//      Two or more candidates are ambiguous: no match, and a console note says how to fix it (add the AniList link in Komga).
// Each Komga book is one chapter, so point POORU_KOMGA_LIBRARIES at chapter-based libraries (a library of volumes would list volumes as chapters).
// Chapter number = the book's metadata number when it is numeric, otherwise none (the position in the series is not a chapter number).
// Language = the series language, else POORU_KOMGA_LANG, else unknown (shown as such, never assumed).
(() => {
  const C = window.POORU_KOMGA && typeof window.POORU_KOMGA === "object" ? window.POORU_KOMGA : null,
    API = C ? cfgUrl(C.api) : "";
  if (!/^\/[\w/-]*$/.test(API)) return; // not configured, or not a same-origin path: the provider is not registered and nothing else changes
  const LIBS = Array.isArray(C.libraries) ? C.libraries.map(String) : [],
    LANG = typeof C.lang === "string" ? C.lang.toLowerCase() : "",
    NAME = typeof C.name === "string" && C.name.trim() ? C.name.trim().slice(0, 40) : "Komga library",
    SIZE = 500, // books / series per request
    MAX_PAGES = 200, // 100 000 records per list: beyond it the list is flagged incomplete, never silently cut
    PAGE_URL = new RegExp("^" + API.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "/books/[A-Za-z0-9_-]+/pages/\\d+/raw$");
  const bad = (m) => Object.assign(new Error("Komga: " + m), { kind: "invalid" });
  const post = (path, body, pri) =>
      pfetch("kg", API + path, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) }, { pri }),
    get = (path, pri) => pfetch("kg", API + path, { headers: { Accept: "application/json" } }, { pri });
  // POST /api/v1/{series|books}/list, every page (page numbers start at 0; a Spring page: content, last, totalPages). A failure after the first page marks the list incomplete.
  async function listAll(path, body, sort, pri) {
    const items = [];
    for (let pg = 0; pg < MAX_PAGES; pg++) {
      let j;
      try {
        j = await post(path + "?page=" + pg + "&size=" + SIZE + "&sort=" + sort, body, pri);
        if (!j || !Array.isArray(j.content)) throw bad("unexpected list answer");
      } catch (e) {
        if (!pg) throw e;
        return { items, incomplete: true };
      }
      items.push(...j.content);
      if (j.last === true || j.content.length < SIZE || (j.totalPages && pg + 1 >= j.totalPages)) return { items, incomplete: false };
    }
    return { items, incomplete: true };
  }
  const info = (s) => {
    const m = s.metadata || {},
      al = new Set();
    (Array.isArray(m.links) ? m.links : []).forEach((l) => {
      const k = /^https?:\/\/(?:www\.)?anilist\.co\/manga\/(\d+)/i.exec((l && l.url) || "");
      if (k) al.add(k[1]);
    });
    return {
      id: String(s.id),
      al,
      lang: String(m.language || "").trim().toLowerCase(),
      names: [m.title, s.name, ...(Array.isArray(m.alternateTitles) ? m.alternateTitles.map((a) => a && a.title) : [])].filter((v) => typeof v === "string" && v.trim()),
    };
  };
  // every series of the allowed libraries; an incomplete list is an error (a missing series must never read as "not in the library")
  const index = (pri) =>
    cachedCall("kg:series", { ttl: 3e5 }, async () => {
      const r = await listAll("/series/list", {}, "metadata.titleSort,asc", pri);
      if (r.incomplete) throw bad("the series list could not be read completely");
      return r.items.filter((s) => s && s.id && !s.deleted && (!LIBS.length || LIBS.includes(String(s.libraryId)))).map(info);
    });
  const cond = (s) => ({ condition: { seriesId: { operator: "is", value: s.id } } });
  const GENERIC = /^(?:chapter|ch\.?|#)?\s*[\d.]+$/i; // "Chapter 12" as a title only repeats the number
  function map(b, s) {
    const m = b.metadata || {},
      md = b.media || {},
      n = chNum(m.number),
      t = String(m.title || "").trim(),
      at = m.releaseDate || b.fileLastModified || b.created || "";
    if (!s.lang && !LANG) warnOnce("kg:lang:" + s.id, "Komga: a series has no language; set POORU_KOMGA_LANG so its chapters appear under a language.");
    return {
      id: "kg:" + b.id,
      pv: "kg",
      pid: String(b.id),
      lang: s.lang || LANG,
      ch: n != null ? String(m.number).trim() : null,
      vol: null,
      title: GENERIC.test(t) || sameT(t, b.name) ? "" : t,
      at,
      ts: Date.parse(at) || 0,
      pages: md.status === "READY" ? +md.pagesCount || 0 : 0, // only analysed, readable books count as readable
      ext: "",
      groups: [],
      group: "",
    };
  }
  registerProvider({
    id: "kg",
    name: NAME,
    priority: 5, // an explicitly configured library is preferred when it has the chapter; MangaDex stays a selectable alternative (PooruSources.setPriority changes it)
    enabled: true,
    status: "active",
    gap: 100,
    langs: "all",
    local: true, // images are same-origin proxy URLs: they never take part in the MangaDex direct-vs-proxy route choice
    caps: { search: true, chapters: true, pages: true },
    hosts: [],
    urlOk: (u) => typeof u === "string" && PAGE_URL.test(u),
    docs: "https://komga.org/docs/openapi/komga-api",
    async resolve(x, pri) {
      const list = await index(pri),
        id = String(x.id),
        linked = list.filter((s) => s.al.has(id));
      if (linked.length) return linked;
      const mine = [...new Set([x.t, ...(x.alts || []), ...(x.altList || [])].filter(Boolean))],
        cand = list.filter((s) => !s.al.size && s.names.some((n) => mine.some((t) => sameT(n, t))));
      if (cand.length === 1) return cand;
      if (cand.length > 1) warnOnce("kg:amb:" + x.id, 'Komga: ' + cand.length + ' series match "' + x.t + '" by title only, so none is used. Add the AniList link (https://anilist.co/manga/' + x.id + ") to the right series in Komga.");
      return null;
    },
    async chapters(x, refs) {
      let incomplete = false;
      const res = await Promise.allSettled(
        refs.map((s) =>
          cachedCall("kg:books:" + s.id, { ttl: 0 }, async () => { // not kept: an incomplete list must never be reused
            const r = await listAll("/books/list", cond(s), "metadata.numberSort,asc", 0);
            return { items: r.items, incomplete: r.incomplete };
          }).then((r) => ({ s, r })),
        ),
      );
      if (res.every((r) => r.status === "rejected")) throw res[0].reason;
      const list = [],
        diag = { raw: 0, hosted: 0, external: 0, removed: 0, empty: 0, incomplete: false };
      res.forEach((r) => {
        if (r.status === "rejected") {
          incomplete = true; // one linked series failed: the others are kept, the list is flagged and re-fetched automatically
          return;
        }
        if (r.value.r.incomplete) incomplete = true;
        r.value.r.items.forEach((b) => {
          if (!b || !b.id) return;
          diag.raw++;
          if (b.deleted) return void diag.removed++;
          const c = map(b, r.value.s);
          if (c.pages > 0) {
            diag.hosted++;
            list.push(c);
          } else diag.empty++; // not analysed yet, unsupported or errored in Komga: not readable here
        });
      });
      diag.incomplete = incomplete;
      return { list, partial: incomplete, diag };
    },
    async pages(c, o) {
      const j = await cachedCall("kg:pages:" + c.pid, { ttl: o && o.fresh ? 0 : 3e5 }, () => get("/books/" + encodeURIComponent(c.pid) + "/pages", 0));
      if (!Array.isArray(j) || !j.length || j.some((p) => !p || !Number.isInteger(p.number) || p.number < 0)) throw bad("no usable page list");
      const pg = j.slice().sort((a, b) => a.number - b.number);
      if (new Set(pg.map((p) => p.number)).size !== pg.length) throw bad("duplicate page numbers");
      // the endpoint is addressed with the page number the list itself reports, so the numbering base is never assumed
      return { urls: pg.map((p) => API + "/books/" + encodeURIComponent(c.pid) + "/pages/" + p.number + "/raw") };
    },
    async recent(x, refs, o = {}) {
      // newest chapters (library check, Latest updates top-up); optional adapter capability
      const n = Math.min(Math.max(+o.limit || 12, 1), 100),
        langs = o.lang ? [].concat(o.lang).map((l) => String(l).toLowerCase()) : null,
        out = [];
      for (const s of refs) {
        const j = await post("/books/list?page=0&size=" + n + "&sort=metadata.numberSort,desc", cond(s), o.pri);
        if (!j || !Array.isArray(j.content)) throw bad("unexpected list answer");
        j.content.forEach((b) => {
          const c = b && b.id && !b.deleted ? map(b, s) : null;
          if (c && c.pages > 0) out.push(c);
        });
      }
      const mine = langs ? out.filter((c) => langs.includes(c.lang)) : out;
      return !mine.length && langs && o.fallbackAll ? out : mine;
    },
  });
})();
