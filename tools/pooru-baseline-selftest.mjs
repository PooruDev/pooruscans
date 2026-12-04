// DEVELOPER HARNESS ONLY: runs pooru-baseline.mjs against a local synthetic upstream to check the SCRIPT's own logic. Proves nothing about MangaDex/AniList.
import http from "node:http";
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(3000, 7)]);
const U = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const ch = (n, num, lang, grp, pages = 3) => ({ id: U(n), type: "chapter", attributes: { chapter: num, volume: null, title: "", translatedLanguage: lang, pages, externalUrl: null, readableAt: "2026-02-0" + (1 + (n % 8)) + "T00:00:00+00:00" }, relationships: [{ type: "scanlation_group", id: "g" + grp, attributes: { name: grp } }] });
const feed = [ch(1, "6", "en", "Alpha"), ch(2, "5", "en", "Alpha"), ch(3, "5", "en", "Beta"), ch(4, "5", "es", "Gamma"), ch(5, "1", "en", "Alpha")];
const up = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x"), j = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (u.pathname === "/ping") return j({ ok: 1 });
  if (u.pathname === "/gql") { let b = ""; req.on("data", (c) => (b += c)); return req.on("end", () => { const q = JSON.parse(b).query; const t = { english: "Fake Long Manhwa", romaji: "Fake", native: "" };
    if (q.includes("Page(")) return j({ data: { Page: { media: [{ id: 777, title: t, synonyms: [], chapters: 6, status: "RELEASING", coverImage: { large: "x" }, startDate: { year: 2020 } }] } } });
    return j({ data: { Media: { id: 777, title: t, synonyms: [], description: "A synthetic description that is long enough to pass the length check.", genres: ["Action"], status: "RELEASING", chapters: 6, volumes: 1, format: "MANGA", countryOfOrigin: "KR", startDate: { year: 2020 }, coverImage: { extraLarge: "x" }, staff: { edges: [{ role: "Story", node: { name: { full: "A. Writer" } } }] } } } }); }); }
  if (u.pathname === "/manga") return j({ result: "ok", data: [{ id: U(900), type: "manga", attributes: { title: { en: "Fake Long Manhwa" }, links: { al: "777" } }, relationships: [] }] });
  if (/\/feed$/.test(u.pathname)) { const langs = u.searchParams.getAll("translatedLanguage[]"); const d = feed.filter((c) => !langs.length || langs.includes(c.attributes.translatedLanguage)); const lim = +u.searchParams.get("limit") || 100; return j({ result: "ok", data: d.slice(0, lim), total: d.length }); }
  const m = /\/at-home\/server\/(.+)$/.exec(u.pathname); if (m) return j({ result: "ok", baseUrl: `http://127.0.0.1:${up.address().port}`, chapter: { hash: "h", data: ["1.png", "2.png", "3.png"], dataSaver: [] } });
  if (/^\/data\/h\//.test(u.pathname)) { res.writeHead(200, { "content-type": "image/png" }); return res.end(png); }
  res.writeHead(404); res.end();
});
await new Promise((r) => up.listen(0, "127.0.0.1", r)); const p = up.address().port;
process.env.POORU_TEST = JSON.stringify({ al: `http://127.0.0.1:${p}/gql`, md: `http://127.0.0.1:${p}`, report: `http://127.0.0.1:${p}/report`, imgHost: `127.0.0.1:${p}` });
process.argv = [process.argv[0], new URL("./pooru-baseline.mjs", import.meta.url).pathname, "--selftest", "--titles", "Fake", "--out", "./selftest-out"];
await import("./pooru-baseline.mjs");
