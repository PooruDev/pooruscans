/* js/pages/explore-library.js — Explore (search, filters, paging), Community leaderboard and Library shelves. */
// ---- Explore: title search + filters + sorting over AniList, 30 titles per page ----
// Search text comes from the top-bar search box (the one search field of the site). Genre, type, status and sort replace the old Genres and Rankings pages.
const EX_PER = 30; // 6 per row x 5 rows on desktop
const EX_SORTS = [
  ["POPULARITY_DESC", "Most Popular"],
  ["SCORE_DESC", "Highest Rated"],
  ["TRENDING_DESC", "Most Viewed"],
  ["UPDATED_AT_DESC", "Recently Updated"],
  ["START_DATE_DESC", "Newest Releases"],
];
const EX_TYPES = [
    ["", "All types"],
    ["manga", "Manga"],
    ["manhwa", "Manhwa"],
    ["manhua", "Manhua"],
  ],
  EX_COUNTRY = { manga: "JP", manhwa: "KR", manhua: "CN" };
const EX_STATUS = [
  ["", "Any status"],
  ["RELEASING", "Ongoing"],
  ["FINISHED", "Completed"],
  ["HIATUS", "Hiatus"],
  ["CANCELLED", "Cancelled"],
  ["NOT_YET_RELEASED", "Upcoming"],
];
const EX_GENRES = [
  "Action",
  "Adventure",
  "Comedy",
  "Drama",
  "Fantasy",
  "Horror",
  "Mahou Shoujo",
  "Mecha",
  "Music",
  "Mystery",
  "Psychological",
  "Romance",
  "Sci-Fi",
  "Slice of Life",
  "Sports",
  "Supernatural",
  "Thriller",
];
// Honest notes: no source provides per-title view counts or chapter release times for the whole catalog, so these sorts use the closest real signal.
const EX_NOTE = {
  TRENDING_DESC:
    "Most Viewed uses AniList's trending activity; Pooru Scans doesn't count views.",
  UPDATED_AT_DESC: "Ordered by when AniList last updated the entry.",
};
const EX_LANGS = [
  ["pref", "English first"],
  ["only", "English only"],
  ["all", "All languages"],
]; // a priority, not a wall: "All languages" is one click away
const EX_DEF = {
  q: "",
  type: "",
  genre: "",
  status: "",
  sort: "POPULARITY_DESC",
  lang: "pref",
};
const EX = Object.assign(
  {
    page: 1,
    last: 1,
    total: 0,
    ids: [],
    busy: false,
    err: false,
    tok: 0,
    loaded: false,
  },
  EX_DEF,
);
const Q_EXPLORE = `query($page:Int,$perPage:Int,$sort:[MediaSort],$search:String,$country:CountryCode,$genre:String,$status:MediaStatus,$statusNot:MediaStatus,$pop:Int){Page(page:$page,perPage:$perPage){pageInfo{total lastPage hasNextPage}media(type:MANGA,format:MANGA,isAdult:false,search:$search,sort:$sort,countryOfOrigin:$country,genre:$genre,status:$status,status_not:$statusNot,popularity_greater:$pop){${F}}}}`;
let exT;
async function loadExplore() {
  const my = ++EX.tok;
  EX.busy = true;
  EX.err = false;
  EX.loaded = true;
  later();
  const v = {
    page: EX.page,
    perPage: EX_PER,
    sort: [EX.sort],
    search: EX.q || undefined,
    country: EX_COUNTRY[EX.type] || undefined,
    genre: EX.genre || undefined,
    status: EX.status || undefined,
    statusNot:
      !EX.status && EX.sort === "START_DATE_DESC"
        ? "NOT_YET_RELEASED"
        : undefined,
    pop: EX.sort === "SCORE_DESC" && !EX.q ? 2000 : undefined,
  };
  try {
    const d = await alQuery(Q_EXPLORE, v, { ttl: 3e5, pri: 0 });
    if (my !== EX.tok) return;
    const pg = d && d.Page;
    if (!pg || !Array.isArray(pg.media)) {
      const er = new Error("AniList sent an unexpected response");
      er.kind = "invalid";
      throw er;
    }
    EX.ids = pg.media
      .map((m) => upsert(m))
      .filter(Boolean)
      .map((x) => x.id);
    EX.total = (pg.pageInfo && pg.pageInfo.total) || EX.ids.length;
    EX.last = Math.max(1, (pg.pageInfo && pg.pageInfo.lastPage) || 1);
    healOk("explore");
  } catch (e) {
    if (my !== EX.tok) return;
    EX.err = true;
    warnFail("explore", "Explore failed to load:", e);
    healSet("explore", () => (view === "Explore" ? loadExplore() : healOk("explore")));
  }
  EX.busy = false;
  later();
}
function exChange(patch) {
  Object.assign(EX, patch);
  EX.page = 1;
  clearTimeout(exT);
  loadExplore();
  refresh();
} // any filter or search change goes back to page 1
function exSetQ(v) {
  if (EX.q === v) return;
  EX.q = v;
  EX.page = 1;
  clearTimeout(exT);
  exT = setTimeout(loadExplore, 350);
}
function exGo(n) {
  n = Math.min(Math.max(1, Math.floor(n) || 1), EX.last);
  if (n === EX.page || EX.busy) return;
  EX.page = n;
  loadExplore();
  const h0 = $("#mainHead");
  if (h0)
    h0.scrollIntoView({
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
      block: "start",
    });
}
function buildEx() {
  const o = (list, key) =>
      list
        .map(
          ([k, l]) =>
            `<option value="${esc(k)}"${k === EX[key] ? " selected" : ""}>${esc(l)}</option>`,
        )
        .join(""),
    f = (l, key, list) =>
      `<label class="ex-f">${l}<select class="rs-sel" data-ex="${key}" aria-label="${l}">${o(list, key)}</select></label>`;
  $("#exPanel").innerHTML =
    `<div class="ex-row">${f("Type", "type", EX_TYPES)}${f("Genre", "genre", [["", "All genres"], ...EX_GENRES.map((g) => [g, g])])}${f("Status", "status", EX_STATUS)}${f("Sort by", "sort", EX_SORTS)}${f("Language", "lang", EX_LANGS)}</div><div class="ex-meta"><span id="exCount"></span><span id="exNote"></span><button class="btn-sm" type="button" data-ex-reset>Reset filters</button></div>`;
}
function syncEx() {
  const p = $("#exPanel");
  if (!p.firstChild) buildEx();
  $$("[data-ex]", p).forEach((s) => {
    if (s.value !== EX[s.dataset.ex]) s.value = EX[s.dataset.ex];
  });
  $("[data-ex-reset]", p).style.display = Object.keys(EX_DEF).some(
    (k) => EX[k] !== EX_DEF[k],
  )
    ? ""
    : "none";
  $("#exCount", p).textContent =
    EX.total && !EX.err ? EX.total.toLocaleString() + " titles" : "";
  $("#exNote", p).textContent = EX_NOTE[EX.sort] || "";
}
function exploreHTML() {
  if (EX.err && !EX.ids.length)
    return `<div class="empty">Couldn't load titles right now. <button class="btn-sm" type="button" data-act="exretry">Retry</button></div>`;
  const mode = S.dl === "all" ? "all" : EX.lang,
    base = EX.ids.map(ti).filter(Boolean),
    list =
      mode !== "all" && dlang()
        ? enList(base, { keepNo: mode !== "only", verify: EX_PER })
        : base;
  return list.length
    ? list.map(cardHTML).join("")
    : `<div class="empty">${EX.busy || !EX.loaded ? "Loading titles…" : EX.ids.length ? "None of the titles on this page have English chapters available. Try another page, or set Language to All languages." : "No titles match these filters."}</div>`;
}
$("#exPanel").addEventListener("change", (e) => {
  const s = e.target.closest("[data-ex]");
  if (s) exChange({ [s.dataset.ex]: s.value });
});
$("#exPanel").addEventListener("click", (e) => {
  if (e.target.closest("[data-ex-reset]")) {
    q = "";
    $(".search input").value = "";
    exChange(Object.assign({}, EX_DEF));
  }
});

