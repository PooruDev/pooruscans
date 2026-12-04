/* js/pages/latest-updates.js — Home Latest updates: MangaDex feed model, AniList linking and pager. */
// ---- Home "Latest updates": newest Korean titles on MangaDex, enriched with AniList metadata --------
async function alMedia(ids, pri) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50),
      vars = { ids: chunk, n: chunk.length };
    let d;
    try {
      d = await alQuery(Q_IDS, vars, { ttl: 3e5, persist: true, pri });
    } catch (e) {
      if (e.kind === "graphql" || e.status === 400)
        d = await alQuery(Q_IDS_LITE, vars, { ttl: 3e5, persist: true, pri });
      else throw e;
    } // retry without relations if AniList rejects the heavier query
    const media = d && d.Page && d.Page.media;
    if (!Array.isArray(media)) {
      const er = new Error("AniList sent an unexpected response");
      er.kind = "invalid";
      throw er;
    }
    media.forEach((m) => {
      const x = upsert(m);
      if (x) out.push(x);
    });
  }
  return out;
}
const mdName = (m) => {
  const t = (m && m.attributes && m.attributes.title) || {};
  return t.en || Object.values(t)[0] || "";
};
// Every title MangaDex knows for an entry, English ones first (they search best), without duplicates
const mdNames = (m) => {
  const a = (m && m.attributes) || {};
  return [
    ...new Set(
      [
        mdName(m),
        ...(a.altTitles || []).map((o) => o && o.en),
        ...mdTitles(m),
      ].filter((v) => typeof v === "string" && v.trim()),
    ),
  ];
};
// Latest updates model. Source of truth for "what updated" is the MangaDex chapter feed (newest readableAt first, Korean + Chinese titles, English chapters).
// Chapters are grouped by title, titles are matched to AniList (by the id MangaDex stores, or by exact title), and AniList supplies title/cover/metadata.
// The feed is read 100 chapters at a time (offset paging) only as far as the page being viewed needs, so page N+1 is fetched on demand and prefetched in the background.
const PER_PAGE = 10,
  CH_LIMIT = 100,
  MD_MAX_OFFSET = 9900,
  LATEST_TTL = 3e5,
  TOPUP_MAX = 10;
let lu = null; // the model currently shown: { offset, done, ids (AniList ids, newest first), byAl, mdAl, live, chain }
const luNew = () => ({
  offset: 0,
  done: false,
  ids: [],
  byAl: new Map(),
  mdAl: new Map(),
  live: false,
  chain: null,
});
const luD = () => ({
  batches: 0,
  chapters: 0,
  searched: 0,
  matched: 0,
  unmatched: 0,
  searchIncomplete: 0,
  noNames: 0,
  noMeta: 0,
  err: "",
});
const luMerge = (a, b) => {
  const seen = new Set();
  return [...(a || []), ...(b || [])]
    .filter((c) => c && !seen.has(luKey(c)) && seen.add(luKey(c)))
    .sort((p, q) => q.ts - p.ts);
}; // unique chapters, newest publication first
const luKey = (c) =>
  (c.lang || "") + "|" + (chNum(c.ch) ?? c.ch ?? c.id) + "|" + grpKey(c); // one entry per release; the same release held by two providers collapses
const luTop = (list) => {
  const pl = dlang() || prefLang(),
    best = new Map();
  list.forEach((c) => {
    const k = chNum(c.ch) ?? c.ch ?? c.id,
      o = best.get(k);
    if (!o || (c.lang === pl && o.lang !== pl)) best.set(k, c);
  });
  return [...best.values()].sort((a, b) => b.ts - a.ts).slice(0, 3);
}; // newest chapters; for one chapter number the reader's language wins, other languages still appear when they are the newest
const luNewest = (m, id) => {
  const e = m.byAl.get(id);
  return e && e.chs[0] ? e.chs[0].ts : 0;
};
function luApply(m, ids) {
  ids.forEach((id) => {
    const e = m.byAl.get(id),
      x = ti(id);
    if (!e || !x) return;
    const c0 = cent("md:map:" + id),
      cover =
        e.cover || (c0 && c0.v && c0.v.md === e.md && c0.v.cover) || null;
    cset("md:map:" + id, { md: e.md, cover }, true);
    applyMap(x, { md: e.md, cover });
    x.lch = luTop(luMerge(e.chs, x.lch));
    x.lts = x.lch[0] ? x.lch[0].ts : 0;
  });
}
// Which AniList title is a MangaDex entry? Identity is never guessed. In order of trust:
//   1. the AniList id MangaDex stores on the entry (links.al); handled by the caller;
//   2. the MyAnimeList id MangaDex stores (links.mal), looked up through AniList's idMal;
//   3. an exact title match against ANY title of the entry (main and alternative), only among AniList entries from the entry's own country
//      (ko -> KR, zh -> CN/TW/HK), with the release year as the tie-break. A match that is still ambiguous is skipped rather than picked.
const Q_MAL = `query($ids:[Int],$n:Int){Page(page:1,perPage:$n){media(idMal_in:$ids,type:MANGA){id idMal}}}`;
const Q_MATCH = `query($q:String){Page(page:1,perPage:10){media(search:$q,type:MANGA,format_not:NOVEL,isAdult:false,sort:SEARCH_MATCH){id title{romaji english native} synonyms countryOfOrigin startDate{year}}}}`;
const LU_COUNTRY = { ko: ["KR"], zh: ["CN", "TW", "HK"] },
  LU_SEARCH_MAX = 12; // AniList title searches per feed batch (requests are spaced 2.1 s apart)
