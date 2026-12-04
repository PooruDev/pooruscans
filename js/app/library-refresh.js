/* js/app/library-refresh.js — Pinned titles, legacy library migration, live refresh, boot() and the Popular panel. */
// ---- pinned titles + library refresh -------------------------------------
function applyPending(title, id) {
  const p = S.pending && S.pending[title];
  if (!p) return;
  if (p.lib) S.lib[id] = p.lib;
  if (p.seen != null) S.seen[id] = p.seen;
  if (p.latest) S.latest[id] = p.latest;
  if (p.last) S.last = id;
  delete S.pending[title];
  save();
}
function pinSeed(s, x) {
  x.c1 = s[3];
  x.c2 = s[4];
  x.pinned = true;
  if (!x.blurb) x.blurb = s[5];
  if (!x.genre || x.genre === "Manhwa") x.genre = s[1];
  if (!x.year || x.year === "–") x.year = s[2];
  if (!pinned.includes(x.id)) pinned.push(x.id);
  pinned.sort(
    (p, r) =>
      SEEDS.findIndex((z) => S.seedIds[z[0]] === p) -
      SEEDS.findIndex((z) => S.seedIds[z[0]] === r),
  );
}
async function resolveSeed(s) {
  let hits = [];
  for (const c of ["KR", undefined]) {
    // manhwa first, then any country
    const d = await alQuery(Q_SEARCH, { q: s[0], c }, { ttl: WEEK, persist: true, pri: 2 });
    hits = (d && d.Page && d.Page.media) || [];
    if (hits.length) break;
  }
  const hit =
    hits.find((m) =>
      titleVariants(m).some((n) => sameT(n, s[0])),
    ) || hits[0];
  if (!hit) return null;
  S.seedIds[s[0]] = +hit.id;
  applyPending(s[0], +hit.id);
  const x = upsert(hit);
  pinSeed(s, x);
  return x;
}
// Libraries saved by older versions were keyed by another catalog's ids. They are re-linked by exact title only; a title that can't be matched exactly is left alone, never guessed.
async function migrateLegacy() {
  const L = S.legacy || {},
    keys = Object.keys(L);
  if (!keys.length || Date.now() - (S.legacyAt || 0) < 864e5) return;
  S.legacyAt = Date.now();
  await inBatches(
    keys,
    2,
    async (k) => {
      const e = L[k],
        d = await alQuery(Q_SEARCH, { q: e.t }, { ttl: 864e5 });
      const hit = ((d && d.Page && d.Page.media) || []).find((m) =>
        titleVariants(m).some((n) => sameT(n, e.t)),
      );
      if (!hit) return;
      const x = upsert(hit);
      S.lib[x.id] = {
        read: Math.max((S.lib[x.id] || {}).read || 0, e.read || 0),
      };
      if (e.last) S.last = x.id;
      S.meta[x.id] = compact(x);
      delete L[k];
    },
    () => pdown("al"),
    later,
  );
  save();
}
async function loadDetail(x) {
  const d = await alQuery(
    Q_DETAIL,
    { id: x.id },
    { ttl: 864e5, persist: true },
  );
  const m = d && d.Media;
  if (!m) {
    const er = new Error("AniList sent an unexpected response");
    er.kind = "invalid";
    throw er;
  }
  upsert(m);
  x.recs = ((m.recommendations && m.recommendations.nodes) || [])
    .map((n) => n && n.mediaRecommendation)
    .filter(
      (r) => r && r.id && r.type === "MANGA" && r.format !== "NOVEL",
    )
    .slice(0, 8);
  x.detail = true;
  return x;
}
let lastCheck = 0;
async function live(manual) {
  if (!manual && Date.now() - lastCheck < 3e5) return;
  lastCheck = Date.now();
  if (manual) {
    resetProviders();
    S.legacyAt = 0;
  }
  const al = { ok: 0, fail: 0, err: null },
    md = { ok: 0, fail: 0 };
  const run = (c, fn) => async () => {
    try {
      await fn();
      c.ok++;
    } catch (e) {
      c.fail++;
      if (!c.err || (c.err.kind === "down" && e.kind !== "down"))
        c.err = e;
      throw e;
    }
  };
  await Promise.allSettled([migrateLegacy()]);
  const known = SEEDS.map((s) => S.seedIds[s[0]]).filter(Boolean),
    libIds = Object.keys(S.lib).map(Number).slice(0, 40),
    ids = [...new Set([...known, ...libIds])];
  // 1 request refreshes every pinned + library title; searches only run the first time a pinned title is seen
  if (ids.length)
    await Promise.allSettled([
      run(al, async () => {
        await alMedia(ids, 1);
        SEEDS.forEach((s) => {
          const id = S.seedIds[s[0]],
            x = id && ti(id);
          if (x) pinSeed(s, x);
        });
      })(),
    ]);
  later();
  await inBatches(
    SEEDS.filter((s) => !S.seedIds[s[0]]),
    2,
    (s) => run(al, () => resolveSeed(s))(),
    () => pdown("al"),
    later,
  );
  // chapter info from MangaDex for the library and the featured titles (cached; matched once per title)
  const tr = [...new Set([...libIds, ...feat().map((x) => x.id)])]
    .map(ti)
    .filter(Boolean);
  await inBatches(
    tr,
    3,
    (x) => run(md, () => recentCheck(x))(),
    () => !activeProviders().some((p) => !pdown(p.id)),
    later,
  );
  if (al.fail && al.err && al.err.kind !== "down")
    warnOnce(
      "live:al",
      "AniList: " +
        al.fail +
        " metadata checks failed (" +
        al.err.message +
        "). Cached data is being shown.",
    );
  let n = 0;
  T.forEach((x) => {
    if (S.lib[x.id] && S.seen[x.id] != null && x.latest > S.seen[x.id]) {
      n++;
      notify(x.t + ": chapter " + x.latest + " is out");
    }
    if (S.lib[x.id] && x.latest) S.seen[x.id] = x.latest;
  });
  save();
  refresh();
  trend();
  if (al.fail || md.fail)
    healSet("live", () => {
      lastCheck = 0;
      return live();
    });
  else healOk("live");
  if (manual && al.ok === 0 && al.fail) toast("Couldn't reach AniList");
  else if (manual && md.ok === 0 && md.fail)
    toast("Couldn't reach MangaDex");
  else if (manual && !n) toast("No new chapters since your last check");
}
// Latest updates refresh themselves every few minutes while the Home tab is visible (a failed refresh keeps what is on screen)
setInterval(() => {
  const f = feeds.latest;
  if (document.hidden || page !== "home" || view !== "Home") return;
  if (f.at && !f.busy && Date.now() - f.at > LATEST_TTL) loadLatest();
}, 6e4);
function boot() {
  Promise.allSettled([
    live(),
    loadMore(feeds.pop),
    loadMore(feeds.added),
    loadLatest(),
  ]).then((r) =>
    r.forEach((x) => {
      if (x.status === "rejected")
        warnOnce("boot:" + x.reason, "Startup task failed:", x.reason);
    }),
  );
}
// ---- Popular panel ------------------------------------------------------
// All Time = AniList popularity. Weekly = AniList "trending" (a score built from recent activity). Monthly = highest rated on AniList.
// AniList has no monthly popularity ranking, so none is shown or invented. Bars are scaled from the real metric of the list's top entry.
let popPeriod = "week";
const PER = {
  all: { f: "pop", k: "pop", note: "" },
  week: { f: "trend", k: "trending", note: "" },
  month: { f: "score", k: "score", note: "" },
};
function syncFilters() {
  $$("#popFilters button").forEach((b) => {
    const on = b.dataset.p === popPeriod;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", on);
  });
}
function trend() {
  const box = $("#trendList"),
    note = $("#popNote");
  if (!box) return;
  syncFilters();
  const P = PER[popPeriod],
    f = feeds[P.f];
  if (!f.ids.length && !f.busy && !f.err && f.more && !pdown("al"))
    loadMore(f, f.extra);
  const ranked = enList(f.ids.map(ti).filter(Boolean)),
    top = ranked.slice(0, 5),
    val = (x) => +x[P.k] || 0,
    max = Math.max(1, ...top.map(val));
  enFill(f, ranked.length, 5);
  const msg =
    f.err || (pdown("al") && !f.ids.length)
      ? `Couldn't reach AniList. <button class="btn-sm" data-act="rk">Retry</button>`
      : f.page > 0 && !f.ids.length
        ? "No ranking data yet."
        : f.ids.length && !f.more && !f.busy
          ? "No titles with English chapters in this ranking yet."
          : "Loading ranks…";
  note.textContent = P.note;
  box.innerHTML = top.length
    ? top
        .map(
          (x, i) =>
            `<div class="trend-item${i ? "" : " top"}" data-id="${x.id}" tabindex="0" role="button"><span class="rank mono">0${i + 1}</span><div class="thumb" style="background:${x.img ? cssUrl(x.img) + " center/cover" : `linear-gradient(160deg,${x.c1},#0b0a12)`}"></div><div class="trend-info"><h6>${esc(x.t)}</h6><span>${esc(x.genre)}${x.rating ? " · " + x.rating : ""}</span><div class="pop-bar"><i style="width:${val(x) ? Math.max(8, Math.round((100 * val(x)) / max)) : 0}%"></i></div></div></div>`,
        )
        .join("")
    : `<div class="empty" style="padding:12px 4px">${msg}</div>`;
}
$("#popFilters").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-p]");
  if (!b || b.dataset.p === popPeriod) return;
  popPeriod = b.dataset.p;
  syncFilters();
  const box = $("#trendList");
  box.style.opacity = 0;
  setTimeout(() => {
    trend();
    box.style.opacity = 1;
  }, 150);
});
["#trendList", "#popNote"].forEach((sel) =>
  $(sel).addEventListener("click", (e) => {
    if (e.target.closest('[data-act="rk"]')) {
      resetProviders();
      const f = feeds[PER[popPeriod].f];
      f.err = false;
      f.more = true;
      trend();
    }
  }),
);
