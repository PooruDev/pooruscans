/* js/pages/home-placeholders.js — Placeholder cards, trending list and Continue thumbnail shown before live data arrives. */
// Content cards data
const titles = [
  {
    t: "Hollow Reverie",
    meta: "Action · 142 ch",
    rating: 9.4,
    badge: "NEW",
    c1: "#3c3c3c",
    c2: "#0d0d0d",
  },
  {
    t: "Static Coastline",
    meta: "Mystery · 87 ch",
    rating: 8.9,
    badge: "PART 2",
    c1: "#323232",
    c2: "#0a0a0a",
  },
  {
    t: "Vermilion Drift",
    meta: "Fantasy · 96 ch",
    rating: 9.1,
    badge: null,
    c1: "#4c4c4c",
    c2: "#111111",
  },
  {
    t: "Glass Meridian",
    meta: "Sci-Fi · One-shot",
    rating: 8.6,
    badge: "COLOR",
    c1: "#363636",
    c2: "#0a0a0a",
  },
  {
    t: "Paper Kingdoms",
    meta: "Drama · 54 ch",
    rating: 8.8,
    badge: null,
    c1: "#464646",
    c2: "#101010",
  },
  {
    t: "Ashen Waltz",
    meta: "Action · 118 ch",
    rating: 9.0,
    badge: "NEW",
    c1: "#3a3a3a",
    c2: "#0e0e0e",
  },
  {
    t: "Nocturne Bloom",
    meta: "Romance · 62 ch",
    rating: 8.7,
    badge: null,
    c1: "#505050",
    c2: "#121212",
  },
];
// Trending list
const trending = [
  { t: "Hollow Reverie", meta: "Action · Ch 142", pop: 95, c: "#3c3c3c" },
  { t: "Ashen Waltz", meta: "Action · Ch 118", pop: 88, c: "#3a3a3a" },
  {
    t: "Vermilion Drift",
    meta: "Fantasy · Ch 96",
    pop: 81,
    c: "#4c4c4c",
  },
  {
    t: "Static Coastline",
    meta: "Mystery · Ch 87",
    pop: 74,
    c: "#323232",
  },
  { t: "Paper Kingdoms", meta: "Drama · Ch 54", pop: 66, c: "#464646" },
];
const tl = document.getElementById("trendList");
trending.forEach((item, i) => {
  const el = document.createElement("div");
  el.className = "trend-item" + (i === 0 ? " top" : "");
  el.innerHTML = `
      <span class="rank mono">${String(i + 1).padStart(2, "0")}</span>
      <div class="thumb" style="background:linear-gradient(160deg, ${item.c}, #0b0a12);"></div>
      <div class="trend-info">
        <h6>${item.t}</h6>
        <span>${item.meta}</span>
        <div class="pop-bar"><i style="width:${item.pop}%;"></i></div>
      </div>`;
  tl.appendChild(el);
});

// Continue thumb bg
document.getElementById("continueThumb").style.background =
  "linear-gradient(160deg, #3c3c3c, #0d0d0d)";
