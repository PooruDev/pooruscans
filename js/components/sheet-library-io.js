/* js/components/sheet-library-io.js — Library export/import and the shared bottom-sheet helpers. */
// ===== Title details, activity, profile =====
let cur = null;
function exportLib() {
  const b = new Blob(
            [JSON.stringify({ v: 3, lib: S.lib, meta: S.meta })],
            { type: "application/json" },
          ),
          a = Object.assign(document.createElement("a"), {
            href: URL.createObjectURL(b),
            download: "toroka-library.json",
          });
        a.click();
        URL.revokeObjectURL(a.href);
}
function importLibFile(f) {
  return f.text()
        .then((t) => {
          const j = JSON.parse(t);
          const put = (id, v) => {
            if (id && Number.isFinite(+(v && v.read))) {
              S.lib[id] = Object.assign(
                { read: Math.max(0, Math.floor(+v.read)) },
                SHELVES.some((s) => s[0] === v.shelf)
                  ? { shelf: v.shelf }
                  : {},
              );
              if (j.meta && j.meta[id]) {
                S.meta[id] = j.meta[id];
                if (!byId.has(+id)) {
                  const x = Object.assign(mkItem(+id), j.meta[id]);
                  byId.set(+id, x);
                  T.push(x);
                }
              }
            }
          };
          Object.entries(j.lib || {}).forEach(([k, v]) => {
            if (j.v === 3) put(+k, v);
            else if (j.v === 2) {
              const m = j.meta && j.meta[k];
              if (m && m.t) {
                S.legacy[k] = {
                  t: m.t,
                  read: Math.max(0, Math.floor(+(v && v.read) || 0)),
                };
                S.legacyAt = 0;
              }
            } else {
              const z = SEEDS[+k];
              if (z) {
                const id = S.seedIds[z[0]];
                if (id) put(id, v);
                else
                  S.pending[z[0]] = {
                    lib: {
                      read: Math.max(0, Math.floor(+(v && v.read) || 0)),
                    },
                  };
              }
            }
          });
          save();
          refresh();
          closeM();
          toast("Library imported");
          migrateLegacy();
        })
        .catch(() => toast("That file isn't a valid library export"));
}
function sheet(html) {
  let m = $(".modal");
  if (!m) {
    m = document.body.appendChild(
      Object.assign(document.createElement("div"), {
        className: "modal",
      }),
    );
    m.addEventListener("click", (e) => {
      if (e.target === m || e.target.closest("[data-x]")) return closeM();
      if (e.target.closest("[data-set]")) {
        closeM();
        return go("Settings");
      }
      if (e.target.closest("[data-exp]")) exportLib();
      if (e.target.closest("[data-imp]")) $("#impf").click();
    });
    m.addEventListener("change", (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      importLibFile(f);
    });
  }
  m.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><button class="btn-sm close" data-x aria-label="Close">✕</button>${html}</div>`;
  m.classList.add("on");
  document.body.style.overflow = "hidden";
  $(".sheet .close").focus();
}
function closeM() {
  const m = $(".modal");
  if (m) m.classList.remove("on");
  document.body.style.overflow = "";
  cur = null;
}