// ---- Community leaderboards ----
// Pooru Scans has no accounts and no server-side reading history (server.mjs only proxies AniList/MangaDex; all reading data lives in this browser's localStorage),
// so there is no real platform data to rank. The board therefore only renders what a configured community service returns, and shows an honest empty state otherwise.
// To enable it later, set window.POORU_COMMUNITY_API to a service answering GET <api>/leaderboard/<category> with { entries: [{ rank, user: { id, name, avatar }, value, extra? }] }.
// That service must count a chapter only after it was actually read (not merely opened), once per chapter per user, and verify it server-side; a streak day needs at least one such chapter.
// Entries are normalised below and carry data-user ids, so profile pages, badges and achievements can be attached to a row later without changing the list.
const LB = [{ id: "aura", name: "Aura", unit: "Aura" }]; // one leaderboard: Aura
// Request: GET <api>/leaderboard/aura?scope=seasonal|all[&season=<id>]  ->  { entries: [...], seasons: [{ id, name }] }
// An entry: { rank, user: { id, name, avatar, badge? }, value, extra?: { aura?, comments? } }. Aura, comments and badge are shown only when the service sends them.
const CM_API = cfgUrl(window.POORU_COMMUNITY_API),
  CM = {
    cat: "aura",
    scope: "seasonal",
    season: "",
    data: {},
    pend: {},
    err: {},
    seasons: [],
  };
