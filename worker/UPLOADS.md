# Chapter uploads on Cloudflare (R2 + D1)

Uploads work on the deployed site once this Worker has an R2 bucket, a D1 database and an admin secret. Without them nothing changes: readers see no uploaded releases and MangaDex, AniList and Komga are untouched. The local `node server.mjs` filesystem uploads still work and need none of this.

## One-time setup (run inside `worker/`)

```
npx wrangler r2 bucket create pooru-uploads
npx wrangler d1 create pooru-uploads            # prints a database_id
npx wrangler d1 execute pooru-uploads --remote --file=schema.sql
npx wrangler secret put POORU_ADMIN_TOKEN       # 20+ random characters; this is the password for the management screen
```

Then in `wrangler.toml` uncomment the `[[r2_buckets]]`, `[[d1_databases]]` (paste the `database_id`) and `[triggers]` blocks and run `npx wrangler deploy`. The bucket stays private: nothing is public and no R2 credentials exist anywhere in the site; the Worker reaches it only through its binding.

`ALLOWED_ORIGINS` (already in `wrangler.toml`) must list your site origin: admin calls from any other origin are refused.

## Using it

Open the site, use the footer link "Manage uploads", sign in with the token, choose the title from the AniList search, pick a `.zip`/`.cbz` and upload. The token is kept only in that tab's session storage.

How it works: a Worker cannot unpack archives inside its memory and CPU limits, so your browser opens the archive and sends each page as its own request. The Worker validates every image (type, structure, checksums, size), stores it in R2 under a key it generates (`uploads/<release id>/<page>.<ext>`), and records the release and pages in D1. A release becomes visible to readers only when the last step ("commit") finds every page present. A failed or abandoned upload is removed (the browser aborts it; the hourly cron, and every new upload, remove unfinished ones older than 2 hours, up to 5 per run, so a larger backlog clears over successive runs).

## Limits and costs to know about

- **CPU time.** Image checks (PNG checksums especially) take CPU. Workers on the free plan allow about 10 ms of CPU per request, which large PNG pages can exceed; Workers Paid (currently about $5/month) allows far more. If pages fail with Cloudflare "exceeded CPU" errors, that is the cause. JPEG/WebP pages are cheap.
- **Sizes.** 25 MB per page, 600 pages and 400 MB per release, 25 unfinished uploads at a time. Archive size itself is limited only by what your browser can read (the local server limit of 200 MB is also enforced by the form).
- **R2/D1 quotas and prices** are Cloudflare's; check current free allowances. R2 has no egress fees; page images are cacheable for 5 minutes.
- **Rate limiting.** Failed token attempts are locked out after 10 per minute per IP, persistently (D1). For general request limiting add a Cloudflare WAF rate-limiting rule on `/api/uploads/*`, or a Rate Limiting binding named `UPLOAD_LIMITER` (the Worker uses it when present; see Cloudflare's Rate Limiting docs for the current `wrangler.toml` syntax).
- **Backups.** D1 has point-in-time recovery; R2 objects have no versioning, so a deleted release cannot be restored from Cloudflare.
- **Optional:** `ADMIN_HOSTS` (comma-separated Worker hostnames) restricts which Host the admin routes answer on.

## Local testing with Worker bindings (never touches production)

`node server.mjs` is the normal way to develop locally: it keeps its own filesystem storage (`data/`) and never contacts Cloudflare. Use the steps below only to test the Worker's R2/D1 code path itself. Everything here runs against Wrangler's local simulation, stored in `worker/.wrangler/state`; do not commit `.dev.vars` or `.wrangler/`.

**Port conflict.** `wrangler dev` and `node server.mjs` both default to port 8787. Do not run them on the same port: start the Worker with `--port 8788` (below) or give the server another port (`set PORT=8790` before `node server.mjs`). `server.mjs` does not talk to the Worker at all.

1. In `wrangler.toml` uncomment the `[[r2_buckets]]` and `[[d1_databases]]` blocks (the placeholder `database_id` is fine for local use).
2. Create `worker/.dev.vars` with a throwaway token and the origin of the local page (step 5):
   ```
   POORU_ADMIN_TOKEN=a-long-local-secret-123456
   ALLOWED_ORIGINS=http://localhost:3000
   ```
   During `wrangler dev` these values take precedence over `[vars]`. If the page gets "forbidden origin", this is the first thing to check.
3. Create the local database (note `--local`; never `--remote` for testing):
   `npx wrangler d1 execute pooru-uploads --local --file=schema.sql`
4. Start the Worker: `npx wrangler dev --port 8788`. Its startup output lists the bindings; they must show as local.
5. Test the page against it with a scratch copy, so the real `index.html` stays pointed at production: copy `index.html`, `css/`, `js/`, `logoDARKmode.svg` and `logoLIGHTmode.svg` to an empty folder, and in the copy's `index.html` (the first inline script) change the two lines to
   ```
   window.POORU_PROXY = "http://localhost:8788/api";
   window.POORU_AL_API = "https://graphql.anilist.co";
   ```
   (the second line is needed because `/api/anilist` is a Vercel function that does not exist on a plain static server). Serve that folder on the origin you put in `.dev.vars`: `npx serve -l 3000 .`, then open http://localhost:3000. Chapter lists from MangaDex still come live through the local Worker (read-only).
6. Without a page, test the API directly with an `Origin` header, for example `curl.exe -s -H "Origin: http://localhost:3000" http://localhost:8788/api/uploads/titles`.

The page's URL override exists only in that scratch copy on purpose: letting a URL parameter choose the API server would let a crafted link send your admin token elsewhere.

## API (all under `/api/uploads`)

Public: `GET /titles`, `GET /titles/<anilistId>/releases`, `GET /releases/<id>`, `GET /pages/<id>/<n>` (served only for a published release's page).
Admin (`Authorization: Bearer <token>`, allowed Origin): `GET /session`, `GET /releases`, `POST /releases` (JSON details, starts a release), `PUT /releases/<id>/pages/<n>` (one image), `POST /releases/<id>/commit` (`{"pages":N}`), `PATCH /releases/<id>`, `DELETE /releases/<id>`.
