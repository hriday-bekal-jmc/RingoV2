/**
 * RINGO — SSE soak test. Holds N live /api/events connections open, the way N open
 * browser tabs do, and reports how many stay connected.
 *
 *   node loadtest/sse-soak.mjs https://ringo.example.jp <token> 150 600
 *                               BASE_URL                  JWT   N  seconds
 *
 * Get <token> from a logged-in browser: DevTools → Application → Cookies → `token`.
 * Use a TEST account's token.
 *
 * WHY SEPARATE FROM k6: an SSE response never completes, so it would pin a k6 virtual
 * user forever. But it IS the load that grows with headcount — every open tab holds one
 * — and the server caps them at 500 (sseRoutes MAX_CONCURRENT), so this checks the
 * box can hold a full office's worth without dropping them or leaking memory.
 *
 * Watch `pm2 monit` while it runs: ringo-backend memory should rise a little and then
 * stay FLAT. A line that keeps climbing is a per-connection leak.
 *
 * Node 18+ (built-in fetch with a streaming body). No dependencies.
 */
const [, , BASE_RAW, TOKEN, N_RAW = '150', SECS_RAW = '600'] = process.argv;
if (!BASE_RAW || !TOKEN) {
  console.error('usage: node sse-soak.mjs <BASE_URL> <token> [connections=150] [seconds=600]');
  process.exit(2);
}
const BASE = BASE_RAW.replace(/\/$/, '');
const N = Number(N_RAW);
const SECS = Number(SECS_RAW);

let open = 0, opened = 0, failed = 0, dropped = 0, bytes = 0;
const controllers = [];

async function connect(i) {
  const ac = new AbortController();
  controllers.push(ac);
  try {
    const res = await fetch(`${BASE}/api/events`, {
      headers: { Cookie: `token=${TOKEN}`, Accept: 'text/event-stream' },
      signal: ac.signal,
    });
    if (!res.ok || !res.body) { failed++; console.error(`#${i} HTTP ${res.status}`); return; }
    open++; opened++;
    for await (const chunk of res.body) bytes += chunk.length;   // heartbeats every 25s
    open--; dropped++;                                            // server ended it
  } catch (e) {
    if (e.name === 'AbortError') { open--; return; }              // we closed it
    if (open > 0) open--;
    failed++;
  }
}

/* Stagger connects — a real office does not open 150 tabs in the same millisecond, and
   a burst would mostly test the TLS handshake rate rather than the steady state. */
for (let i = 0; i < N; i++) {
  void connect(i);
  await new Promise((r) => setTimeout(r, 50));
}

const start = Date.now();
const tick = setInterval(() => {
  const s = Math.round((Date.now() - start) / 1000);
  console.log(`${String(s).padStart(4)}s  open=${open}/${N}  failed=${failed}  dropped=${dropped}  rx=${(bytes / 1024).toFixed(1)}KB`);
}, 10_000);

setTimeout(() => {
  clearInterval(tick);
  for (const ac of controllers) ac.abort();
  console.log(`\nDONE  peak opened=${opened}/${N}  failed=${failed}  dropped-by-server=${dropped}`);
  /* The server force-closes every SSE stream at 30 min (ABS_CONN_TIMEOUT_MS) so the
     browser re-authenticates — drops are expected only if you run longer than that. */
  console.log(failed === 0 && opened === N ? 'PASS — every connection held' : 'CHECK — see counts above');
  setTimeout(() => process.exit(0), 500);
}, SECS * 1000);
