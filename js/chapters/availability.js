/* js/chapters/availability.js — Source notes, default-language availability checks and library new-chapter checks. */
const srcNames = (x) => {
  const ok = Object.entries(x.srcStat || {})
    .filter(([, s]) => s.state === "ok" && s.n)
    .map(([id]) => PN[id]);
  return (ok.length ? ok : activeProviders().map((p) => p.name)).join(
    ", ",
  );
};
const rowOf = (x, c) =>
  (x.chsAll || []).find((r) =>
    r.rels.some((rl) => rl.copies.some((k) => k.id === c.id)),
  ) || null;
const chTags = (c) =>
  (TP.allLang
    ? `<span class="ch-l">${esc(langName(c.lang))}</span>`
    : "") +
  (c.nrel > 1 ? `<span class="ch-l">${c.nrel} releases</span>` : "");
function srcDiag(x) {
  return Object.entries(x.srcStat || {})
    .map(([id, s]) => {
      const nm = PN[id],
        d = s.diag || {};
      if (s.state === "error") return nm + ": request failed";
      if (s.state === "nomatch") return nm + ": no matching title found";
      if (!s.n)
        return (
          nm +
          ": title found, no readable chapters" +
          (d.raw
            ? ` (${d.raw} listed: ${d.external || 0} link out to another site, ${d.removed || 0} removed, ${d.empty || 0} without pages)`
            : " (none listed)")
        );
      return (
        nm +
        ": " +
        s.n +
        " chapters" +
        (d.external ? `, ${d.external} link out only` : "")
      );
    })
    .join(" · ");
}
function srcNote(x) {
  const ents = Object.entries(x.srcStat || {}),
    ok = ents.filter(([, s]) => s.state === "ok").map(([id]) => PN[id]),
    bad = ents
      .filter(([, s]) => s.state === "error")
      .map(([id]) => PN[id]),
    part = ents.some(([, s]) => s.partial);
  return `<div class="pop-note">Chapters${ok.length ? " from " + esc(ok.join(", ")) : ""} are credited to the scanlation groups that released them.${bad.length ? ` ${esc(bad.join(", "))} couldn't be reached, so some chapters may be missing. <button class="btn-sm" type="button" data-tp-chretry>Retry</button>` : ""}${part ? " Some of the oldest chapters may not be listed." : ""}<br>${esc(srcDiag(x))}</div>`;
}
function relSelect(row, c) {
  // other scanlation releases of this exact chapter and language: a manual choice, never an automatic switch
  if (!row || row.rels.length < 2) return "";
  const gk = grpKey(c);
  return `<div class="rs-g"><div class="rs-l">Release</div><select id="rdRel" class="rs-sel">${row.rels
    .map((rl) => {
      const b = rl.copies.find(readable) || rl.copies[0];
      return `<option value="${esc(b.id)}"${rl.gk === gk ? " selected" : ""}>${esc(rl.group || "No group credited")}${b.pages ? " · " + b.pages + " pages" : " · unavailable"}</option>`;
    })
    .join("")}</select></div>`;
}

// ---- English by default ----
// A default content preference, never a restriction: lists, rankings and Latest updates favour titles with readable English chapters.
// Settings -> "Default content language" switches the lists to all languages (S.dl = "all"); every title and language stays reachable either way.
const dlang = () => (S.dl === "all" ? null : S.dl || "en"); // language used to prioritise discovery (null = no preference)
const readLang = (x) => (S.lg || {})[x.id] || "en"; // the language this reader follows for a title: their per-title choice, else English
const prefLang = () => "en";
const luLang = () =>
  dlang() ? { "translatedLanguage[]": [dlang()] } : {}; // Latest updates: chapters in the default language
