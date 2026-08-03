# Caching & deploy freshness

Goal: **fast loads (instant paint from cache) + always-fresh (updates show without users clearing storage)**. Two independent layers, tuned differently.

```
DB → Redis (server data cache) → API response → CDN (CloudFront) → browser HTTP cache → app in-memory (React Query) → localStorage (persisted RQ cache) → screen
```
Clearing Redis only touches ONE layer. Staleness a user sees usually lives higher up (persisted client cache = stale DATA, or cached index.html = stale CODE).

---

## 1. DATA freshness — Stale-While-Revalidate (already wired)

`frontend/src/main.tsx`:
- Persisted RQ cache in `localStorage` (`ringo_rq_cache`) → pages **paint instantly** with last-known data on load.
- `refetchOnMount: 'always'` → every mount fires a **background revalidation** regardless of staleTime → cached shows first, fresh swaps in within one round-trip. This is what makes a post-deploy load reflect updates **without** a manual storage clear.
- `staleTime: 90s` → coalesces rapid re-navigation into one request (dedup). Does not block the mount revalidate.
- SSE invalidation → open tabs update live on real changes.
- `buster: 'v2'` = **cache-SHAPE version only**. Bump ONLY when the persisted data structure changes incompatibly. **Do NOT tie it to the build hash** — that drops the whole cache every deploy and kills the instant-paint. Freshness comes from revalidation, not busting.

Result: morning open = instant paint → subtle update if changed. No spinner, no DevTools.

---

## 2. CODE freshness — the JS bundle (must be configured on the host/CDN)

Hashed assets are safe forever; the entry `index.html` must never be cached, or a returning user loads old chunk hashes = old app even with fresh data.

Required response headers:

| Path | Cache-Control |
|------|---------------|
| `/assets/*.[hash].js`, `*.css`, fonts, images (Vite-hashed) | `public, max-age=31536000, immutable` |
| `/index.html` (and any non-hashed HTML) | `no-cache` (or `max-age=0, must-revalidate`) |

CloudFront:
- Long-cache `/assets/*`; **`no-cache` for `/index.html`**.
- **Invalidate `/index.html` on every deploy** (`aws cloudfront create-invalidation --paths /index.html`). A cached `index.html` is the classic "new login still runs old code."
- If assets are content-hashed you never need to invalidate them (new filenames each build).

Optional graceful nudge for long-open tabs: ship a `version.json` (build id); on window focus / 5-min interval compare to the running build; if different → toast "New version available — reload."

---

## 3. Redis (server data cache) hygiene

- Keys are versioned (`admin:ref:*:v1`, `templates:active:*`). Prefer **bumping the version suffix in code** (`:v2`) over `DEL` on schema change: bumping is atomic, `DEL` leaves a gap where concurrent requests all recompute (cache stampede).
- The `DEL` commands you run are fine for a content flush, but they only make the SERVER recompute — the client still needs the SWR revalidation above to actually pull it.
- Consider ETag/Last-Modified on API responses so a cache hit revalidates cheaply (304).

---

## TL;DR deploy checklist
1. Build (Vite hashes assets).
2. Upload assets with `immutable` long cache; upload `index.html` with `no-cache`.
3. `aws cloudfront create-invalidation --paths /index.html`.
4. (Optional) flush Redis content keys — SWR will pull the fresh values on next mount.
5. Users get: instant cached paint → auto-refresh to latest. No storage clear needed.
