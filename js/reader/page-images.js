/* js/reader/page-images.js — Reader page images: at-home lookup, image reporting, retry, alternative-copy fallback. */
// ---- Reader: MangaDex at-home page images, with group credit, retry and no broken-image icons ----
const rdCache = new Map();
async function atHome(id, fresh) {
  const c = rdCache.get(id);
  if (c && !fresh && Date.now() - c.t < 24e4 /* MangaDex hosts expire; 4 min is well inside that */) return c.v;
  const v = await mdGet("/at-home/server/" + id, fresh ? { forcePort443: "true" } : null, { pri: 0 }); // a retry asks for a different node, on port 443 // never cached by the HTTP layer: the returned host is only valid for a short time
  if (!v || !v.baseUrl || !v.chapter) {
    const er = new Error("MangaDex sent no image server");
    er.kind = "invalid";
    throw er;
  }
  rdCache.set(id, { t: Date.now(), v });
  return v;
}
let rptOff = false;
function reportImg(url, ok, bytes, ms) {
  // MangaDex asks clients to report image loads from its @Home network; not needed for uploads.mangadex.org
  if (rptOff || /^https:\/\/uploads\.mangadex\.org\//.test(url)) return;
  try {
    fetch(MD_REPORT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url,
        success: ok,
        bytes: bytes || 0,
        duration: Math.round(ms || 0),
        cached: false,
      }),
      keepalive: true,
    }).catch(() => {
      rptOff = true;
    });
  } catch (_) {
    rptOff = true;
  }
}
// Page images are plain <img> requests (no CORS involved), so they load straight from MangaDex@Home / uploads.mangadex.org: faster, and they
// don't spend the Worker's request quota. The Worker image route is the fallback; if direct loading keeps failing in this browser
// (and has never worked), the route order flips for the rest of the session.
let imgDirectOk = 0,
  imgDirectBad = 0,
  imgProxyFirst = false;
const imgUrl = (u, tries) =>
  PROXY && imgProxyFirst !== (tries % 2 === 1) ? imgSrc(u) : u;
function attachPage(el, st, i, tries) {
  const img = $("img", el),
    n = +el.dataset.pg,
    t0 = performance.now(),
    url = (tries >= 2 && st.saver ? st.saver : st.urls)[i],
    rp = st.prov.report,
    direct = !st.prov.local && !(PROXY && imgProxyFirst !== (tries % 2 === 1)); // same-origin provider images take no part in the direct-vs-proxy route choice
  let settled = false,
    stall = 0;
  const done = () => {
    settled = true;
    clearTimeout(stall);
  };
  img.onload = () => {
    if (settled) return;
    done();
    if (direct) imgDirectOk++;
    el.classList.add("ok");
    const f = $(".rfail", el);
    if (f) f.remove();
    if (rp) {
      const pe = performance.getEntriesByName(img.currentSrc).pop() || {};
      rp(url, true, pe.encodedBodySize, performance.now() - t0);
    }
  };
  img.onerror = async () => {
    if (settled) return;
    done();
    if (rp) rp(url, false, 0, performance.now() - t0);
    if (direct && ++imgDirectBad >= 3 && !imgDirectOk && PROXY) imgProxyFirst = true;
    if (tries < 3) {
      // wait (longer each time), ask the provider for fresh page addresses once, then retry this page by the other route
      await sleep((tries ? 1500 : 450) + Math.random() * 600);
      try {
        st.fresh =
          st.fresh ||
          st.prov
            .pages(st.c, { fresh: true })
            .then((a) => {
              if (
                a.urls.length === st.urls.length &&
                a.urls.every((u) => hostOk(st.prov, u))
              )
                { st.urls = a.urls; st.saver = a.saver || st.saver; }
            })
            .finally(() =>
              setTimeout(() => {
                st.fresh = null;
              }, 5000),
            );
        await st.fresh;
      } catch (_) {}
      return attachPage(el, st, i, tries + 1);
    }
    if (await altPage(el, st, i)) return; // still failing: the same page from an equivalent copy of this release
    el.classList.remove("ok");
    img.removeAttribute("src");
    if (!$(".rfail", el)) {
      el.insertAdjacentHTML(
        "beforeend",
        `<button class="btn-sm rfail" type="button">Page ${n} couldn't be loaded. Retry</button>`,
      );
      $(".rfail", el).onclick = () => {
        $(".rfail", el).remove();
        attachPage(el, st, i, 0);
      };
    }
  };
  // a request that neither loads nor fails (a stalled image node) is treated as a failure instead of leaving a blank page
  stall = setTimeout(() => {
    if (!settled && !(img.complete && img.naturalWidth)) img.onerror();
  }, 25000);
  img.src = st.prov.local ? url : imgUrl(url, tries); // an upload provider's own URLs (same site or its Worker) never go through the MangaDex image proxy
}
// Page-level fallback. Page i of another copy is used only when that copy is the same release (same chapter, language and scanlation group;
// st.alts only ever holds such copies) AND has exactly the same number of pages, so page i is the same page. Otherwise nothing is substituted.
async function altPage(el, st, i) {
  for (const cp of st.alts) {
    const p = PROVIDERS[cp.pv];
    if (!p || !provOn(p) || pdown(p.id)) continue;
    let pg;
    try {
      pg = await (st.altPg.get(cp.id) ||
        st.altPg.set(cp.id, p.pages(cp)).get(cp.id));
    } catch (_) {
      st.altPg.delete(cp.id);
      continue;
    }
    if (
      !pg.urls ||
      pg.urls.length !== st.urls.length ||
      pg.urls.some((u) => !hostOk(p, u))
    )
      continue;
    const ok = await new Promise((done) => {
      const t = new Image();
      t.onload = () => done(true);
      t.onerror = () => done(false);
      t.referrerPolicy = "no-referrer";
      t.src = p.local ? pg.urls[i] : imgSrc(pg.urls[i]);
    });
    if (!ok) continue;
    const img = $("img", el);
    img.onerror = null;
    img.onload = () => {
      el.classList.add("ok");
      const f = $(".rfail", el);
      if (f) f.remove();
    };
    el.dataset.via = p.id;
    img.src = p.local ? pg.urls[i] : imgSrc(pg.urls[i]);
    return true;
  }
  return false;
}
function renderPages(box, pg, c, prov, alts) {
  const st = {
    urls: pg.urls.slice(),
    saver: pg.saver || null,
    prov,
    c,
    alts: alts || [],
    altPg: new Map(),
    fresh: null,
  };
  box.innerHTML = st.urls
    .map(
      (u, i) =>
        `<div class="rp" data-pg="${i + 1}"><img alt="Page ${i + 1}" loading="${i < 3 ? "eager" : "lazy"}"${i === 0 ? ' fetchpriority="high"' : ""} decoding="async" referrerpolicy="no-referrer"></div>`,
    )
    .join("");
  $$(".rp", box).forEach((el, i) => attachPage(el, st, i, 0));
}
