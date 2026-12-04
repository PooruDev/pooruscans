/* js/pages/home.js — Home rendering: Latest updates markup, For You rows, carousels, hero, navigation, Random pick and start-up calls. */
// ---- Latest Updates (Home): real chapters from MangaDex, with release times and scanlation-group credit ----
const EXT =
  '<svg class="lu-ext" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-label="Opens on the publisher\'s site"><path d="M7 17 17 7M8 7h9v9"/></svg>';
function ago(t) {
  const m = Math.floor((Date.now() - t) / 6e4);
  if (!(m >= 0)) return "";
  if (m < 1) return "Just now";
  if (m < 60) return m + "m ago";
  const h = Math.floor(m / 60);
  if (h < 24) return h + "h ago";
  const d = Math.floor(h / 24);
  return d < 30
    ? d + "d ago"
    : new Date(t).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year:
          new Date(t).getFullYear() === new Date().getFullYear()
            ? undefined
            : "numeric",
      });
}
function latestHTML(x) {
  const rows = (x.lch || [])
    .slice(0, 3)
    .map((c) => {
      const time = c.at ? ago(Date.parse(c.at)) : "",
        inner = `<span class="lu-ch-name"><span class="lu-ch-n">${esc(chLabel(c))}${c.lang && c.lang !== (dlang() || prefLang()) ? " · " + esc(c.lang.toUpperCase()) : ""}</span>${c.group ? `<span class="lu-ch-grp">${esc(c.group)}</span>` : ""}</span><time class="lu-ch-time" datetime="${esc(c.at)}">${time}</time>`,
        tip = esc(
          chLabel(c) +
            (c.group ? " · " + c.group : "") +
            (c.ts
              ? " · " +
                new Date(c.ts).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })
              : "") +
            (c.lang ? " · " + langName(c.lang) : "") +
            " · via " +
            (PN[c.pv] || "source"),
        );
      return `<div class="lu-ch" role="button" tabindex="0" data-rd="${esc(c.id)}" data-id="${x.id}" title="${tip}">${inner}</div>`;
    })
    .join("");
  return `<div class="lu-item" data-id="${x.id}" tabindex="0" role="group" aria-label="${esc(x.t)}"><div class="lu-cover" style="${x.img ? "background-image:" + cssUrl(x.img) : ""}">${ph(x)}</div><div class="lu-body"><div class="lu-title">${esc(x.t)}</div><div class="lu-chs">${rows}</div></div></div>`;
}
function homeEmpty() {
  const f = feeds.latest;
  if (f.busy || (!f.at && !f.err && !pdown("md") && !pdown("al")))
    return "Loading the latest chapters…";
  if (mdFile) return esc(MD_HELP);
  if (f.err || pdown("md") || pdown("al"))
    return `${healing("latest") ? "Couldn't reach the chapter sources yet. Retrying automatically…" : "Couldn't load the latest chapters."}${f.diag ? ` <small>${esc(f.diag)}</small>` : ""}${viaProxy ? "" : " If this keeps happening, run the included server.mjs: some browsers are refused by MangaDex."} <button class="btn-sm" data-act="latest">Retry now</button>`;
  return `No recent chapters found.${f.diag ? ` <small>${esc(f.diag)}</small>` : ""}`;
}
const match = (x) =>
  !q ||
  (x.t + " " + x.genre + " " + (x.names || ""))
    .toLowerCase()
    .includes(q.toLowerCase());
