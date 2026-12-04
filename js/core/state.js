/* js/core/state.js — User state and preferences (S), toast, library actions, chapter state and card markup. */
let S = {
  v: 0,
  lib: {},
  latest: {},
  last: null,
  notif: false,
  seen: {},
  ids: {},
  seedIds: {},
  meta: {},
  pending: {},
  bad: {},
};
try {
  Object.assign(S, JSON.parse(localStorage.getItem("toroka:v1") || "{}"));
} catch (e) {}
const save = () => {
  try {
    localStorage.setItem("toroka:v1", JSON.stringify(S));
  } catch (e) {}
};
S.hist = S.hist || {};
S.pos = S.pos || {};
S.rd = Object.assign(
  { mode: "strip", fit: "width", gap: 0, side: null },
  S.rd,
);
S.bad = S.bad || {};
S.seedIds = S.seedIds || {};
S.meta = S.meta || {};
S.pending = S.pending || {};
S.pd = S.pd || {};
S.legacy = S.legacy || {};
S.src = Object.assign({ prio: {}, off: {} }, S.src);
S.src.prio = S.src.prio || {};
S.src.off = S.src.off || {};
S.lg = S.lg || {};
delete S.lang;
delete S.ulang; // English is the default; a language choice is remembered per title (S.lg)
if (S.v !== 3) {
  // earlier versions keyed everything by another catalog's ids (v2) or by position in the pinned list (v1)
  const lib = S.lib || {},
    seen = S.seen || {},
    latest = S.latest || {};
  if (S.v === 2)
    Object.keys(lib).forEach((k) => {
      const m = (S.meta || {})[k];
      if (m && m.t)
        S.legacy[k] = {
          t: m.t,
          read: (lib[k] && lib[k].read) || 0,
          last: S.last == k,
        };
    });
  else
    SEEDS.forEach((z, i) => {
      if (lib[i] || seen[i] != null || latest[i])
        S.pending[z[0]] = {
          lib: lib[i],
          seen: seen[i],
          latest: latest[i],
          last: S.last === i,
        };
    });
  S.lib = {};
  S.seen = {};
  S.latest = {};
  S.meta = {};
  S.last = null;
  S.ids = {};
  S.seedIds = {};
  S.bad = {};
  delete S.mu;
  delete S.muDown;
  delete S.lt;
  S.v = 3;
  save();
}
SEEDS.forEach((z) => {
  if (S.seedIds[z[0]]) applyPending(z[0], S.seedIds[z[0]]);
});
Object.keys(Object.assign({}, S.hist, S.lib)).forEach((k) => {
  const m = S.meta[k];
  if (m && !byId.has(+k)) {
    const x = Object.assign(mkItem(+k), m);
    byId.set(+k, x);
    T.push(x);
  }
});
const progOf = (id) =>
  S.lib[id] ? S.lib[id].read : ((S.hist || {})[id] || {}).read || 0;
const lat = (id) =>
  Math.max(S.latest[id] || 0, (ti(id) || {}).latest || 0);
const unread = (id) =>
  S.lib[id] ? Math.max(0, lat(id) - S.lib[id].read) : 0;
// `page` ("home" | "title" | "read") is router state read by availPump(), the refresh interval and the search box. It lives here, not with the
// router in the second <script>, because those run before that block has executed. Only the router assigns it.
let view = "Home",
  page = "home",
  q = "",
  heroI = 0;
const grid = $("#cardScroll"),
  head = $("#mainHead h3"),
  heroEl = $(".hero"),
  contentEl = $(".content");
