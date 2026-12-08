/**
 * 外出届 navigator — the month at a glance. A calendar (each 訪問日 shows its amount and a
 * status dot) beside a one-line-per-day list. Picking either selects the day the editor
 * below shows; clicking an empty calendar date adds a 訪問日 there.
 * Desktop: both side by side. Phone: one at a time (カレンダー | 一覧).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import Icon from '../../common/Icon';
import SegmentedControl from '../../common/SegmentedControl';
import { category, dayLabel, yen, type Day, type DayStatus } from './outingModel';

const WD_JA = ['日', '月', '火', '水', '木', '金', '土'];
const WD_EN = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const iso = (y: number, m: number, d: number) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
type YM = [number, number];
export const ymOf = (date: string | undefined): YM => {
  const m = /^(\d{4})-(\d{2})/.exec(date ?? '');
  const t = new Date();
  return m ? [Number(m[1]), Number(m[2]) - 1] : [t.getFullYear(), t.getMonth()];
};

/** A month of date cells; the caller draws each cell (`cell(date, dayOfMonth, weekday)`). */
export function MonthGrid({ ym, onYm, en, cell }: {
  ym: YM; onYm: (ym: YM) => void; en: boolean; cell: (date: string, dom: number, dow: number) => ReactNode;
}) {
  const [y, m] = ym;
  const first = new Date(y, m, 1).getDay();
  const count = new Date(y, m + 1, 0).getDate();
  const step = (n: number) => { const d = new Date(y, m + n, 1); onYm([d.getFullYear(), d.getMonth()]); };
  return (
    <div className="select-none">
      <div className="mb-1.5 flex items-center justify-between">
        <button type="button" onClick={() => step(-1)} aria-label={en ? 'Previous month' : '前の月'}
          className="grid h-8 w-8 place-items-center rounded-lg text-warmgray-500 hover:bg-warmgray-100 hover:text-warmgray-800">
          <Icon name="chevron-down" className="h-4 w-4 rotate-90" />
        </button>
        <span className="text-sm font-bold text-warmgray-800 tabular-nums">{en ? `${y}/${m + 1}` : `${y}年${m + 1}月`}</span>
        <button type="button" onClick={() => step(1)} aria-label={en ? 'Next month' : '次の月'}
          className="grid h-8 w-8 place-items-center rounded-lg text-warmgray-500 hover:bg-warmgray-100 hover:text-warmgray-800">
          <Icon name="chevron-down" className="h-4 w-4 -rotate-90" />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center">
        {(en ? WD_EN : WD_JA).map((w, i) => (
          <span key={w} className={`pb-1 text-[10px] font-semibold ${i === 0 ? 'text-ringo-400' : i === 6 ? 'text-sky-500' : 'text-warmgray-400'}`}>{w}</span>
        ))}
        {Array.from({ length: first }, (_, i) => <span key={`b${i}`} />)}
        {Array.from({ length: count }, (_, i) => {
          const dom = i + 1;
          return <div key={dom}>{cell(iso(y, m, dom), dom, (first + i) % 7)}</div>;
        })}
      </div>
    </div>
  );
}

const DOT: Record<DayStatus, string> = { ok: 'bg-emerald-500', problem: 'bg-amber-500', empty: 'bg-warmgray-300' };

export interface NavDay { day: Day; total: number; status: DayStatus; special: boolean }

