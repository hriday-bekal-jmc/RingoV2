# Load tests

Two tests, because a logged-in office is two kinds of load: **requests** (clicking
around) and **open connections** (every tab holds one SSE stream).

## Before you start

1. **Create 3–5 test accounts** (`loadtest1@…`). Never use a real person's account.
   Turn off their 通知 (email / Google Chat) in ユーザー設定.
2. **Run from a machine that is NOT the server.** Running k6 on the EC2 box makes it
   compete with RINGO for the same 2 vCPUs and measures nothing.
3. **Open `pm2 monit` on the server** and keep it visible for the whole run.
4. **Note the time** — CloudWatch `CPUCreditBalance` and `CPUUtilization` for that
   window are the most important result.

## 1. Request load — `office-day.js` (k6)

Install: `winget install k6` (Windows) / `brew install k6` (Mac).

```bash
k6 run -e BASE_URL=https://your-ringo-host \
       -e ACCOUNTS="loadtest1@x.jp:pass,loadtest2@x.jp:pass,loadtest3@x.jp:pass" \
       loadtest/office-day.js
```

Ramps to **120 users** (the whole company) over 8 min, holds 5 min. Read-only.
`-e PEAK=250` to find where it bends.

**Pass** = every threshold green at the end:

| | |
|---|---|
| `http_req_failed` | < 1% |
| `http_req_duration` | p95 < 500 ms, p99 < 1500 ms |
| `page_dashboard`, `page_detail` | p95 < 800 ms |

The per-endpoint breakdown (`name:` tags) tells you *which* page got slow.

**Result is slightly optimistic:** login is limited to 10/min per IP, so the VUs share
a few sessions rather than each being a distinct user. Fewer distinct users = warmer
per-user Redis caches than a real office.

## 2. Open connections — `sse-soak.mjs` (Node 18+)

```bash
node loadtest/sse-soak.mjs https://your-ringo-host <token> 150 600
```

`<token>`: log in as a test account, DevTools → Application → Cookies → `token`.
Holds 150 SSE streams for 10 min (≈ 121 people, some with two tabs).

**Pass** = `open=150/150` throughout, and `ringo-backend` memory in `pm2 monit` rises
a little then stays **flat**. A steadily climbing line is a per-connection leak.

## What is deliberately not tested

| Endpoint | Why |
|---|---|
| `/api/kot/*` | King of Time allows 500 req / 5 min **for the whole company** — this would lock HR out |
| `/api/commute/distance` | Google Routes, billed per call |
| thumbnails | Google Drive, ~1 s, quota-bound — not your server's capacity |
| any write | emails real approvers, permanently consumes 申請番号, fills 監査ログ |

## Reading the result

- **p95 fine, CPU credits falling** → passes today, throttles on a busy day. Move to t3.
- **p95 climbs while CPU < 50%** → waiting on the DB or Redis, not the CPU.
- **`ringo-backend` at ~100% CPU, other core idle** → single process. Run 2 instances.
- **Errors appear at a specific VU count** → that is your ceiling. Note it.
