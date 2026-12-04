/* js/pages/title.js — Title details page: chapter grouping and list, recommendations, art and page events. */
// ---- chapter helpers ----
const findCh = (x, cid) => {
  const id = normCid(cid);
  for (const r of x.chsAll || [])
    for (const rl of r.rels)
      for (const k of rl.copies) if (k.id === id) return k;
  return [...(x.chs || []), ...(x.lch || [])].find((k) => k.id === id);
};
async function fetchChapter(cid, x) {
  // a chapter opened by direct URL that isn't in any loaded list
  const [pv, pid] = splitCid(cid),
    p = PROVIDERS[pv];
  if (!p || !p.chapter || !provOn(p)) {
    const er = new Error("Chapter not found");
    er.kind = "missing";
    throw er;
  }
  return p.chapter(pid, x);
}
const chKeyOf = (r) => {
  const n = chNum(r.ch);
  return n != null
    ? "n" + n
    : r.ch != null && r.ch !== ""
      ? "s" + normG(r.ch)
      : normG(r.title)
        ? "t" + normG(r.title)
        : "i" + r.id;
};
// One group per chapter number; inside it one line per release (language + scanlation group), every release kept.
function chGroups(x) {
  const lg = curLang(x),
    q = String(TP.q || "")
      .trim()
      .toLowerCase(),
    m = new Map();
  (TP.allLang ? x.chsAll : x.chsAll.filter((r) => r.lang === lg)).forEach(
    (r) => {
      const k = chKeyOf(r);
      let g = m.get(k);
      if (!g) {
        g = { k, n: chNum(r.ch), ch: r.ch, title: "", lines: [] };
        m.set(k, g);
      }
      if (!g.title && r.title) g.title = r.title;
      r.rels.forEach((rl) => {
        const c = rl.copies.find(readable) || rl.copies[0];
        g.lines.push({ c, ok: readable(c), rl });
      });
    },
  );
  let list = [...m.values()];
  list.forEach((g) =>
    g.lines.sort(
      (a, b) =>
        (b.c.lang === lg) - (a.c.lang === lg) ||
        b.ok - a.ok ||
        langName(a.c.lang).localeCompare(langName(b.c.lang)),
    ),
  );
  if (TP.hideNA)
    list = list
      .filter((g) => g.lines.some((l) => l.ok))
      .map((g) =>
        Object.assign(g, { lines: g.lines.filter((l) => l.ok) }),
      );
  if (q)
    list = list.filter((g) =>
      (
        (g.ch != null ? "chapter " + g.ch : "") +
        " " +
        g.title +
        " " +
        g.lines.map((l) => langName(l.c.lang) + " " + l.c.group).join(" ")
      )
        .toLowerCase()
        .includes(q),
    );
  return list;
}
function chGroupHTML(x, g) {
  // one compact row per chapter: label (+ title) and release date. Opens the preferred readable release; other releases stay selectable inside the reader.
  const n = g.n,
    done = n > 0 && progOf(x.id) >= Math.floor(n),
    label =
      g.ch != null && g.ch !== ""
        ? "Chapter " + g.ch
        : g.title || "Oneshot";
  const l = g.lines.find((k) => k.ok) || g.lines[0],
    c = l.c,
    when = c.at ? Date.parse(c.at) : 0;
  const date = when
    ? `<span class="ch-d" title="${esc(new Date(when).toLocaleString())}">${esc(ago(when))}</span>`
    : "";
  const inner = `<span class="ch-n">${esc(label)}</span>${g.ch != null && g.ch !== "" && g.title ? `<span class="ch-t">${esc(g.title)}</span>` : `<span class="ch-sp"></span>`}${date}`;
  return l.ok
    ? `<button class="ch-line${done ? " done" : ""}" type="button" data-rd="${esc(c.id)}">${inner}</button>`
    : `<div class="ch-line na" title="Not currently readable in Pooru Scans">${inner}<span class="ch-na">Unavailable</span></div>`;
}
function chListHTML(x) {
  const lg = curLang(x),
    list = chGroups(x),
    n = list.reduce((s, g) => s + g.lines.length, 0);
  if (TP.sort === "asc") list.reverse();
  const pages = Math.max(1, Math.ceil(list.length / PERP));
  TP.pg = Math.min(Math.max(1, TP.pg), pages);
  const pager =
    pages > 1
      ? `<nav class="pager" aria-label="Chapter pages"><button class="pg pg-nav" type="button" data-tpg="${TP.pg - 1}"${TP.pg <= 1 ? " disabled" : ""}>← <span>Previous</span></button>${pageList(
          TP.pg,
          pages,
        )
          .map((v) =>
            v === "…"
              ? `<span class="pg-gap">…</span>`
              : `<button class="pg${v === TP.pg ? " on" : ""}" type="button" data-tpg="${v}"${v === TP.pg ? ' aria-current="page"' : ""}>${v}</button>`,
          )
          .join(
            "",
          )}<button class="pg pg-nav" type="button" data-tpg="${TP.pg + 1}"${TP.pg >= pages ? " disabled" : ""}><span>Next</span> →</button></nav>`
      : "";
  const body = list
    .slice((TP.pg - 1) * PERP, TP.pg * PERP)
    .map((g) => chGroupHTML(x, g))
    .join("");
  return {
    count: `${list.length} chapters${TP.allLang ? "" : " in " + esc(langName(lg))}`,
    html: `<div class="chl">${body || `<div class="empty">${TP.q ? "No chapters match your search." : "No chapters to show."}</div>`}</div>${pager}`,
  };
}
// ---- title details page ----
async function showTitle(id) {
  const tok = ++tpTok;
  setMode("title");
  window.scrollTo(0, 0);
  if (TP.id !== id)
    Object.assign(TP, {
      id,
      tab: "chapters",
      sort: "desc",
      pg: 1,
      hideNA: false,
      more: false,
      det: false,
      allLang: false,
      q: "",
    });
  let x = ti(id);
  if (x) renderTitle(x);
  else tpEl.innerHTML = `<div class="tp-load">Loading…</div>`;
  try {
    if (!x) {
      await alMedia([id]);
      x = ti(id);
      if (!x) {
        const er = new Error("Title not found");
        er.kind = "missing";
        throw er;
      }
    }
    if (tok !== tpTok) return;
    renderTitle(x);
    if (!x.detail) {
      await loadDetail(x);
      if (tok !== tpTok) return;
      renderTitle(x);
    }
  } catch (e) {
    warnFail("title", "Title page failed to load:", e);
    if (tok !== tpTok) return;
    if (!ti(id)) {
      tpEl.innerHTML = `<div class="tp-err">${e.kind === "missing" ? "This title couldn't be found." : "Couldn't load this title right now."} <button class="btn-sm" type="button" data-tp-retry>Retry</button> <button class="btn-sm" type="button" data-tp-home>Back to browse</button></div>`;
      return;
    }
  }
  if (tok !== tpTok) return;
  x = ti(id);
  loadTpChapters(x, tok);
}
async function loadTpChapters(x, tok) {
  if (x.chsAll || mdFile) {
    renderTpBody(x);
    return;
  }
  x.chErr = null;
  renderTpBody(x);
  const hk = "ch:" + x.id;
  try {
    await ensureAll(x);
  } catch (e) {
    x.chErr = e;
    warnFail("ch", "Chapter list unavailable:", e);
  }
  // a source that failed, or a list that is missing pages because a request failed, is fetched again automatically;
  // pages that already arrived are cached, so only the missing ones are requested
  const bad =
    x.chErr ||
    Object.values(x.srcStat || {}).some(
      (st) => st.state === "error" || (st.diag && st.diag.incomplete),
    );
  if (bad)
    healSet(hk, () => {
      if (page !== "title" || TP.id !== x.id) return healOk(hk);
      x.chErr = null;
      x.chsAll = null;
      if (!x.md) {
        x.md = undefined;
        x.mdFresh = true;
      }
      return loadTpChapters(x, tpTok);
    });
  else healOk(hk);
  if (tok === tpTok && page === "title") renderTpBody(x);
}
function renderTitle(x) {
  document.title = x.t + " – Pooru Scans";
  const l = S.lib[x.id],
    pr = progOf(x.id),
    m = lat(x.id),
    st = stLabel(x.status),
    staff = x.staff || [];
  const au = [
      ...new Set(
        staff
          .filter((s) => /story|author|original/i.test(s.role))
          .map((s) => s.n),
      ),
    ],
    ar = [
      ...new Set(
        staff.filter((s) => /art|illust/i.test(s.role)).map((s) => s.n),
      ),
    ];
  const people =
    (au.length ? `<span><b>Author</b>${esc(au.join(", "))}</span>` : "") +
    (ar.length ? `<span><b>Artist</b>${esc(ar.join(", "))}</span>` : "");
  const facts = [
    x.rating ? "★ " + x.rating : "",
    st,
    x.year && x.year !== "–" ? x.year : "",
    x.genre,
    m ? m + " chapters" : "",
  ]
    .filter(Boolean)
    .map((v) => `<span>${esc(v)}</span>`)
    .join(`<i aria-hidden="true">·</i>`);
  const tags = (x.genres || [])
    .map(
      (g) =>
        `<button class="tp-tag g" type="button" data-genre="${esc(g)}">${esc(g)}</button>`,
    )
    .join("");
  const desc = x.descFull || x.desc || x.blurb || "",
    LIM = 300,
    long = desc.length > LIM + 80,
    cut = desc.slice(0, LIM).replace(/\s+\S*$/, "") + "…";
  const kv = (k, v) =>
    v ? `<div class="tp-kv"><span>${k}</span><div>${v}</div></div>` : "";
  const more =
    kv("Alternative titles", esc((x.altList || []).join(" · "))) +
    kv("Authors", esc(au.join(", "))) +
    kv("Artists", esc(ar.join(", "))) +
    kv("Status", st) +
    kv("Year", x.year && x.year !== "–" ? esc(x.year) : "") +
    kv("Genres", esc((x.genres || []).join(", "))) +
    kv("Tags", esc((x.tags || []).slice(0, 24).join(", "))) +
    kv("Chapters", m ? String(m) : "") +
    kv("AniList score", x.score ? x.score + " / 100" : "") +
    kv(
      "Popularity",
      x.pop ? Number(x.pop).toLocaleString() + " readers on AniList" : "",
    ) +
    kv(
      "Other staff",
      esc(
        staff
          .filter((s) => !(au.includes(s.n) || ar.includes(s.n)))
          .map((s) => s.n + (s.role ? " (" + s.role + ")" : ""))
          .join(" · "),
      ),
    ) +
    kv(
      "Official publishers",
      esc(
        (x.links || [])
          .map((k) => k.name)
          .filter(Boolean)
          .join(", "),
      ),
    ) +
    kv("Source", x.novel ? "Adapted from a novel" : "") +
    kv(
      "Chapter sources",
      esc(srcNames(x)) +
        ", credited to the scanlation groups that release them",
    ) +
    kv("Metadata", "AniList");
  tpEl.innerHTML = `<section class="tp-top"><div class="tp-cover" style="background:${bg(x)}linear-gradient(160deg,${x.c1},${x.c2})">${ph(x)}</div><div class="tp-info"><h1 class="tp-title display">${esc(x.t)}</h1>${(x.altList || []).length ? `<div class="tp-alt">${esc(x.altList.slice(0, 3).join(" · "))}</div>` : ""}${people ? `<div class="tp-people">${people}</div>` : ""}${facts ? `<div class="tp-facts">${facts}</div>` : ""}${tags ? `<div class="tp-tags">${tags}</div>` : ""}<div class="tp-act"><button class="btn-primary" type="button" data-readnow>${pr > 0 ? "Continue Reading" : "Start Reading"}</button><button class="btn-ghost" type="button" data-lib>${l ? "In Library · Remove" : "Add to Library"}</button>${l ? `<select class="rs-sel tp-lang" data-shelf aria-label="Reading list">${SHELVES.map(([k, n]) => `<option value="${k}"${shelfOf(x.id) === k ? " selected" : ""}>${n}</option>`).join("")}</select>` : ""}</div>${desc ? `<p class="tp-desc">${esc(long && !TP.more ? cut : desc)}${long ? ` <button class="tp-inline" type="button" data-more aria-expanded="${!!TP.more}">${TP.more ? "See less" : "See more"}</button>` : ""}</p>` : ""}${more ? `<h2 class="tp-kvs-h">More details</h2><div class="tp-kvs">${more}</div>` : ""}</div></section><nav class="tp-tabs" role="tablist" aria-label="Title sections">${[
    ["chapters", "Chapters"],
    ["comments", "Comments"],
    ["art", "Art"],
    ["related", "Related"],
    ["recs", "Recommendations"],
  ]
    .map(
      ([k, v]) =>
        `<button class="tp-tab${TP.tab === k ? " on" : ""}" type="button" role="tab" aria-selected="${TP.tab === k}" data-tab="${k}">${v}</button>`,
    )
    .join("")}</nav><div class="tp-body" id="tpBody"></div>`;
  renderTpBody(x);
}
function recCards(list, label) {
  return `<div class="recs">${list
    .map((k) => {
      const ok = label ? k.type === "MANGA" : true,
        u = label
          ? k.img
          : (k.coverImage &&
              (k.coverImage.large || k.coverImage.medium)) ||
            "",
        t = label ? k.t : alTitle(k);
      return `<div class="rec${ok ? "" : " na"}" ${ok ? `data-rec="${k.id}" tabindex="0" role="button"` : ""}><div class="rec-c" style="${/^https:\/\//.test(u) ? "background-image:" + cssUrl(u) : ""}"></div><div class="rec-t">${esc(t)}</div>${
        label
          ? `<div class="rec-r">${esc(
              (k.format && k.format !== "MANGA"
                ? k.format.replace(/_/g, " ") + " · "
                : "") +
                String(k.rel || "")
                  .replace(/_/g, " ")
                  .toLowerCase(),
            )}</div>`
          : ""
      }</div>`;
    })
    .join("")}</div>`;
}
function tpChapters(x) {
  if (mdFile) return `<div class="empty">${esc(MD_HELP)}</div>`;
  if (!x.chsAll)
    return x.chErr
      ? `<div class="empty">Couldn't load chapters right now. This doesn't mean there are none.${healing("ch:" + x.id) ? " Retrying automatically…" : ""} <button class="btn-sm" type="button" data-tp-chretry>Retry now</button></div>`
      : `<div class="empty">Loading chapters from all sources…</div>`;
  const failed = Object.entries(x.srcStat || {})
    .filter(([, s]) => s.state === "error" || !!(s.diag && s.diag.incomplete))
    .map(([id]) => PN[id]);
  if (!x.chsAll.length)
    return failed.length
      ? `<div class="empty">Couldn't load chapters from ${esc(failed.join(", "))}, so this list may be incomplete. This doesn't mean there are none.${healing("ch:" + x.id) ? " Retrying automatically…" : ""} <button class="btn-sm" type="button" data-tp-chretry>Retry now</button></div>${srcNote(x)}`
      : `<div class="empty">No chapters have been found for this title yet.</div>${srcNote(x)}`; // only when every enabled source answered and none had a chapter
  const stats = langStats(x.chsAll),
    lg = curLang(x),
    L = chListHTML(x),
    anyOk = x.chsAll.some(readable),
    fell =
      !TP.allLang &&
      !(S.lg || {})[x.id] &&
      lg !== "en" &&
      !(stats.get("en") && stats.get("en").ok);
  const langSel =
    stats.size > 1
      ? `<label class="tp-chk">Language <select class="rs-sel tp-lang" data-lang aria-label="Chapter language"><option value="*"${TP.allLang ? " selected" : ""}>All languages</option>${[
          ...stats.entries(),
        ]
          .sort(
            (p, q) =>
              q[1].ok - p[1].ok ||
              String(p[0]).localeCompare(String(q[0])),
          )
          .map(
            ([k, v]) =>
              `<option value="${esc(k)}"${!TP.allLang && k === lg ? " selected" : ""}>${esc(langName(k))} · ${v.n}</option>`,
          )
          .join("")}</select></label>`
      : "";
  return `${fell ? `<div class="pop-note">No English chapters are available for this title yet, so it is showing ${esc(langName(lg))}.${stats.size > 1 ? " Use the language menu to switch." : ""}</div>` : ""}${anyOk ? "" : `<div class="empty">Chapters exist for this title, but none can be read online on Pooru Scans: they are published on another site.</div>`}<div class="tp-ctl"><div class="tp-count" id="chCount">${L.count}</div><div class="tp-ctl-r">${langSel}<input class="tp-q" type="search" data-chq placeholder="Search chapters" value="${esc(TP.q || "")}" aria-label="Search chapters"><label class="tp-chk"><input type="checkbox" data-hide${TP.hideNA ? " checked" : ""}> Hide unavailable</label><button class="btn-sm" type="button" data-sort>${TP.sort === "asc" ? "Oldest first ↑" : "Newest first ↓"}</button></div></div><div id="chWrap">${L.html}</div>${srcNote(x)}`;
}
async function loadArt(x) {
  x.artBusy = true;
  x.artList = [];
  try {
    const md = await mdId(x);
    if (md) {
      const j = await mdGet(
        "/cover",
        { "manga[]": [md], limit: 100, "order[volume]": "asc" },
        { ttl: 864e5 },
      );
      x.artList = (Array.isArray(j.data) ? j.data : [])
        .map((c) =>
          c && c.attributes && c.attributes.fileName
            ? imgSrc(
                `https://uploads.mangadex.org/covers/${md}/${c.attributes.fileName}.512.jpg`,
              )
            : null,
        )
        .filter(Boolean);
    }
  } catch (e) {
    warnFail("art", "Cover art unavailable:", e);
  }
  x.artBusy = false;
  if (TP.id === x.id && TP.tab === "art" && page === "title")
    renderTpBody(x);
}
function tpArt(x) {
  if (x.artList === undefined && !mdFile) loadArt(x);
  const urls = [
    ...new Set(
      [x.img, ...(x.imgs || []), x.banner, ...(x.artList || [])].filter(
        (u) => /^https:\/\//.test(u || ""),
      ),
    ),
  ];
  if (!urls.length)
    return `<div class="empty">${x.artBusy ? "Loading art…" : "No artwork available."}</div>`;
  return `<div class="art-g">${urls.map((u) => `<div class="art-i"><img src="${esc(u)}" alt="Artwork for ${esc(x.t)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.parentNode.remove()"></div>`).join("")}</div>${x.artBusy ? `<div class="pop-note">Loading more art from MangaDex…</div>` : ""}`;
}
function renderTpBody(x) {
  const box = $("#tpBody");
  if (!box || TP.id !== x.id) return;
  $$(".tp-tab", tpEl).forEach((b) => {
    const on = b.dataset.tab === TP.tab;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", on);
  });
  const wait = x.detail ? "" : "Loading…";
  box.innerHTML =
    TP.tab === "chapters"
      ? tpChapters(x)
      : TP.tab === "comments"
        ? `<div class="empty">Comments aren't available on Pooru Scans yet.</div>`
        : TP.tab === "art"
          ? tpArt(x)
          : TP.tab === "related"
            ? x.rels && x.rels.length
              ? recCards(x.rels, true)
              : `<div class="empty">${wait || "No related titles listed on AniList."}</div>`
            : x.recs && x.recs.length
              ? recCards(recsSorted(x), false)
              : `<div class="empty">${wait || "No recommendations available yet."}</div>`;
}
function rerenderTitle() {
  const x = ti(TP.id),
    y = window.scrollY;
  if (x) {
    renderTitle(x);
    window.scrollTo(0, y);
  }
}
tpEl.addEventListener("input", (e) => {
  if (!e.target.matches("[data-chq]")) return;
  const x = ti(TP.id);
  if (!x || !x.chsAll) return;
  TP.q = e.target.value;
  TP.pg = 1;
  const L = chListHTML(x),
    w = $("#chWrap", tpEl),
    c = $("#chCount", tpEl);
  if (w) w.innerHTML = L.html;
  if (c) c.innerHTML = L.count;
});
tpEl.addEventListener(
  "toggle",
  (e) => {
    if (e.target.matches && e.target.matches(".tp-det"))
      TP.det = e.target.open;
  },
  true,
);
tpEl.addEventListener("change", (e) => {
  if (e.target.matches("[data-shelf]")) {
    const x = ti(TP.id),
      s = SHELVES.find((z) => z[0] === e.target.value);
    if (x && s && S.lib[x.id]) {
      S.lib[x.id].shelf = s[0];
      save();
      toast("Moved to " + s[1]);
    }
    return;
  }
  if (e.target.matches("[data-lang]")) {
    const x = ti(TP.id),
      v = e.target.value;
    if (x) {
      TP.allLang = v === "*";
      if (v !== "*") {
        S.lg[x.id] = v;
        save();
      }
      TP.pg = 1;
      renderTpBody(x);
    }
    return;
  }
  if (e.target.matches("[data-hide]")) {
    TP.hideNA = e.target.checked;
    TP.pg = 1;
    const x = ti(TP.id);
    if (x) renderTpBody(x);
  }
});
tpEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.matches(".rec[data-rec]"))
    e.target.click();
});
tpEl.addEventListener("click", (e) => {
  const t = e.target,
    x = ti(TP.id),
    c = (s) => t.closest(s);
  if (c("[data-tp-retry]")) {
    resetProviders();
    return showTitle(TP.id);
  }
  if (c("[data-tp-home]")) return leaveToHome();
  if (!x) return;
  let b;
  if ((b = c("[data-tab]"))) {
    TP.tab = b.dataset.tab;
    return renderTpBody(x);
  }
  if (c("[data-readnow]")) return readNow(x.id);
  if (c("[data-lib]")) {
    toggle(x.id);
    return rerenderTitle();
  }
  if (c("[data-more]")) {
    TP.more = !TP.more;
    return rerenderTitle();
  }
  if ((b = c("[data-genre]"))) {
    exChange({
      q: "",
      type: "",
      status: "",
      genre: EX_GENRES.includes(b.dataset.genre) ? b.dataset.genre : "",
    });
    return go("Explore");
  }
  if (c("[data-sort]")) {
    TP.sort = TP.sort === "asc" ? "desc" : "asc";
    TP.pg = 1;
    return renderTpBody(x);
  }
  if ((b = c("[data-tpg]"))) {
    if (!b.disabled) {
      TP.pg = +b.dataset.tpg;
      renderTpBody(x);
      const h = $(".tp-ctl", tpEl);
      if (h) h.scrollIntoView({ block: "start" });
    }
    return;
  }
  if (c("[data-tp-chretry]")) {
    healOk("ch:" + x.id);
    resetProviders();
    x.chErr = null;
    x.chsAll = null;
    if (!x.md) {
      x.md = undefined;
      x.mdFresh = true;
    }
    return loadTpChapters(x, tpTok);
  }
  if ((b = c("[data-rd]"))) return openReader(b.dataset.rd, x.id);
  if ((b = c("[data-n]"))) {
    readCh(x.id, +b.dataset.n);
    toast("Marked read up to chapter " + b.dataset.n);
    return renderTpBody(x);
  }
  if ((b = c("[data-rec]"))) return openTitle(+b.dataset.rec);
});

