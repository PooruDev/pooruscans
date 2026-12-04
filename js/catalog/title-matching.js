/* js/catalog/title-matching.js — Matching a title to MangaDex by AniList id and mapping MangaDex chapters. */
// ---- MangaDex: match a title, then read its chapters ------------------------
// MangaDex entries carry the AniList id in attributes.links.al, so matching is by id, not by guessing from titles.
const MD_COVER = (md, f) =>
  imgSrc(
    `https://uploads.mangadex.org/covers/${md}/${f}.${(window.devicePixelRatio || 1) > 1.5 ? 512 : 256}.jpg`,
  );
const MD_RATING = ["safe", "suggestive"];
const mdCoverFile = (m) => {
  const r = (m.relationships || []).find(
    (k) =>
      k &&
      k.type === "cover_art" &&
      k.attributes &&
      k.attributes.fileName,
  );
  return r ? r.attributes.fileName : null;
};
const mdLinks = (m) => (m && m.attributes && m.attributes.links) || {};
const mdTitles = (m) => {
  const a = (m && m.attributes) || {};
  return [
    ...Object.values(a.title || {}),
    ...(a.altTitles || []).flatMap((o) => Object.values(o || {})),
  ].filter((v) => typeof v === "string");
};
function applyMap(x, v) {
  x.md = v.md || null;
  if (v.langs !== undefined) x.mdLangs = v.langs;
  if (v.md && v.cover) {
    x.mdCover = MD_COVER(v.md, v.cover);
    setCover(x, [...(x.coverSrc || []), x.mdCover]);
  }
}
async function mdId(x, pri = 0) {
  if (x.md !== undefined) return x.md;
  const key = "md:map:" + x.id,
    c = cent(key);
  if (
    c &&
    c.v &&
    !x.mdFresh &&
    Date.now() - c.t < (c.v.md ? WEEK : 18e5)
  ) {
    applyMap(
      x,
      Date.now() - c.t < 216e5
        ? c.v
        : Object.assign({}, c.v, { langs: null }),
    );
    return x.md;
  }
  let hit = null;
  for (const n of [
    ...new Set([x.t, ...(x.alts || []), ...(x.altList || [])]),
  ].slice(0, 4)) {
    const j = await mdGet(
      "/manga",
      {
        title: n,
        limit: 10,
        "includes[]": ["cover_art"],
        "contentRating[]": MD_RATING,
      },
      { ttl: 864e5, pri },
    );
    const rows = Array.isArray(j.data) ? j.data : [];
    hit =
      rows.find((m) => String(mdLinks(m).al) === String(x.id)) ||
      rows.find(
        (m) =>
          !mdLinks(m).al &&
          mdTitles(m).some((t) => sameT(t, n)),
      );
    if (hit) break;
  }
  const al =
      hit &&
      hit.attributes &&
      hit.attributes.availableTranslatedLanguages,
    v = {
      md: hit ? hit.id : null,
      cover: hit ? mdCoverFile(hit) : null,
      langs: Array.isArray(al) ? al : null,
    };
  x.mdFresh = false;
  cset(key, v, true);
  applyMap(x, v);
  return x.md;
}
const blockedGroups = () =>
  new Set(
    [
      ...(window.POORU_BLOCKED_GROUPS || []),
      ...(((typeof S !== "undefined" && S.src) || {}).block || []),
    ]
      .map((v) => normG(v))
      .filter(Boolean),
  );
function chMap(m) {
  const a = (m && m.attributes) || {};
  if (!m || !m.id) return null;
  const gr = (m.relationships || [])
    .filter((r) => r && r.type === "scanlation_group")
    .map((r) => ({ id: r.id, name: r.attributes && r.attributes.name }))
    .filter((g) => g.name);
  const bs = blockedGroups();
  if (
    bs.size &&
    gr.some((g) => bs.has(normG(g.id)) || bs.has(normG(g.name)))
  )
    return null; // honoured removal request
  return {
    id: "md:" + m.id,
    pv: "md",
    pid: m.id,
    lang: a.translatedLanguage || "",
    ch: a.chapter != null && a.chapter !== "" ? String(a.chapter) : null,
    vol: a.volume || null,
    title: a.title || "",
    at: a.readableAt || a.publishAt || a.createdAt || "",
    ts: Date.parse(a.readableAt || a.publishAt || a.createdAt || "") || 0,
    pages: +a.pages || 0,
    ext: /^https?:\/\//.test(a.externalUrl || "") ? a.externalUrl : "",
    groups: gr,
    group: gr.map((g) => g.name).join(" & "),
  };
}
const chLabel = (c) =>
  c.ch != null ? "Chapter " + c.ch : c.title || "Oneshot";
// A chapter is readable inside Pooru Scans only if MangaDex hosts its pages. Chapters that only carry an externalUrl (Webtoon, Comikey, ...) are not.
const readable = (c) => !!c && c.pages > 0;
