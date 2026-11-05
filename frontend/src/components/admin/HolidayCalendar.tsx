/**
 * A month grid of 会社休日 — read-only, beside the list.
 *
 * The list answers "is 5/6 a holiday?"; this answers 「この月に休みは何日あるか」,
 * which is the number the table actually feeds (所定労働日数, a divisor in 支給額).
 * A missing 祝日 is far easier to spot as a gap in a month than as an absent row in
 * a list of thirty-four.
 *
 * Deliberately NOT CalendarPicker. That component is an input — it owns a value, a
 * popover and a text field, and bending it into a display would mean suppressing
 * all three. The date INPUT above this does use CalendarPicker; this is the other
 * half, and sharing only the visual language (the same 日月火水木金土 header and
 * weekend colouring) is the honest amount of reuse.
 */
import { useMemo } from 'react';
import { useLang } from '../../context/LanguageContext';
import { countDays, toCalendar, WORKING_DAYS } from '../../utils/workingDays';
import { payPeriodRange, payPeriodSpanLabel } from '../../utils/payPeriod';

interface Holiday { holiday_date: string; label: string; kind: 'PUBLIC' | 'COMPANY' | 'WORKDAY' }

interface Props {
  holidays: Holiday[];
  /** Clicking a day selects it — the panel below acts on the selection. */
  onPick?: (ymd: string) => void;
  /** The currently selected date, so the grid can show which one the panel means. */
  selected?: string;
  /** Month shown, lifted so the 土日 list beside it covers the same month. */
  year: number;
  month: number;
  onMonthChange: (y: number, m: number) => void;
}

const DAY_KEYS = [
  'cmt_cal_dow_0', 'cmt_cal_dow_1', 'cmt_cal_dow_2', 'cmt_cal_dow_3',
  'cmt_cal_dow_4', 'cmt_cal_dow_5', 'cmt_cal_dow_6',
] as const;

