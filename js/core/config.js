/* js/core/config.js — DOM helpers, pinned titles (SEEDS), editorial copy and the in-memory title store. */
// ===== Toroka: one library + new-chapter alerts =====
const $ = (s, r = document) => r.querySelector(s),
  $$ = (s, r = document) => [...r.querySelectorAll(s)];
const BL = "A story about ";
const esc = (v) =>
  String(v == null ? "" : v).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c],
  );
// Pinned titles: always resolved by search and listed first. Everything else comes from the live catalog.
const SEEDS = [
  [
    "Solo Leveling",
    "Action",
    2018,
    "#3c3c3c",
    "#0d0d0d",
    "The weakest hunter in a world of monster-filled gates gets a second chance, and a system that lets him level up.",
  ],
  [
    "Tower of God",
    "Fantasy",
    2010,
    "#323232",
    "#0a0a0a",
    "A boy follows his only friend into a mysterious tower where every floor is a deadly trial.",
  ],
  [
    "Omniscient Reader's Viewpoint",
    "Action",
    2020,
    "#4c4c4c",
    "#111111",
    "The only reader of a web novel watches its apocalypse start in real life, and he knows how it ends.",
  ],
  [
    "Lookism",
    "Drama",
    2014,
    "#363636",
    "#0a0a0a",
    "A bullied teen wakes up in a second, perfectly handsome body and starts living two lives.",
  ],
  [
    "True Beauty",
    "Romance",
    2018,
    "#464646",
    "#101010",
    "A girl who hides behind makeup tries to keep her real face a secret at a new school.",
  ],
  [
    "Noblesse",
    "Action",
    2007,
    "#3a3a3a",
    "#0e0e0e",
    "A noble wakes after centuries of sleep and has to find his place in the modern world.",
  ],
  [
    "Eleceed",
    "Action",
    2018,
    "#505050",
    "#121212",
    "A kind-hearted teen with lightning reflexes trains under a cat who is secretly a legendary awakened.",
  ],
];
// Featured panel copy. Optional hand-written editorial content per title, keyed by AniList id or exact title.
// Every field is optional and a missing field is simply not shown:
//   meta: small line above the headline   head: headline ("|" = line break, *word* = italic)   desc: short description
// Without an entry the panel uses only real data: the title, genre · status · chapters, and the AniList synopsis.
// Example:  "Tower of God": { meta: "Season 3 · Ongoing", head: "Every floor|asks *more* of you.", desc: "..." },
const EDITORIAL = {};
const T = [],
  byId = new Map(),
  pinned = [];
const ti = (id) => byId.get(+id);
const nameOf = (id) => (ti(id) || {}).t || "Title " + id;
const PAGE = 30;
const qs = (o) => {
  const p = new URLSearchParams();
  Object.entries(o).forEach(([k, v]) =>
    (Array.isArray(v) ? v : [v]).forEach((x) => {
      if (x != null) p.append(k, x);
    }),
  );
  return p.toString();
};

