// Pooru Scans — live baseline diagnostic.  Node 18+, no dependencies.  Needs internet access to AniList and MangaDex.
//
//   node pooru-baseline.mjs                          default candidate long-running manhwa
//   node pooru-baseline.mjs --titles "Lookism,Noblesse" --pages 30 --out ./report
//
// What it does (all through the real code the site uses):
//   * starts the real server.mjs proxy in-process and sends EVERY request through it (so the proxy allow-lists, image proxy and headers are tested too)
//   * AniList search + details -> MangaDex mapping with the same rules as mdId() (match by AniList id, never title alone)
//   * the same feed request as the MangaDex adapter (same parameters, 500 per page), chapters mapped by the page's own chMap(),
//     merged by the page's own mergeChapters() (both are cut out of js/chapters/aggregator.js and js/catalog/title-matching.js at run time, so there is no second copy to drift)
//   * picks the title with the most readable English chapters, then loads real page lists and downloads real images for the newest and oldest chapter,
//     opens every release of a multi-release chapter, and reports same-release equivalence (the fallback rule) on the real data
// It writes pooru-baseline-report.md and pooru-baseline-report.json. It never prints a result it did not receive: with no network it says so and stops.
// Flag --selftest is for the developer harness only (synthetic upstream); the report is then stamped "SELFTEST - NOT PROVIDER EVIDENCE".
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, ".."); // this file lives in tools/; the site is one level up
const argv = process.argv.slice(2), flag = (n) => argv.includes("--" + n), opt = (n, d) => { const i = argv.indexOf("--" + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const SELFTEST = flag("selftest"), OUT = path.resolve(opt("out", here)), MAXPG = opt("pages", "all") === "all" ? Infinity : +opt("pages", "all");
const CANDIDATES = opt("titles", "Solo Leveling,Tower of God,Noblesse,Lookism,The God of High School,Omniscient Reader,Eleceed,The Beginning After the End").split(",").map((s) => s.trim()).filter(Boolean);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- production code, extracted from the page ----
const readJs = (f) => fs.readFileSync(path.join(root, f), "utf8");
const aggSrc = readJs("js/chapters/aggregator.js"), matchSrc = readJs("js/catalog/title-matching.js"); // both used to be inside index.html
const normT = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const pureSrc = aggSrc.slice(aggSrc.indexOf("/*PURE-START*/"), aggSrc.indexOf("/*PURE-END*/"));
const P = new Function("normT", pureSrc + "; return { langName, chNum, normG, grpKey, hostOk, mergeChapters, copiesOf, langStats, isReadable };")(normT);
const chMapSrc = matchSrc.slice(matchSrc.indexOf("function chMap(m)"), matchSrc.indexOf("const chLabel"));
const MD_RATING = JSON.parse(/const MD_RATING = (\[[^\]]*\])/.exec(matchSrc)[1]); // the page's own content-rating filter
const chMap = new Function("blockedGroups", "normG", chMapSrc + "; return chMap;")(() => new Set((process.env.POORU_BLOCKED_GROUPS || "").split(",").map((v) => P.normG(v)).filter(Boolean)), P.normG);

// ---- report plumbing ----
const rep = { mode: SELFTEST ? "SELFTEST - NOT PROVIDER EVIDENCE (synthetic upstream)" : "LIVE", started: new Date().toISOString(), node: process.version, md_rating_filter: MD_RATING, steps: [], candidates: [], selected: null };
let pass = 0, fail = 0, warn = 0, cur = null;
const log = (level, name, detail = "") => { if (level === "PASS") pass++; else if (level === "FAIL") fail++; else if (level === "WARN") warn++; rep.steps.push({ title: cur, level, name, detail }); console.log(`  [${level}] ${name}${detail ? " — " + detail : ""}`); return level === "PASS"; };
const section = (t) => { cur = t; console.log("\n== " + t); };

// ---- start the real proxy ----
const { server } = await import("../server.mjs");
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const B = `http://127.0.0.1:${server.address().port}`;
let last = 0, lastAH = 0;
async function api(p, init, gap = 300) { const w = last + gap - Date.now(); if (w > 0) await sleep(w); last = Date.now();
  for (let i = 0; i < 4; i++) { const r = await fetch(B + p, init); if (r.status === 429 || r.status === 503) { const ra = +r.headers.get("retry-after") || 2 * (i + 1); await sleep(ra * 1000); last = Date.now(); continue; } return r; }
  throw new Error("rate limited: " + p); }
const md = async (p, params = {}) => { const u = new URLSearchParams(); for (const [k, v] of Object.entries(params)) [].concat(v).forEach((x) => u.append(k, x));
  const r = await api("/api/md" + p + (u.size ? "?" + u : ""), { headers: { Accept: "application/json" } }, p.startsWith("/at-home") ? 1700 : 300); // at-home is limited to ~40/min upstream
  const j = await r.json().catch(() => null); if (!r.ok || !j || j.result === "error") throw new Error(`MangaDex ${p} -> HTTP ${r.status}${j && j.errors ? " " + j.errors[0].title : ""}`); return j; };
const al = async (query, variables) => { const r = await api("/api/al", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ query, variables }) }, 700);
  const j = await r.json().catch(() => null); if (!r.ok || !j || !j.data) throw new Error("AniList HTTP " + r.status + (j && j.errors ? " " + j.errors[0].message : "")); return j.data; };

