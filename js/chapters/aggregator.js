/* js/chapters/aggregator.js — Provider registry, chapter merge/aggregation, alternative releases and gap helpers. */
// ===== Source system: provider adapters + one aggregator =====
// Every chapter source is an adapter registered with registerProvider(). The site never talks to a source directly: the aggregator
// (aggChapters) asks every enabled adapter independently, merges the answers into one list, and picks a release per chapter.
// Adapter contract:  { id, name, priority (lower = preferred), enabled, status, langs: "all" | [codes], caps: {search, chapters, pages},
//   hosts: [approved image hostnames], docs, resolve(x) -> ref | null, chapters(x, ref) -> { list, partial? },
//   chapter(pid, x) -> chapter (optional, for direct links), pages(chapter, { fresh }) -> { urls }, report?(url, ok, bytes, ms) }
// Chapter shape every adapter returns: { id: "<provider>:<pid>", pv, pid, ch, vol, title, lang, at, ts, pages, ext, groups: [{id, name}], group }.
// To add a source: review its terms and API rules first, implement the contract with documented/permitted access only, call
// registerProvider() once. Nothing in the details page or reader changes.
/*PURE-START*/
const LANG_ALIAS = {
  "es-la": "es-419",
  "pt-br": "pt-BR",
  "zh-hk": "zh-HK",
};
function langName(code) {
  // human label for a chapter language; unknown codes are shown as-is, never guessed
  const k = String(code || "")
    .trim()
    .toLowerCase();
  if (!k) return "Unknown language";
  const ro = /-ro$/.test(k),
    base = ro ? k.slice(0, -3) : k,
    tag = LANG_ALIAS[base] || base;
  let n = "";
  try {
    n = new Intl.DisplayNames(["en"], { type: "language" }).of(tag) || "";
  } catch (_) {}
  if (!n || n.toLowerCase() === tag.toLowerCase()) n = base.toUpperCase();
  return ro ? n + " (romanized)" : n;
}
const normCid = (id) =>
  !id ? id : String(id).includes(":") ? String(id) : "md:" + id; // bare UUIDs in old links/progress are MangaDex ids
const splitCid = (id) => {
  const s = normCid(id),
    i = s.indexOf(":");
  return [s.slice(0, i), s.slice(i + 1)];
};
const chNum = (v) => {
  if (v == null || v === "") return null;
  const s = String(v).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
};
const normG = (v) =>
  String(v || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, ""); // unicode-aware: Korean/Japanese/Cyrillic group names must stay distinct
const grpKey = (c) =>
  (c.groups || [])
    .map((g) => normG(g.name))
    .filter(Boolean)
    .sort()
    .join("+");
