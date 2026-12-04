/* js/reader/reader.js — Reader page: shell, navigation, settings, toolbar and keyboard handling. */
// ---- reader page ----
function trackRead(x, c) {
  // progress is saved automatically: library titles update their chapter, other titles go to reading history
  const n = Math.floor(parseFloat(c.ch));
  S.last = x.id;
  S.hist = S.hist || {};
  if (n > 0) {
    if (S.lib[x.id]) {
      if (S.lib[x.id].read < n) return readCh(x.id, n);
    } else {
      const h = S.hist[x.id] || (S.hist[x.id] = { read: 0 }),
        t = lat(x.id) ? Math.min(lat(x.id), n) : n;
      if (h.read < t) {
        h.read = t;
      }
      S.meta[x.id] = compact(x);
    }
  }
  save();
}
function cleanupReader() {
  if (rdObs) {
    rdObs.disconnect();
    rdObs = null;
  }
  clearTimeout(rdSaveT);
}
function closeReader() {
  cleanupReader();
  rdTok++;
  RS = null;
  rdSide = false;
  clearTimeout(rdHideT);
  rdEl.classList.remove("ui-hide");
  if (document.fullscreenElement)
    document.exitFullscreen().catch(() => {});
  rdEl.innerHTML = "";
}
// Settings sidebar: hidden whenever a reader session starts; only the existing settings button (or Esc / a tap outside) toggles it. Not persisted.
let rdSide = false,
  rdHideT = 0,
  rdMX = -99,
  rdMY = -99;
