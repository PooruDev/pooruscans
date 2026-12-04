/* js/app/router.js — Shared page constants and the hash router (#/title/{id}, #/read/{id}/{chapterId}). */
// ===== Dedicated pages: #/title/{id} and #/read/{id}/{chapterId} =====
// {id} is the AniList id (the site's title id) and {chapterId} is the MangaDex chapter id. Hash routes work on any static host and on file://,
// a refresh lands on the same page, and Back/Forward walk through the routes. Nothing here ever navigates away from Pooru Scans.
let homeY = 0,
  rdTok = 0,
  tpTok = 0,
  RS = null,
  rdObs = null,
  rdSaveT = 0;
const TP = {
  id: null,
  tab: "chapters",
  sort: "desc",
  pg: 1,
  hideNA: false,
  more: false,
  det: false,
  allLang: false,
  q: "",
};
const PERP = 50,
  UUID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tpEl = $("#titlePage"),
  rdEl = $("#readerPage");
const RD = () =>
  (S.rd = Object.assign(
    { mode: "strip", fit: "width", gap: 0, side: null },
    S.rd,
  ));
const svg = (p) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const IC = {
  back: svg('<path d="M19 12H5M12 19l-7-7 7-7"/>'),
  prev: svg('<path d="m15 18-6-6 6-6"/>'),
  next: svg('<path d="m9 18 6-6-6-6"/>'),
  set: svg(
    '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  ),
};
const stLabel = (s) =>
  ({
    completed: "Completed",
    hiatus: "Hiatus",
    releasing: "Ongoing",
    upcoming: "Upcoming",
    cancelled: "Cancelled",
  })[s] || "";

// ---- router ----
function nav(p) {
  if (location.hash === "#" + p) route();
  else location.hash = "#" + p;
}
function openTitle(id) {
  nav("/title/" + id);
}
function openReader(cid, mid) {
  nav("/read/" + mid + "/" + cid);
}
function parseRoute() {
  const m =
    /^#\/(title|read)\/(\d+)(?:\/([A-Za-z0-9]+:[A-Za-z0-9_.~-]{1,128}|[0-9a-fA-F-]{36}))?\/?$/.exec(
      location.hash,
    );
  if (!m) return null;
  if (m[1] === "read" && !m[3]) return null;
  if (m[3] && !m[3].includes(":") && !UUID_RE.test(m[3])) return null;
  return { kind: m[1], id: +m[2], cid: m[3] ? normCid(m[3]) : null };
}
function setMode(p) {
  const was = page;
  page = p;
  document.body.classList.toggle("reading", p === "read");
  if (p !== "home") document.body.classList.remove("auth-page");
  contentEl.hidden = p !== "home";
  tpEl.hidden = p !== "title";
  rdEl.hidden = p !== "read";
  if (was === "read" && p !== "read") closeReader();
}
function showHome() {
  setMode("home");
  document.title = "pooruscans";
  refresh();
  trend();
  window.scrollTo(0, homeY);
}
function leaveToHome() {
  history.pushState(null, "", location.pathname + location.search);
  showHome();
}
function route() {
  const r = parseRoute();
  if (!r) {
    if (page !== "home") showHome();
    return;
  }
  if (page === "home") homeY = window.scrollY;
  if (r.kind === "title") showTitle(r.id);
  else showReader(r.id, r.cid);
}
window.addEventListener("hashchange", route);