const hostOk = (p, u) => {
  if (p.urlOk) return !!p.urlOk(u); // a provider served through this site's own proxy (same-origin URLs, e.g. a Komga library)
  try {
    const x = new URL(u);
    return (
      x.protocol === "https:" &&
      (p.hosts || []).some(
        (h) => x.hostname === h || x.hostname.endsWith("." + h),
      )
    );
  } catch (_) {
    return false;
  }
};
const isReadable = (c) => !!c && c.pages > 0;
// Merge copies from every provider into one row per chapter and language. Rows keep every release (scanlation group) and every
// provider copy of a release, so the reader can fall back to an equivalent copy. Nothing is ever invented: rows come only from copies.
function mergeChapters(
  copies,
  { rank = () => 0, down = () => false } = {},
) {
  const buckets = new Map();
  for (const c of copies) {
    if (!c || !c.id) continue;
    const n = chNum(c.ch),
      lang = String(c.lang || "").toLowerCase();
    const k =
      n != null
        ? lang + "|n" + n
        : c.ch != null && c.ch !== ""
          ? lang + "|s" + normG(c.ch)
          : normG(c.title)
            ? lang + "|t" + normG(c.title)
            : lang + "|id" + c.id;
    (buckets.get(k) || buckets.set(k, []).get(k)).push(c);
  }
  const rows = [];
  buckets.forEach((list, k) => {
    // the same number in two volumes is two chapters only when one group itself released both; a different group's label is just a label
    const per = new Map();
    list.forEach((c) => {
      if (c.vol) {
        const g = c.pv + "|" + grpKey(c);
        (per.get(g) || per.set(g, new Set()).get(g)).add(c.vol);
      }
    });
    const split = [...per.values()].some((s) => s.size > 1);
    const parts = new Map();
    if (split) {
      const cnt = new Map();
      list.forEach(
        (c) => c.vol && cnt.set(c.vol, (cnt.get(c.vol) || 0) + 1),
      );
      const main = [...cnt.entries()].sort((a, b) => b[1] - a[1])[0][0];
      list.forEach((c) => {
        const v = c.vol || main;
        (parts.get(v) || parts.set(v, []).get(v)).push(c);
      });
    } else parts.set("", list);
    parts.forEach((pl, v) =>
      rows.push(buildRow(k + (v ? "|v" + v : ""), pl, { rank, down })),
    );
  });
  const nn = (r) => {
    const n = chNum(r.ch);
    return n == null ? -1 : n;
  };
  return rows.sort(
    (a, b) =>
      nn(b) - nn(a) ||
      (b.ts || 0) - (a.ts || 0) ||
      String(a.lang).localeCompare(String(b.lang)),
  );
}
function buildRow(key, list, ctx) {
  const maxPg = Math.max(0, ...list.map((c) => c.pages || 0));
  const cmp = (a, b) =>
    isReadable(b) - isReadable(a) ||
    ctx.down(a.pv) - ctx.down(b.pv) ||
    (a.pages < maxPg * 0.5) - (b.pages < maxPg * 0.5) ||
    ctx.rank(a.pv) - ctx.rank(b.pv) ||
    (b.pages || 0) - (a.pages || 0) ||
    (b.ts || 0) - (a.ts || 0);
  const rels = new Map();
  list
    .slice()
    .sort(cmp)
    .forEach((c) => {
      const g = grpKey(c);
      (rels.get(g) || rels.set(g, []).get(g)).push(c);
    });
  const rl = [...rels.entries()]
    .map(([gk, copies]) => ({ gk, group: copies[0].group || "", copies }))
    .sort((a, b) => cmp(a.copies[0], b.copies[0]));
  const best = rl[0].copies[0],
    vols = list.map((c) => c.vol).filter(Boolean);
  return Object.assign({}, best, {
    key,
    rels: rl,
    nrel: rl.length,
    vol: best.vol || vols[0] || null,
  });
}
// copies of the SAME release (same scanlation group) in preferred order; never a different translation or group
function copiesOf(row, c) {
  const gk = grpKey(c),
    rl = row && row.rels.find((r) => r.gk === gk),
    list = rl ? rl.copies : [c];
  return [c, ...list.filter((k) => k.id !== c.id)];
}
function langStats(rows) {
  const m = new Map();
  rows.forEach((r) => {
    const e = m.get(r.lang) || m.set(r.lang, { n: 0, ok: 0 }).get(r.lang);
    e.n++;
    if (isReadable(r)) e.ok++;
  });
  return m;
}
// Ask every provider independently. One failing, empty or slow provider never affects the others.
async function aggregate(provs, x, ctx) {
  const res = await Promise.allSettled(
    provs.map(async (p) => {
      const ref = await p.resolve(x);
      if (!ref) return { state: "nomatch", list: [] };
      const r = await p.chapters(x, ref);
      return {
        state: "ok",
        list: r.list || [],
        partial: !!r.partial,
        diag: r.diag,
      };
    }),
  );
  const stat = {},
    copies = [];
  let firstErr = null;
  res.forEach((r, i) => {
    const p = provs[i];
    if (r.status === "fulfilled") {
      stat[p.id] = {
        state: r.value.state,
        n: r.value.list.length,
        partial: r.value.partial,
        diag: r.value.diag,
      };
      r.value.list.forEach((c) => copies.push(c));
    } else {
      stat[p.id] = {
        state: "error",
        why: (r.reason && r.reason.message) || "failed",
      };
      firstErr = firstErr || r.reason;
    }
  });
  if (
    provs.length &&
    Object.values(stat).every((s) => s.state === "error")
  )
    throw firstErr; // nothing answered at all: the page offers a retry
  return { rows: mergeChapters(copies, ctx), stat };
}
/*PURE-END*/
const PROVIDERS = {};
function registerProvider(p) {
  PROVIDERS[p.id] = p;
  PN[p.id] = p.name;
  gates[p.id] = gates[p.id] || { gap: p.gap || 500, next: 0 };
  pfails[p.id] = pfails[p.id] || 0;
  return p;
}
const prio = (p) => {
  const o = ((S.src || {}).prio || {})[p.id];
  return Number.isFinite(+o) && o !== undefined ? +o : p.priority;
};
const provOn = (p) =>
  !!p.enabled &&
  p.status !== "disabled" &&
  !((S.src || {}).off || {})[p.id];