const sideOpen = () => rdSide;
// Toolbar auto-hide: the bar is position:fixed, so hiding it never changes the reading area. It stays while the sidebar is open, while the mouse is over it, and while a chapter is loading or failed.
const HIDE_MS = 3000;
function rdHold() {
  if (!RS || !RS.n || rdSide) return true;
  const b = $(".rd-bar", rdEl);
  return !!(
    b &&
    matchMedia("(hover: hover)").matches &&
    b.matches(":hover")
  );
}
function rdTick() {
  rdHideT = 0;
  if (page !== "read") return;
  if (rdHold()) {
    rdHideT = setTimeout(rdTick, 1500);
    return;
  }
  rdEl.classList.add("ui-hide");
}
function showUI() {
  rdEl.classList.remove("ui-hide");
  clearTimeout(rdHideT);
  rdHideT = setTimeout(rdTick, HIDE_MS);
}
function toggleUI() {
  if (rdEl.classList.contains("ui-hide")) showUI();
  else if (!rdSide) {
    clearTimeout(rdHideT);
    rdEl.classList.add("ui-hide");
  }
}
function neighbors() {
  const n = chNum(RS.c.ch);
  if (n == null) return {};
  const s = seqOf(RS.x, RS.c.lang);
  return {
    prev: [...s].reverse().find((k) => chNum(k.ch) < n),
    next: s.find((k) => chNum(k.ch) > n),
  }; // same language, by chapter number
}
function goChapter(d) {
  const k = neighbors()[d > 0 ? "next" : "prev"];
  if (k) openReader(k.id, RS.mid);
  else
    toast(
      d > 0
        ? "You're at the latest chapter available here"
        : "This is the first chapter available here",
    );
}
function paintNav() {
  if (!RS) return;
  const nb = neighbors();
  [
    ["prev", "[data-rd-prev]"],
    ["next", "[data-rd-next]"],
  ].forEach(([k, s]) =>
    $$(s, rdEl).forEach((b) => {
      b.disabled = !nb[k];
      b.dataset.cid = nb[k] ? nb[k].id : "";
      b.title = nb[k] ? chLabel(nb[k]) : "";
    }),
  );
  const sel = $("#rdSel", rdEl);
  if (!sel) return;
  const seq = seqOf(RS.x, RS.c.lang),
    here = (k) => k.id === RS.c.id || (RS.row && k.key === RS.row.key),
    has = seq.some(here),
    opts = has ? seq : [RS.c, ...seq];
  sel.innerHTML = opts
    .map(
      (k) =>
        `<option value="${esc(k.id)}"${here(k) ? " selected" : ""}>${esc(chLabel(k) + (k.ch != null && k.title ? " – " + k.title : ""))}</option>`,
    )
    .join("");
}
function endHTML() {
  const e = $("#rdEnd", rdEl);
  if (!e || !RS) return;
  const gl = RS.c.groups.length
    ? RS.c.groups.map((g) => esc(g.name)).join(" &amp; ")
    : "no group credited";
  e.innerHTML = `<div class="rd-endt">${esc(chLabel(RS.c))}${RS.n ? " · end" : ""}</div><div class="rd-cred">Chapter pages via ${esc(PN[(RS.src || RS.c).pv] || "Pooru Scans sources")} · Scanlated by ${gl} · Metadata from AniList</div>`;
  paintNav();
}
function syncSettings() {
  const R = RD();
  $$("[data-rs]", rdEl).forEach((g) =>
    $$("button", g).forEach((b) => {
      const on = String(R[g.dataset.rs]) === b.dataset.v;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on);
    }),
  );
  const sb = $("[data-rd-set]", rdEl);
  if (sb) {
    sb.classList.toggle("on", sideOpen());
    sb.setAttribute("aria-expanded", sideOpen());
  }
}
function applyLayout() {
  const R = RD(),
    box = $("#rdPages", rdEl),
    w = $(".rd-wrap", rdEl);
  if (!box || !w) return;
  box.className = "rdp m-" + R.mode + " f-" + R.fit;
  box.style.setProperty("--gap", (R.mode === "strip" ? R.gap : 0) + "px");
  w.classList.toggle("side", sideOpen());
  syncSettings();
}
function setPg(n, fromScroll) {
  if (!RS || !RS.n) return;
  n = Math.max(1, Math.min(RS.n, n));
  RS.pg = n;
  if (RD().mode !== "strip") {
    const els = $$("#rdPages .rp", rdEl);
    els.forEach((el, i) => el.classList.toggle("cur", i === n - 1));
    for (let j = n - 1; j < Math.min(els.length, n + 2); j++) {
      const im = $("img", els[j]);
      if (im) im.loading = "eager";
    } // preload the next pages
    if (!fromScroll) window.scrollTo(0, 0);
  }
  const pg = $("#rdPg", rdEl);
  if (pg) pg.textContent = "Page " + n + " / " + RS.n;
  if (n === RS.n && RS.n > 1) showUI(); // reaching the last page reveals the toolbar, whose next-chapter arrow is the single way forward
  const mid = RS.mid,
    cid = RS.c.id;
  clearTimeout(rdSaveT);
  rdSaveT = setTimeout(() => {
    S.pos = S.pos || {};
    S.pos[mid] = { cid, pg: n };
    save();
  }, 900);
}
function step(d) {
  if (!RS || RD().mode === "strip") return;
  const t = RS.pg + d;
  if (t > RS.n) goChapter(1);
  else if (t < 1) goChapter(-1);
  else setPg(t);
}
function setupPages() {
  const R = RD(),
    els = $$("#rdPages .rp", rdEl);
  RS.n = els.length;
  if (!RS.n) return;
  applyLayout();
  if (rdObs) rdObs.disconnect();
  rdObs = new IntersectionObserver(
    (es) => {
      if (RD().mode !== "strip") return;
      es.forEach((en) => {
        if (en.isIntersecting) setPg(+en.target.dataset.pg, true);
      });
    },
    { rootMargin: "-45% 0px -45% 0px" },
  );
  els.forEach((el) => rdObs.observe(el));
  const sv = (S.pos || {})[RS.mid];
  if (
    R.mode !== "strip" &&
    sv &&
    (normCid(sv.cid) === RS.c.id ||
      (RS.row &&
        RS.row.rels.some((rl) =>
          rl.copies.some((k) => k.id === normCid(sv.cid)),
        ))) &&
    sv.pg > 1 &&
    sv.pg <= RS.n
  )
    RS.pg = sv.pg;
  setPg(RS.pg || 1, true);
  endHTML();
}
// Retry the page list only for errors that may be momentary and that the provider's circuit breaker does not already count (5xx and timeouts trip it
// after two in a row, so a retry there could pause a whole source because of one bad chapter; those go straight to an equivalent copy instead).
const retryable = (e) =>
  !!e &&
  e.kind !== "down" &&
  e.kind !== "missing" &&
  e.kind !== "timeout" &&
  !(e.status >= 500);