function luPick(r, hits) {
  const want = new Set((r.names || []).map(normT).filter(Boolean)), // never contains "", so an empty key can't match
    cc = LU_COUNTRY[String(r.lang || "").split("-")[0]];
  let ok = (hits || []).filter(
    (k) =>
      k &&
      k.id &&
      (!cc || !k.countryOfOrigin || cc.includes(k.countryOfOrigin)) &&
      titleVariants(k).some((n) => want.has(normT(n))),
  );
  if (ok.length > 1 && r.year) {
    const y = ok.filter((k) => k.startDate && k.startDate.year === r.year);
    if (y.length) ok = y;
  }
  return ok.length === 1 ? ok[0] : null;
}
async function luLink(m, list, d) {
  const todo = list.filter((r) => !r.al && !m.mdAl.has(r.md)),
    stop = () => pdown("al"),
    found = (r, id) => {
      r.al = id;
      m.mdAl.set(r.md, id);
      d.matched++;
    };
  d.searched += todo.length;
  const mal = todo.filter((r) => r.mal);
  if (mal.length && !stop()) {
    const ids = [...new Set(mal.map((r) => r.mal))],
      by = new Map();
    try {
      for (let i = 0; i < ids.length && !stop(); i += 50) {
        const chunk = ids.slice(i, i + 50),
          q = await alQuery(Q_MAL, { ids: chunk, n: chunk.length }, { ttl: 864e5, persist: true, pri: 0 });
        ((q && q.Page && q.Page.media) || [])
          .filter((k) => k && k.id && k.idMal)
          .forEach((k) => by.set(+k.idMal, +k.id));
      }
    } catch (e) {
      warnFail("lumal", "MyAnimeList id lookup failed:", e);
    }
    mal.forEach((r) => {
      if (by.has(r.mal)) found(r, by.get(r.mal));
    });
  }
  let budget = LU_SEARCH_MAX;
  const candidates = new Map(),
    attempted = new Map(),
    failed = new Set();
  todo.forEach((r) => {
    const seen = new Set();
    candidates.set(
      r,
      r.names.filter((n) => {
        const key = normT(n);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      }),
    );
    attempted.set(r, 0);
  });
  for (let i = 0; budget > 0 && !stop(); i++) {
    const batch = todo.filter((r) => !r.al && candidates.get(r)[i]);
    if (!batch.length) break;
    const res = await inBatches(
      batch,
      2,
      async (r) => {
        if (budget <= 0 || stop()) return;
        budget--;
        attempted.set(r, attempted.get(r) + 1);
        try {
          const q = await alQuery(
              Q_MATCH,
              { q: candidates.get(r)[i] },
              { ttl: 864e5, persist: true, pri: 0 },
            ),
            hit = luPick(r, q && q.Page && q.Page.media);
          if (hit) found(r, +hit.id);
        } catch (e) {
          failed.add(r);
          throw e;
        }
      },
      stop,
    );
    res.forEach((x) => {
      if (x.status === "rejected")
        warnFail("luname", "A title could not be matched:", x.reason);
    });
  }
  todo.forEach((r) => {
    if (r.al) return;
    const names = candidates.get(r);
    if (!names.length) d.noNames++;
    else if (failed.has(r) || attempted.get(r) < names.length)
      d.searchIncomplete++;
    else m.mdAl.set(r.md, 0);
  });
}
async function luBatch(m, d) {
  const j = await mdGet(
    "/chapter",
    {
      limit: CH_LIMIT,
      offset: m.offset,
      ...luLang(),
      "originalLanguage[]": ["ko", "zh"],
      "contentRating[]": MD_RATING,
      "order[readableAt]": "desc",
      "includes[]": ["manga", "scanlation_group"],
      includeExternalUrl: 0,
    },
    { ttl: LATEST_TTL, pri: -1 },
  );
  const data = Array.isArray(j.data) ? j.data : [];
  d.batches++;
  d.chapters += data.length;
  m.offset += data.length;
  if (data.length < CH_LIMIT || m.offset > MD_MAX_OFFSET) m.done = true;
  const horizon = Date.now() + 36e5,
    rows = new Map(); // chapters dated in the future are ignored
  data.forEach((c) => {
    const mr = (c.relationships || []).find(
        (r) => r && r.type === "manga",
      ),
      ch = chMap(c);
    if (!mr || !ch || !ch.ts || ch.ts > horizon || !(ch.pages > 0))
      return;
    let t = rows.get(mr.id);
    if (!t) {
      t = {
        md: mr.id,
        al: +mdLinks(mr).al || 0,
        mal: +mdLinks(mr).mal || 0,
        name: mdName(mr),
        names: mdNames(mr),
        lang: (mr.attributes && mr.attributes.originalLanguage) || "",
        year: +(mr.attributes && mr.attributes.year) || 0,
        chs: [],
      };
      rows.set(mr.id, t);
    }
    t.chs.push(ch);
  });
  const list = [...rows.values()];
  // Titles MangaDex hasn't linked to AniList are identified by id or by exact title, never guessed (see luLink)
  await luLink(m, list, d);
  const fresh = [],
    touched = new Set();
  list.forEach((r) => {
    // one entry per AniList title, in order of its newest chapter
    const al = r.al || m.mdAl.get(r.md) || 0;
    if (!al) {
      d.unmatched++;
      return;
    }
    m.mdAl.set(r.md, al);
    touched.add(al);
    const e = m.byAl.get(al);
    if (e) e.chs = luMerge(e.chs, r.chs);
    else {
      m.byAl.set(al, { al, md: r.md, chs: luMerge(r.chs), cover: null });
      m.ids.push(al);
      fresh.push(al);
    }
  });
  // Only the 50 newest titles are needed to draw the first pages (one AniList request). The rest wait, hidden, and are
  // fetched behind them: they are older, so they sort after. Nothing is shown without real AniList data.
  const defer = fresh.splice(50);
  defer.forEach((id) => {
    const i = m.ids.indexOf(id);
    if (i >= 0) m.ids.splice(i, 1);
    touched.delete(id);
  });
  (m.rest = m.rest || []).push(...defer);
  if (fresh.length) await luMeta(m, fresh, touched, d, -1, false);
  if (m.live) luApply(m, [...touched]);
}
async function luMeta(m, fresh, touched, d, pri, keepOnFail) {
  const drop = (ids) =>
    ids.forEach((id) => {
      m.byAl.delete(id);
      touched.delete(id);
      const i = m.ids.indexOf(id);
      if (i >= 0) m.ids.splice(i, 1);
    });
  try {
    const got = new Set((await alMedia(fresh, pri)).map((x) => x.id));
    const miss = fresh.filter((id) => !got.has(id));
    d.noMeta += miss.length;
    drop(miss);
  } catch (e) {
    if (!keepOnFail) drop(fresh);
    throw e;
  }
  const keep = fresh.filter((id) => m.byAl.has(id)); // MangaDex covers: a fallback if an AniList cover is dead
  keep.forEach((id) => {
    if (!m.ids.includes(id)) m.ids.push(id);
  });
  try {
    const cj = await mdGet(
      "/cover",
      {
        "manga[]": keep.map((id) => m.byAl.get(id).md),
        limit: 100,
        "order[volume]": "desc",
      },
      { ttl: 864e5, pri: 1 },
    );
    (Array.isArray(cj.data) ? cj.data : []).forEach((cv) => {
      const mr = (cv.relationships || []).find(
          (r) => r && r.type === "manga",
        ),
        e =
          mr &&
          keep.map((id) => m.byAl.get(id)).find((k) => k.md === mr.id);
      if (e && !e.cover && cv.attributes && cv.attributes.fileName)
        e.cover = cv.attributes.fileName;
    });
  } catch (e) {
    warnFail("covers", "MangaDex covers unavailable:", e);
  }
}
async function luDrainOne(m, d) {
  const ids = m.rest.splice(0, 50),
    touched = new Set(ids);
  try {
    await luMeta(m, ids, touched, d, 1, true);
  } catch (e) {
    m.rest.unshift(...ids); // nothing is lost: they are fetched again later
    throw e;
  }
  if (m.live) {
    m.ids.sort((a, b) => luNewest(m, b) - luNewest(m, a));
    luApply(m, [...touched]);
  }
}
async function luFillInner(m, need, d) {
  let guard = 0;
  while (m.ids.length < need && guard++ < 10) {
    if (m.rest && m.rest.length) await luDrainOne(m, d);
    else if (!m.done) await luBatch(m, d);
    else break;
  }
}
function luFill(m, need, d) {
  const run = () => luFillInner(m, need, d || luD());
  m.chain = (m.chain || Promise.resolve()).then(run, run);
  return m.chain;
} // serialized per model, so two page loads never read the same offset twice
async function loadLatest(force) {
  const f = feeds.latest;
  if (
    f.busy ||
    (!force && lu && f.ids.length && Date.now() - f.at < LATEST_TTL)
  )
    return;
  if (force)
    [...cmem.keys()]
      .filter((k) => k.startsWith("md:chapter:"))
      .forEach((k) => cmem.delete(k)); // a manual refresh always asks MangaDex again
  f.busy = true;
  f.err = false;
  later();
  const d = luD(),
    nm = luNew(),
    need = Math.max(1, f.page) * PER_PAGE; // the visible page first; luAfter() prefetches the next one in the background
  try {
    await luFill(nm, need, d);
  } catch (e) {
    d.err = (e && e.message) || "";
    warnFail("latest", "Latest updates failed to load:", e);
    healSet("latest", () => loadLatest(true)); // retried automatically with backoff
  }
  // A failed refresh never replaces data that is already on screen
  if (
    nm.ids.length &&
    (!lu || nm.ids.length >= Math.min(lu.ids.length, need))
  ) {
    nm.ids.sort((a, b) => luNewest(nm, b) - luNewest(nm, a)); // newest real publication timestamp first
    luApply(nm, nm.ids);
    nm.live = true;
    lu = nm;
    f.ids = nm.ids;
    f.at = Date.now();
    const last = Math.max(1, Math.ceil(f.ids.length / PER_PAGE));
    if (f.page > last) f.page = last;
    if (!d.err) healOk("latest");
  } else if (!f.ids.length) {
    f.err = true;
    if (!d.err) healSet("latest", () => loadLatest(true)); // came back empty without an error: ask again soon, never present it as final
  }
  f.diag =
    `MangaDex returned ${d.chapters} recent chapters in ${d.batches} request${d.batches === 1 ? "" : "s"}; ${nm.ids.length} titles matched to AniList` +
    (d.searched
      ? ` (${d.matched} of ${d.searched} unlinked matched by MyAnimeList id or exact title)`
      : "") +
    (d.unmatched ? `, ${d.unmatched} skipped without a match` : "") +
    (d.searchIncomplete
      ? `, ${d.searchIncomplete} title lookups incomplete (search limit or lookup error)`
      : "") +
    (d.noNames
      ? `, ${d.noNames} had no MangaDex title metadata`
      : "") +
    (d.noMeta
      ? `, ${d.noMeta} matched AniList ids had no metadata`
      : "") +
    (d.err ? ` (${d.err})` : "") +
    ".";
  console.info("Latest updates:", f.diag);
  f.busy = false;
  later();
  luAfter();
}
// Extra chapters for titles on the visible page that only had 1–2 recent chapters in the feed window (newest first, by publication time)
async function luTopup(x) {
  // newest chapters of one title from every enabled provider that can list recent chapters
  x.topAt = Date.now();
  const provs = activeProviders().filter((p) => p.recent),
    lg = dlang() ? [dlang()] : null;
  const res = await Promise.allSettled(
    provs.map(async (p) => {
      const ref = await p.resolve(x, 1);
      return ref
        ? p.recent(x, ref, { lang: lg, order: "readableAt", limit: 6, pri: 1 })
        : [];
    }),
  );
  if (provs.length && res.every((r) => r.status === "rejected"))
    throw res[0].reason;
  const horizon = Date.now() + 36e5,
    list = mergeChapters(
      res.flatMap((r) => (r.status === "fulfilled" ? r.value : [])),
      srcCtx(),
    ).filter((c) => c.ts && c.ts <= horizon && c.pages > 0);
  x.lch = luTop(luMerge(x.lch, list));
  x.lts = x.lch[0] ? x.lch[0].ts : 0;
}
async function luAfter() {
  const f = feeds.latest,
    m = lu;
  if (!m || m !== lu) return;
  const need = (f.page + 1) * PER_PAGE;
  if (!m.done && m.ids.length < need && !pdown("md") && !pdown("al"))
    luFill(m, need).then(later, (e) =>
      warnFail("lupre", "Next page prefetch failed:", e),
    );
  if (m.rest && m.rest.length && !pdown("al")) {
    const run = async () => {
      const d = luD();
      while (m.rest.length && !pdown("al")) await luDrainOne(m, d);
    };
    m.chain = (m.chain || Promise.resolve()).then(run, run);
    m.chain.then(
      () => {
        healOk("latest-rest");
        later();
      },
      (e) => {
        warnFail("lurest", "More latest titles failed to load:", e);
        healSet("latest-rest", () => luAfter());
      },
    );
  }
  const rows = f.ids
    .slice((f.page - 1) * PER_PAGE, f.page * PER_PAGE)
    .map(ti)
    .filter(
      (x) =>
        x &&
        x.lch &&
        x.lch.length < 3 &&
        !(x.topAt && Date.now() - x.topAt < LATEST_TTL),
    )
    .slice(0, TOPUP_MAX);
  const res = await inBatches(rows, 3, luTopup, () => pdown("md"), later);
  res.forEach((r) => {
    if (r.status === "rejected")
      warnFail(
        "latestch",
        "A title's chapter list failed to load:",
        r.reason,
      );
  });
}
function pageList(cur, total) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const s = new Set([1, total, cur - 1, cur, cur + 1]);
  if (cur <= 3) [2, 3, 4].forEach((v) => s.add(v));
  if (cur >= total - 2)
    [total - 3, total - 2, total - 1].forEach((v) => s.add(v));
  const a = [...s]
      .filter((v) => v >= 1 && v <= total)
      .sort((x, y) => x - y),
    out = [];
  a.forEach((v, i) => {
    if (i && v - a[i - 1] > 1) out.push("…");
    out.push(v);
  });
  return out;
}
function renderPager() {
  const nav = $("#luPager");
  if (!nav) return;
  let n = 0,
    cur = 1,
    loaded = 1,
    more = false,
    busy = false; // Home pages the Latest updates feed; Explore pages the filtered results (10 per page)
  if (view === "Home") {
    const f = feeds.latest;
    n = f.ids.length;
    loaded = Math.ceil(n / PER_PAGE);
    cur = f.page;
    more = !!lu && !lu.done;
    busy = !!f.paging;
  } else if (view === "Explore") {
    n = EX.ids.length;
    loaded = EX.last;
    cur = EX.page;
    busy = EX.busy;
  }
  if (!n) {
    nav.hidden = true;
    nav.innerHTML = "";
    return;
  }
  const arrow = (to, off, label, html) =>
    `<button class="pg pg-nav" type="button" data-pg="${to}"${off ? " disabled" : ""} aria-label="${label}">${html}</button>`;
  nav.hidden = false;
  nav.setAttribute("aria-busy", busy);
  nav.innerHTML =
    arrow(
      cur - 1,
      cur <= 1 || busy,
      "Previous page",
      "← <span>Previous</span>",
    ) +
    pageList(cur, loaded)
      .map((v) =>
        v === "…"
          ? `<span class="pg-gap" aria-hidden="true">…</span>`
          : `<button class="pg${v === cur ? " on" : ""}" type="button" data-pg="${v}"${busy ? " disabled" : ""}${v === cur ? ' aria-current="page"' : ""} aria-label="Page ${v}">${v}</button>`,
      )
      .join("") +
    arrow(
      cur + 1,
      busy || (cur >= loaded && !more),
      "Next page",
      "<span>Next</span> →",
    );
}
async function goPage(n) {
  if (view === "Explore") return exGo(n);
  const f = feeds.latest;
  n = Math.max(1, Math.floor(n));
  if (!(n >= 1) || n === f.page || f.paging) return;
  if (lu && f.ids.length < n * PER_PAGE && !lu.done) {
    // this page isn't loaded yet: read the next slice of the feed first
    f.paging = true;
    renderPager();
    try {
      await luFill(lu, n * PER_PAGE);
    } catch (e) {
      warnFail("lupage", "Couldn't load that page:", e);
      toast("Couldn't load more updates right now");
    }
    f.paging = false;
  }
  const last = Math.max(1, Math.ceil(f.ids.length / PER_PAGE));
  if (n > last) {
    n = last;
    if (n === f.page) toast("No more updates");
  }
  f.page = n;
  refresh();
  const h = $("#mainHead");
  if (h)
    h.scrollIntoView({
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
      block: "start",
    });
  luAfter();
}

