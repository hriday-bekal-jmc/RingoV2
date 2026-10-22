/**
 * RINGO — full-office load test (k6).
 *
 *   k6 run -e BASE_URL=https://ringo.example.jp \
 *          -e ACCOUNTS="test1@x.jp:pass1,test2@x.jp:pass2" \
 *          loadtest/office-day.js
 *
 * Simulates a working office: people open the dashboard, check 承認待ち, read
 * applications, look at their 申請履歴 — with human think-time between clicks. It ramps
 * to 120 concurrent users (the whole company, ~121 employees) and holds there.
 *
 * ── READ-ONLY, ON PURPOSE ────────────────────────────────────────────────────
 * This runs against PRODUCTION, so it never writes. A write here is not free:
 *   - submitting an application emails / Google-Chats REAL approvers, and permanently
 *     consumes a 申請番号 (the sequence is never reused)
 *   - every action lands in 監査ログ, which must not fill with test noise
 * Writes are rate-limited to 300/min per IP anyway, so from one machine they could not
 * be load-tested meaningfully.
 *
 * ── DELIBERATELY NOT CALLED ──────────────────────────────────────────────────
 *   /api/kot/*            King of Time allows 500 req / 5 min for the WHOLE COMPANY.
 *                         A load test would lock HR out of their own attendance system.
 *   /api/commute/distance Google Routes — billed per call.
 *   /api/files/* thumbnail Google Drive — slow (~1s) and quota-bound; not our server.
 *   /api/events           SSE never completes, so it would pin a k6 VU forever.
 *                         Tested separately by loadtest/sse-soak.mjs.
 *
 * ── LOGIN ────────────────────────────────────────────────────────────────────
 * POST /api/auth/login allows 10 attempts per minute per IP. 120 virtual users cannot
 * each log in from one machine, so setup() logs in each account ONCE, slowly, and the
 * VUs share those sessions. The server does not care how many tabs hold one JWT, so
 * this is still a fair load — it is just fewer distinct users in the per-user caches,
 * which makes the result slightly OPTIMISTIC (see README).
 */
import http from 'k6/http';
import { check, sleep, fail } from 'k6';
import { Trend } from 'k6/metrics';

const BASE = (__ENV.BASE_URL || '').replace(/\/$/, '');
if (!BASE) fail('set -e BASE_URL=https://your-ringo-host');

/* "email:pass,email:pass" — use dedicated TEST accounts, never a real person's. */
const ACCOUNTS = (__ENV.ACCOUNTS || '')
  .split(',').map((s) => s.trim()).filter(Boolean)
  .map((s) => { const i = s.indexOf(':'); return { email: s.slice(0, i), password: s.slice(i + 1) }; });
if (ACCOUNTS.length === 0) fail('set -e ACCOUNTS="email:password,..."');

/* Peak concurrent users. Default = the whole company. Override with -e PEAK=200 to find
   where it bends. */
const PEAK = Number(__ENV.PEAK || 120);

/** Per-page timings, so the summary says WHICH page got slow, not just "something". */
const pageTime = {
  dashboard: new Trend('page_dashboard', true),
  approvals: new Trend('page_approvals', true),
  detail:    new Trend('page_detail',    true),
  history:   new Trend('page_history',   true),
};

export const options = {
  scenarios: {
    office_day: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '2m', target: Math.round(PEAK * 0.2) },  // people trickle in
        { duration: '3m', target: Math.round(PEAK * 0.5) },
        { duration: '3m', target: PEAK },                    // 9:00 — everyone is in
        { duration: '5m', target: PEAK },                    // hold at full office
        { duration: '1m', target: 0 },
      ],
      gracefulRampDown: '30s',
    },
  },
  /* Pass/fail. If these fail, the box is NOT ready for full load. */
  thresholds: {
    http_req_failed:   ['rate<0.01'],                   // < 1% errors
    http_req_duration: ['p(95)<500', 'p(99)<1500'],     // what a person notices
    page_dashboard:    ['p(95)<800'],                   // a page = several requests
    page_detail:       ['p(95)<800'],
  },
};

/** Log each test account in once. Spaced out to stay under 10 logins/min/IP. */
export function setup() {
  const sessions = [];
  for (const [i, acc] of ACCOUNTS.entries()) {
    if (i > 0) sleep(7);   // 10/min limit → one every 6s, with margin
    const res = http.post(`${BASE}/api/auth/login`,
      JSON.stringify(acc), { headers: { 'Content-Type': 'application/json' } });
    const token = res.cookies.token && res.cookies.token[0] && res.cookies.token[0].value;
    if (res.status !== 200 || !token) {
      fail(`login failed for ${acc.email}: HTTP ${res.status} ${String(res.body).slice(0, 120)}`);
    }
    sessions.push(token);
  }
  console.log(`logged in ${sessions.length} test account(s); ramping to ${PEAK} VUs`);
  return { sessions };
}

/** A person's next few minutes of work. */
export default function (data) {
  const token = data.sessions[__VU % data.sessions.length];
  const params = (name) => ({ headers: { Cookie: `token=${token}` }, tags: { name } });
  const get = (path, name) => http.get(`${BASE}${path}`, params(name));
  const ok = (res, what) => check(res, { [`${what} 200`]: (r) => r.status === 200 || r.status === 304 });

  /* 1. Land on the dashboard — the heaviest page: profile, counts, summary, templates. */
  let t0 = Date.now();
  const batch = http.batch([
    ['GET', `${BASE}/api/auth/me`,                null, params('auth/me')],
    ['GET', `${BASE}/api/dashboard/summary`,      null, params('dashboard/summary')],
    ['GET', `${BASE}/api/approvals/pending/count`, null, params('approvals/pending/count')],
    ['GET', `${BASE}/api/templates`,              null, params('templates')],
  ]);
  batch.forEach((r, i) => ok(r, ['me', 'summary', 'count', 'templates'][i]));
  pageTime.dashboard.add(Date.now() - t0);
  sleep(3 + Math.random() * 5);                     // reading the dashboard

  /* 2. Open 承認待ち. */
  t0 = Date.now();
  const pending = get('/api/approvals/pending?limit=25', 'approvals/pending');
  ok(pending, 'pending');
  pageTime.approvals.add(Date.now() - t0);
  sleep(2 + Math.random() * 4);

  /* 3. Open an application from 申請履歴 — the page people sit on longest. */
  t0 = Date.now();
  const history = get('/api/applications?limit=25', 'applications/list');
  ok(history, 'history');
  pageTime.history.add(Date.now() - t0);

  let items = [];
  try { items = (history.json('items') || []); } catch (_) { items = []; }
  if (items.length > 0) {
    const pick = items[Math.floor(Math.random() * items.length)];
    t0 = Date.now();
    const detail = get(`/api/applications/${pick.id}`, 'applications/:id');
    ok(detail, 'detail');
    pageTime.detail.add(Date.now() - t0);
  }
  sleep(5 + Math.random() * 10);                    // actually reading the application

  /* 4. Sometimes glance at 承認履歴. */
  if (Math.random() < 0.3) {
    ok(get('/api/approvals/history?limit=25', 'approvals/history'), 'approval history');
    sleep(2 + Math.random() * 3);
  }
}
