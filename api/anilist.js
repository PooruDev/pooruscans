const ANILIST_URL = "https://graphql.anilist.co";
const MAX_BODY_BYTES = 64 * 1024;
const UPSTREAM_TIMEOUT_MS = 8000;

function sendJson(res, status, value) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(value));
}

module.exports = async function anilist(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { error: "method not allowed" });
  }

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch (_) {
      return sendJson(res, 400, { error: "invalid JSON body" });
    }
  }
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    typeof body.query !== "string" ||
    Buffer.byteLength(JSON.stringify(body), "utf8") > MAX_BODY_BYTES
  ) {
    return sendJson(res, 400, { error: "invalid AniList GraphQL request" });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const upstream = await fetch(ANILIST_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "PooruScans/1.0",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const responseBody = await upstream.text();
    res.statusCode = upstream.status;
    res.setHeader(
      "Content-Type",
      upstream.headers.get("content-type") || "application/json",
    );
    const retryAfter = upstream.headers.get("retry-after");
    if (retryAfter) res.setHeader("Retry-After", retryAfter);
    return res.end(responseBody);
  } catch (error) {
    console.error("AniList proxy request failed:", error);
    return sendJson(
      res,
      error && error.name === "AbortError" ? 504 : 502,
      {
        error:
          error && error.name === "AbortError"
            ? "AniList request timed out"
            : "AniList upstream request failed",
      },
    );
  } finally {
    clearTimeout(timer);
  }
};

module.exports.config = {
  api: {
    bodyParser: { sizeLimit: "64kb" },
  },
};
