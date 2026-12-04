/* js/providers/mangadex.js — MangaDex chapter provider adapter (registered with registerProvider). */
// ---- MangaDex adapter (documented public REST API, https://api.mangadex.org/docs/) ----
registerProvider({
  id: "md",
  name: "MangaDex",
  priority: 10,
  enabled: true,
  status: "active",
  gap: 280,
  langs: "all",
  caps: { search: true, chapters: true, pages: true },
  hosts: ["mangadex.org", "mangadex.network"],
  docs: "https://api.mangadex.org/docs/",
  resolve: (x, pri) => mdId(x, pri), // matched by the AniList id MangaDex stores on the entry, never by title alone
  async chapters(x, md) {
    // Complete chapter retrieval. MangaDex pages the feed (limit <= 500) and refuses offset + limit > 10000, so:
    //  * every page is followed until the reported total is reached;
    //  * when a title has more than 10000 records across all languages (popular titles with many scanlations) the feed is read PER LANGUAGE,
    //    so no language is cut off. Reading newest-first and stopping at the cap is what used to drop Chapter 1;
    //  * a single language that is still above the cap is read from BOTH ends (newest-first and oldest-first), so the oldest chapters are never lost;
    //  * a page that fails is flagged (diag.incomplete); the title page then re-fetches by itself and never reports "no chapters".
    // Link-out chapters (externalUrl, shown as "Unavailable") are a separate request: includeExternalUrl is a filter, not an "also include" switch.
    const lim = 250, CAP = 10000;
    let partial = false, incomplete = false, extFailed = false;
    const langs = Array.isArray(x.mdLangs) && x.mdLangs.length ? x.mdLangs : null;
    const rows = (j) => (j && Array.isArray(j.data) ? j.data : []);
    const page = (ext, lg, order, off) =>
      mdGet(
        "/manga/" + md + "/feed",
        Object.assign(
          {
            "order[chapter]": order,
            limit: lim,
            offset: off,
            "includes[]": ["scanlation_group"],
            "contentRating[]": MD_RATING,
            includeExternalUrl: ext,
          },
          lg ? { "translatedLanguage[]": [lg] } : {},
        ),
        { ttl: 3e5, pri: 0 },
      );
    const stream = async (ext, lg) => {
      const j0 = await page(ext, lg, "desc", 0); // a failure here fails the stream (mdGet already retried with backoff)
      let raw = rows(j0);
      const total = +j0.total || 0;
      if (raw.length < lim) return raw;
      if (!total) {
        // no total reported: follow pages until a short one
        for (let o = lim; o < CAP; o += lim) {
          let j;
          try { j = await page(ext, lg, "desc", o); } catch (e) { partial = true; incomplete = true; break; }
          const d = rows(j);
          raw = raw.concat(d);
          if (d.length < lim) break;
          if (o + lim >= CAP) partial = true;
        }
        return raw;
      }
      const jobs = [];
      for (let o = lim; o < Math.min(total, CAP); o += lim) jobs.push(["desc", o]);
      if (total > CAP) {
        for (let o = 0; o < Math.min(total - CAP, CAP); o += lim) jobs.push(["asc", o]);
        if (total > 2 * CAP) partial = true; // more than both ends can reach: the middle is not listed
      }
      const res = await Promise.allSettled(jobs.map((jb) => page(ext, lg, jb[0], jb[1])));
      res.forEach((r) => {
        if (r.status === "fulfilled") raw = raw.concat(rows(r.value));
        else { partial = true; incomplete = true; }
      });
      return raw;
    };
    const probe = await page(0, null, "desc", 0); // throws on failure: the provider is reported as failed, not as "no chapters"
    const split = !!langs && (+probe.total || 0) > CAP;
    const hostedR = await Promise.allSettled(split ? langs.map((lg) => stream(0, lg)) : [stream(0, null)]);
    if (hostedR.every((r) => r.status === "rejected")) throw hostedR[0].reason;
    let hosted = [];
    hostedR.forEach((r) => {
      if (r.status === "fulfilled") hosted = hosted.concat(r.value);
      else { partial = true; incomplete = true; }
    });
    let linked = [];
    try { linked = await stream(1, null); } catch (e) { extFailed = true; }
    const seen = new Set(),
      raw = hosted
        .concat(linked)
        .filter((m) => m && m.id && !seen.has(m.id) && seen.add(m.id));
    const mapped = raw.map(chMap),
      list = mapped.filter((c) => c && (c.pages > 0 || c.ext));
    return {
      list,
      partial: partial || extFailed,
      diag: {
        raw: raw.length,
        hosted: hosted.length,
        external: mapped.filter((c) => c && !(c.pages > 0) && c.ext).length,
        removed: mapped.filter((c) => !c).length,
        empty: mapped.filter((c) => c && !(c.pages > 0) && !c.ext).length,
        extFailed,
        incomplete: incomplete || extFailed,
      },
    };
  },
  async chapter(pid, x) {
    // a chapter opened by direct link that isn't in any loaded list
    const j = await mdGet(
      "/chapter/" + pid,
      { "includes[]": ["scanlation_group", "manga"] },
      { ttl: 36e5, pri: 0 },
    );
    const c = chMap(j.data);
    if (!c) {
      const er = new Error("Chapter not found");
      er.kind = "missing";
      throw er;
    }
    const mr = ((j.data && j.data.relationships) || []).find(
      (r) => r && r.type === "manga",
    );
    let md = null;
    try {
      md = await mdId(x);
    } catch (_) {}
    if (md && mr && mr.id !== md) {
      const er = new Error("That chapter belongs to a different title");
      er.kind = "missing";
      throw er;
    }
    return c;
  },
  async pages(c, o) {
    const ah = await atHome(c.pid, o && o.fresh),
      ch = ah.chapter || {},
      saver = !!(navigator.connection && navigator.connection.saveData),
      useSaver = saver && (ch.dataSaver || []).length;
    const files = (useSaver ? ch.dataSaver : ch.data) || [],
      mode = useSaver ? "data-saver" : "data";
    return {
      urls: files.map((f) => ah.baseUrl + "/" + mode + "/" + ch.hash + "/" + f),
      saver: !useSaver && (ch.dataSaver || []).length === files.length ? ch.dataSaver.map((f) => ah.baseUrl + "/data-saver/" + ch.hash + "/" + f) : null,
    };
  },
  async recent(x, md, o = {}) {
    // newest chapters of one title (library check, Latest updates top-up); optional adapter capability
    const base = {
      ["order[" + (o.order || "readableAt") + "]"]: "desc",
      limit: o.limit || 12,
      "includes[]": ["scanlation_group"],
      "contentRating[]": MD_RATING,
      includeExternalUrl: 0,
    };
    const get = async (langs) => {
      const j = await mdGet(
        "/manga/" + md + "/feed",
        Object.assign(
          {},
          base,
          langs ? { "translatedLanguage[]": langs } : {},
        ),
        { ttl: LATEST_TTL, pri: o.pri },
      );
      return (Array.isArray(j.data) ? j.data : [])
        .map(chMap)
        .filter((c) => c && c.pages > 0);
    };
    const langs = o.lang ? [].concat(o.lang) : null;
    let list = await get(langs);
    if (!list.length && langs && o.fallbackAll) list = await get(null);
    return list;
  },
  report: (url, ok, bytes, ms) => reportImg(url, ok, bytes, ms),
});
