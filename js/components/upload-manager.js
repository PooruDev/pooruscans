/* js/components/upload-manager.js — Upload management screen: sign in with the admin token, upload, edit and delete chapter releases. */
// Local server (window.POORU_UPLOADS, shown only when its admin is enabled): the whole archive is sent in one request and unpacked by server.mjs.
// Deployed site (Cloudflare Worker, R2 + D1): the archive is opened in this browser and the pages are sent one by one; the Worker validates each image.
// The token is checked by the server on every call; this screen only keeps it for the current tab (sessionStorage) and sends it in an Authorization header.
(() => {
  const C = window.POORU_UPLOADS && typeof window.POORU_UPLOADS === "object" ? window.POORU_UPLOADS : null,
    API = (C && cfgUrl(C.api)) || (PROXY ? PROXY + "/uploads" : ""),
    CLOUD = !C || C.mode === "pages", // no server-injected config: the deployed site, whose uploads API is the Worker
    link = $("[data-uploads]");
  if (!/^(?:\/[\w/-]*|https?:\/\/[\w.-]+(?::\d{1,5})?(?:\/[\w/-]*)?)$/.test(API) || (C && !C.admin && !CLOUD) || !link) return;
  link.hidden = false;
  let tok = "",
    pick = null, // the catalog title chosen for the next upload: { al, title }
    rows = [],
    editing = null,
    busy = false;
  try { tok = sessionStorage.getItem("pooru:admin") || ""; } catch (_) {}
  const call = async (path, init = {}) => {
    const r = await fetch(API + path, Object.assign({}, init, { headers: Object.assign({ Authorization: "Bearer " + tok }, init.headers) }));
    if (r.status === 204) return null;
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || "HTTP " + r.status), { status: r.status });
    return j;
  };
  const root = () => $(".up-mgr");
  const say = (m, bad) => { const e = $(".up-msg", root()); if (e) { e.textContent = m || ""; e.classList.toggle("bad", !!bad); } };
  const putPage = async (id, n, data) => {
    for (let a = 0; ; a++) {
      try { await call("/releases/" + id + "/pages/" + n, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: data }); return; }
      catch (e) { if (e.status || a >= 2) throw e; await sleep(800 * (a + 1)); } // only a dropped connection is retried; the Worker's refusals are final
    }
  };
  async function uploadPages(file, info) { // cloud: open the archive here, send each page, then publish; any failure removes the unfinished release
    const pages = await UploadArchive.read(file), N = pages.length;
    const rel = await call("/releases", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(info) });
    try {
      let next = 0, done = 0, err = null;
      const run = async () => {
        while (!err) {
          const i = next++;
          if (i >= N) return;
          try { await putPage(rel.id, i + 1, await pages[i].load()); say("Uploading page " + ++done + " of " + N + "…"); } catch (e) { err = err || e; }
        }
      };
      await Promise.all([run(), run(), run()]);
      if (err) throw err;
      return await call("/releases/" + rel.id + "/commit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pages: N }) });
    } catch (e) {
      try { await call("/releases/" + rel.id, { method: "DELETE" }); } catch (_) {}
      throw e;
    }
  }
  const refreshChapters = () => T.forEach((x) => { x.chsAll = null; }); // the next time a title opens, its chapters are fetched again (all providers)
  const form = () => `<form class="up-form" data-up-form autocomplete="off">
      <div class="rs-g"><div class="rs-l">Title</div><div class="up-find"><input class="rs-sel" id="upQ" type="search" placeholder="Search the catalog" aria-label="Search the catalog"><button class="btn-sm" type="button" data-up-search>Search</button></div><div class="up-res" id="upRes" role="radiogroup" aria-label="Matching titles"></div><div class="up-pick" id="upPick">${pick ? esc(pick.title) + " · AniList #" + pick.al : "No title selected. Choose one from the results; nothing is guessed."}</div></div>
      <div class="up-grid"><label class="rs-g"><span class="rs-l">Chapter</span><input class="rs-sel" id="upCh" inputmode="decimal" placeholder="12 or 12.5" required></label>
      <label class="rs-g"><span class="rs-l">Volume (optional)</span><input class="rs-sel" id="upVol" inputmode="decimal"></label>
      <label class="rs-g"><span class="rs-l">Language</span><input class="rs-sel" id="upLang" value="en" placeholder="en, ko, pt-br" required></label>
      <label class="rs-g"><span class="rs-l">Release / group (optional)</span><input class="rs-sel" id="upGroup" maxlength="80"></label></div>
      <label class="rs-g"><span class="rs-l">Chapter name (optional)</span><input class="rs-sel" id="upName" maxlength="120"></label>
      <label class="rs-g"><span class="rs-l">Archive (.zip or .cbz of PNG, JPEG, WebP, GIF or AVIF pages, up to 200 MB)</span><input class="rs-sel" id="upFile" type="file" accept=".zip,.cbz,application/zip" required></label>
      <button class="btn-primary" type="submit"${busy ? " disabled" : ""}>${busy ? "Uploading…" : "Upload chapter"}</button></form>`;
  const list = () =>
    rows.length
      ? rows
          .map((r) =>
            editing === r.id
              ? `<div class="up-row" data-id="${esc(r.id)}"><div class="up-grid"><label class="rs-g"><span class="rs-l">Chapter</span><input class="rs-sel" data-f="ch" value="${esc(r.ch)}"></label><label class="rs-g"><span class="rs-l">Volume</span><input class="rs-sel" data-f="vol" value="${esc(r.vol || "")}"></label><label class="rs-g"><span class="rs-l">Language</span><input class="rs-sel" data-f="lang" value="${esc(r.lang)}"></label><label class="rs-g"><span class="rs-l">Group</span><input class="rs-sel" data-f="group" value="${esc(r.group)}"></label></div><label class="rs-g"><span class="rs-l">Chapter name</span><input class="rs-sel" data-f="name" value="${esc(r.name)}"></label><div class="dact"><button class="btn-sm" type="button" data-up-save>Save</button><button class="btn-sm" type="button" data-up-cancel>Cancel</button></div></div>`
              : `<div class="up-row" data-id="${esc(r.id)}"><div class="up-t"><b>${esc(r.title)}</b><small>${r.status === "pending" ? "Unfinished upload · " : ""}Chapter ${esc(r.ch)}${r.vol ? " · Vol. " + esc(r.vol) : ""} · ${esc(langName(r.lang))}${r.group ? " · " + esc(r.group) : ""} · ${r.pages} pages · AniList #${r.al}</small></div><div class="dact"><button class="btn-sm" type="button" data-up-edit>Edit</button><button class="btn-sm" type="button" data-up-del>Delete</button></div></div>`,
          )
          .join("")
      : `<div class="empty">No uploaded releases yet.</div>`;
  const paint = () => {
    const m = root();
    if (!m) return;
    m.innerHTML = tok
      ? `<h3>Upload management</h3><p class="up-note">Upload only chapters you are authorized to publish. Uploaded releases appear under the title's existing entry, next to chapters from other sources.</p>${form()}<div class="up-msg" role="status" aria-live="polite"></div><h4>Uploaded releases</h4><div class="up-list">${list()}</div><div class="dact"><button class="btn-sm" type="button" data-up-out>Sign out</button></div>`
      : `<h3>Upload management</h3><p class="up-note">Enter the admin token configured on this server (POORU_ADMIN_TOKEN).</p><form class="up-form" data-up-login><label class="rs-g"><span class="rs-l">Admin token</span><input class="rs-sel" id="upTok" type="password" autocomplete="off" required></label><button class="btn-primary" type="submit">Sign in</button></form><div class="up-msg" role="status" aria-live="polite"></div>`;
  };
  async function load() {
    try {
      rows = (await call("/releases")).releases;
      paint();
    } catch (e) {
      if (e.status === 401) { tok = ""; try { sessionStorage.removeItem("pooru:admin"); } catch (_) {} paint(); say("That token was not accepted.", true); } else say(e.message, true);
    }
  }
  function open() {
    sheet(`<div class="up-mgr"></div>`);
    const m = root();
    m.addEventListener("change", (e) => e.stopPropagation()); // the shared sheet treats any file input as a library import; this one is not
    m.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (e.target.matches("[data-up-login]")) {
        tok = $("#upTok", m).value.trim();
        try { await call("/session"); try { sessionStorage.setItem("pooru:admin", tok); } catch (_) {} await load(); } catch (er) { tok = ""; say(er.status === 401 ? "That token was not accepted." : er.message, true); }
        return;
      }
      if (!e.target.matches("[data-up-form]") || busy) return;
      const f = $("#upFile", m).files[0];
      if (!pick) return say("Choose the title from the search results first.", true);
      if (!f) return say("Choose an archive.", true);
      if (!/\.(zip|cbz)$/i.test(f.name)) return say("Only .zip and .cbz archives are accepted.", true);
      if (f.size > 200 * 1048576) return say("That file is larger than 200 MB.", true);
      const info = { al: pick.al, title: pick.title, ch: $("#upCh", m).value, vol: $("#upVol", m).value, lang: $("#upLang", m).value, group: $("#upGroup", m).value, name: $("#upName", m).value };
      busy = true; paint(); say(CLOUD ? "Opening the archive…" : "Uploading and checking the archive…");
      try {
        const r = CLOUD ? await uploadPages(f, info) : await call("/releases?" + new URLSearchParams(info), { method: "POST", headers: { "Content-Type": "application/zip" }, body: f });
        busy = false; refreshChapters(); toast("Uploaded chapter " + r.ch + " (" + r.pages + " pages)");
        await load(); say("Uploaded chapter " + r.ch + " with " + r.pages + " pages.");
      } catch (er) { busy = false; paint(); say(er.message, true); }
    });
    m.addEventListener("click", async (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      const row = b.closest("[data-id]"), id = row && row.dataset.id;
      if (b.matches("[data-up-search]")) {
        const q = $("#upQ", m).value.trim();
        if (q.length < 2) return say("Type at least two letters.", true);
        $("#upRes", m).innerHTML = `<div class="up-pick">Searching…</div>`;
        try {
          const d = await alQuery(Q_SEARCH, { q }, { ttl: 6e5 }), res = (d.Page && d.Page.media) || [];
          $("#upRes", m).innerHTML = res.length
            ? res.map((a) => `<label class="up-opt"><input type="radio" name="upT" value="${a.id}" data-t="${esc(a.title.english || a.title.romaji || "")}"> ${esc(a.title.english || a.title.romaji)}${a.startDate && a.startDate.year ? " (" + a.startDate.year + ")" : ""} <small>AniList #${a.id}</small></label>`).join("")
            : `<div class="up-pick">No catalog title matches. Nothing is created automatically.</div>`;
        } catch (er) { $("#upRes", m).innerHTML = `<div class="up-pick">Search failed: ${esc(er.message)}</div>`; }
      } else if (b.matches("[data-up-out]")) { tok = ""; try { sessionStorage.removeItem("pooru:admin"); } catch (_) {} pick = null; paint(); }
      else if (b.matches("[data-up-edit]")) { editing = id; paint(); }
      else if (b.matches("[data-up-cancel]")) { editing = null; paint(); }
      else if (b.matches("[data-up-save]")) {
        const body = {};
        $$("[data-f]", row).forEach((i) => { body[i.dataset.f] = i.value; });
        try { await call("/releases/" + id, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); editing = null; refreshChapters(); await load(); say("Saved."); } catch (er) { say(er.message, true); }
      } else if (b.matches("[data-up-del]")) {
        const r = rows.find((k) => k.id === id);
        if (!confirm("Delete " + r.title + " chapter " + r.ch + " (" + r.lang + (r.group ? ", " + r.group : "") + ") and its pages? This cannot be undone.")) return;
        try { await call("/releases/" + id, { method: "DELETE" }); refreshChapters(); await load(); say("Deleted."); } catch (er) { say(er.message, true); }
      }
    });
    m.addEventListener("input", (e) => {
      if (e.target.name !== "upT" || !e.target.checked) return;
      pick = { al: +e.target.value, title: e.target.dataset.t };
      $("#upPick", m).textContent = pick.title + " · AniList #" + pick.al;
    });
    tok ? load() : paint();
  }
  link.addEventListener("click", (e) => { e.preventDefault(); open(); });
})();