try { const r = await api("/api/md/ping", {}, 0); if (!r.ok) throw new Error("HTTP " + r.status); }
catch (e) { console.log("\nNO NETWORK / MangaDex unreachable through the proxy (" + e.message + "). Nothing was tested and no result is claimed."); rep.fatal = "no network: " + e.message;
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "pooru-baseline-report.md"), `# Pooru Scans baseline — NOT RUN\n\nMangaDex could not be reached (${e.message}). No test was performed and no result is claimed.\n`); server.close(); process.exit(2); }

const QS = `query($q:String){Page(page:1,perPage:8){media(search:$q,type:MANGA,countryOfOrigin:KR,format_not:NOVEL,isAdult:false,sort:SEARCH_MATCH){id title{romaji english native} synonyms chapters status coverImage{large} startDate{year}}}}`;
const QD = `query($id:Int){Media(id:$id,type:MANGA){id title{romaji english native} synonyms description(asHtml:false) genres status chapters volumes format countryOfOrigin startDate{year} coverImage{extraLarge large} staff(perPage:10,sort:RELEVANCE){edges{role node{name{full}}}}}}`;
const names = (m) => [...new Set([m.title.english, m.title.romaji, ...(m.synonyms || [])].filter(Boolean))].slice(0, 4);

// ---- steps ----
async function survey(q) { // search -> details -> mapping -> full feed -> merge. Returns the facts, or null
  section("Title: " + q);
  const t = { query: q };
  try {
    const s = (await al(QS, { q })).Page.media; t.aniList = s.map((m) => ({ id: m.id, title: m.title.english || m.title.romaji, chapters: m.chapters, status: m.status }));
    log(s.length ? "PASS" : "FAIL", "AniList search (Korean, manga)", s.length + " result(s): " + t.aniList.slice(0, 4).map((m) => `${m.title} [${m.id}]`).join("; "));
    if (!s.length) return t;
    const top = s[0]; t.al = top.id; t.title = top.title.english || top.title.romaji;
    const d = (await al(QD, { id: top.id })).Media; t.meta = { id: d.id, title: d.title, status: d.status, chaptersAniList: d.chapters, genres: d.genres, year: d.startDate && d.startDate.year, cover: !!(d.coverImage && (d.coverImage.extraLarge || d.coverImage.large)), descriptionChars: (d.description || "").length, staff: (d.staff.edges || []).map((e) => e.role + ": " + e.node.name.full) };
    log(t.meta.cover && t.meta.descriptionChars > 50 && t.meta.genres.length ? "PASS" : "WARN", "AniList details (cover, description, genres, staff)", `${t.title} · ${d.status} · ${d.genres.join("/")} · cover ${t.meta.cover ? "yes" : "NO"} · description ${t.meta.descriptionChars} chars · ${t.meta.staff.slice(0, 3).join(", ")}`);
    // mapping: exactly the page's rule (links.al === AniList id; title-equal only when MangaDex has no al link)
    let hit = null, rows = [], tried = [];
    for (const n of names(d)) { const j = await md("/manga", { title: n, limit: 10, "includes[]": ["cover_art"], "contentRating[]": MD_RATING }); rows = j.data || []; tried.push(`"${n}" -> ${rows.length}`);
      hit = rows.find((m) => String(((m.attributes || {}).links || {}).al) === String(top.id)) || rows.find((m) => !((m.attributes || {}).links || {}).al && Object.values(m.attributes.title).some((x) => normT(x) === normT(n))); if (hit) break; }
    t.mapTried = tried;
    if (!hit) { log("FAIL", "MangaDex mapping", "no MangaDex entry carries AniList id " + top.id + " (tried " + tried.join(", ") + ")"); return t; }
    t.md = hit.id; t.mapBy = String(((hit.attributes || {}).links || {}).al) === String(top.id) ? "AniList id" : "exact title (no al link)";
    log("PASS", "MangaDex mapping", `${Object.values(hit.attributes.title)[0]} → md ${hit.id} (matched by ${t.mapBy})`);
    const dupAl = rows.filter((m) => String(((m.attributes || {}).links || {}).al) === String(top.id)).length;
    log(dupAl <= 1 ? "PASS" : "WARN", "no duplicate MangaDex entries for this AniList id", dupAl + " entry(ies) in the search results");
    // feed: same two passes as the adapter (includeExternalUrl=0 hosted chapters, then =1 link-out only), 500 per page
    const pass = async (ext) => { let r = [], off = 0, reqs = 0, total = null; for (;;) { const j = await md(`/manga/${hit.id}/feed`, { "order[chapter]": "desc", limit: 500, offset: off, "includes[]": ["scanlation_group"], "contentRating[]": MD_RATING, includeExternalUrl: ext }); reqs++; total = j.total; const dd = j.data || []; r = r.concat(dd); off += dd.length; if (dd.length < 500 || off >= 9500) break; } return { r, reqs, total }; };
    const h = await pass(0), x1 = await pass(1), seenId = new Set(), raw = h.r.concat(x1.r).filter((m) => !seenId.has(m.id) && seenId.add(m.id)), reqs = h.reqs + x1.reqs, total = h.total + x1.total, off = raw.length;
    log("INFO", "feed passes", `hosted (includeExternalUrl=0): ${h.r.length} of ${h.total}; link-out (includeExternalUrl=1): ${x1.r.length} of ${x1.total}`);
    const ids = new Set(raw.map((c) => c.id)); t.feed = { requests: reqs, records: raw.length, apiTotal: total };
    log(ids.size === raw.length ? "PASS" : "FAIL", "feed pagination: no duplicate records across pages", `${reqs} request(s), ${raw.length} records, API total ${total}`);
    log(raw.length > 0 && total === raw.length ? "PASS" : "WARN", "feed complete", raw.length === 0 ? "the title has no records at all" : total === raw.length ? "all records retrieved" : `retrieved ${raw.length} of ${total}: older chapters are missing (offset ceiling)`);
    const mapped = raw.map(chMap), removed = mapped.filter((c) => !c).length, list = mapped.filter((c) => c && (c.pages > 0 || c.ext));
    const readable = list.filter((c) => c.pages > 0), ext = list.filter((c) => !(c.pages > 0));
    const langs = {}; readable.forEach((c) => { langs[c.lang] = (langs[c.lang] || 0) + 1; }); const groups = {}; readable.forEach((c) => { const k = c.lang; (groups[k] = groups[k] || new Set()); c.groups.forEach((g) => groups[k].add(g.name)); });
    Object.assign(t.feed, { readable: readable.length, externalOnly: ext.length, removedByBlocklist: removed, noPagesNoLink: list.length - readable.length - ext.length, languages: langs, groupsPerLanguage: Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.size])), allGroups: [...new Set(readable.flatMap((c) => c.groups.map((g) => g.name)))].sort() });
    log(readable.length ? "PASS" : "FAIL", "readable chapter records", `${readable.length} readable, ${ext.length} link-out only, languages ${JSON.stringify(langs)}, ${t.feed.allGroups.length} scanlation group(s)`);
    const merged = P.mergeChapters(list, { rank: () => 0, down: () => 0 }); t.rows = merged;
    const en = merged.filter((r) => r.lang === "en" && P.isReadable(r)), nums = en.map((r) => P.chNum(r.ch)).filter((n) => n != null);
    t.enReadable = new Set(nums).size; t.newestEn = nums.length ? Math.max(...nums) : null; t.oldestEn = nums.length ? Math.min(...nums) : null;
    t.releases = merged.reduce((s, r) => s + r.nrel, 0); t.multi = merged.filter((r) => r.nrel > 1).length;
    log("INFO", "merged list (page's own mergeChapters)", `${merged.length} chapter rows, ${t.releases} releases, ${t.multi} rows with 2+ releases; English readable numbers: ${t.enReadable}${t.newestEn != null ? ` (oldest ${t.oldestEn}, newest ${t.newestEn})` : ""}`);
    t.state = readable.length ? "ok" : ext.length ? "linkout" : "none"; // the same four-way split the site's Start Reading uses (an "error" is a thrown request, caught below)
    log("INFO", "Start Reading outcome", { ok: "reader opens (readable chapters exist)", linkout: "message: chapters exist but are published on another site", none: "message: no chapters found on any source" }[t.state]);
    const keys = merged.map((r) => r.key), uniq = new Set(keys).size === keys.length; log(uniq ? "PASS" : "FAIL", "no duplicate chapter rows", keys.length + " rows, " + new Set(keys).size + " unique keys");
    const seen = new Map(); let dupes = 0; merged.forEach((r) => { const n = P.chNum(r.ch); if (n == null) return; const k = r.lang + "|" + n; if (seen.has(k) && !r.vol && !seen.get(k)) dupes++; seen.set(k, r.vol); });
    log(dupes === 0 ? "PASS" : "WARN", "one row per language+chapter number (volume splits aside)", dupes + " repeated");
    const desc = merged.map((r) => P.chNum(r.ch)).filter((n) => n != null); let bad = 0; for (let i = 1; i < desc.length; i++) if (desc[i] > desc[i - 1]) bad++;
    log(bad === 0 ? "PASS" : "FAIL", "chapter ordering (newest first)", bad + " out-of-order pair(s)");
    // language filter and the Latest/Library check use these requests; compare them with the full feed
    const f = await md(`/manga/${hit.id}/feed`, { limit: 1, "translatedLanguage[]": ["en"], "contentRating[]": MD_RATING, includeExternalUrl: 0 }); const enRaw = h.r.filter((c) => c.attributes.translatedLanguage === "en").length;
    log(f.total === enRaw ? "PASS" : "WARN", "language filter agrees with the full feed", `API says ${f.total} hosted English records; full feed holds ${enRaw}`);
    const rc = await md(`/manga/${hit.id}/feed`, { "order[chapter]": "desc", limit: 12, "includes[]": ["scanlation_group"], "contentRating[]": MD_RATING, includeExternalUrl: 0, "translatedLanguage[]": ["en"] });
    const recent = (rc.data || []).map(chMap).filter((c) => c && c.pages > 0), rn = Math.max(0, ...recent.map((c) => Math.floor(P.chNum(c.ch) || 0)));
    log(t.newestEn != null && rn === Math.floor(t.newestEn) ? "PASS" : "WARN", "Library/Latest check sees the same newest English chapter", `recent-feed newest ${rn} vs full list ${t.newestEn}`);
  } catch (e) { log("FAIL", "survey aborted", e.message); }
  return t;
}

