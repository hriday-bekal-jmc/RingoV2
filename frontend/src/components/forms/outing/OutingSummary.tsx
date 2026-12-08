/**
 * The sticky right-rail card for the 外出届 editor: the running totals and a jump to the next
 * problem — so a long form never needs scrolling to find a total or an error. (Picking a
 * 訪問日 is the navigator's job, above the editor.) Sits above the 承認ルート card.
 */
import { useMemo, useState } from 'react';
import { gotoProblem } from '../../../utils/fieldErrors';
import { useLang } from '../../../context/LanguageContext';
import Icon from '../../common/Icon';
import { totals, problemWhere, yen, type OutingData, type Phase, type OutingSettings, type Problem } from './outingModel';

export default function OutingSummary({ data, phase, rateFor, onShowProblems, settings, problems: list }: {
  settings?: OutingSettings;
  /** problems(data, phase, settings), computed once by the caller. */
  problems: Problem[];
  data: OutingData;
  phase: Phase;
  rateFor: (date: string) => number | null;
  /** Turn on problem marking (the form's showProblems). */
  onShowProblems?: () => void;
}) {
  const { lang } = useLang();
  const en = lang === 'en';
  const t = useMemo(() => totals(data, phase, rateFor, settings), [data, phase, rateFor, settings]);
  const count = list.length;
  /* Which problem the last press went to; the next press goes one further. */
  const [at, setAt] = useState(-1);
  const settle = phase === 'settlement';

  const nextProblem = () => {
    onShowProblems?.();
    const i = (at + 1) % count;
    setAt(i);
    gotoProblem(list[i].path);
  };
  const shown = at >= 0 && count > 0 ? list[Math.min(at, count - 1)] : null;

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

      {count > 0 ? (
        <button type="button" onClick={nextProblem}
          className="flex w-full items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-left text-xs font-semibold text-amber-800 hover:bg-amber-100">
          <Icon name="warning" className="w-4 h-4 shrink-0" />
          {en ? `${count} item(s) to check — show` : `確認が必要な項目 ${count}件 — 表示`}
        </button>
      ) : null}
      {count > 0 && shown ? (
        /* Names the exact field the press went to; pressing again moves to the next. */
        <p className="-mt-2 px-1 text-[11px] leading-snug text-amber-800">
          <span className="font-bold tabular-nums mr-1">{Math.min(at, count - 1) + 1}/{count}</span>
          {problemWhere(data, shown.path, en)}{' — '}{en ? shown.en : shown.ja}
          {count > 1 && <span className="ml-1 text-amber-600">{en ? '(press again for next)' : '（もう一度押すと次へ）'}</span>}
        </p>
      ) : null}
      {count > 0 ? null : (
        <p className="flex items-center gap-2 text-xs font-semibold text-emerald-700"><Icon name="check" className="w-4 h-4" />{en ? 'Nothing missing' : '入力漏れはありません'}</p>
      )}
    </div>
  );
}