function settings() {
  const on = S.notif;
  return `<div class="set-list"><div class="set-row"><div>New-chapter alerts<small>Get notified the moment a tracked title updates.</small></div><button class="btn-sm" data-act="notif">${on ? "On" : "Turn on"}</button></div><div class="set-row"><div>Default content language<small>${dlang() ? "Lists, rankings and Latest updates favour titles with English chapters. Other languages stay available from each title's language menu." : "Lists show titles in every language; other languages are labelled."}</small></div><button class="btn-sm" data-act="ulang">${dlang() ? "English first" : "All languages"}</button></div><div class="set-row"><div>Check your sources<small>Re-checks AniList and MangaDex for your pinned and tracked titles.</small></div><button class="btn-sm" data-act="check">Check now</button></div><div class="set-row"><div>Simulate a new chapter<small>Demo: bumps one library title so you can see alerts.</small></div><button class="btn-sm" data-act="sim">Simulate</button></div><div class="set-row"><div>Reset library<small>Clears everything you track on this device.</small></div><button class="btn-sm" data-act="reset">Reset</button></div><div class="set-row"><div>Data source<small>Titles, descriptions, covers, ratings, rankings and recommendations come from AniList. Chapters, release times and reading pages come from the enabled sources (${activeProviders()
    .map((p) => p.name)
    .join(
      ", ",
    )}) and are credited to the scanlation groups that release them.</small></div></div></div>`;
}
const feat = () => {
  const base = enList(popIds().map(ti).filter(Boolean)),
    w = base.filter((x) => x.img);
  return (w.length ? w : base).slice(0, 4);
};
function refresh() {
  const cp = carPos(); // re-rendering must not snap a carousel back to its first title
  const home = view === "Home",
    lib = T.filter((x) => S.lib[x.id]);
  heroEl.hidden = !home;
  contentEl.classList.toggle("solo", !home); // only For You has the featured panel and the side rail
  const h = {
    Home: "Latest updates",
    Explore: "Explore",
    Library: "Your library",
    Community: "Community",
    Updates: "New chapters",
    Settings: "Settings",
    Account: "Sign in",
    Plans: "Membership plans",
  }[view];
  const authV = view === "Account" || view === "Plans";
  $("#mainHead").style.display = authV ? "none" : "";
  document.body.classList.toggle("auth-page", authV);
  grid.classList.toggle("lu", home);
  grid.classList.toggle("ex-grid", view === "Explore");
  grid.classList.toggle("lib-grid", view === "Library");
  head.textContent = h;
  $("#mainHead a").style.display = home ? "" : "none";
  $("#exPanel").hidden = view !== "Explore";
  $("#secRec").hidden = $("#secAdded").hidden = !home;
  $(".search input").placeholder =
    view === "Library"
      ? "Search your library"
      : view === "Explore"
        ? "Search by title"
        : "Search titles";
  let html = "";
  if (view === "Account") html = authPageHTML();
  else if (view === "Plans") html = plansPageHTML();
  else if (view === "Settings") html = settings();
  else if (view === "Community") html = communityHTML();
  else if (view === "Library") html = libraryHTML();
  else if (view === "Explore") {
    syncEx();
    html = exploreHTML();
  } else if (view === "Updates") {
    const list = lib.filter((x) => unread(x.id));
    html = list.length
      ? list.map(cardHTML).join("")
      : `<div class="empty">You're all caught up. New chapters for titles in your library show up here.</div>`;
  } else {
    // For You: Latest updates, exactly PER_PAGE titles per page, from the paginated MangaDex model
    const f = feeds.latest,
      all = f.ids.map(ti).filter((x) => x && x.lch && x.lch.length),
      pages = Math.max(1, Math.ceil(all.length / PER_PAGE));
    if (f.page > pages) f.page = pages;
    const list = all.slice((f.page - 1) * PER_PAGE, f.page * PER_PAGE);
    html = list.length
      ? list.map(latestHTML).join("")
      : `<div class="empty">${homeEmpty()}</div>`;
  }
  if (grid._h !== html) {
    grid.innerHTML = html;
    grid._h = html;
  }
  carSync();
  if (home) homeRows();
  carRestore(cp);
  renderPager();
  const n = lib.reduce((a, x) => a + (unread(x.id) ? 1 : 0), 0);
  $$(".nav-item .tag").forEach((t) => {
    t.textContent = n;
    t.hidden = !n;
  });
  const ping = $(".icon-btn .ping");
  if (ping) ping.hidden = !n;
  $$(".nav-item,.tab").forEach((e) =>
    e.classList.toggle(
      "active",
      e.textContent.replace(/\d+$/, "").trim() ===
        (view === "Home"
          ? e.classList.contains("tab")
            ? "For you"
            : "Home"
          : view),
    ),
  );
  const fl = feat();
  if (heroI >= fl.length) heroI = 0;
  const L = ti(S.last) || lib[0];
  $$(
    "#continueThumb, .progress-track, .continue-row, .btn-continue",
  ).forEach((e) => {
    e.style.display = L ? "" : "none";
  });
  if (L) {
    const r = progOf(L.id),
      m = lat(L.id),
      pct = m ? Math.round((r / m) * 100) : 0;
    $("#continueThumb").style.background =
      bg(L) + "linear-gradient(160deg,#3c3c3c,#0d0d0d)";
    $(".continue-title").textContent = L.t;
    $(".continue-sub").textContent =
      "Chapter " + r + (m ? " of " + m : "");
    $(".progress-fill").style.width = pct + "%";
    $$(".continue-row span")[0].textContent = m
      ? m - r + " chapters left"
      : "Ongoing";
    $$(".continue-row span")[1].textContent = pct + "%";
  } else {
    $(".continue-title").textContent = "Nothing in progress";
    $(".continue-sub").textContent =
      "Open a chapter and it will show up here.";
  }
  renderHero(fl[heroI]);
  $$(".carousel-ind span").forEach((e, i) => {
    e.hidden = i >= fl.length;
    e.classList.toggle("on", i === heroI);
  });
  try {
    rpSync();
  } catch (e) {
    warnOnce("rp", "Random pick could not update:", e);
  }
}
// For You rows built from data already loaded: Recommended follows the genres of the titles you track or read; Recently Added is AniList's newest entries.
const setHTML = (el, html) => {
  if (el._h !== html) {
    el.innerHTML = html;
    el._h = html;
  }
};
function homeRows() {
  const mine = T.filter((x) => S.lib[x.id] || progOf(x.id) > 0),
    have = new Set(mine.map((x) => x.id)),
    cnt = {};
  mine.forEach((x) =>
    (x.genres || []).forEach((g) => {
      cnt[g] = (cnt[g] || 0) + 1;
    }),
  );
  const all = enList(
      popIds()
        .map(ti)
        .filter((x) => x && !have.has(x.id)),
      { verify: 60 },
    ),
    sc = (x) => (x.genres || []).reduce((s, g) => s + (cnt[g] || 0), 0);
  const tuned = mine.length
      ? all
          .map((x, i) => [x, sc(x), i])
          .filter((a) => a[1] > 0)
          .sort(
            (a, b) =>
              enRank(a[0]) - enRank(b[0]) || b[1] - a[1] || a[2] - b[2],
          )
          .map((a) => a[0])
      : [],
    rec = (tuned.length ? tuned : all).slice(0, 15);
  enFill(feeds.pop, all.length, 15);
  setHTML(
    $("#recGrid"),
    rec.length
      ? rec.map(cardHTML).join("")
      : `<div class="empty">${feeds.pop.err ? (healing("feed:" + feeds.pop.sort + ":") ? "Couldn't load titles yet. Retrying automatically…" : "Couldn't load titles right now.") : feeds.pop.busy || feeds.pop.more ? "Loading titles…" : "No titles found yet."}</div>`,
  );
  $("#recNote").textContent = tuned.length
    ? ""
    : "Popular picks to start with. Track a few titles and this list will follow your taste.";
  const addAll = enList(feeds.added.ids.map(ti).filter(Boolean), {
      verify: 60,
    }),
    add = addAll.slice(0, 15);
  enFill(feeds.added, addAll.length, 15);
  setHTML(
    $("#addGrid"),
    add.length
      ? add.map(cardHTML).join("")
      : `<div class="empty">${feeds.added.err ? (healing("feed:" + feeds.added.sort + ":") ? "Couldn't load titles yet. Retrying automatically…" : "Couldn't load titles right now.") : feeds.added.busy || feeds.added.more ? "Loading titles…" : "Nothing to show yet."}</div>`,
  );
  carSync();
}
// Carousel: scrolls one visible page at a time with scroll-snap (smooth, touch-friendly); the buttons disable at the ends and hide when everything fits.
function carStep(g, dir) {
  const vp = $("#" + g),
    c = vp && $(".card", vp);
  if (!c) return;
  const gap = parseFloat(getComputedStyle(vp).columnGap) || 0,
    per = Math.max(
      1,
      Math.round((vp.clientWidth + gap) / (c.offsetWidth + gap)),
    );
  vp.scrollBy({ left: dir * per * (c.offsetWidth + gap) });
}
function carPos() {
  const m = {};
  $$(".car-vp").forEach((v) => {
    if (v.id && v.scrollLeft) m[v.id] = v.scrollLeft;
  });
  return m;
}
function carRestore(m) {
  Object.keys(m).forEach((id) => {
    const v = $("#" + id);
    if (v) {
      v.style.scrollBehavior = "auto";
      v.scrollLeft = m[id];
      v.style.scrollBehavior = "";
    }
  });
  carSync();
}
function carSync() {
  $$(".car-vp").forEach((vp) => {
    const g = vp.id,
      pv = $('[data-car-prev="' + g + '"]'),
      nx = $('[data-car-next="' + g + '"]');
    if (!pv || !nx) return;
    const over = vp.scrollWidth > vp.clientWidth + 2;
    pv.parentNode.hidden = !over;
    pv.disabled = vp.scrollLeft <= 2;
    nx.disabled = vp.scrollLeft + vp.clientWidth >= vp.scrollWidth - 2;
  });
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-car-prev],[data-car-next]");
  if (b)
    carStep(
      b.dataset.carPrev || b.dataset.carNext,
      b.dataset.carPrev ? -1 : 1,
    );
});
document.addEventListener(
  "scroll",
  (e) => {
    if (e.target.classList && e.target.classList.contains("car-vp"))
      carSync();
  },
  { capture: true, passive: true },
);
addEventListener("resize", carSync);
let heroShown = null;
const editorialFor = (x) =>
  EDITORIAL[x.id] ||
  EDITORIAL[x.t] ||
  (x.alts || []).map((a) => EDITORIAL[a]).find(Boolean) ||
  {};