const MAGIC = [["png", [0x89, 0x50, 0x4e, 0x47]], ["jpeg", [0xff, 0xd8, 0xff]], ["gif", [0x47, 0x49, 0x46]], ["webp", [0x52, 0x49, 0x46, 0x46]]];
async function pageList(c) { // what the adapter's pages() does: at-home server -> data URLs, then the host rule the reader enforces
  const j = await md("/at-home/server/" + c.pid), ch = j.chapter || {}, files = ch.data || [], urls = files.map((f) => `${j.baseUrl}/data/${ch.hash}/${f}`);
  const prov = { hosts: ["mangadex.org", "mangadex.network"] }, hostsOk = SELFTEST || urls.every((u) => P.hostOk(prov, u));
  return { urls, hostsOk, baseUrl: j.baseUrl }; }
async function image(u) { const t0 = Date.now(); const r = await api("/api/img?u=" + encodeURIComponent(u), {}, 120); const ct = r.headers.get("content-type") || "", b = Buffer.from(await r.arrayBuffer());
  const kind = (MAGIC.find(([, m]) => m.every((v, i) => b[i] === v)) || [])[0]; return { ok: r.ok && /^image\//.test(ct) && !!kind && b.length > 1000, status: r.status, ct, bytes: b.length, kind, ms: Date.now() - t0 }; }
async function readChapter(t, label, c, full, cap = MAXPG) {
  try { const pl = await pageList(c); const declared = c.pages;
    log(pl.urls.length === declared ? "PASS" : "FAIL", `${label}: page list`, `Chapter ${c.ch} (${c.lang}, ${c.group || "no group"}) id ${c.pid}: ${pl.urls.length} pages listed, ${declared} declared`);
    log(pl.hostsOk ? "PASS" : "FAIL", `${label}: image host is on the approved list`, pl.baseUrl);
    const n = full ? Math.min(pl.urls.length, cap) : 1, res = []; for (let i = 0; i < n; i++) res.push(Object.assign({ page: i + 1 }, await image(pl.urls[i])));
    const good = res.filter((r) => r.ok).length, kinds = [...new Set(res.map((r) => r.kind))].join("/"), mb = (res.reduce((s, r) => s + r.bytes, 0) / 1048576).toFixed(1);
    log(good === res.length ? "PASS" : "FAIL", `${label}: images through the proxy`, `${good}/${res.length} downloaded as real images (${kinds}, ${mb} MB)` + (good < res.length ? "; failed pages: " + res.filter((r) => !r.ok).map((r) => `${r.page}(HTTP ${r.status} ${r.ct})`).join(", ") : ""));
    (t.reads = t.reads || []).push({ label, chapter: c.ch, lang: c.lang, group: c.group, id: c.id, listed: pl.urls.length, declared, imagesChecked: res.length, imagesOk: good, order: res.slice(0, 5).map((r) => r.page).join(",") + (res.length > 5 ? ",…" : ""), files: pl.urls.slice(0, 3).map((u) => u.split("/").pop()) });
    return pl;
  } catch (e) { log("FAIL", `${label}: reading`, e.message); } }

// ---- run ----
for (const q of CANDIDATES) { const t = await survey(q); rep.candidates.push(t); }
const ok = rep.candidates.filter((t) => t.rows && t.enReadable);
if (!ok.length) { console.log("\nNo candidate produced a readable English catalog; nothing to read-test."); }
else {
  ok.sort((a, b) => b.enReadable - a.enReadable); const sel = ok[0]; rep.selected = sel.title;
  for (const t of ok.slice(1)) { section("Reading: " + t.title); // every other title with readable English chapters: newest + oldest page lists, first 5 images of the newest
    const e2 = t.rows.filter((r) => r.lang === "en" && P.isReadable(r) && P.chNum(r.ch) != null).sort((a, b) => P.chNum(b.ch) - P.chNum(a.ch));
    await readChapter(t, "newest English chapter", e2[0].rels[0].copies.find(P.isReadable), true, 5); await readChapter(t, "oldest English chapter", e2[e2.length - 1].rels[0].copies.find(P.isReadable), false); }
  section("SELECTED: " + sel.title + " (most readable English chapters: " + sel.enReadable + ")");
  const en = sel.rows.filter((r) => r.lang === "en" && P.isReadable(r) && P.chNum(r.ch) != null).sort((a, b) => P.chNum(b.ch) - P.chNum(a.ch)), newest = en[0], oldest = en[en.length - 1];
  const pick = (r) => r.rels[0].copies.find(P.isReadable);
  await readChapter(sel, "newest English chapter", pick(newest), true);
  await readChapter(sel, "oldest English chapter", pick(oldest), true);
  // every release of the chapter that has the most releases: each must open with the right pages
  const multi = sel.rows.filter((r) => r.lang === "en" && r.nrel > 1 && P.isReadable(r)).sort((a, b) => b.nrel - a.nrel || (P.chNum(b.ch) || 0) - (P.chNum(a.ch) || 0))[0];
  if (multi) { log("INFO", "chapter chosen for the multi-release test", `Chapter ${multi.ch}: ${multi.rels.map((rl) => `${rl.group || "no group"} (${rl.copies.length} cop${rl.copies.length > 1 ? "ies" : "y"}, ${rl.copies[0].pages}p)`).join(" | ")}`);
    for (const rl of multi.rels) { const c = rl.copies.find(P.isReadable); if (c) await readChapter(sel, `release "${rl.group || "no group"}"`, c, false); }
    for (const rl of multi.rels) { const eq = P.copiesOf(multi, rl.copies[0]).filter((k) => k.id !== rl.copies[0].id && P.isReadable(k) && k.pages === rl.copies[0].pages).length;
      log("INFO", `same-release equivalent copies for "${rl.group || "no group"}"`, eq + " (same language + same group + same page count; the reader only substitutes pages from these)"); }
    const diffPg = multi.rels.filter((rl) => rl.copies[0].pages !== multi.rels[0].copies[0].pages).length; log("INFO", "releases with a different page count", diffPg + " (never substituted for one another)"); }
  else log("WARN", "no English chapter with 2+ releases found", "alternative-release selection could not be tested on real data for this title");
  const other = Object.entries(sel.feed.languages).filter(([l]) => l !== "en").sort((a, b) => b[1] - a[1])[0];
  if (other) { const r = sel.rows.filter((x) => x.lang === other[0] && P.isReadable(x) && P.chNum(x.ch) != null).sort((a, b) => P.chNum(b.ch) - P.chNum(a.ch))[0]; if (r) await readChapter(sel, `newest ${P.langName(other[0])} chapter`, pick(r), false); }
  else log("WARN", "only English is available", "multi-language reading not testable for this title");
  // a real (not simulated) proxy error response for a missing image on an approved host
  const bad = await api("/api/img?u=" + encodeURIComponent("https://uploads.mangadex.org/covers/00000000-0000-4000-8000-000000000000/nope.jpg"), {}, 200);
  log(bad.status >= 400 && bad.status < 500 || bad.status === 502 ? "PASS" : "WARN", "proxy answers a missing image with an error status (the reader's retry trigger)", "HTTP " + bad.status);
}

// ---- report ----
rep.finished = new Date().toISOString(); rep.totals = { pass, fail, warn };
const L = []; L.push(`# Pooru Scans baseline report`, ``, `Mode: **${rep.mode}**  `, `Run: ${rep.started} → ${rep.finished} · Node ${rep.node} · content-rating filter ${JSON.stringify(MD_RATING)}  `, `Result: **${pass} passed, ${fail} failed, ${warn} warnings**`, ``);
L.push(`## Candidates`, ``, `| Query | State | AniList id | MangaDex id (mapped by) | Records | Readable | Link-out only | English readable chapters | Languages | Groups | Releases (rows with 2+) |`, `|---|---|---|---|---|---|---|---|---|---|---|`);
rep.candidates.forEach((t) => L.push(`| ${t.query} | ${t.state || "—"} | ${t.al || "—"} | ${t.md ? t.md + " (" + t.mapBy + ")" : "not mapped"} | ${t.feed ? t.feed.records : "—"} | ${t.feed ? t.feed.readable : "—"} | ${t.feed ? t.feed.externalOnly : "—"} | ${t.enReadable != null ? t.enReadable : "—"} | ${t.feed ? JSON.stringify(t.feed.languages) : "—"} | ${t.feed ? t.feed.allGroups.length : "—"} | ${t.releases != null ? t.releases + " (" + t.multi + ")" : "—"} |`));
L.push(``, `Selected for the reading test: **${rep.selected || "none"}**`, ``, `## Reading results (selected title)`, ``);
for (const sel of rep.candidates.filter((t) => t.reads)) { L.push(`**${sel.title}**`, ``, `| Check | Chapter | Language | Group | Pages listed/declared | Images ok/checked | First files |`, `|---|---|---|---|---|---|---|`); sel.reads.forEach((r) => L.push(`| ${r.label} | ${r.chapter} | ${r.lang} | ${r.group || "—"} | ${r.listed}/${r.declared} | ${r.imagesOk}/${r.imagesChecked} | ${r.files.join(", ")} |`)); L.push(``); }
L.push(``, `## Step log`, ``); let ct = null; rep.steps.forEach((s) => { if (s.title !== ct) { ct = s.title; L.push(`### ${ct}`, ``); } L.push(`- **${s.level}** ${s.name}${s.detail ? " — " + s.detail : ""}`); });
L.push(``, `## Not covered by this script — check manually in a browser`, ``, `Run \`node server.mjs\` (from the project root), open http://127.0.0.1:8787 and, for the selected title:`, `1. Search it on the home page: correct title and cover, one entry only.`, `2. Open the details page: description, genres, status, one chapter list with several releases under a chapter (language, group, source, page count, date).`, `3. Open the newest chapter: images appear in order, no broken-image icons; scroll to the end; use Next/Previous chapter.`, `4. Switch Strip / Single / RTL layout; refresh the page and confirm it reopens at the same place (reading position).`, `5. Mark chapters read, reload, confirm progress; add to Library; check the Latest updates and Library badge.`, `6. In DevTools > Network, block \`*.mangadex.network\` mid-chapter: failed pages show a retry button and the reader never swaps in another release's pages unless it is the same group and page count.`, ``, `## What this report does not prove`, ``, `- Cross-provider matching and fallback: only MangaDex is integrated, so there is no second provider to test.`, `- Per-image retry and same-release page substitution need an actual failure; this script only reports whether equivalent copies exist.`, `- Reader rendering, navigation and progress saving run in a browser (see the manual list).`);
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, "pooru-baseline-report.md"), L.join("\n") + "\n"); fs.writeFileSync(path.join(OUT, "pooru-baseline-report.json"), JSON.stringify(rep, (k, v) => (k === "rows" ? undefined : v), 2));
console.log(`\n${pass} passed, ${fail} failed, ${warn} warnings\nReport: ${path.join(OUT, "pooru-baseline-report.md")}`); server.close(); process.exit(fail ? 1 : 0);
