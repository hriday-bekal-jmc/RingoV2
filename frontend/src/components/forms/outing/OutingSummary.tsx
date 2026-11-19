/**
 * The sticky right-rail card for the 外出届 editor: jump to any 訪問日, see the running
 * totals, and jump to the next problem — so a long form never needs scrolling to find a
 * total or an error. Sits above the 承認ルート card in the EditorShell aside.
 */
import { useMemo } from 'react';
import { useLang } from '../../../context/LanguageContext';
import Icon from '../../common/Icon';
import { totals, problems as findProblems, dayLabel, yen, type OutingData, type Phase, type OutingSettings } from './outingModel';

export default function OutingSummary({ data, phase, rateFor, onShowProblems, settings }: {
  settings?: OutingSettings;
  data: OutingData;
  phase: Phase;
  rateFor: (date: string) => number | null;
  /** Turn on problem marking (the form's showProblems). */
  onShowProblems?: () => void;
}) {
  const { lang } = useLang();
  const en = lang === 'en';
  const t = useMemo(() => totals(data, phase, rateFor, settings), [data, phase, rateFor, settings]);
  const count = useMemo(() => findProblems(data, phase, settings).length, [data, phase, settings]);
  const settle = phase === 'settlement';

  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const nextProblem = () => {
    onShowProblems?.();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>('[data-problem="true"]');
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }));
  };

  return (
    <div className="card space-y-4">
      <div>
        <p className="text-[11px] font-bold tracking-widest text-warmgray-400">{settle ? (en ? 'SETTLEMENT TOTAL' : '精算額合計') : (en ? 'ESTIMATED TOTAL' : '申請額合計')}</p>
        <p className={`text-2xl font-bold tabular-nums ${settle ? 'text-teal-700' : 'text-ringo-600'}`}>{yen(t.grand)}</p>
        <div className="mt-1 flex gap-4 text-xs text-warmgray-500 tabular-nums">
          <span>{en ? 'Transport' : '交通費'} {yen(t.transport)}</span>
          {settle && <span>{en ? 'Allowance' : '日当'} {yen(t.allowance)}</span>}
        </div>
      </div>

      <div>
        <p className="text-[11px] font-bold tracking-widest text-warmgray-400 mb-1.5">{en ? 'DATES' : '訪問日'}</p>
        <ul className="space-y-1">
          {data.days.map((d, i) => (
            <li key={d.id}>
              <button type="button" onClick={() => jump(`day-${d.id}`)}
                className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-sm hover:bg-white/70">
                <span className="text-warmgray-700">{dayLabel(d.date, en)}<span className="ml-1.5 text-[11px] text-warmgray-400">{en ? `${d.outings.length} outing(s)` : `外出${d.outings.length}件`}</span></span>
                <span className="tabular-nums text-warmgray-800 font-semibold">{yen(t.days[i]?.total ?? 0)}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>

      {count > 0 ? (
        <button type="button" onClick={nextProblem}
          className="flex w-full items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-left text-xs font-semibold text-amber-800 hover:bg-amber-100">
          <Icon name="warning" className="w-4 h-4 shrink-0" />
          {en ? `${count} item(s) to check — show` : `確認が必要な項目 ${count}件 — 表示`}
        </button>
      ) : (
        <p className="flex items-center gap-2 text-xs font-semibold text-emerald-700"><Icon name="check" className="w-4 h-4" />{en ? 'Nothing missing' : '入力漏れはありません'}</p>
      )}
    </div>
  );
}
