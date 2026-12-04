/* js/catalog/anilist.js — Covers, AniList queries and mapping to site items, catalog feeds and paging. */
// ---- covers -------------------------------------------------------------
// Sources, in order: AniList coverImage (extraLarge/large), then the MangaDex cover when the title is matched there.
// Covers are CSS backgrounds, so a failed image can never show a broken-image icon; titles without a loadable cover get the gradient + initial.
const cssUrl = (u) =>
  "url('" +
  String(u).replace(
    /['"()\\\s]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).padStart(2, "0"),
  ) +
  "')";
const ph = (x) =>
  x.img
    ? ""
    : `<span style="font-weight:700;font-size:44px;color:rgba(255,255,255,.2)">${esc(([...String(x.t || "?")][0] || "?").toUpperCase())}</span>`;
const bg = (x) => (x.img ? cssUrl(x.img) + " center/cover," : "");
let probing = 0;
const probeQ = [];
const probe = (u) =>
  new Promise((ok) => {
    probeQ.push([u, ok]);
    probePump();
  });
function probePump() {
  while (probing < 6 && probeQ.length) {
    const [u, ok] = probeQ.shift(),
      i = new Image();
    probing++;
    let fin = false;
    const end = (v) => {
      if (fin) return;
      fin = true;
      clearTimeout(tm);
      probing--;
      ok(v);
      probePump();
    };
    const tm = setTimeout(() => end(false), 15000);
    i.referrerPolicy = "no-referrer";
    i.onload = () => end(i.naturalWidth > 1);
    i.onerror = () => end(false);
    i.src = u;
  }
}
const WEEK = 6048e5;
async function setCover(x, list) {
  list = [...new Set((list || []).filter((u) => /^https?:\/\//.test(u)))];
  if (!list.length) return;
  x.imgs = list;
  const key = list.join("|");
  if (x.coverKey === key && (x.coverBusy || x.noCover || x.img)) return;
  x.coverKey = key;
  if (x.coverBusy) return;
  x.coverBusy = true;
  x.noCover = false;
  const now = Date.now();
  let marked = false;
  try {
    // A cover that still loads is kept as-is (verified once per session); only a dead one is replaced.
    if (x.img) {
      if (
        !(S.bad[x.img] && now - S.bad[x.img] < WEEK) &&
        (x.imgOk === x.img || (await probe(x.img)))
      ) {
        x.imgOk = x.img;
        return;
      }
      S.bad[x.img] = now;
      marked = true;
      x.img = "";
    }
    for (const u of x.imgs) {
      if (S.bad[u] && now - S.bad[u] < WEEK) continue; // known dead: skip, no request, no console 404
      if (await probe(u)) {
        x.img = u;
        x.imgOk = u;
        if (S.lib[x.id]) S.meta[x.id] = compact(x);
        later();
        if (marked) save();
        return;
      }
      S.bad[u] = now;
      marked = true;
    }
    if (marked) {
      const k = Object.keys(S.bad);
      if (k.length > 300)
        k.sort((a, b) => S.bad[a] - S.bad[b])
          .slice(0, 100)
          .forEach((z) => {
            delete S.bad[z];
          });
      save();
    }
    x.noCover = true;
    later();
  } finally {
    x.coverBusy = false;
  }
}

// ---- mapping: AniList media → the site's existing item shape ---------------
const F =
  "id title{romaji english native} synonyms description genres tags{name isMediaSpoiler} averageScore popularity trending status startDate{year} chapters coverImage{extraLarge large medium} bannerImage siteUrl";
const REL = "relations{edges{relationType node{id format siteUrl}}}";
const LIST_ARGS =
  'type:MANGA,countryOfOrigin:"KR",format:MANGA,isAdult:false';
const Q_LIST = `query($page:Int,$perPage:Int,$sort:[MediaSort],$search:String,$pop:Int){Page(page:$page,perPage:$perPage){pageInfo{hasNextPage}media(${LIST_ARGS},search:$search,sort:$sort,popularity_greater:$pop){${F}}}}`;
const Q_IDS = `query($ids:[Int],$n:Int){Page(page:1,perPage:$n){media(id_in:$ids,type:MANGA){${F} ${REL}}}}`;
const Q_IDS_LITE = `query($ids:[Int],$n:Int){Page(page:1,perPage:$n){media(id_in:$ids,type:MANGA){${F}}}}`;
const Q_SEARCH = `query($q:String,$c:CountryCode){Page(page:1,perPage:6){media(search:$q,type:MANGA,format_not:NOVEL,countryOfOrigin:$c,isAdult:false,sort:SEARCH_MATCH){${F}}}}`;
const Q_DETAIL = `query($id:Int){Media(id:$id,type:MANGA){${F} staff(perPage:8,sort:RELEVANCE){edges{role node{name{full}}}} externalLinks{url site type} relations{edges{relationType node{id type format siteUrl title{romaji english native} coverImage{large medium} averageScore}}} recommendations(perPage:8,sort:RATING_DESC){nodes{mediaRecommendation{id type format title{romaji english native} coverImage{large medium} averageScore}}}}}`;
const AL_STATUS = {
  FINISHED: "completed",
  HIATUS: "hiatus",
  RELEASING: "releasing",
  NOT_YET_RELEASED: "upcoming",
  CANCELLED: "cancelled",
};
const alTitle = (d) => {
  const t = d.title || {};
  return t.english || t.romaji || t.native || "Untitled " + d.id;
};
const titleVariants = (m) => {
  const t = m.title || {};
  return [t.english, t.romaji, t.native, ...(m.synonyms || [])].filter(
    Boolean,
  );
};
// Title key for exact comparisons. Unicode-aware: an ASCII-only key turns every Korean/Japanese/Chinese title into "", and all of those would
// then compare equal to each other (a false match). sameT() additionally refuses to match on an empty key.
const normT = (v) =>
  String(v || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
const sameT = (a, b) => {
  const k = normT(a);
  return !!k && k === normT(b);
};
const plain = (h) =>
  String(h || "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(
      /&(amp|lt|gt|quot|#039);/g,
      (m, k) =>
        ({ amp: "&", lt: "<", gt: ">", quot: '"', "#039": "'" })[k],
    )
    .replace(/\s+/g, " ")
    .trim();
function mkItem(id) {
  return {
    id,
    t: "Title " + id,
    names: "",
    alts: [],
    genre: "Manhwa",
    genres: [],
    year: "–",
    latest: 0,
    rating: null,
    img: "",
    imgs: [],
    links: [],
    desc: "",
    blurb: "",
    status: "",
    c1: "hsl(0 0% " + (16 + (id % 14)) + "%)",
    c2: "#0d0d0d",
  };
}
function compact(x) {
  return {
    t: x.t,
    names: x.names,
    alts: x.alts,
    img: x.img,
    imgs: x.imgs,
    genre: x.genre,
    genres: x.genres,
    year: x.year,
    rating: x.rating,
    latest: x.latest,
    novel: x.novel,
    status: x.status,
    desc: x.desc,
    blurb: x.blurb,
    links: (x.links || []).slice(0, 4),
  };
}
function upsert(d, base) {
  const id = +(d && d.id);
  if (!id) return null;
  let x = byId.get(id);
  if (!x) {
    x = mkItem(id);
    byId.set(id, x);
    T.push(x);
  }
  if (base) Object.assign(x, base);
  if (d.title) {
    x.t = alTitle(d);
    x.names = titleVariants(d).join(" ").toLowerCase();
    x.alts = [d.title.english, d.title.romaji].filter(Boolean);
    x.altList = [...new Set(titleVariants(d))]
      .filter((v) => v !== x.t)
      .slice(0, 8);
  }
  if (d.status && AL_STATUS[d.status]) x.status = AL_STATUS[d.status];
  if (d.averageScore != null) {
    x.rating = +(d.averageScore / 10).toFixed(1);
    x.score = d.averageScore;
  }
  if (d.popularity != null) x.pop = d.popularity;
  if (d.trending != null) x.trending = d.trending;
  const y = d.startDate && d.startDate.year;
  if (y) x.year = y;
  if (d.description) {
    x.descFull = plain(d.description);
    x.desc = plain(d.description).slice(0, 420);
    if (!x.blurb) x.blurb = x.desc.slice(0, 200);
  }
  if (d.genres && d.genres.length) {
    x.genres = d.genres;
    x.genre = d.genres[0];
  }
  if (d.tags)
    x.tags = d.tags
      .filter((t) => t && !t.isMediaSpoiler)
      .slice(0, 8)
      .map((t) => t.name);
  if (d.bannerImage) x.banner = d.bannerImage;
  if (d.siteUrl) x.alUrl = d.siteUrl;
  if (d.staff && d.staff.edges)
    x.staff = d.staff.edges
      .filter((e) => e && e.node && e.node.name)
      .map((e) => ({ n: e.node.name.full, role: e.role || "" }));
  if (d.externalLinks)
    x.links = d.externalLinks
      .filter(
        (l) =>
          l && /^https?:\/\//.test(l.url || "") && l.type === "STREAMING",
      )
      .slice(0, 4)
      .map((l) => ({ url: l.url, name: l.site }));
  if (d.relations) {
    const nv = (d.relations.edges || []).find(
      (e) =>
        e &&
        e.node &&
        e.node.format === "NOVEL" &&
        /^https?:\/\//.test(e.node.siteUrl || ""),
    );
    x.novel = nv ? nv.node.siteUrl : "";
  }
  if (d.relations && d.relations.edges) {
    const rr = d.relations.edges.filter(
      (e) => e && e.node && e.node.id && e.node.title,
    );
    if (rr.length)
      x.rels = rr
        .slice(0, 18)
        .map((e) => ({
          id: +e.node.id,
          rel: e.relationType || "",
          type: e.node.type || "",
          format: e.node.format || "",
          t: alTitle(e.node),
          img:
            (e.node.coverImage || {}).large ||
            (e.node.coverImage || {}).medium ||
            "",
        }));
  }
  if (d.chapters > 0)
    x.latest = Math.max(x.latest || 0, Math.floor(d.chapters));
  const ci = d.coverImage;
  if (ci) {
    const hi = (window.devicePixelRatio || 1) > 1.5;
    const u = (
      hi
        ? [ci.extraLarge, ci.large, ci.medium]
        : [ci.large, ci.extraLarge, ci.medium]
    ).filter((v) => /^https:\/\//.test(v || ""));
    if (u.length) {
      x.coverSrc = u;
      setCover(x, [...u, ...(x.mdCover ? [x.mdCover] : [])]);
    }
  }
  if (S.lib[id]) S.meta[id] = compact(x);
  return x;
}

// ---- catalog feeds (AniList) ----------------------------------------------
// pop = most popular, trend = AniList "trending" (recent activity), score = highest rated among reasonably popular titles, find = search.
const mk = (sort, pop) => ({
  sort,
  pop,
  ids: [],
  page: 0,
  more: true,
  busy: false,
  err: false,
  extra: {},
});
const feeds = {
  pop: mk("POPULARITY_DESC"),
  trend: mk("TRENDING_DESC"),
  score: mk("SCORE_DESC", 5000),
  added: mk("ID_DESC", 100),
  latest: {
    ids: [],
    busy: false,
    err: false,
    at: 0,
    page: 1,
    paging: false,
  },
};
const popIds = () => [
  ...pinned,
  ...feeds.pop.ids.filter((id) => !pinned.includes(id)),
];
let rt;
const later = () => {
  clearTimeout(rt);
  rt = setTimeout(() => {
    refresh();
    trend();
  }, 100);
};
// A fresher first page replaces the cached one that was shown instantly; titles from later pages stay where they are.
function refreshFirst(f, d) {
  const pg = d && d.Page;
  if (!pg || !Array.isArray(pg.media)) return;
  const fresh = [];
  pg.media.forEach((m) => {
    const x = upsert(m);
    if (x) fresh.push(x.id);
  });
  const old = new Set(f.first || []),
    now = new Set(fresh);
  f.ids = [...fresh, ...f.ids.filter((id) => !old.has(id) && !now.has(id))];
  f.first = fresh;
  later();
}
async function loadMore(f, extra) {
  if (f.busy || !f.more) return;
  f.busy = true;
  f.err = false;
  later();
  const page = f.page + 1,
    search = extra && extra.q,
    hk = "feed:" + f.sort + ":" + (search || "");
  try {
    const d = await alQuery(
      Q_LIST,
      {
        page,
        perPage: PAGE,
        sort: [f.sort],
        search: search || undefined,
        pop: f.pop,
      },
      {
        ttl: 6e5,
        persist: page === 1 && !search,
        // returning visitors see the last list at once (up to 6 h old) while a fresh one loads behind it
        swr: page === 1 && !search ? 216e5 : 0,
        pri: page === 1 ? 0 : 1,
        onFresh: (nd) => refreshFirst(f, nd),
      },
    );
    const pg = d && d.Page;
    if (!pg || !Array.isArray(pg.media)) {
      const er = new Error("AniList sent an unexpected response");
      er.kind = "invalid";
      throw er;
    }
    const got = [];
    pg.media.forEach((m) => {
      const x = upsert(m);
      if (x) {
        got.push(x.id);
        if (!f.ids.includes(x.id)) f.ids.push(x.id);
      }
    });
    if (page === 1) f.first = got;
    f.page = page;
    f.more =
      !!(pg.pageInfo && pg.pageInfo.hasNextPage) && pg.media.length > 0;
    save();
    healOk(hk);
  } catch (e) {
    f.err = true;
    warnFail("catalog", "Catalog load failed:", e);
    healSet(hk, () => loadMore(f, extra)); // retried automatically; a failure is never shown as "no titles"
  }
  f.busy = false;
  later();
}
