/** HH:mm from whatever KOT returns — it sends a full ISO timestamp with +09:00. */
export function hhmm(t?: string): string {
  if (!t) return '';
  const m = /T(\d{2}:\d{2})/.exec(t);
  return m ? m[1] : t;
}
