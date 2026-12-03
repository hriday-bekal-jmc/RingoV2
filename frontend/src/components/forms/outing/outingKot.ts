/**
 * KOT per 訪問日 — the one-line attendance summary shown on each day band of the 外出届
 * approval table, plus ADVISORY hints. Nothing here blocks or is stored: the approver
 * judges, exactly as with the existing KOT panel (components/common/KotAttendance).
 * The data is that panel's (one fetch, one cache) — this only reads it per date.
 */
import type { KotDay } from '../../common/KotAttendance';
import { hhmm } from '../../../utils/kotFormat';
import { isDirectStart, isDirectEnd, type Day } from './outingModel';

export interface KotHint { ja: string; en: string }
export interface KotLine {
  clockIn?: string;
  clockOut?: string;
  schedule?: string;
  workday?: string;
  hints: KotHint[];
  /** Neutral, not a warning (e.g. a future date). */
  note?: KotHint;
}

const isIn  = (n?: string, c?: string) => /出勤/.test(n ?? '') || c === '1';
const isOut = (n?: string, c?: string) => /退勤/.test(n ?? '') || c === '2';

/** Today in JST — KOT's calendar, wherever the viewer is. */
export const todayJst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

export function kotLine(day: Day, kot: KotDay | undefined, today = todayJst()): KotLine {
  const hints: KotHint[] = [];
  /* A 稟議 is normally filed BEFORE the outing: no punches yet is expected, so say what
     it is instead of the 「KOT記録なし」 warning (same rule as the KOT panel). */
  const future = !!day.date && day.date > today;
  const records = kot?.records ?? [];
  const schedule = kot?.schedule?.scheduleName || kot?.schedule?.holidayName || undefined;
  if (!kot || (records.length === 0 && !kot.schedule)) {
    if (future) return { hints: [], note: { ja: '未来の日付（記録はまだありません）', en: 'Future date — no records yet' } };
    hints.push({ ja: 'KOT記録なし', en: 'No KOT record' });
    return { hints };
  }
  const inRec  = records.find((r) => isIn(r.name, r.code)) ?? records[0];
  const outRec = [...records].reverse().find((r) => isOut(r.name, r.code));

  const direct = day.outings.some((o) => isDirectStart(o) || isDirectEnd(o));
  if (direct && !/直行|直帰/.test(kot.schedule?.scheduleName ?? ''))
    hints.push({ ja: 'KOTに直行直帰の申請なし', en: 'No direct-travel request in KOT' });
  if (/休日/.test(kot.working?.workdayTypeName ?? '') || kot.working?.holidayName)
    hints.push({ ja: 'KOT: 休日', en: 'KOT: holiday' });
  if (kot.working?.isError) hints.push({ ja: '打刻エラー', en: 'Clock error' });

  return {
    clockIn: inRec ? hhmm(inRec.time) : undefined,
    clockOut: outRec ? hhmm(outRec.time) : undefined,
    schedule,
    workday: kot.working?.workdayTypeName,
    hints,
  };
}
