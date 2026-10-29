/**
 * Where to land after login (`/login?next=…`). QR codes on printed PDFs open
 * /applications/<id>, and a logged-out scan must come back there, not to the dashboard.
 *
 * Open-redirect guard: only a same-site path. `//evil.com` and `/\evil.com` are
 * protocol-relative to a browser (react-router itself has had CVEs on exactly these),
 * so: one leading '/', never followed by '/' or '\', no backslash or control characters
 * anywhere. Mirrored in backend/src/routes/authRoutes.ts for the Google login path.
 */
export function safeNext(raw: string | null | undefined, fallback = '/dashboard'): string {
  if (!raw || raw.length > 512) return fallback;
  if (!raw.startsWith('/') || raw.startsWith('//')) return fallback;
  if (/[\u0000-\u001f\\]/.test(raw)) return fallback;
  if (raw.startsWith('/login')) return fallback;
  return raw;
}