const cmKey = () =>
  CM.cat +
  "|" +
  CM.scope +
  "|" +
  (CM.scope === "seasonal" ? CM.season : "");
const numOrNull = (v) =>
  v != null && v !== "" && Number.isFinite(+v) && +v >= 0 ? +v : null;
const lbEntry = (e, i) =>
  e && e.user && e.user.name && Number.isFinite(+e.value)
    ? {
        rank: Math.max(1, Math.floor(+e.rank || i + 1)),
        user: {
          id: String(e.user.id || ""),
          name: String(e.user.name),
          avatar: /^https:\/\//.test(e.user.avatar || "")
            ? e.user.avatar
            : "",
          badge:
            typeof e.user.badge === "string"
              ? e.user.badge.slice(0, 24)
              : "",
        },
        value: +e.value,
        aura: numOrNull(e.extra && e.extra.aura),
        comments: numOrNull(e.extra && e.extra.comments),
      }
    : null;
async function loadBoard() {
  const k = cmKey(),
    cat = CM.cat,
    scope = CM.scope,
    season = CM.season;
  if (!CM_API || CM.data[k] !== undefined || CM.pend[k]) return;
  CM.pend[k] = 1;
  delete CM.err[k];
  later();
  try {
    const j = await fetchJSON(
      CM_API +
        "/leaderboard/" +
        encodeURIComponent(cat) +
        "?scope=" +
        scope +
        (scope === "seasonal" && season
          ? "&season=" + encodeURIComponent(season)
          : ""),
      { label: "Community", timeout: 10000 },
    );
    if (!j || !Array.isArray(j.entries)) {
      const er = new Error("Community sent an unexpected response");
      er.kind = "invalid";
      throw er;
    }
    CM.data[k] = j.entries
      .map(lbEntry)
      .filter(Boolean)
      .sort((a, b) => a.rank - b.rank)
      .slice(0, 50);
    if (Array.isArray(j.seasons))
      CM.seasons = j.seasons
        .filter((s) => s && s.id != null && s.name)
        .map((s) => ({ id: String(s.id), name: String(s.name) }))
        .slice(0, 40);
  } catch (e) {
    CM.err[k] = 1;
    warnFail("community", "Leaderboard failed to load:", e);
  }
  delete CM.pend[k];
  later();
}
const n0 = (v) => Number(v).toLocaleString();
const avHTML = (u, cls) =>
  `<span class="lb-av ${cls || ""}"${u.avatar ? ` style="background-image:${cssUrl(u.avatar)}"` : ""}>${u.avatar ? "" : esc(([...u.name][0] || "?").toUpperCase())}</span>`;
// The headline number is Aura on the Aura board, otherwise the board's own stat; Aura is shown beside it only when the service provided it.
const lbMain = (r, cat) =>
  cat.id === "aura"
    ? { v: r.value, u: "Aura", aura: true }
    : { v: r.value, u: cat.unit, aura: false };