const headHTML = (h) =>
  String(h)
    .split(/\s*\|\s*/)
    .map((l) => esc(l).replace(/\*([^*]+)\*/g, "<em>$1</em>"))
    .join("<br>");
function shorten(t, max) {
  t = String(t || "")
    .replace(/\s*\((?:source|written by)[^)]*\)\s*$/i, "")
    .trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max),
    i = Math.max(
      cut.lastIndexOf(". "),
      cut.lastIndexOf("! "),
      cut.lastIndexOf("? "),
    );
  return i > max * 0.5
    ? cut.slice(0, i + 1)
    : cut.replace(/\s+\S*$/, "") + "…";
}
function heroMetaLine(x) {
  const st = {
    completed: "Completed",
    hiatus: "Hiatus",
    releasing: "Ongoing",
    upcoming: "Upcoming",
    cancelled: "Cancelled",
  }[x.status];
  return [
    x.genres && x.genres[0],
    st,
    lat(x.id) ? lat(x.id) + " chapters" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
function renderHero(x) {
  const m = $("#heroMeta"),
    t = $("#heroTitle"),
    r = $("#heroRule"),
    d = $("#heroDesc"),
    copy = $("#heroCopy"),
    stats = $(".hero-meta");
  $(".hero-actions").hidden = !x;
  if (!x) {
    [m, t, r, d, stats].forEach((e) => {
      e.hidden = true;
    });
    heroBg("");
    heroCover(null);
    heroShown = null;
    return;
  }
  const ed = editorialFor(x),
    meta = ed.meta || heroMetaLine(x),
    head = ed.head || x.t,
    desc = ed.desc || shorten(x.desc, 260);
  m.textContent = meta || "";
  m.hidden = !meta;
  t.innerHTML = head ? headHTML(head) : "";
  t.hidden = !head;
  d.textContent = desc || "";
  d.hidden = !desc;
  r.hidden = !desc;
  const vals = [
    x.rating,
    lat(x.id) || null,
    x.year && x.year !== "–" ? x.year : null,
  ];
  $$(".hero-meta > div").forEach((el, i) => {
    el.hidden = !vals[i];
    $(".num", el).textContent = vals[i] || "";
  });
  stats.hidden = !vals.some(Boolean);
  heroBg(x.img);
  heroCover(x);
  if (heroShown !== x.id) {
    heroShown = x.id;
    copy.classList.remove("swap");
    void copy.offsetWidth;
    copy.classList.add("swap");
  }
}
let heroCoverId = null;
function heroCover(x) {
  // sharp, unblurred cover: same source as the blurred background (x.img first, then other known sources); hidden when none loads
  const box = $("#heroCover"),
    im = $("#heroCoverImg");
  if (!box || !im) return;
  const list =
    x && x.img
      ? [x.img, ...(x.imgs || []).filter((u) => u !== x.img)]
      : [];
  if (!list.length) {
    box.hidden = true;
    heroCoverId = null;
    im.removeAttribute("src");
    return;
  }
  box.hidden = false;
  if (heroCoverId === x.id && im.getAttribute("src") === list[0]) return;
  heroCoverId = x.id;
  let i = 0;
  im.onerror = () => {
    if (++i < list.length) im.src = list[i];
    else {
      box.hidden = true;
      im.removeAttribute("src");
    }
  };
  im.onload = () => {
    box.hidden = false;
  };
  box.classList.remove("swap");
  void box.offsetWidth;
  box.classList.add("swap");
  im.alt = x.t;
  im.src = list[0];
}
let heroBgUrl = "";
function heroBg(u) {
  // the featured cover, reused as a blurred full-panel background; two layers cross-fade when the featured title changes
  const box = $(".hero-bg");
  if (!box) return;
  heroEl.classList.toggle("has-bg", !!u);
  if (!u || u === heroBgUrl) {
    if (!u) heroBgUrl = "";
    return;
  }
  heroBgUrl = u;
  const [a, b] = box.querySelectorAll("i"),
    cur = box.querySelector("i.on"),
    next = cur === a ? b : a;
  next.style.backgroundImage = cssUrl(u);
  next.classList.add("on");
  if (cur) cur.classList.remove("on");
}
function go(v) {
  if (page !== "home") leaveToHome();
  view = v;
  if (v === "Home") loadLatest();
  q = v === "Explore" ? EX.q : "";
  $(".search input").value = q;
  if (v === "Explore" && !EX.loaded) loadExplore();
  if (v === "Community") loadBoard();
  refresh();
  window.scrollTo({ top: 0, behavior: "smooth" });
}
$$(".nav-item,.tab").forEach((e) =>
  e.addEventListener("click", () => {
    const t = e.textContent.replace(/\d+$/, "").trim();
    go(t === "For you" ? "Home" : t);
  }),
);
$("#openLib").onclick = () => go("Library");
$(".search input").addEventListener("input", (e) => {
  // one search box: it filters the library on Library, and searches titles in Explore from anywhere else
  if (page !== "home") leaveToHome();
  q = e.target.value.trim();
  if (view === "Library") return refresh();
  exSetQ(q);
  if (view !== "Explore") go("Explore");
});
const gridClick = (e) => {
  const bm = e.target.closest("[data-bm]");
  if (bm) return toggle(+bm.dataset.bm);
  const cs = e.target.closest("[data-cm-scope]");
  if (cs) {
    CM.scope = cs.dataset.cmScope;
    loadBoard();
    return refresh();
  }
  const a = e.target.closest("[data-act]");
  if (a) {
    const k = a.dataset.act;
    if (k === "notif") {
      if (!("Notification" in window)) {
        S.notif = !S.notif;
      } else if (S.notif) S.notif = false;
      else
        Notification.requestPermission().then((r) => {
          S.notif = r === "granted";
          save();
          refresh();
          toast(
            S.notif
              ? "Alerts on"
              : "Notifications are blocked in your browser",
          );
        });
      save();
      refresh();
    }
    if (k === "ulang") {
      if (S.dl === "all") delete S.dl;
      else S.dl = "all";
      save();
      T.forEach((x) => {
        x.lch = null;
        x.lts = 0;
      });
      lu = null;
      Object.assign(feeds.latest, {
        ids: [],
        page: 1,
        at: 0,
        err: false,
      });
      loadLatest(true);
      refresh();
      return;
    }
    if (k === "check") {
      toast("Checking AniList and MangaDex…");
      live(true);
    }
    if (k === "exretry") {
      resetProviders();
      loadExplore();
    }
    if (k === "cmretry") {
      const ck = cmKey();
      delete CM.data[ck];
      delete CM.err[ck];
      loadBoard();
      refresh();
    }
    if (k === "retry") {
      resetProviders();
      feeds.pop.err = false;
      feeds.pop.more = true;
      boot();
    }
    if (k === "latest") {
      resetProviders();
      loadLatest(true);
    }
    if (k === "sim") {
      const ids = Object.keys(S.lib);
      if (!ids.length) return toast("Add a title to your library first");
      const id = +ids[Math.floor(Math.random() * ids.length)];
      S.latest[id] = lat(id) + 1;
      save();
      refresh();
      notify(nameOf(id) + ": chapter " + lat(id) + " is out");
    }
    if (k === "reset" && confirm("Clear your whole library?")) {
      S = {
        v: 3,
        lib: {},
        latest: {},
        last: null,
        notif: S.notif,
        seen: {},
        ids: {},
        seedIds: S.seedIds,
        meta: {},
        pending: {},
        bad: S.bad,
        pd: S.pd,
        legacy: {},
        hist: {},
        pos: {},
        rd: S.rd,
        src: S.src,
        lg: {},
        dl: S.dl,
      };
      save();
      refresh();
      toast("Library cleared");
    }
    return;
  }
  const lc = e.target.closest(".lu-ch");
  if (lc && lc.getAttribute("href")) return;
  const rd = e.target.closest("[data-rd]");
  if (rd) return openReader(rd.dataset.rd, +rd.dataset.id);
  if (e.target.closest(".lu-novel")) return;
  const li = e.target.closest(".lu-item");
  if (li) return openTitle(+li.dataset.id);
  const c = e.target.closest(".card");
  if (c) openTitle(+c.dataset.id);
};
[grid, $("#recGrid"), $("#addGrid")].forEach((g) =>
  g.addEventListener("click", gridClick),
);
grid.addEventListener("change", (e) => {
  const s = e.target.closest("[data-cm-season]");
  if (s) {
    CM.season = s.value;
    CM.scope = "seasonal";
    loadBoard();
    refresh();
  }
});
$(".btn-continue").onclick = () => {
  const h0 = feat()[heroI],
    id = S.last != null ? S.last : h0 && h0.id;
  if (id != null) readNow(id);
};
$(".btn-primary").onclick = () => {
  const h0 = feat()[heroI];
  if (h0) readNow(h0.id);
};
$(".btn-ghost").onclick = () => {
  const h0 = feat()[heroI];
  if (!h0) return;
  if (!S.lib[h0.id]) toggle(h0.id);
  else toast("Already in your library");
};
const arrows = $$(".hero-arrows button");
arrows[0].onclick = () => {
  const n = Math.max(1, feat().length);
  heroI = (heroI + n - 1) % n;
  refresh();
};
arrows[1].onclick = () => {
  const n = Math.max(1, feat().length);
  heroI = (heroI + 1) % n;
  refresh();
};
$(".avatar").onclick = () => profile();
$("#mainHead a").onclick = () => go("Explore");
$(".continue-thumb").onclick = () => $(".btn-continue").click();
$("#trendList").addEventListener("click", (e) => {
  const t = e.target.closest(".trend-item");
  if (t) openTitle(+t.dataset.id);
});
$("#luPager").addEventListener("click", (e) => {
  const b = e.target.closest("[data-pg]");
  if (b && !b.disabled) goPage(+b.dataset.pg);
});
$$(
  ".nav-item,.tab,.icon-btn:not(.theme-toggle),.avatar,.row-head a",
).forEach((e) => {
  e.tabIndex = 0;
  e.setAttribute("role", "button");
});
[$("#cardScroll"), $("#recGrid"), $("#addGrid")].forEach((g) =>
  g.addEventListener("keydown", (e) => {
    if (
      e.key === "Enter" &&
      e.target.matches(".card, .lu-item, .lu-ch[role=button]")
    )
      e.target.click();
  }),
);
$("#trendList").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.matches(".trend-item"))
    e.target.click();
});
document.addEventListener("keydown", (e) => {
  if (
    e.key === "Enter" &&
    e.target.matches(
      ".nav-item,.tab,.icon-btn:not(.theme-toggle),.avatar,.row-head a",
    )
  )
    e.target.click();
  if (e.key === "Escape") closeM();
});
// ---- Random pick (right rail): one random Korean/Chinese title that has chapters; the dice picks another without leaving the page ----
// Pool = titles from the Latest updates feed (MangaDex Korean + Chinese originals), so every candidate has real chapters. Titles with readable chapters found elsewhere also qualify.
var RP;
const rpLang = (c) => !dlang() || c.lang === dlang();
const rpOk = (x) =>
  !!x &&
  !x.novel &&
  ((x.lch && x.lch.some(rpLang)) ||
    (x.chsAll || []).some((c) => readable(c) && rpLang(c)));