async function rdLoad(tok) {
  const box = $("#rdPages", rdEl);
  for (const cp of copiesOf(RS.row, RS.c)) {
    // the selected copy first, then equivalent copies of the same release (same chapter, language and group) from other sources
    const p = PROVIDERS[cp.pv];
    if (!p || !provOn(p) || !readable(cp)) continue;
    try {
      let pg; // page list: one retry (with fresh addresses) before this copy is given up on and the next equivalent copy is tried
      try {
        pg = await p.pages(cp);
      } catch (e1) {
        if (tok !== rdTok || !retryable(e1) || pdown(p.id)) throw e1;
        await sleep(500 + Math.random() * 400);
        pg = await p.pages(cp, { fresh: true });
      }
      if (tok !== rdTok) return;
      if (!pg.urls.length || pg.urls.some((u) => !hostOk(p, u))) {
        const er = new Error(p.name + " returned no usable pages");
        er.kind = "invalid";
        throw er;
      }
      RS.src = cp;
      renderPages(
        box,
        pg,
        cp,
        p,
        copiesOf(RS.row, RS.c).filter(
          (k) => k.id !== cp.id && readable(k),
        ),
      );
      const cr = $(".rs-cred", rdEl);
      if (cr)
        cr.innerHTML = `Language: ${esc(langName(cp.lang))}.<br>Pages via ${esc(p.name)}.<br>Scanlated by ${cp.groups.length ? cp.groups.map((g) => esc(g.name)).join(" &amp; ") : "no group credited"}.<br>Metadata from AniList.`;
      setupPages();
      if (!RS.n) endHTML();
      return;
    } catch (e) {
      warnFail("rd:" + cp.pv, "Pages unavailable:", e);
      if (tok !== rdTok) return;
    }
  }
  const alts = RS.row
    ? RS.row.rels.filter(
        (rl) => rl.gk !== grpKey(RS.c) && rl.copies.some(readable),
      )
    : [];
  box.innerHTML = `<div class="rd-na"><h3>This chapter can't be loaded right now</h3><p>No enabled source could deliver the pages of this release. Pooru Scans never substitutes a different chapter or translation on its own.</p>${alts.length ? `<p>Other ${esc(langName(RS.c.lang))} releases of this chapter:</p><div class="dact">${alts.map((rl) => `<button class="btn-sm" type="button" data-rd-alt="${esc(rl.copies.find(readable).id)}">${esc(rl.group || "No group credited")}</button>`).join("")}</div>` : ""}<div class="dact"><button class="btn-sm" type="button" data-rd-reload>Retry</button></div></div>`;
  endHTML();
}
function rdShell(x, c, tok) {
  const gl = c.groups.length
    ? c.groups.map((g) => esc(g.name)).join(" &amp; ")
    : "no group credited";
  const opt = (k, items) =>
    `<div class="rs-g"><div class="rs-l">${items[0]}</div><div class="rs-opts" data-rs="${k}">${items[1].map(([v, l]) => `<button type="button" data-v="${v}">${l}</button>`).join("")}</div></div>`;
  rdEl.innerHTML = `<header class="rd-bar"><button class="rd-b" type="button" data-rd-title aria-label="Back to ${esc(x.t)}" title="Back to ${esc(x.t)}">${IC.back}</button><div class="rd-id"><div class="rd-ser">${esc(x.t)}</div><div class="rd-chn">${esc(chLabel(c))}${c.ch != null && c.title ? " · " + esc(c.title) : ""}${c.lang ? " · " + esc(langName(c.lang)) : ""}</div></div><div class="rd-pg" id="rdPg" aria-live="polite"></div><div class="rd-nav"><button class="rd-b" type="button" data-rd-prev disabled aria-label="Previous chapter">${IC.prev}</button><button class="rd-b" type="button" data-rd-next disabled aria-label="Next chapter">${IC.next}</button></div><button class="rd-b" type="button" data-rd-set aria-label="Reader settings" title="Reader settings">${IC.set}</button></header><div class="rd-wrap"><main class="rd-main" id="rdMain"><div id="rdPages" class="rdp"><div class="empty">Loading pages…</div></div><div class="rd-end" id="rdEnd"></div></main><aside class="rd-side" id="rdSide" aria-label="Reader settings"><h4>Reader settings</h4>${opt(
    "mode",
    [
      "Reading mode",
      [
        ["strip", "Long strip"],
        ["ltr", "Left to right"],
        ["rtl", "Right to left"],
      ],
    ],
  )}${opt("fit", [
    "Page fit",
    [
      ["width", "Fit width"],
      ["height", "Fit height"],
      ["both", "Fit screen"],
      ["orig", "Original"],
    ],
  ])}${opt("gap", [
    "Page gap (long strip)",
    [
      ["0", "None"],
      ["8", "Small"],
      ["24", "Large"],
    ],
  ])}<div class="rs-g"><div class="rs-l">Chapter</div><select id="rdSel" class="rs-sel"></select></div>${relSelect(RS.row, c)}<div class="rs-cred">Language: ${esc(langName(c.lang))}.<br>Scanlated by ${gl}.<br>Metadata from AniList.</div></aside></div>`;
  applyLayout();
  paintNav();
  showUI();
  ensureAll(x).then(
    () => {
      if (tok === rdTok) {
        paintNav();
        endHTML();
      }
    },
    (e) =>
      warnFail("rdnav", "Chapter list for navigation unavailable:", e),
  );
}
async function showReader(mid, cid) {
  cleanupReader();
  const tok = ++rdTok;
  setMode("read");
  window.scrollTo(0, 0);
  RS = { mid, cid, x: null, c: null, n: 0, pg: 1 };
  rdEl.innerHTML = `<div class="rd-boot"><div class="rd-spin"></div>Loading chapter…</div>`;
  try {
    let x = ti(mid);
    if (!x) {
      await alMedia([mid]);
      x = ti(mid);
    }
    if (!x) {
      const er = new Error("Title not found");
      er.kind = "missing";
      throw er;
    }
    if (tok !== rdTok) return;
    let c = findCh(x, cid);
    if (!c) {
      try {
        await ensureAll(x);
      } catch (_) {}
      if (tok !== rdTok) return;
      c = findCh(x, cid) || (await fetchChapter(cid, x));
    }
    if (tok !== rdTok) return;
    document.title = x.t + " · " + chLabel(c) + " – Pooru Scans";
    Object.assign(RS, { x, c, row: rowOf(x, c), cid: c.id });
    rdShell(x, c, tok);
    if (!readable(c)) {
      $("#rdPages", rdEl).innerHTML =
        `<div class="rd-na"><h3>This chapter can't be read on Pooru Scans</h3><p>This release is only published on an outside site, so Pooru Scans has no pages to show for it.</p></div>`;
      endHTML();
      return;
    }
    trackRead(x, c);
    rdLoad(tok);
  } catch (e) {
    warnFail("reader", "Reader failed to load:", e);
    if (tok !== rdTok) return;
    rdEl.innerHTML = `<div class="rd-boot rd-err"><div>${e.kind === "missing" ? esc(e.message) : "Couldn't load this chapter right now."}</div><div class="dact"><button class="btn-sm" type="button" data-rd-reload>Retry</button><button class="btn-sm" type="button" data-rd-title>Back to title</button></div></div>`;
  }
}
function toggleFs() {
  if (document.fullscreenElement)
    document.exitFullscreen().catch(() => {});
  else if (rdEl.requestFullscreen)
    rdEl
      .requestFullscreen()
      .catch(() => toast("Fullscreen isn't available here"));
  else toast("Fullscreen isn't available in this browser");
}
rdEl.addEventListener("click", (e) => {
  const t = e.target,
    c = (s) => t.closest(s);
  let b;
  if (c("[data-rd-title]")) return openTitle(RS.mid);
  if ((b = c("[data-rd-prev],[data-rd-next]"))) {
    if (!b.disabled && b.dataset.cid) openReader(b.dataset.cid, RS.mid);
    return;
  }
  if (c("[data-rd-set]")) {
    rdSide = !rdSide;
    applyLayout();
    return showUI();
  }
  if (c("[data-rd-reload]")) return showReader(RS.mid, RS.cid);
  if ((b = c("[data-rd-alt]")))
    return openReader(b.dataset.rdAlt, RS.mid);
  if ((b = c("[data-rs] button"))) {
    const k = b.parentNode.dataset.rs,
      R = RD(),
      prev = RS ? RS.pg : 1;
    R[k] = k === "gap" ? +b.dataset.v : b.dataset.v;
    save();
    applyLayout();
    if (k === "mode" && RS && RS.n) {
      if (R.mode === "strip") {
        const el = $(`#rdPages .rp[data-pg="${prev}"]`, rdEl);
        if (el) el.scrollIntoView();
      } else setPg(prev);
    }
    return;
  }
  if (rdSide && !c("#rdSide")) {
    rdSide = false;
    applyLayout();
    return showUI();
  } // a tap outside closes the sidebar
  const m = c("#rdMain");
  if (m && RS && RS.n && !c(".rfail") && !c("button,a,select")) {
    if (RD().mode === "strip") return toggleUI(); // tap the page: show/hide the toolbar; scrolling never triggers a click
    const r = m.getBoundingClientRect(),
      f = (e.clientX - r.left) / r.width,
      rtl = RD().mode === "rtl"; // paged modes: outer 35% turns the page, the middle toggles the toolbar
    if (f > 0.65) step(rtl ? -1 : 1);
    else if (f < 0.35) step(rtl ? 1 : -1);
    else toggleUI();
  }
});
rdEl.addEventListener("mousemove", (e) => {
  if (Math.abs(e.clientX - rdMX) + Math.abs(e.clientY - rdMY) < 8) return;
  rdMX = e.clientX;
  rdMY = e.clientY;
  showUI();
}); // small jitter doesn't count
rdEl.addEventListener("focusin", () => showUI());
rdEl.addEventListener("change", (e) => {
  if ((e.target.id === "rdSel" || e.target.id === "rdRel") && RS)
    openReader(e.target.value, RS.mid);
});
document.addEventListener("keydown", (e) => {
  if (page === "read") showUI();
  if (
    page !== "read" ||
    !RS ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    (e.target.matches && e.target.matches("input,select,textarea"))
  )
    return;
  const rtl = RD().mode === "rtl";
  if (e.key === "Escape" && rdSide) {
    rdSide = false;
    applyLayout();
    return;
  }
  if (e.key === "ArrowRight") step(rtl ? -1 : 1);
  else if (e.key === "ArrowLeft") step(rtl ? 1 : -1);
  else if (e.key === "f" || e.key === "F") toggleFs();
});
if (location.hash) route();