function topCard(r, cat) {
  const u = r.user,
    m = lbMain(r, cat);
  return `<div class="cm-top r${r.rank}" data-user="${esc(u.id)}"><span class="cm-medal">${r.rank}</span>${avHTML(u, "big")}<div class="cm-tname">${esc(u.name)}</div>${u.badge ? `<span class="cm-badge">${esc(u.badge)}</span>` : ""}<div class="cm-tstat${m.aura ? " aura" : ""}"><b>${n0(m.v)}</b> ${esc(m.u)}</div>${!m.aura && r.aura != null ? `<div class="cm-tsub aura"><b>${n0(r.aura)}</b> Aura</div>` : ""}${r.comments != null ? `<div class="cm-tsub">${n0(r.comments)} comments</div>` : ""}</div>`;
}
function lbRow(r, cat) {
  const u = r.user,
    m = lbMain(r, cat);
  return `<div class="lb-row" role="listitem" data-user="${esc(u.id)}"><span class="lb-rank">${r.rank}</span>${avHTML(u)}<span class="lb-name">${esc(u.name)}${u.badge ? ` <span class="cm-badge">${esc(u.badge)}</span>` : ""}</span>${r.comments != null ? `<span class="lb-val"><b>${n0(r.comments)}</b><small>comments</small></span>` : ""}${!m.aura && r.aura != null ? `<span class="lb-val aura"><b>${n0(r.aura)}</b><small>Aura</small></span>` : ""}<span class="lb-val${m.aura ? " aura" : ""}"><b>${n0(m.v)}</b><small>${esc(m.u)}</small></span></div>`;
}
function communityHTML() {
  const cat = LB.find((c) => c.id === CM.cat) || LB[0],
    k = cmKey(),
    rows = CM.data[k];
  const head = `<div class="cm-head"><h3 class="display">Users Ranking</h3><p>Readers ranked by Aura.</p></div>`;
  const ctl =
    `<div class="cm-ctl"><div class="cm-seg" role="group" aria-label="Ranking period"><button type="button" data-cm-scope="seasonal" aria-pressed="${CM.scope === "seasonal"}">Seasonal</button><button type="button" data-cm-scope="all" aria-pressed="${CM.scope === "all"}">All-time</button></div>` +
    (CM.scope === "seasonal" && CM.seasons.length
      ? `<select class="rs-sel" data-cm-season aria-label="Past seasons"><option value="">Current season</option>${CM.seasons.map((s) => `<option value="${esc(s.id)}"${s.id === CM.season ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select>`
      : "") +
    "</div>";
  const body = !CM_API
    ? `<div class="empty"><b>Leaderboards aren't live yet.</b><br>Rankings need reader accounts and a server that records reading activity, comments and Aura. Pooru Scans keeps your reading on your own device, so there is nothing real to rank, and no placeholder rankings are shown.</div>`
    : rows === undefined
      ? `<div class="empty">${CM.err[k] ? `Couldn't load this leaderboard right now. <button class="btn-sm" type="button" data-act="cmretry">Retry</button>` : "Loading leaderboard…"}</div>`
      : !rows.length
        ? `<div class="empty">No activity has been recorded for this ranking yet.</div>`
        : `<div class="cm-podium" aria-label="Top ${Math.min(3, rows.length)}">${rows
            .slice(0, 3)
            .map((r) => topCard(r, cat))
            .join("")}</div>${
            rows.length > 3
              ? `<div class="lb" role="list" aria-label="${esc(cat.name)}">${rows
                  .slice(3)
                  .map((r) => lbRow(r, cat))
                  .join("")}</div>`
              : ""
          }`;
  const ids = new Set([
      ...Object.keys(S.lib),
      ...Object.keys(S.hist || {}),
    ]),
    chs = [...ids].reduce((a, id) => a + (progOf(id) || 0), 0);
  return `<div class="cm">${head}${ctl}${body}<div class="set-list"><div class="set-row"><div>On this device<small>${chs} chapters read across ${[...ids].filter((id) => progOf(id) > 0).length} titles. These numbers stay on your device and aren't ranked.</small></div></div></div></div>`;
}

// ---- Library shelves ----
// A library entry keeps its { read }; an optional { shelf } is set from the title page. Without one, the shelf follows progress: unread = Plan to Read, started = Currently Reading, finished completed series = Completed.
const SHELVES = [
  ["reading", "Currently Reading"],
  ["plan", "Plan to Read"],
  ["completed", "Completed"],
  ["hold", "On Hold"],
];
function shelfOf(id) {
  const l = S.lib[id];
  if (!l) return "";
  if (SHELVES.some((s) => s[0] === l.shelf)) return l.shelf;
  const x = ti(id);
  if (
    l.read > 0 &&
    x &&
    x.status === "completed" &&
    lat(id) &&
    l.read >= lat(id)
  )
    return "completed";
  return l.read > 0 ? "reading" : "plan";
}
function libraryHTML() {
  const mine = T.filter((x) => S.lib[x.id] && match(x));
  const hist = [
    ...new Set([
      ...(S.last != null ? [+S.last] : []),
      ...Object.keys(S.hist || {}).map(Number),
      ...Object.keys(S.lib).map(Number),
    ]),
  ]
    .map(ti)
    .filter((x) => x && progOf(x.id) > 0 && match(x));
  if (!T.some((x) => S.lib[x.id]) && !hist.length)
    return `<div class="empty">Your library is empty. Tap the bookmark on any title to track it.</div>`;
  const sec = (name, items, none, k) => {
    const id = "lib-" + k;
    return `<section class="lib-sec"><div class="row-head"><h3 class="display">${esc(name)} <span class="lib-n">${items.length}</span></h3><div class="car-nav"><button type="button" data-car-prev="${id}" aria-label="Previous in ${esc(name)}">&#8249;</button><button type="button" data-car-next="${id}" aria-label="Next in ${esc(name)}">&#8250;</button></div></div><div class="car-vp car-6" id="${id}">${items.length ? items.map(cardHTML).join("") : `<div class="lib-none">${none}</div>`}</div></section>`;
  };
  return (
    SHELVES.map(([k, n]) =>
      sec(
        n,
        mine.filter((x) => shelfOf(x.id) === k),
        "Nothing here yet.",
        k,
      ),
    ).join("") +
    sec(
      "Reading History",
      hist,
      "Titles you read will appear here.",
      "hist",
    )
  );
}

