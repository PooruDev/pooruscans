/* js/api/http-cache.js — fetchJSON with typed errors, batching helper and the memory + localStorage cache (cachedCall). */
// ---- network helpers: timeout, typed errors, de-duplication, one-time warnings ----
const warned = new Set();
const warnOnce = (key, ...a) => {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(...a);
};
const warnFail = (key, msg, e) => {
  if (e && e.kind === "down") return;
  warnOnce(
    key + ":" + ((e && (e.status || e.kind)) || "err"),
    msg,
    e && e.message,
  );
}; // a "provider paused" error is already explained by the breaker warning
const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
// Rejects with an Error carrying .kind ("timeout" | "network" | "http" | "invalid") and, for HTTP errors, .status / .retryAfter.
async function fetchJSON(
  url,
  { timeout = 10000, label = "Request", init } = {},
) {
  const ctl = new AbortController(),
    timer = setTimeout(() => ctl.abort(), timeout);
  try {
    let r;
    try {
      r = await fetch(url, Object.assign({ signal: ctl.signal }, init));
    } catch (e) {
      const er = new Error(
        label +
          (ctl.signal.aborted
            ? " timed out"
            : " unreachable (network error or blocked by CORS)"),
      );
      er.kind = ctl.signal.aborted ? "timeout" : "network";
      throw er;
    }
    if (!r.ok) {
      const er = new Error(label + " HTTP " + r.status);
      er.kind = "http";
      er.status = r.status;
      er.retryAfter = +r.headers.get("Retry-After") || 0;
      er.upstream = r.headers.get("X-Pooru-Upstream") || ""; // who failed: MangaDex ("502", "timeout", ...) or the Worker
      if (er.upstream) er.message += " (upstream: " + er.upstream + ")";
      throw er;
    }
    try {
      return await r.json();
    } catch (e) {
      const er = new Error(label + " sent an invalid response");
      er.kind = ctl.signal.aborted ? "timeout" : "invalid";
      throw er;
    }
  } finally {
    clearTimeout(timer);
  }
}
// Runs fn over items a few at a time with Promise.allSettled, so one failure never stops the rest. stop() is checked between batches.
async function inBatches(items, size, fn, stop, onBatch) {
  const out = [];
  for (let i = 0; i < items.length; i += size) {
    if (stop && stop()) break;
    out.push(
      ...(await Promise.allSettled(
        items.slice(i, i + size).map((it) => fn(it)),
      )),
    );
    if (onBatch) onBatch();
  }
  return out;
}

// ---- cache: memory + localStorage, TTL, served stale when the network fails -------------
const CK = "pooru:c:",
  cmem = new Map();
const hash = (s) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++)
    h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};
function cent(k) {
  let e = cmem.get(k);
  if (e === undefined) {
    e = null;
    try {
      const r = localStorage.getItem(CK + k);
      if (r) e = JSON.parse(r);
    } catch (_) {}
    cmem.set(k, e);
  }
  return e;
}
function cset(k, v, persist) {
  const e = { t: Date.now(), v };
  cmem.set(k, e);
  if (!persist) return;
  try {
    localStorage.setItem(CK + k, JSON.stringify(e));
  } catch (_) {
    cprune(0.5);
    try {
      localStorage.setItem(CK + k, JSON.stringify(e));
    } catch (__) {}
  }
}
function cprune(frac, maxAge) {
  try {
    const ks = [],
      now = Date.now();
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(CK)) {
        let t = 0;
        try {
          t = JSON.parse(localStorage.getItem(k)).t || 0;
        } catch (_) {}
        ks.push([k, t]);
      }
    }
    ks.sort((a, b) => a[1] - b[1])
      .filter((e, i) =>
        maxAge ? now - e[1] > maxAge : i < Math.ceil(ks.length * frac),
      )
      .forEach(([k]) => {
        localStorage.removeItem(k);
        cmem.delete(k.slice(CK.length));
      });
  } catch (_) {}
}
cprune(0, 6048e5); // housekeeping: drop cache entries older than a week
const inflight = new Map(); // identical concurrent requests share one fetch
// swr (ms): an expired entry younger than this is returned at once and refreshed in the background; onFresh(v) receives the new value.
function cachedCall(key, { ttl = 0, persist = false, swr = 0, onFresh } = {}, run) {
  const c0 = ttl ? cent(key) : null;
  if (c0 && Date.now() - c0.t < ttl) return Promise.resolve(c0.v);
  if (c0 && swr && Date.now() - c0.t < swr) {
    fetchCached(key, ttl, persist, run).then(
      () => {
        const c1 = cent(key);
        if (onFresh && c1 && c1.t > c0.t) onFresh(c1.v);
      },
      () => {},
    );
    return Promise.resolve(c0.v);
  }
  return fetchCached(key, ttl, persist, run);
}
async function fetchCached(key, ttl, persist, run) {
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    try {
      const v = await run();
      if (ttl) cset(key, v, persist);
      return v;
    } catch (e) {
      const c = ttl ? cent(key) : null;
      if (c) {
        warnOnce(
          "stale:" + key.split(":")[0] + ":" + (e.kind || e.status),
          "Showing cached data because the refresh failed: " + e.message,
        );
        return c.v;
      }
      throw e;
    }
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

