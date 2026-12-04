/* js/components/nav-drawer.js — Tablet and mobile navigation drawer behaviour. */
// Tablet & mobile navigation: compact header + sliding sidebar (below 1024px). Reuses the page's own go(), profile() and the theme toggle.
(function () {
  var doc = document,
    html = doc.documentElement,
    body = doc.body;
  var root = doc.getElementById("ndRoot"),
    panel = doc.getElementById("navDrawer"),
    toggle = doc.getElementById("navToggle"),
    xBtn = doc.getElementById("ndClose"),
    themeBtn = doc.getElementById("themeToggle"),
    swBtn = doc.getElementById("ndTheme"),
    topbar = doc.querySelector(".topbar");
  if (!root || !panel || !toggle || !xBtn || !topbar) return;
  var mq = window.matchMedia("(max-width: 1023.98px)"),
    small = window.matchMedia("(max-width: 639.98px)");
  var isOpen = false,
    lockY = 0,
    timer = 0;
  var items = [].slice.call(root.querySelectorAll("[data-nd-view]"));

  // ---- keep the sidebar's state in step with the page ----
  function syncState() {
    var v = typeof view === "string" ? view : "Home",
      onHome = typeof page === "undefined" || page === "home";
    items.forEach(function (b) {
      var on = onHome && !b.hasAttribute("data-nd-hist") && b.getAttribute("data-nd-view") === v;
      if (on) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    });
  }
  function syncTheme() {
    if (swBtn) swBtn.setAttribute("aria-checked", html.getAttribute("data-theme") === "light" ? "false" : "true");
  }
  syncTheme();
  new MutationObserver(syncTheme).observe(html, { attributes: true, attributeFilter: ["data-theme"] });

  // ---- scroll lock that keeps the reader exactly where they were ----
  function lock() {
    lockY = window.pageYOffset || html.scrollTop || 0;
    var bar = window.innerWidth - html.clientWidth;
    body.style.setProperty("--nd-lock-y", -lockY + "px");
    if (bar > 0) body.style.paddingRight = bar + "px";
    body.classList.add("nd-lock");
  }
  function unlock() {
    body.classList.remove("nd-lock");
    body.style.removeProperty("--nd-lock-y");
    body.style.paddingRight = "";
    window.scrollTo({ top: lockY, left: 0, behavior: "instant" });
  }
  // the X is drawn exactly over the hamburger, so the button seems to turn into it
  function place() {
    var r = toggle.getBoundingClientRect();
    if (!r.width) return;
    root.style.setProperty("--nd-x", r.left + "px");
    root.style.setProperty("--nd-y", r.top + "px");
    root.style.setProperty("--nd-s", r.width + "px");
  }

  function open() {
    if (isOpen || !mq.matches || body.classList.contains("reading")) return;
    isOpen = true;
    clearTimeout(timer);
    syncState();
    syncTheme();
    lock();
    place();
    root.inert = false;
    root.classList.add("nd-on");
    html.classList.add("nd-on");
    void panel.offsetWidth; // commit the closed state so the slide-in animates
    root.classList.add("nd-open");
    toggle.setAttribute("aria-expanded", "true");
    xBtn.focus({ preventScroll: true });
  }
  function close(keepFocus) {
    if (!isOpen) return;
    isOpen = false;
    root.classList.remove("nd-open");
    toggle.setAttribute("aria-expanded", "false");
    unlock();
    clearTimeout(timer);
    timer = setTimeout(function () {
      root.classList.remove("nd-on");
      html.classList.remove("nd-on");
      root.inert = true;
      if (keepFocus !== false && !doc.querySelector(".modal.on")) toggle.focus({ preventScroll: true });
    }, 700);
  }
  function closeNow() {
    close(false);
    clearTimeout(timer);
    root.classList.remove("nd-on");
    html.classList.remove("nd-on");
    root.inert = true;
  }

  toggle.addEventListener("click", function () {
    isOpen ? close() : open();
  });

  // ---- clicks inside the sidebar ----
  root.addEventListener("click", function (e) {
    var t = e.target;
    if (t.closest("[data-nd-close]")) return close();
    var b = t.closest("[data-nd-view],[data-nd-act]");
    if (!b) return;
    var act = b.getAttribute("data-nd-act");
    if (act === "theme") {
      if (themeBtn) themeBtn.click(); // the page's own toggle saves and applies the theme
      return;
    }
    close(); // closing first gives the scroll position back before the page changes
    if (act === "profile") return typeof profile === "function" && profile();
    var v = b.getAttribute("data-nd-view");
    if (typeof go !== "function") return;
    go(v);
    if (b.hasAttribute("data-nd-hist"))
      // Reading History is the last shelf of the Library page
      setTimeout(function () {
        var h = doc.getElementById("lib-hist"),
          s = h && (h.closest(".lib-sec") || h);
        if (!s) return;
        s.style.scrollMarginTop = topbar.offsetHeight + 24 + "px";
        s.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 80);
  });
  // the logo in the top bar goes to For You
  var logo = doc.getElementById("tbLogo");
  if (logo)
    logo.addEventListener("click", function () {
      if (typeof go === "function") go("Home");
    });

  // ---- keyboard: Esc closes, Tab stays inside while it is open ----
  doc.addEventListener("keydown", function (e) {
    if (!isOpen) return;
    if (e.key === "Escape") {
      e.preventDefault();
      return close();
    }
    if (e.key !== "Tab") return;
    var f = [].slice.call(root.querySelectorAll("button:not([disabled])")).filter(function (n) {
      return n.offsetParent !== null || n === xBtn;
    });
    if (!f.length) return;
    var first = f[0],
      last = f[f.length - 1];
    if (e.shiftKey && (doc.activeElement === first || !root.contains(doc.activeElement))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (doc.activeElement === last || !root.contains(doc.activeElement))) {
      e.preventDefault();
      first.focus();
    }
  });
  window.addEventListener("resize", function () {
    if (isOpen) place();
  });
  window.addEventListener("hashchange", function () {
    if (isOpen) closeNow();
  });
  window.addEventListener("popstate", function () {
    if (isOpen) closeNow();
  });
  var onMq = function (e) {
    if (!e.matches && isOpen) {
      closeNow();
      window.scrollTo({ top: lockY, left: 0, behavior: "instant" });
    }
  };
  if (mq.addEventListener) mq.addEventListener("change", onMq);
  else if (mq.addListener) mq.addListener(onMq);

  // ---- phone search: the icon opens a full-width field; leaving it collapses back to the icon ----
  var search = topbar.querySelector(".search"),
    sIn = search && search.querySelector("input"),
    sX = search && search.querySelector(".search-x");
  if (sIn) {
    var dotQ = function () {
      search.classList.toggle("has-q", !!sIn.value);
    };
    sIn.addEventListener("focus", function () {
      if (small.matches && mq.matches) topbar.classList.add("search-open");
    });
    sIn.addEventListener("blur", function () {
      topbar.classList.remove("search-open");
      dotQ();
    });
    sIn.addEventListener("input", dotQ);
    sIn.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && topbar.classList.contains("search-open")) sIn.blur();
      if (e.key === "Enter" && topbar.classList.contains("search-open")) sIn.blur();
    });
    if (sX) {
      sX.addEventListener("mousedown", function (e) {
        e.preventDefault(); // keep the field focused until the click is handled
      });
      sX.addEventListener("click", function () {
        if (sIn.value) {
          sIn.value = "";
          sIn.dispatchEvent(new Event("input", { bubbles: true })); // the page filters on this event
          sIn.focus();
        } else sIn.blur();
      });
    }
    dotQ();
  }
})();