// Does a title have readable chapters in the default language? x.avail is undefined until checked (a fact from MangaDex, never assumed).
const enKnown = (x) => x.availFor === dlang() && x.avail !== undefined;
const enRank = (x) => (!dlang() ? 0 : enKnown(x) ? (x.avail ? 0 : 2) : 1); // 0 verified, 1 not checked yet, 2 verified without chapters in that language
async function checkAvail(x) {
  const L = dlang();
  if (!L) return true;
  if (enKnown(x)) return x.avail;
  let ok;
  if (x.lch && x.lch.some((c) => c.lang === L && c.pages > 0))
    ok = true; // real readable chapters already seen in Latest updates
  else if (x.chsAll)
    ok = x.chsAll.some((c) => c.lang === L && readable(c));
  else {
    const md = await mdId(x, 2);
    if (!md)
      ok = false; // no MangaDex entry, so no chapters from this source
    else if (x.mdLangs && !x.mdLangs.includes(L))
      ok = false; // MangaDex lists no chapters in this language at all
    else {
      // hosted (readable) chapters in this language, one cheap request
      const j = await mdGet(
        "/manga/" + md + "/feed",
        {
          "translatedLanguage[]": [L],
          limit: 10,
          "contentRating[]": MD_RATING,
          includeExternalUrl: 0,
        },
        { ttl: 216e5, persist: true, pri: 2 },
      );
      ok = (Array.isArray(j.data) ? j.data : [])
        .map(chMap)
        .some((c) => c && c.pages > 0);
    }
  }
  x.avail = ok;
  x.availFor = L;
  return ok;
}
const availQ = [];
let availRun = false;
function enVerify(list, max) {
  if (!dlang() || pdown("md")) return;
  list.slice(0, max).forEach((x) => {
    if (
      x &&
      !enKnown(x) &&
      !x.availBusy &&
      !(x.availErr && Date.now() - x.availErr < 6e4) &&
      !availQ.includes(x)
    )
      availQ.push(x);
  });
  if (!availRun && availQ.length) availPump();
}
async function availPump() {
  availRun = true;
  try {
    while (availQ.length && !pdown("md")) {
      const batch = availQ.splice(0, 3);
      const res = await Promise.allSettled(
        batch.map((x) => {
          x.availBusy = true;
          return checkAvail(x).finally(() => {
            x.availBusy = false;
          });
        }),
      );
      res.forEach((r, i) => {
        if (r.status === "rejected") {
          batch[i].availErr = Date.now();
          warnFail("avail", "Couldn't check English chapters:", r.reason);
        }
      });
      later();
      if (page === "title" && TP.tab === "recs") {
        const t = ti(TP.id);
        if (t) renderTpBody(t);
      }
    }
  } finally {
    availRun = false;
    availQ.length = 0;
  }
}
// Verified-English titles first, then titles not checked yet (shown, never hidden while pending), then titles verified without English chapters (dropped unless keepNo).
function enList(list, o = {}) {
  if (!dlang()) return list;
  const unk = list.filter((x) => enRank(x) === 1);
  if (unk.length) enVerify(unk, o.verify || 40);
  return list
    .map((x, i) => [x, enRank(x), i])
    .filter((a) => o.keepNo || a[1] < 2)
    .sort((a, b) => a[1] - b[1] || a[2] - b[2])
    .map((a) => a[0]);
}
// A section that came up short after dropping titles without English chapters pulls another catalog page (bounded).
function enFill(f, have, want) {
  if (
    dlang() &&
    have < want &&
    f.more &&
    !f.busy &&
    !f.err &&
    f.page < 5 &&
    !pdown("al")
  )
    loadMore(f, f.extra);
}
function recsSorted(x) {
  const items = (x.recs || []).map((r) => upsert(r)).filter(Boolean),
    ord = enList(items, { keepNo: true }).map((i) => i.id);
  return (x.recs || [])
    .slice()
    .sort((a, b) => ord.indexOf(+a.id) - ord.indexOf(+b.id));
}
// Library new-chapter check: asks every enabled provider independently for the title's newest chapters in the reader's language
async function recentCheck(x) {
  const lang = readLang(x),
    provs = activeProviders().filter((p) => p.recent);
  const res = await Promise.allSettled(
    provs.map(async (p) => {
      const ref = await p.resolve(x, 2); // library/featured refresh is background work
      return ref
        ? p.recent(x, ref, {
            lang,
            order: "chapter",
            limit: 12,
            fallbackAll: true,
            pri: 2,
          })
        : [];
    }),
  );
  if (provs.length && res.every((r) => r.status === "rejected"))
    throw res[0].reason;
  const rows = mergeChapters(
      res.flatMap((r) => (r.status === "fulfilled" ? r.value : [])),
      srcCtx(),
    ).filter(isReadable),
    mine = rows.filter((r) => r.lang === lang);
  x.chs = (mine.length ? mine : rows).slice(0, 3);
  x.chErr = null;
  const n = Math.max(0, ...mine.map((r) => Math.floor(chNum(r.ch) || 0))); // only chapters the reader can read in their language raise the badge
  if (n > 0) x.latest = Math.max(x.latest || 0, n);
  if (S.lib[x.id]) S.meta[x.id] = compact(x);
}

