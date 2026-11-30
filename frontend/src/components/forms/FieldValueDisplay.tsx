/**
 * Renders the stored value of ANY form field type in read-only display contexts.
 *
 * Add handling for new field types HERE — it will automatically propagate to:
 *   - ApplicationDetail FormDataViewer
 *   - Approvals DetailModal + AppDetailPanel FormDataViewer
 *   - AdminAppDetailModal FormDataCard
 *   - RepeatGroupDisplay cell values
 */
import { useLang } from '../../context/LanguageContext';
import { optionLabel } from '../../i18n';
import { useOptionsSource } from '../../hooks/useOptionsSource';
import { useReceiptNumbers, fileIdOf } from './receiptNumberContext';
import { TRANSPORT_MODE_OPTIONS } from './TransportationForm';
import FileThumb from '../common/FileThumb';
import { DownloadButton } from '../common/FileDownload';
import { parseEvidence } from '../../utils/evidenceValue';

export interface DisplayField {
  name: string;
  label: string;
  label_en?: string | null;
  type: string;
  fields?: DisplayField[];
  options?: Array<{ value: string; label_ja?: string; label_en?: string; label?: string }>;
  thousands_sep?: boolean;
  money?: boolean; // number: currency — show with ¥ prefix
  unit?: string;   // number: unit suffix (e.g. 人, km)
  /** repeat_group: 'table' renders rows as a table — see RepeatGroupDisplay. */
  display_mode?: string | null;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

export function isFileValue(v: unknown): boolean {
  if (typeof v !== 'string' || !v) return false;
  return v.split(',').some((s) => s.trim().startsWith('/api/files/') || s.trim().startsWith('/uploads/'));
}

export function isLongField(field: DisplayField, value: unknown): boolean {
  return (
    field.type === 'repeat_group' ||
    field.type === 'route_entry' ||
    field.type === 'textarea' ||
    field.type === 'file' ||
    field.type === 'ai_file_reader' ||
    field.type === 'user_picker' ||
    /* A list of thumbnails and long URLs, same as a file field. Without this the
       catch-all below would decide by string length and a short-URL field would get a
       half-width box its own link overflows. */
    field.type === 'evidence' ||
    (typeof value === 'string' && !isFileValue(value) && value.length > 60)
  );
}

export function formatAllowanceDays(value: unknown, lang: 'ja' | 'en'): string {
  const n = Number(value);
  if (n === 0.5) return lang === 'ja' ? '半日' : 'Half day';
  if (n === 1)   return lang === 'ja' ? '1日'  : '1 day';
  return lang === 'ja' ? '0日' : '0 days';
}

// ── Sub-components ─────────────────────────────────────────────────────────────

function FileLinks({ val }: { val: unknown }) {
  const { lang } = useLang();
  /* 領収書番号 (migration 143): a numbered receipt shows its 「申請番号-001」. */
  const receiptNos = useReceiptNumbers();
  return (
    <div className="flex flex-wrap gap-2 mt-0.5">
      {String(val).split(',').filter(Boolean).map((raw, i) => {
        const url = raw.trim();
        const name = decodeURIComponent(url.split('/').pop() ?? '').replace(/^\d+_/, '') || `file${i + 1}`;
        const id = fileIdOf(url);
        const receiptNo = id ? receiptNos.get(id) : undefined;
        return (
          <span key={i} className="inline-flex items-center gap-1">
            <a href={url} target="_blank" rel="noopener noreferrer"
              className="inline-flex items-center gap-2 text-xs text-ringo-600 hover:text-ringo-700 bg-ringo-50/60 border border-ringo-200/60 pl-1.5 pr-2.5 py-1 rounded-lg font-medium transition-colors">
              <FileThumb url={url} name={name} size={32} />
              {receiptNo
                ? <span className="tabular-nums">{receiptNo}</span>
                : <>{lang === 'ja' ? 'ファイル' : 'File'} {i + 1}</>}
            </a>
            <DownloadButton url={url} name={receiptNo ?? name} />
          </span>
        );
      })}
    </div>
  );
}

interface RouteRow { id?: string; mode?: string; mode_custom?: string; from_station?: string; to_station?: string; fare?: number; travel_date?: string; _gid?: string; proof?: string }

// "2026-07-01" → "2026/7/1" (ja) / "Jul 1, 2026" (en)
function formatTravelDate(d: string | undefined, lang: 'ja' | 'en'): string | null {
  if (!d) return null;
  const [y, m, day] = d.split('-').map(Number);
  if (!y || !m || !day) return null;
  return lang === 'en'
    ? new Date(y, m - 1, day).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
    : `${y}/${m}/${day}`;
}

type ModeOpt = { value: string; label_ja?: string; label_en?: string };
function ModeLabel({ mode, mode_custom, lang, options }: { mode?: string; mode_custom?: string; lang: 'ja' | 'en'; options?: ModeOpt[] }) {
  if (!mode) return null;
  // Prefer the field's own mode options (e.g. 新幹線/飛行機); fall back to the
  // global default set. Without this, custom modes render as the raw value.
  const list = options && options.length > 0 ? options : (TRANSPORT_MODE_OPTIONS as ModeOpt[]);
  const opt = list.find((o) => o.value === mode);
  const label = mode === 'other'
    ? (mode_custom || (lang === 'ja' ? 'その他' : 'Other'))
    : ((lang === 'en' ? (opt?.label_en || opt?.label_ja) : (opt?.label_ja || opt?.label_en)) ?? mode);
  return (
    <span className="inline-flex items-center text-[10px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200/60 rounded-full px-2 py-0.5 shrink-0">
      {label}
    </span>
  );
}

function RouteEntryDisplay({ value, lang, options }: { value: unknown; lang: 'ja' | 'en'; options?: ModeOpt[] }) {
  const routes = Array.isArray(value)
    ? (value as RouteRow[]).filter((r) => r.from_station || r.to_station)
    : [];
  if (routes.length === 0) return <span className="text-warmgray-300 text-xs">—</span>;

  // Group by date (stored _gid keeps blank/duplicate dates separate; else fall
  // back to consecutive travel_date), so the travel date shows once per group.
  const groups: { key: string; date?: string; legs: RouteRow[] }[] = [];
  for (const r of routes) {
    const key = r._gid ?? `d:${r.travel_date ?? ''}`;
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.legs.push(r);
    else groups.push({ key, date: r.travel_date, legs: [r] });
  }
  const total = routes.reduce((s, r) => s + (Number(r.fare) || 0), 0);

  return (
    <div className="space-y-2.5">
      {groups.map((g, gi) => {
        const dateLabel = formatTravelDate(g.date, lang);
        return (
          <div key={gi} className="space-y-1">
            {dateLabel && (
              <p className="flex items-center gap-1 text-[11px] font-semibold text-warmgray-500">
                <svg className="w-3 h-3 text-warmgray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5" />
                </svg>
                {dateLabel}
              </p>
            )}
            {g.legs.map((r, i) => (
              <div key={i} className="flex flex-col gap-0.5">
                {r.mode && <div><ModeLabel mode={r.mode} mode_custom={r.mode_custom} lang={lang} options={options} /></div>}
                <div className="flex items-center gap-2 text-sm flex-wrap">
                  <span className="text-warmgray-700 min-w-0 truncate">{r.from_station || '—'}</span>
                  <svg className="w-3.5 h-3.5 text-warmgray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 4.5L21 12m0 0l-7.5 7.5M21 12H3" />
                  </svg>
                  <span className="text-warmgray-700 min-w-0 truncate">{r.to_station || '—'}</span>
                  {/* line amount — smaller than the total */}
                  <span className="ml-auto text-xs text-warmgray-500 tabular-nums shrink-0">
                    ¥{(Number(r.fare) || 0).toLocaleString('ja-JP')}
                  </span>
                </div>
                {/* 証拠 for THIS leg, directly under the fare it proves — which is the
                    whole reason it is stored per leg rather than per day. */}
                {parseEvidence(r.proof).map((ev) => (
                  <div key={ev.value} className="flex items-center gap-1.5 pl-1 min-w-0">
                    {ev.kind === 'upload' && <FileThumb url={ev.value} name={ev.label} />}
                    <a href={ev.value} target="_blank" rel="noopener noreferrer" title={ev.value}
                       className="text-[11px] text-ringo-600 hover:text-ringo-700 underline break-all">
                      {ev.label}
                    </a>
                    {ev.kind === 'upload' && <DownloadButton url={ev.value} name={ev.label} className="!h-6 !w-6" />}
                    {/* An anchor is only text once printed, so paper needs the URL itself
                        or the proof is lost. */}
                    {ev.kind === 'url' && (
                      <span className="hidden print:inline text-[9px] text-warmgray-500 break-all">（{ev.value}）</span>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        );
      })}
      {/* Grand total — larger + bolder than the line amounts */}
      <div className="pt-2 border-t border-warmgray-100 flex justify-between items-center">
        <span className="text-xs font-semibold text-warmgray-500">{lang === 'ja' ? '合計' : 'Total'}</span>
        <span className="text-base font-bold text-ringo-700 tabular-nums">¥{total.toLocaleString('ja-JP')}</span>
      </div>
    </div>
  );
}

function UserPickerDisplay({ val, lang }: { val: unknown; lang: 'ja' | 'en' }) {
  let users: { id?: string; name: string; email?: string; avatar_url?: string }[] = [];
  try {
    const parsed = typeof val === 'string' ? JSON.parse(val) : val;
    if (Array.isArray(parsed)) users = parsed as typeof users;
  } catch { /* empty */ }

  if (users.length === 0) return <span className="text-warmgray-300 text-xs">—</span>;

  return (
    <div className="flex flex-wrap gap-1.5 mt-0.5">
      {users.map((u, i) => (
        <span key={i} className="inline-flex items-center gap-1.5 bg-violet-50 border border-violet-200/60 rounded-full px-2.5 py-0.5 text-xs font-medium text-violet-800">
          {u.avatar_url
            ? <img src={u.avatar_url} alt={u.name} className="w-4 h-4 rounded-full object-cover" />
            : <span className="w-4 h-4 rounded-full bg-violet-200 text-violet-700 font-bold text-[9px] flex items-center justify-center">{u.name.slice(0,2).toUpperCase()}</span>
          }
          {u.name}
        </span>
      ))}
      <span className="text-[10px] text-warmgray-400 self-center">
        {lang === 'en' ? `${users.length} person(s)` : `${users.length}名`}
      </span>
    </div>
  );
}

// ── Main export ────────────────────────────────────────────────────────────────

/**
 * Renders just the VALUE of a form field — no label, no container.
 * Callers wrap in whatever dt/dd/box styling their context requires.
 *
 * For repeat_group, pass a `renderRepeat` prop to avoid circular imports
 * (RepeatGroupDisplay uses FieldValueContent for cells).
 */
export function FieldValueContent({
  field,
  value,
  renderRepeat,
}: {
  field: DisplayField;
  value: unknown;
  /** Called for repeat_group fields to avoid circular import */
  renderRepeat?: (field: DisplayField, value: unknown) => React.ReactNode;
}): React.ReactNode {
  const { lang } = useLang();
  /* options_source select (変更後の勤務地): the stored value is an id; show its name. */
  const sourceOptions = useOptionsSource((field as { options_source?: string }).options_source);

  if (field.type === 'repeat_group') {
    return renderRepeat ? renderRepeat(field, value) : <span className="text-warmgray-300 text-xs">—</span>;
  }

  if (field.type === 'route_entry') {
    return <RouteEntryDisplay value={value} lang={lang} options={(field as { options?: ModeOpt[] }).options} />;
  }

  if (field.type === 'allowance_days') {
    return <span>{formatAllowanceDays(value, lang)}</span>;
  }

  if (field.type === 'user_picker') {
    return <UserPickerDisplay val={value} lang={lang} />;
  }

  /* 経路地図 (通勤変更届, migration 139). The server builds this URL (computeContext);
     it is still only made clickable when it IS a Google Maps link — defence in depth
     for the one value an approver is invited to click. On paper the URL is printed. */
  if (field.type === 'map_link') {
    const url = typeof value === 'string' ? value : '';
    if (!url.startsWith('https://www.google.com/maps')) return <span className="text-warmgray-300 text-xs">—</span>;
    return (
      <>
        <a href={url} target="_blank" rel="noopener noreferrer"
           className="text-sm font-semibold text-ringo-600 hover:text-ringo-700 underline print:hidden">
          {lang === 'en' ? 'Open the route in Google Maps ↗' : 'Googleマップで経路を開く ↗'}
        </a>
        <span className="hidden print:inline text-[9px] text-warmgray-500 break-all">{url}</span>
      </>
    );
  }

  /* 証拠添付 — a mixed list, so it cannot go through FileLinks: that renders every
     comma-part as a file, which would turn a pasted URL into a broken attachment link.
     Each line is rendered by its own shape instead. One branch here covers the detail
     page, the approval view, the admin modal AND the printed PDF, because every read
     view routes through this function. */
  if (field.type === 'evidence') {
    const items = parseEvidence(value);
    if (items.length === 0) return <span className="text-warmgray-300 text-xs">—</span>;
    return (
      <ul className="space-y-1">
        {items.map((it) => (
          <li key={it.value} className="flex items-center gap-1.5 min-w-0">
            {it.kind === 'upload' && <FileThumb url={it.value} name={it.label} />}
            <a href={it.value} target="_blank" rel="noopener noreferrer"
               className="text-xs text-ringo-600 hover:text-ringo-700 underline break-all"
               title={it.value}>
              {it.label}
            </a>
            {it.kind === 'upload' && <DownloadButton url={it.value} name={it.label} className="!h-6 !w-6" />}
            {/* On paper an anchor is just text, so a bare host would lose the proof
                entirely. The full URL is printed underneath, print-only. */}
            {it.kind === 'url' && (
              <span className="hidden print:inline text-[9px] text-warmgray-500 break-all">
                （{it.value}）
              </span>
            )}
          </li>
        ))}
      </ul>
    );
  }

  const isFile = field.type === 'file' || field.type === 'ai_file_reader' || isFileValue(value);
  if (isFile && value) return <FileLinks val={value} />;

  if (value == null || value === '') return <span className="text-warmgray-300 text-xs">—</span>;

  // Numbers get thousands separators (e.g. 40980 → 40,980) unless disabled per field.
  if (field.type === 'number') {
    const n = Number(value);
    if (Number.isFinite(n)) {
      const formatted = field.thousands_sep === false ? String(n) : n.toLocaleString('ja-JP');
      // money → 40,000円 (suffix); unit → "40,000 人"; plain number otherwise.
      const display = field.money ? `${formatted}円` : field.unit ? `${formatted} ${field.unit}` : formatted;
      return <span className="tabular-nums">{display}</span>;
    }
  }

  const label = sourceOptions
    ? (sourceOptions.find((o) => o.value === value)?.label ?? '')
    : optionLabel(field as never, value, lang);
  return (
    <span className={field.type === 'textarea' ? 'block whitespace-pre-wrap leading-relaxed' : ''}>
      {label || String(value)}
    </span>
  );
}