let tt;
function toast(m) {
  let e =
    $(".toast") ||
    document.body.appendChild(
      Object.assign(document.createElement("div"), {
        className: "toast",
        role: "status",
      }),
    );
  e.textContent = m;
  e.classList.add("on");
  clearTimeout(tt);
  tt = setTimeout(() => e.classList.remove("on"), 3200);
}
function notify(m) {
  toast(m);
  try {
    if (
      S.notif &&
      "Notification" in window &&
      Notification.permission === "granted"
    )
      new Notification("Toroka", { body: m });
  } catch (e) {}
}
function add(id) {
  if (!S.lib[id]) S.lib[id] = { read: 0 };
  const x = ti(id);
  if (x) S.meta[id] = compact(x);
}
// Opens the internal reader at the right chapter: the first chapter, or the first unread one when there is progress. Never leaves the site.
// The four outcomes of a chapter lookup, kept apart everywhere (Start Reading, the details page, Library): "error" (a source failed, says nothing about whether chapters exist),
// "none" (every source answered, no chapter records), "linkout" (records exist but none is hosted for reading here), "ok" (at least one readable chapter).
function chState(x) {
  if (!x.chsAll) return x.chErr ? "error" : "loading";
  const failed = Object.values(x.srcStat || {}).some(
    (s) => s.state === "error" || !!(s.diag && s.diag.incomplete),
  );
  if (x.chsAll.some(readable)) return "ok";
  if (failed) return "error";
  return x.chsAll.length ? "linkout" : "none";
}
async function readNow(id) {
  const x = ti(id);
  if (!x) return;
  if (mdFile)
    return toast(
      "Chapters need the included server: run node server.mjs",
    );
  toast("Opening " + x.t + "…");
  try {
    await ensureAll(x);
  } catch (e) {
    warnFail("readnow", "Chapter list unavailable:", e);
    return toast(
      "Couldn't load chapters right now. This doesn't mean there are none. Try again in a moment.",
    );
  }
  const st = chState(x);
  if (st === "error")
    return toast(
      "Couldn't reach every source for " +
        x.t +
        ", so no readable chapter was found. Try again in a moment.",
    );
  if (st === "none")
    return toast(
      "No chapters have been found for " + x.t + " on any source yet.",
    );
  if (st === "linkout")
    return toast(
      x.t +
        " has chapters, but none can be read online here: they're published on another site.",
    );
  let s = seqOf(x); // numbered chapters in the reader's language, oldest first
  if (!s.length) {
    const lg = curLang(x);
    s = (x.chsAll || [])
      .filter((r) => r.lang === lg && readable(r))
      .sort((a, b) => (a.ts || 0) - (b.ts || 0));
  } // readable but unnumbered (oneshot, special): still readable
  if (!s.length)
    s = (x.chsAll || [])
      .filter(readable)
      .sort((a, b) => (a.ts || 0) - (b.ts || 0));
  const r = progOf(id),
    fl = (k) => Math.floor(parseFloat(k.ch));
  let c = r > 0 && !isNaN(fl(s[0])) ? s.find((k) => fl(k) > r) : s[0];
  if (!c) {
    c = [...s].reverse().find((k) => fl(k) <= r) || s[s.length - 1];
    toast("You're up to date. Reopening " + chLabel(c));
  }
  add(id);
  S.last = id;
  save();
  openReader(c.id, id);
}
function readCh(id, n) {
  add(id);
  S.lib[id].read = lat(id) ? Math.min(lat(id), n) : n;
  S.last = id;
  save();
  refresh();
}
function toggle(id) {
  if (S.lib[id]) {
    delete S.lib[id];
    delete S.meta[id];
    toast(nameOf(id) + " removed from your library");
  } else {
    add(id);
    toast(nameOf(id) + " added to your library");
  }
  save();
  refresh();
}
function cardHTML(x) {
  const u = unread(x.id),
    b = u ? "+" + u + " NEW" : x.badge,
    on = !!S.lib[x.id];
  const st =
    x.status === "completed"
      ? "Completed"
      : x.status === "hiatus"
        ? "Hiatus"
        : "Ongoing";
  return `<div class="card" data-id="${x.id}" tabindex="0" role="button" aria-label="${esc(x.t)}"><div class="card-cover"><div class="cover-bg" style="background:${bg(x)}linear-gradient(160deg,${x.c1},${x.c2});${x.img ? "" : "display:flex;align-items:center;justify-content:center;"}">${ph(x)}</div><div class="cover-fade"></div>${b ? `<div class="status-badge">${b}</div>` : ""}<div class="bookmark${on ? " on" : ""}" role="button" aria-label="${on ? "Remove from" : "Add to"} library" aria-pressed="${on}" data-bm="${x.id}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Z"/></svg></div><div class="card-info"><h5>${esc(x.t)}</h5><div class="card-meta"><span class="rating"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.9L12 17.8 5.8 21l1.2-6.9-5-4.9 6.9-1z"/></svg>${x.rating || "–"}</span><span class="dot-sep"></span><span>${esc(x.genre)} · ${on ? "Ch " + S.lib[x.id].read + (lat(x.id) ? "/" + lat(x.id) : "") : lat(x.id) ? lat(x.id) + " ch" : st}</span></div></div></div></div>`;
}