export default function OutingNavigator({ items, selectedId, onSelect, onAddDate, en }: {
  items: NavDay[];
  selectedId: string | undefined;
  onSelect: (id: string) => void;
  /** Empty calendar date clicked → add a 訪問日 on it. */
  onAddDate: (date: string) => void;
  en: boolean;
}) {
  const selected = items.find((x) => x.day.id === selectedId);
  const [ym, setYm] = useState<YM>(() => ymOf(selected?.day.date));
  const [view, setView] = useState<'cal' | 'list'>('cal');
  /* The calendar follows the selected day (◀ ▶ in the editor, a list click, a problem jump). */
  const selDate = selected?.day.date;
  useEffect(() => { if (selDate) setYm(ymOf(selDate)); }, [selDate]);

  /* Keep the selected row visible inside the list — scroll the list box only, never the page. */
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const box = listRef.current;
    const row = box?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!box || !row) return;
    if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop - 4;
    else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight + 4;
  }, [selectedId, view]);

  const byDate = new Map(items.filter((x) => x.day.date).map((x) => [x.day.date, x]));
  const inMonth = items.filter((x) => x.day.date.startsWith(`${ym[0]}-${String(ym[1] + 1).padStart(2, '0')}`)).length;
  const today = (() => { const t = new Date(); return iso(t.getFullYear(), t.getMonth(), t.getDate()); })();

  const calendar = (
    <div>
      <MonthGrid ym={ym} onYm={setYm} en={en} cell={(date, dom, dow) => {
        const x = byDate.get(date);
        const sel = x && x.day.id === selectedId;
        const wk = dow === 0 ? 'text-ringo-500' : dow === 6 ? 'text-sky-600' : 'text-warmgray-700';
        if (!x) {
          return (
            <button type="button" onClick={() => onAddDate(date)} title={en ? 'Add this date' : 'この日を追加'}
              className={`group flex h-11 w-full flex-col items-center justify-center rounded-lg text-xs hover:bg-ringo-50 ${date === today ? 'ring-1 ring-inset ring-warmgray-300' : ''}`}>
              <span className={`${wk} opacity-60 group-hover:opacity-100`}>{dom}</span>
              <span className="text-[10px] leading-none text-ringo-400 opacity-0 group-hover:opacity-100">＋</span>
            </button>
          );
        }
        return (
          <button type="button" onClick={() => onSelect(x.day.id)} aria-pressed={sel}
            title={`${dayLabel(date, en)} ${yen(x.total)}`}
            className={`relative flex h-11 w-full flex-col items-center justify-center rounded-lg border text-xs transition-colors ${
              sel ? 'border-ringo-400 bg-ringo-500 text-white shadow-sm' : 'border-ringo-100 bg-ringo-50/70 hover:border-ringo-300'}`}>
            <span className={`font-bold ${sel ? 'text-white' : wk}`}>{dom}</span>
            <span className={`text-[10px] leading-none tabular-nums ${sel ? 'text-white/90' : 'text-warmgray-500'}`}>{x.total ? x.total.toLocaleString('ja-JP') : '—'}</span>
            <span className={`absolute right-1 top-1 h-1.5 w-1.5 rounded-full ${DOT[x.status]} ${sel ? 'ring-1 ring-white' : ''}`} aria-hidden="true" />
            {x.special && <span className={`absolute left-1 top-1 h-1.5 w-1.5 rotate-45 ${sel ? 'bg-white' : 'bg-mustard-500'}`} aria-hidden="true" />}
          </button>
        );
      }} />
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-warmgray-500">
        <span className="font-semibold text-warmgray-600">{en ? `${inMonth} day(s) this month` : `この月 ${inMonth}日`}</span>
        <span className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />{en ? 'Done' : '入力済'}</span>
        <span className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-amber-500" />{en ? 'To check' : '要確認'}</span>
        <span className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rotate-45 bg-mustard-500" />{en ? 'Needs approval' : '要承認'}</span>
      </div>
    </div>
  );

  const list = (
    <ul ref={listRef} className="relative max-h-[19.5rem] overflow-y-auto ringo-scroll divide-y divide-warmgray-100 rounded-xl border border-warmgray-200/80 bg-white/70">
      {items.map((x) => {
        const sel = x.day.id === selectedId;
        const cats = [...new Set(x.day.outings.map((o) => category(o, en)))];
        const visits = x.day.outings.flatMap((o) => o.visits.map((v) => v.name.trim()).filter(Boolean)).join('、');
        return (
          <li key={x.day.id}>
            <button type="button" onClick={() => onSelect(x.day.id)} aria-current={sel ? 'true' : undefined}
              className={`flex w-full items-center gap-2 px-3 py-2 text-left transition-colors ${
                sel ? 'bg-ringo-50 shadow-[inset_3px_0_0_theme(colors.ringo.500)]' : 'hover:bg-warmgray-50'}`}>
              <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[x.status]}`} aria-label={x.status} />
              <span className="w-[5.5rem] shrink-0 text-xs font-bold text-warmgray-800 tabular-nums">{shortDate(x.day.date, en)}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs text-warmgray-700">{visits || <span className="text-warmgray-400">{en ? 'Not entered' : '未入力'}</span>}</span>
                <span className="mt-0.5 flex flex-wrap gap-1">
                  {cats.slice(0, 2).map((c) => <span key={c} className="rounded bg-teal-50 px-1 text-[10px] font-semibold text-teal-700">{c}</span>)}
                  {x.day.outings.length > 1 && <span className="text-[10px] text-warmgray-400">{en ? `${x.day.outings.length} outings` : `外出${x.day.outings.length}件`}</span>}
                  {x.special && <span className="rounded bg-mustard-50 px-1 text-[10px] font-semibold text-mustard-700">{en ? 'Approval' : '要承認'}</span>}
                </span>
              </span>
              <span className="shrink-0 text-xs font-semibold tabular-nums text-warmgray-800">{yen(x.total)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className="card !p-3 sm:!p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-bold text-warmgray-800">{en ? 'Dates' : '訪問日の一覧'}
          <span className="ml-2 text-xs font-normal text-warmgray-500">{en ? `${items.length} day(s)` : `${items.length}日`}</span>
        </p>
        <span className="sm:hidden">
          <SegmentedControl size="xs" ariaLabel={en ? 'View' : '表示'} value={view} onChange={setView}
            options={[{ value: 'cal', label: en ? 'Calendar' : 'カレンダー' }, { value: 'list', label: en ? 'List' : '一覧' }]} />
        </span>
      </div>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]">
        <div className={view === 'cal' ? '' : 'hidden sm:block'}>{calendar}</div>
        <div className={view === 'list' ? '' : 'hidden sm:block'}>{list}</div>
      </div>
    </div>
  );
}

function shortDate(date: string, en: boolean) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return en ? 'No date' : '日付未設定';
  const wd = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay();
  return `${Number(m[2])}/${Number(m[3])}（${(en ? WD_EN : WD_JA)[wd]}）`;
}
