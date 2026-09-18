/**
 * StepBar — route progress for a LIST ROW: one dot per approval step, plus "3/5".
 *
 * Two colours only, and that is the whole point: emerald = approved, grey = not yet.
 * Two green dots therefore read as "now on the third" with nothing to decode. The
 * current step is marked by a dashed OUTLINE, never by a fill colour — it used to be
 * `bg-ringo-500`, the brand red, which at 8px is indistinguishable from the red that
 * means 却下, so an application moving along normally looked rejected at a glance.
 *
 * The classes live in index.css (`.step-dot-done` / `-active` / `-waiting`) so the
 * rule is defined once. This component existed with a different design and no
 * importers at all; every list row had inlined its own copy of the dots, which is how
 * the settlement table in Approvals ended up amber-and-violet while the other three
 * were red. One widget, four call sites.
 *
 * `current` is 1-based and names the step being waited on, so at 3/5 the first two
 * dots are done. Both values arrive already scoped to the CURRENT resubmit round
 * (approvalRoutes.ts divides step_order by 100), so a returned-and-resubmitted
 * application shows its live round rather than the sum of every attempt.
 */

/** Longest route drawn dot-for-dot. Beyond this the middle collapses to "···" —
 *  a 12-step route would otherwise push the date column off a narrow screen. */
const MAX_DOTS = 7;

export default function StepBar({
  current, total, size = 'sm',
}: {
  current: number;
  total: number;
  /** 'sm' for the compact History row, 'md' for the roomier Approvals/Dashboard tables. */
  size?: 'sm' | 'md';
}) {
  /* total_steps is nullable server-side, and a route with no steps has nothing to
     say — render nothing rather than an empty rail. */
  const cur = Number(current);
  const n   = Number(total);
  if (!Number.isFinite(n) || n <= 0) return null;

  /* The current dot keeps the full 8px in both sizes. Shrunk to 6px its dashes stop
     resolving and the outline reads as a smudge — and being marginally larger than
     its neighbours is itself a legible cue, without adding a colour. */
  const scale = size === 'md' ? 'w-2 h-2' : 'w-1.5 h-1.5';
  const dot = (i: number) => {
    const done = i < cur;
    const active = i === cur;
    const cls = done ? 'step-dot-done' : active ? 'step-dot-active' : 'step-dot-waiting';
    return <span key={i} className={`${cls} ${active ? 'w-2 h-2' : scale}`} />;
  };

  /* Long route: first three, an ellipsis, then the last — so "where am I" and "how
     much is left" both stay legible without a dot per step. */
  const dots = n <= MAX_DOTS
    ? Array.from({ length: n }, (_, i) => dot(i + 1))
    : [
        dot(1), dot(2), dot(3),
        <span key="ell" className="text-[9px] text-warmgray-300 leading-none">···</span>,
        dot(n),
      ];

  return (
    <div className={`flex items-center ${size === 'md' ? 'gap-1.5' : 'gap-1'}`}>
      {dots}
      <span className={`${size === 'md' ? 'text-[10px]' : 'text-[9px]'} text-warmgray-400 ml-1 tabular-nums`}>
        {cur}/{n}
      </span>
    </div>
  );
}