const activeProviders = () =>
  Object.values(PROVIDERS)
    .filter(provOn)
    .sort((a, b) => prio(a) - prio(b));
const srcCtx = () => ({
  rank: (id) => (PROVIDERS[id] ? prio(PROVIDERS[id]) : 99),
  down: (id) => (pdown(id) ? 1 : 0),
});
async function aggChapters(x) {
  const r = await aggregate(activeProviders(), x, srcCtx());
  x.chsAll = r.rows;
  x.srcStat = r.stat;
  x.chErr = null;
  const pl = readLang(x),
    n = Math.max(
      0,
      ...r.rows
        .filter((c) => c.lang === pl && isReadable(c))
        .map((c) => Math.floor(chNum(c.ch) || 0)),
    ); // same rule as recentCheck: only chapters in the reader's language raise the badge
  if (n > 0) x.latest = Math.max(x.latest || 0, n);
  if (S.lib[x.id]) S.meta[x.id] = compact(x);
  return r.rows;
}
// Language shown for a title: the reader's choice, else the last language they picked, else English; falls back to the language with the most readable chapters.
function curLang(x) {
  const st = langStats(x.chsAll || []),
    pref = (S.lg || {})[x.id] || "en";
  if (st.has(pref) && st.get(pref).ok) return pref;
  let best = null;
  st.forEach((v, k) => {
    if (!best || v.ok > st.get(best).ok) best = k;
  });
  return best != null && st.get(best).ok ? best : pref;
}
function seqOf(x, lang) {
  const l = lang != null ? lang : curLang(x),
    m = new Map();
  (x.chsAll || []).forEach((c) => {
    const n = chNum(c.ch);
    if (c.lang === l && isReadable(c) && n != null && !m.has(n))
      m.set(n, c);
  });
  return [...m.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
}
function ensureAll(x) {
  if (x.chsAll) return Promise.resolve();
  return (
    x.chsP ||
    (x.chsP = aggChapters(x).finally(() => {
      x.chsP = null;
    }))
  );
}
// Admin hook for future source management (no UI yet): window.PooruSources.list() / setPriority(id, n) / setEnabled(id, bool)
window.PooruSources = {
  list: () =>
    Object.values(PROVIDERS).map((p) => ({
      id: p.id,
      name: p.name,
      enabled: provOn(p),
      priority: prio(p),
      langs: p.langs,
      caps: p.caps,
      status: pdown(p.id) ? "paused: " + pwhy(p.id) : p.status,
    })),
  setPriority(id, n) {
    S.src.prio[id] = +n;
    save();
    T.forEach((x) => {
      x.chsAll = null;
    });
  },
  setEnabled(id, on) {
    S.src.off[id] = !on;
    save();
    T.forEach((x) => {
      x.chsAll = null;
    });
  },
};