function rpPool() {
  const all = T.filter(rpOk),
    w = all.filter((x) => x.img);
  return w.length ? w : all;
}
// Fallback while no title has confirmed chapters yet (sources slow or down): real catalog titles whose chapters are not ruled out.
// They open the title page (which loads the chapters itself); "Read" stays disabled until chapters are confirmed. Nothing is invented.
function rpFallback() {
  const seen = new Set();
  return [...popIds(), ...feeds.added.ids]
    .filter((id) => !seen.has(id) && seen.add(id))
    .map(ti)
    .filter((x) => x && x.t && !x.novel && enRank(x) !== 2);
}
function rpPaint(x, soft) {
  const $t = $("#rpTitle"),
    $m = $("#rpMeta"),
    th = $("#rpThumb"),
    ok = !!x;
  $("#rpRead").disabled = !ok || !!soft;
  $("#rpRead").title = soft ? "Checking which chapters are available…" : "";
  $("#rpDice").disabled = !ok;
  $t.classList.toggle("link", ok);
  if (ok) {
    $t.tabIndex = 0;
    $t.setAttribute("role", "link");
  } else {
    $t.removeAttribute("tabindex");
    $t.removeAttribute("role");
  }
  if (!ok) {
    const f = feeds.latest;
    th.style.background = "linear-gradient(160deg,#3c3c3c,#0d0d0d)";
    $("#rpPh").innerHTML = "";
    $m.hidden = true;
    $t.textContent = "Random pick";
    $("#rpDesc").textContent = mdFile
      ? "Random picks need the included server: run node server.mjs."
      : (f.err || feeds.pop.err) && !f.busy && !f.ids.length
        ? "Couldn't load titles yet. Retrying automatically…"
        : "Looking for titles with chapters available.";
    return;
  }
  th.style.background =
    bg(x) + "linear-gradient(160deg," + x.c1 + "," + x.c2 + ")";
  $("#rpPh").innerHTML = ph(x);
  th.setAttribute("aria-label", "Open details for " + x.t);
  $t.textContent = x.t;
  const gs = (
    x.genres && x.genres.length ? x.genres : x.genre ? [x.genre] : []
  )
    .slice(0, 3)
    .join(" · ");
  $("#rpRating").textContent = x.rating != null ? x.rating : "–";
  $("#rpGenres").textContent = gs;
  $m.hidden = false;
  $("#rpDesc").textContent =
    shorten(x.descFull || x.desc || x.blurb, 190) ||
    "No description available yet.";
}
function rpPick(next) {
  // next = true: always a different title when there is one
  RP = RP || { id: null, key: "" };
  const vp = rpPool(),
    pool = vp.length ? vp : rpFallback(),
    cur = RP.id,
    others = next ? pool.filter((x) => x.id !== cur) : pool,
    src = others.length ? others : pool;
  const x = src.length
    ? src[Math.floor(Math.random() * src.length)]
    : null;
  RP.id = x ? x.id : null;
  RP.soft = !!x && !vp.length;
  RP.key = "";
  rpSync();
}
function rpSync() {
  // called from refresh(): keeps the current pick stable, fills it in when titles arrive, repaints only when its data changed.
  // The panel itself is never removed or emptied of its structure: with nothing to show it keeps its title, buttons and a status line.
  if (!$("#rpPanel")) return;
  RP = RP || { id: null, key: "", soft: false };
  const vp = rpPool();
  let x = RP.id != null ? ti(RP.id) : null,
    soft = false;
  if (x && rpOk(x)) soft = false;
  else if (x && RP.soft && !vp.length && rpFallback().includes(x)) soft = true;
  else x = null;
  if (!x) {
    const src = vp.length ? vp : rpFallback();
    x = src.length ? src[Math.floor(Math.random() * src.length)] : null;
    soft = !!x && !vp.length;
    RP.id = x ? x.id : null;
  }
  RP.soft = soft;
  const key = x
    ? [
        x.id,
        x.t,
        x.img,
        x.rating,
        soft ? "s" : "v",
        (x.genres || []).join(),
        (x.descFull || x.desc || x.blurb || "").length,
      ].join("|")
    : "none:" + (mdFile ? 1 : 0) + (feeds.latest.err ? 1 : 0) + (feeds.pop.err ? 1 : 0) + (feeds.latest.busy ? 1 : 0);
  if (key === RP.key) return;
  RP.key = key;
  rpPaint(x, soft);
}
$("#rpRead").onclick = () => {
  if (RP && RP.id != null) readNow(RP.id);
};
$("#rpDice").onclick = (e) => {
  e.preventDefault();
  const b = e.currentTarget,
    y = window.scrollY,
    x0 = window.scrollX;
  b.classList.remove("spin");
  void b.offsetWidth;
  b.classList.add("spin");
  rpPick(true);
  if (window.scrollY !== y || window.scrollX !== x0)
    window.scrollTo(x0, y);
};
$("#rpThumb").onclick = () => {
  if (RP && RP.id != null) openTitle(RP.id);
};
$("#rpTitle").onclick = () => {
  if (RP && RP.id != null) openTitle(RP.id);
};
$("#rpPanel").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.matches("#rpThumb, #rpTitle"))
    e.target.click();
});
refresh();
trend();
boot();
const tick = () => {
  live();
  loadLatest();
};
setInterval(tick, 15 * 60 * 1000);
setInterval(() => {
  if (!document.hidden) loadLatest();
}, LATEST_TTL); // keeps Latest updates fresh; the page you are on is preserved
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) tick();
});