const ymd = (y: number, m: number, d: number) =>
  `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export default function HolidayCalendar({ holidays, onPick, selected, year, month, onMonthChange }: Props) {
  const { t } = useLang();
  const today = new Date();
  /* UTC, like every other date here — otherwise "today" is a different day for
     anyone whose clock sits the other side of midnight from the server's. */
  const todayYmd = ymd(today.getFullYear(), today.getMonth(), today.getDate());
  const byDate = useMemo(
    () => new Map(holidays.map((h) => [h.holiday_date, h])),
    [holidays],
  );

  /* UTC throughout, like workingDays.ts — a date has no time, and local parsing
     would shift a day for anyone east or west of the server. */
  const first    = new Date(Date.UTC(year, month, 1));
  const lead     = first.getUTCDay();
  const daysIn   = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const cells: (number | null)[] = [
    ...Array<null>(lead).fill(null),
    ...Array.from({ length: daysIn }, (_, i) => i + 1),
  ];

  /* The same rule the server counts by, so this number is the one that ends up in
     所定労働日数 for a 月度 wholly inside this month. This used to re-implement the
     precedence inline; it now shares utils/workingDays.ts with the form preview, so
     "which days count" is written down once per side rather than three times. */
  const calendar = useMemo(() => toCalendar({
    holidays: holidays
      .filter((h) => h.kind !== 'WORKDAY')
      .map((h) => [h.holiday_date, h.kind as 'PUBLIC' | 'COMPANY']),
    workdays: holidays.filter((h) => h.kind === 'WORKDAY').map((h) => h.holiday_date),
  }), [holidays]);

  /* ── THE NUMBER IS THE 月度's, NOT THE CALENDAR MONTH'S ──────────────────────
     所定労働日数 is counted over 前月21日〜当月20日, which is what payPeriodRange gives
     and what computeContext actually divides 支給額 by. This used to count the 1st to
     the last of the displayed month and print it under a 「YYYY年M月」 heading, which
     disagreed with payroll by up to four days (2026年12月度: 19 vs 23). Nothing was
     ever PAID from this widget — but an admin checking "did I register the holidays
     right?" was reading a number the payment never used, which is the one job this
     panel has. The span is printed beside it so there is nothing left to infer. */
  const period = payPeriodRange(ymd(year, month, 1))!;
  const workingDays = countDays(period.start, period.end, calendar, WORKING_DAYS);
  /* Days 21+ belong to the NEXT 月度, so they are outside the number above even though
     the grid still shows them — dimmed, rather than hidden, because they are still
     dates the admin needs to click to register a holiday. */
  const inPeriod = (d: number) => d <= 20;

  const onToday = year === today.getFullYear() && month === today.getMonth();

  const step = (delta: number) => {
    const m = month + delta;
    if (m < 0)       onMonthChange(year - 1, 11);
    else if (m > 11) onMonthChange(year + 1, 0);
    else             onMonthChange(year, m);
  };

  const labels = DAY_KEYS.map((k) => t(k));

  return (
    <div className="rounded-2xl border border-surface-200/80 bg-white/60 p-4 mb-4 max-w-sm mx-auto">
      <div className="flex items-center justify-between mb-2">
        <button type="button" onClick={() => step(-1)}
          className="w-7 h-7 rounded-lg text-warmgray-400 hover:text-ringo-600 hover:bg-white/80 transition-colors">‹</button>
        <div className="text-center">
          <p className="text-sm font-bold text-warmgray-800">{year}{t('cmt_cal_year')}{month + 1}{t('cmt_cal_month')}</p>
          <p className="text-[10px] text-warmgray-400">
            {t('cmt_cal_period_prefix')}{month + 1}{t('cmt_cal_period_mid')}<span className="font-bold text-warmgray-600">{workingDays}</span>{t('cmt_cal_days_suffix')}
            <span className="ml-1 tabular-nums">{t('cmt_cal_paren_open')}{payPeriodSpanLabel(period)}{t('cmt_cal_paren_close')}</span>
          </p>
        </div>
        <button type="button" onClick={() => step(1)}
          className="w-7 h-7 rounded-lg text-warmgray-400 hover:text-ringo-600 hover:bg-white/80 transition-colors">›</button>
      </div>

      <div className="grid grid-cols-7 gap-0.5 text-center">
        {labels.map((d, i) => (
          <div key={d} className={`text-[10px] font-bold py-1 ${
            i === 0 ? 'text-red-400' : i === 6 ? 'text-sky-400' : 'text-warmgray-400'}`}>{d}</div>
        ))}

        {cells.map((d, i) => {
          if (d === null) return <div key={`b${i}`} />;
          const key = ymd(year, month, d);
          const hol = byDate.get(key);
          const dow = new Date(Date.UTC(year, month, d)).getUTCDay();
          const weekend = dow === 0 || dow === 6;
          return (
            <button
              key={key}
              type="button"
              onClick={() => onPick?.(key)}
              title={hol ? hol.label : undefined}
              /* All three non-working kinds are filled, because all three subtract
                 from 所定労働日数 — a weekend is as much a non-working day as a 祝日,
                 and showing it as pale text understated that. Three distinct colours
                 so WHY a day is off stays readable at a glance. */
              className={`aspect-square rounded-lg text-xs transition-colors ${
                hol
                  ? (hol.kind === 'PUBLIC'
                      ? 'bg-ringo-100 text-ringo-700 font-bold ring-1 ring-ringo-200'
                      : hol.kind === 'WORKDAY'
                        /* A worked weekend — emerald, because it is the one kind that
                           ADDS a day rather than removing one. */
                        ? 'bg-emerald-100 text-emerald-700 font-bold ring-1 ring-emerald-300'
                        : 'bg-mustard-100 text-mustard-700 font-bold ring-1 ring-mustard-300')
                  : weekend
                    ? 'bg-sky-50 text-sky-600 font-semibold ring-1 ring-sky-200/70 hover:bg-sky-100'
                    : 'text-warmgray-600 hover:bg-surface-100'
              } ${key === todayYmd ? 'ring-2 ring-warmgray-700 ring-offset-1' : ''}
                ${key === selected ? 'outline outline-2 outline-ringo-500 outline-offset-1' : ''}
                ${inPeriod(d) ? '' : 'opacity-40'}`}
            >
              {d}
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-3 mt-2 text-[10px] text-warmgray-400">
        <span className="inline-flex items-center gap-1">
          <span className="w-2.5 h-2.5 rounded bg-ringo-100 ring-1 ring-ringo-200" />{t('cmt_kind_public')}
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="w-2.5 h-2.5 rounded bg-mustard-100 ring-1 ring-mustard-300" />{t('cmt_kind_company')}
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="w-2.5 h-2.5 rounded bg-sky-50 ring-1 ring-sky-200/70" />{t('cmt_weekend')}
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="w-2.5 h-2.5 rounded bg-emerald-100 ring-1 ring-emerald-300" />{t('cmt_kind_workday')}
        </span>
        {/* Says what the dimming means, so a faded 21日 does not read as "disabled". */}
        <span className="inline-flex items-center gap-1 opacity-40">
          <span className="w-2.5 h-2.5 rounded bg-warmgray-200 ring-1 ring-warmgray-300" />{t('cmt_cal_next_period')}
        </span>
      </div>
      <div className="mt-2 pt-2 border-t border-surface-200/60 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => onMonthChange(today.getFullYear(), today.getMonth())}
          disabled={onToday}
          className="text-[11px] font-semibold text-ringo-500 hover:text-ringo-600 disabled:opacity-30 disabled:hover:text-ringo-500 transition-colors px-1"
        >
          {t('date_today')}
        </button>
        <span className="text-[10px] text-warmgray-400 text-right">
          {t('cmt_cal_click_hint')}
        </span>
      </div>
    </div>
  );
}
