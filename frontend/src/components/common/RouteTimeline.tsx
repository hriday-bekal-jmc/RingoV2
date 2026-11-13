/**
 * RouteTimeline — shared route visualization component.
 * Renders a horizontal timeline with nodes + arrows for any approval route.
 * For routes > COLLAPSE_AFTER steps, collapses the middle with an expand toggle.
 */

import { useState, useRef, useEffect, Fragment } from 'react';
import { createPortal } from 'react-dom';
import UserAvatar from './UserAvatar';
import { ActedAsPill, isOverride } from './ActedAs';
import { routeNodeState } from '../../utils/routeNodeState';

const COLLAPSE_AFTER = 5; // show this many steps before collapsing

/** Colour identity of a band and of the nodes inside it. */
type Tone = 'ringo' | 'teal' | 'mustard' | 'amber';

interface RouteStep {
  step_order:      number;
  label?:          string;
  approver_name?:  string;
  approver_role?:  string;
  approver_avatar?: string | null;
  action_type?:    string | null;   // 'APPROVE' (default) | 'CONFIRM'
  /** Phase group of a STORED step: 'RINGI' | 'SETTLEMENT' only. Route previews come
   *  straight from buildChain and put the slot type here instead. */
  stage?:          string;
  /** The slot the step came from: RINGI | SETTLEMENT | SETTLE_MGR | CONFIRM. */
  slot_type?:      string | null;
  /** PENDING | APPROVED | REJECTED | RETURNED | WAITING | SKIPPED | CANCELLED.
   *  Absent on route PREVIEWS, which are built from the pattern and have not run. */
  status?:         string | null;
  /** Authority the actor used — SELF | PROXY | ADMIN | APPROVE_ALL (migration 092). */
  acted_as?:       string | null;
  /** Who actually acted, when that differs from the assigned approver. */
  actor_name?:     string | null;
  /** PREVIEW ONLY: an approval condition cuts this step off — it will not run. */
  inactive?:       boolean;
  /** Why, phrased for display. Shown on hover. */
  inactive_reason?: { ja: string; en: string };
}

/** The four route phases, in the order they run. 精算管理 is its own phase (migration 090),
 *  so it gets its own band — mustard, because it is the money desk, not a circulation ack. */
const PHASES = ['RINGI', 'SETTLEMENT', 'SETTLE_MGR', 'CONFIRM'] as const;
type Phase = typeof PHASES[number];

const BAND: Record<Phase, { label: string; accent: Tone; box: string; text: string }> = {
  RINGI:      { label: '稟議',     accent: 'ringo',   box: 'border-ringo-200/50 bg-ringo-50/30',       text: 'text-ringo-500' },
  SETTLEMENT: { label: '精算',     accent: 'teal',    box: 'border-teal-200/50 bg-teal-50/30',         text: 'text-teal-500' },
  SETTLE_MGR: { label: '精算管理', accent: 'mustard', box: 'border-mustard-300/60 bg-mustard-50/60',   text: 'text-mustard-700' },
  CONFIRM:    { label: '確認',     accent: 'amber',   box: 'border-amber-300/60 bg-amber-50/50',       text: 'text-amber-600' },
};

// Static maps — Tailwind cannot see class names built at runtime.
const TONE: Record<Tone, { badge: string; ring: string; pill: string; dot: string }> = {
  ringo:   { badge: 'bg-ringo-100 text-ringo-600 ring-ringo-200/60',       ring: 'ring-2 ring-ringo-300/70',   pill: 'bg-ringo-100 text-ringo-700 ring-ringo-200/60',       dot: 'bg-ringo-400' },
  teal:    { badge: 'bg-teal-100 text-teal-600 ring-teal-200/60',          ring: 'ring-2 ring-teal-300/70',    pill: 'bg-teal-100 text-teal-700 ring-teal-200/60',          dot: 'bg-teal-400' },
  mustard: { badge: 'bg-mustard-100 text-mustard-700 ring-mustard-200/60', ring: 'ring-2 ring-mustard-300/70', pill: 'bg-mustard-100 text-mustard-700 ring-mustard-200/60', dot: 'bg-mustard-400' },
  amber:   { badge: 'bg-amber-100 text-amber-700 ring-amber-200/60',       ring: 'ring-2 ring-amber-300/70',   pill: 'bg-amber-100 text-amber-700 ring-amber-200/60',       dot: 'bg-amber-400' },
};

interface RouteTimelineProps {
  steps: RouteStep[];
  /** 1-based index of the currently active step (highlights that node) */
  currentStep?: number;
  /** Label for the origin (申) node */
  originLabel?: string;
  /** Label for the terminal (✓) node */
  doneLabel?: string;
  /** Colour accent for approver nodes: 'ringo' (default) or 'teal' */
  accent?: 'ringo' | 'teal';
  /** Show no-steps message */
  emptyMessage?: string;
  /** When true: never collapse the middle, and scroll the current node to center on mount. */
  autoCenter?: boolean;
  /** Open scrolled so this phase's band is in view. For route PREVIEWS, which have not run
   *  and so have no current node to anchor on. */
  focusPhase?: Phase;
  /** 'ja' (default) | 'en' — only used for the 代理/管理者代行 labels. */
  lang?: string;
  /** 'horizontal' (default) — a strip read left→right. 'vertical' — the SAME nodes, bands
   *  and arrows stacked top→bottom, for a narrow side column (新規申請 puts the route
   *  beside the form on PC and under it on a phone). Only the direction changes. */
  orientation?: 'horizontal' | 'vertical';
}

/**
 * Hover card for a cut step.
 *
 * Portalled to <body> with FIXED coordinates, not absolutely positioned inside the
 * node. The timeline scrolls horizontally, and `overflow-x-auto` is enough to clip
 * it: when one axis is not `visible`, the other computes to `auto` too, so a card
 * placed above the node was cut off by the card's own top edge and appeared to
 * overlap the row above.
 *
 * Anchored on measurement rather than CSS so it also survives the band boxes, the
 * modal backdrops (which are `backdrop-filter` containing blocks) and the page
 * scroll position.
 */
function CutTooltip({ anchor, text }: { anchor: DOMRect; text: string }) {
  const MAX_W = 220;
  /* Clamp inside the viewport so a node near either edge does not push the card
     off-screen — the reason is the whole point of the hover. */
  const half = MAX_W / 2;
  const left = Math.min(Math.max(anchor.left + anchor.width / 2, half + 8), window.innerWidth - half - 8);
  /* Above the node by default; below it when there is no room above. */
  const above = anchor.top > 96;
  return createPortal(
    <div
      role="tooltip"
      className="pointer-events-none fixed z-tooltip -translate-x-1/2 w-max rounded-lg bg-warmgray-800
                 text-white text-[11px] leading-snug font-medium px-2.5 py-1.5 shadow-lg
                 animate-fade-in whitespace-normal text-center"
      style={{
        left,
        top: above ? anchor.top - 10 : anchor.bottom + 10,
        maxWidth: MAX_W,
        transform: above ? 'translate(-50%, -100%)' : 'translate(-50%, 0)',
      }}
    >
      {text}
      <span
        className="absolute left-1/2 -translate-x-1/2 w-2 h-2 bg-warmgray-800 rotate-45"
        style={above ? { top: '100%', marginTop: -4 } : { bottom: '100%', marginBottom: -4 }}
      />
    </div>,
    document.body,
  );
}

function ArrowIcon({ dim = false, vertical = false }: { dim?: boolean; vertical?: boolean }) {
  /* Vertical: the same arrow turned to point down, centred between stacked nodes —
     the horizontal one's `mt-[22px]` only lines it up with a node beside it. */
  return (
    <div className={`flex shrink-0 ${vertical ? 'justify-center py-0.5' : 'items-center self-start mt-[22px] px-1'} ${dim ? 'opacity-40' : ''}`}>
      <svg className={`w-5 h-5 text-surface-300 ${vertical ? 'rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3" />
      </svg>
    </div>
  );
}

function Node({
  label,
  name,
  avatarUrl,
  variant,
  index,
  accent = 'ringo',
  actionType = 'APPROVE',
  actedAs,
  actorName,
  lang = 'ja',
  isCurrent = false,
  isDone: isCompleted = false,
  inactive = false,
  inactiveReason,
}: {
  label?: string;
  name: string;
  avatarUrl?: string | null;
  variant: 'origin' | 'approver' | 'done';
  index?: number;
  accent?: Tone;
  actionType?: string;
  isCurrent?: boolean;
  isDone?: boolean;
  actedAs?: string | null;
  actorName?: string | null;
  lang?: string;
  /** A condition cuts this step off: render it as context, not as a participant. */
  inactive?: boolean;
  inactiveReason?: { ja: string; en: string };
}) {
  const isOrigin  = variant === 'origin';
  const isDoneNode = variant === 'done';
  const isConfirm = !isOrigin && !isDoneNode && actionType === 'CONFIRM';

  // Band layout already hands each phase its own tone. The flat fallback layout only knows
  // ringo/teal, so an ack step there still needs the amber cue.
  const tone: Tone = accent === 'mustard' || accent === 'amber' ? accent : (isConfirm ? 'amber' : accent);
  const badgeBg = TONE[tone].badge;

  /* A cut step is still part of the picture — the applicant needs to see that 専務 and
     社長 exist in this route and that a condition stops the chain before them. Drawn
     down rather than out: colour drained to warmgray, opacity lowered, saturation
     killed so an avatar photo goes grey too, and the whole node non-interactive so it
     cannot read as something to act on. `group/cut` drives the hover card below. */
  /* The dim classes go on an INNER wrapper, never on the element that owns the
     tooltip. `[&_*]:!text-warmgray-400` matches every descendant, so with the card
     inside this subtree its text was greyed to the same value as its own background
     and became unreadable. */
  const dim = inactive
    ? 'opacity-55 grayscale [&_*]:!text-warmgray-400'
    : '';
  const reasonText = inactiveReason
    ? (lang === 'en' ? inactiveReason.en : inactiveReason.ja)
    : (lang === 'en' ? 'An approval condition stops the route before this step.'
                     : '承認条件により、このステップは実行されません。');

  const [hoverRect, setHoverRect] = useState<DOMRect | null>(null);
  const nodeRef = useRef<HTMLDivElement>(null);
  const showTip = () => { if (inactive && nodeRef.current) setHoverRect(nodeRef.current.getBoundingClientRect()); };
  const hideTip = () => setHoverRect(null);

  /* The card is positioned from a measurement, so any movement invalidates it —
     scrolling the timeline strip with the wheel while hovering would otherwise leave
     it pinned where the node used to be. Dismiss instead of re-measuring on every
     frame; the pointer is still there, so re-entering re-shows it. */
  useEffect(() => {
    if (!hoverRect) return;
    const drop = () => setHoverRect(null);
    window.addEventListener('scroll', drop, true);   // capture: catches inner scrollers
    window.addEventListener('resize', drop);
    return () => {
      window.removeEventListener('scroll', drop, true);
      window.removeEventListener('resize', drop);
    };
  }, [hoverRect]);

  return (
    <div
      ref={nodeRef}
      className={`relative flex flex-col items-center ${inactive ? 'cursor-help' : ''}`}
      style={{ minWidth: 76 }}
      data-current={isCurrent ? 'true' : undefined}
      aria-disabled={inactive || undefined}
      /* No `title` — the browser's own box would appear alongside this card. The
         reason is in aria-label instead, so assistive tech still reads it. */
      aria-label={inactive ? reasonText : undefined}
      onMouseEnter={showTip}
      onMouseLeave={hideTip}
      /* Keyboard + touch reach it too: a route an applicant cannot explain is not
         much better than one they cannot see. */
      onFocus={showTip}
      onBlur={hideTip}
      tabIndex={inactive ? 0 : undefined}
    >
      {inactive && hoverRect && <CutTooltip anchor={hoverRect} text={reasonText} />}

      {/* The current person gets a BOX. Neutral and a line, because colour now carries
          meaning on its own: emerald = done, amber = 差し戻し, red = stopped. A red ring
          here used to read as "this step was rejected". */}
      <div className={`flex flex-col items-center w-full ${dim} ${isCurrent
        ? 'rounded-2xl px-2 py-1.5 ring-2 ring-warmgray-700 animate-pulse motion-reduce:animate-none print:animate-none'
        : ''}`}>

      {/* Step number badge */}
      {!isOrigin && !isDoneNode ? (
        <span className={`mb-1.5 inline-flex items-center justify-center w-4 h-4 rounded-full text-[9px] font-black ring-1 ${
          inactive ? 'bg-warmgray-100 text-warmgray-400 ring-warmgray-200' : badgeBg}`}>
          {index}
        </span>
      ) : (
        <div className="mb-1.5 h-4" />
      )}

      {/* Circle — avatar for approver nodes, icon for origin/done */}
      <div className={`relative z-10 transition-transform duration-150 hover:scale-110 ${isCurrent ? 'scale-110' : ''}`}>
        {isOrigin ? (
          <div className="w-9 h-9 rounded-full bg-white border-2 border-surface-300 flex items-center justify-center shadow-sm">
            <span className="text-[11px] font-black text-warmgray-500">申</span>
          </div>
        ) : isDoneNode ? (
          <div className="w-9 h-9 rounded-full bg-gradient-to-br from-teal-400 to-emerald-500 flex items-center justify-center text-white shadow-[0_3px_12px_rgba(20,184,166,0.40)]">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.8}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
            </svg>
          </div>
        ) : (
          <div className="relative">
            <UserAvatar
              name={name}
              avatarUrl={avatarUrl}
              size={9}
              ring={
                isCurrent
                  ? 'ring-2 ring-offset-1 ring-warmgray-600'
                  : isCompleted
                    ? 'ring-2 ring-emerald-400/70'
                    : TONE[tone].ring
              }
              className={`shadow-[0_3px_10px_rgba(0,0,0,0.15)] ${isCompleted ? 'opacity-60' : ''}`}
            />
            {/* Done checkmark overlay */}
            {isCompleted && (
              <span className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-emerald-500 flex items-center justify-center ring-1 ring-white">
                <svg className="w-2 h-2 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                </svg>
              </span>
            )}
            {/* CONFIRM eye overlay */}
            {isConfirm && !isCompleted && (
              <span className={`absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full ${TONE[tone].dot} flex items-center justify-center ring-1 ring-white`}>
                <svg className="w-2 h-2 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
              </span>
            )}
          </div>
        )}
      </div>

      {/* Name */}
      <span className={`mt-2 text-[10px] font-semibold text-center leading-tight max-w-[72px] ${
        isOrigin ? 'text-warmgray-400' : isDoneNode ? 'text-teal-600' : isCurrent ? 'text-warmgray-900' : 'text-warmgray-700'
      }`}>
        {name}
      </span>

      {/* Role sub-label */}
      {label && !isOrigin && !isDoneNode && (
        <span className="text-[9px] text-warmgray-400 text-center leading-tight max-w-[72px] mt-0.5">
          {label}
        </span>
      )}

      {/* Someone other than the assigned approver acted — say so, and say who. */}
      {isOverride(actedAs) && (
        <span className="mt-1 flex flex-col items-center gap-0.5">
          <ActedAsPill actedAs={actedAs} lang={lang} />
          {actorName && (
            <span className="text-[9px] font-semibold text-warmgray-500 max-w-[72px] truncate">{actorName}</span>
          )}
        </span>
      )}

      {/* Says it in place, so the state survives a printed page and a glance. Replaces
          the 確認 pill rather than stacking with it — a step that will not run has no
          action to advertise. */}
      {inactive && (
        <span className="mt-1 inline-flex items-center px-1.5 py-0.5 rounded-full bg-warmgray-100 text-warmgray-500 text-[8px] font-bold ring-1 ring-warmgray-200 leading-none">
          対象外
        </span>
      )}

      </div>{/* /dimmed content — everything above is drained when the step is cut */}

      {/* CONFIRM type pill — tinted with the band's own tone */}
      {isConfirm && !inactive && (
        <span className={`mt-1 inline-flex items-center px-1.5 py-0.5 rounded-full ${TONE[tone].pill} text-[8px] font-bold ring-1 leading-none`}>
          確認
        </span>
      )}

      {/* Current step indicator */}
      {isCurrent && (
        <span className="mt-1 inline-flex items-center px-1.5 py-0.5 rounded-full bg-white text-warmgray-700 text-[8px] font-bold ring-1 ring-warmgray-400 leading-none">
          現在
        </span>
      )}
    </div>
  );
}

/** Collapsed middle placeholder showing how many steps are hidden */
function CollapsedSteps({ count, onExpand }: { count: number; onExpand: () => void }) {
  return (
    <div className="flex items-start">
      <ArrowIcon />
      <button
        onClick={onExpand}
        className="flex flex-col items-center mt-[22px] px-2 group"
        title={`${count}ステップ表示`}
      >
        <div className="flex gap-1 items-center">
          {[0, 1, 2].map(i => (
            <span key={i} className="w-1.5 h-1.5 rounded-full bg-surface-300 group-hover:bg-ringo-300 transition-colors" />
          ))}
        </div>
        <span className="mt-1.5 text-[9px] text-warmgray-400 group-hover:text-ringo-500 font-semibold transition-colors whitespace-nowrap">
          +{count}ステップ
        </span>
      </button>
    </div>
  );
}

export default function RouteTimeline({
  steps,
  currentStep,
  originLabel = '申請者',
  doneLabel = '完了',
  accent = 'ringo',
  emptyMessage = '承認ステップなし',
  autoCenter = false,
  focusPhase,
  lang = 'ja',
  orientation = 'horizontal',
}: RouteTimelineProps) {
  const [expanded, setExpanded] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const vertical = orientation === 'vertical';

  /* Open the route on the part that matters instead of at the far left.
     Two anchors, one effect:
       • the current node, when the route has RUN — `data-current` needs a status or a
         currentStep, so it exists only on live steps;
       • the phase band, for a PREVIEW — those are built from the pattern and have no
         status at all, so `data-current` is never emitted and a 精算 preview always
         opened showing 稟議, with the steps the reader wanted off-screen to the right.
     The node is centred; a band is aligned to its LEFT edge, because a band is wide and
     centring one pushes its first approver out of view — the opposite of the point. */
  useEffect(() => {
    if (!autoCenter && !focusPhase) return;
    const c = scrollRef.current;
    if (!c) return;
    const id = requestAnimationFrame(() => {
      const node = autoCenter
        ? (c.querySelector('[data-current="true"]') as HTMLElement | null)
        : null;
      const band = !node && focusPhase
        ? (c.querySelector(`[data-phase="${focusPhase}"]`) as HTMLElement | null)
        : null;
      const target = node ?? band;
      if (!target) return;
      /* Vertical: nothing scrolls sideways — the column around the timeline scrolls, so
         bring the target into THAT column's view, and nothing else.
         Not scrollIntoView: it scrolls EVERY scrollable ancestor, so on a phone (one column,
         the page itself scrolls) opening a 下書き / 精算 jumped straight past the form to the
         route; on desktop it scrolled the route card's own header out of sight. Only an
         independently scrolling column (the editors' right <aside>) is moved — never the
         page (<main>) — and only when the target starts below what is visible. */
      if (vertical) {
        let col: HTMLElement | null = c.parentElement;
        while (col && !(/(auto|scroll)/.test(getComputedStyle(col).overflowY) && col.scrollHeight > col.clientHeight)) {
          col = col.parentElement;
        }
        if (!col || col.tagName === 'MAIN' || col === document.scrollingElement) return;
        const below = target.getBoundingClientRect().top - col.getBoundingClientRect().bottom;
        if (below > -24) col.scrollBy({ top: below + col.clientHeight / 3, behavior: 'smooth' });
        return;
      }
      const tr = target.getBoundingClientRect();
      const cr = c.getBoundingClientRect();
      /* 12px of breathing room so the band's border does not sit flush against the edge. */
      const delta = node
        ? (tr.left + tr.width / 2) - (cr.left + cr.width / 2)
        : tr.left - cr.left - 12;
      if (Math.abs(delta) < 1) return;
      c.scrollBy({ left: delta, behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(id);
  }, [autoCenter, focusPhase, steps, currentStep, vertical]);

  if (steps.length === 0) {
    return <p className="text-xs text-ringo-500">{emptyMessage}</p>;
  }

  // Badge = clean 1-based position, NOT raw step_order. step_order encodes the
  // resubmit round in its hundreds digit (round 1 → 101+), so after a return the
  // raw numbers jump (…5, 102, 103…). Display sequential positions instead.
  const displayNo = new Map(steps.map((s, i) => [s.step_order, i + 1]));

  /* Which node is "now" and which are behind us — see `utils/routeNodeState`, which holds
     the reasoning (resubmit rounds, and the open-acknowledgment tiebreaker) and its check. */
  const nodeState = (step: RouteStep) => routeNodeState(step, currentStep);

  // Multi-phase route: labeled, colour-coded bands so each phase reads as distinct.
  // Source of truth is slot_type (migration 091). Route previews carry it in `stage`
  // instead, since they come straight from buildChain. action_type is the last resort for
  // pre-091 rows whose slot could not be resolved — those land in the generic 確認 band.
  const phaseOf = (s: RouteStep): Phase => {
    const st = s.slot_type ?? s.stage;
    if (st === 'SETTLE_MGR') return 'SETTLE_MGR';
    if (st === 'CONFIRM' || s.action_type === 'CONFIRM') return 'CONFIRM';
    return st === 'SETTLEMENT' ? 'SETTLEMENT' : 'RINGI';
  };
  const bands = PHASES
    .map((phase) => ({ phase, list: steps.filter((s) => phaseOf(s) === phase) }))
    .filter((b) => b.list.length > 0)
    /* A phase where nothing runs is drained as a whole — its coloured box would
       otherwise still announce 稟議 as an active stage of a route that skips it. */
    .map((b) => ({ ...b, allCut: b.list.every((s) => s.inactive) }));

  // Always use the boxed band layout — even a single-phase route (ringi-only or
  // settlement-only) gets its labelled box, matching multi-phase routes.
  if (bands.length >= 1) {
    const renderSteps = (list: RouteStep[], acc: Tone) =>
      list.map((step) => (
        <div key={step.step_order} className={vertical ? 'flex flex-col items-center' : 'flex items-start'}>
          {/* The arrow INTO a cut step fades too, so the chain visibly stops flowing
              rather than appearing to continue into a greyed node. */}
          <ArrowIcon dim={step.inactive} vertical={vertical} />
          <Node
            label={step.label ?? ''}
            name={step.approver_name ?? step.approver_role ?? step.label ?? `Step ${step.step_order}`}
            avatarUrl={step.approver_avatar}
            variant="approver"
            index={displayNo.get(step.step_order) ?? step.step_order}
            accent={acc}
            actionType={step.action_type ?? 'APPROVE'}
            actedAs={step.acted_as}
            actorName={step.actor_name}
            lang={lang}
            {...nodeState(step)}
            inactive={step.inactive}
            inactiveReason={step.inactive_reason}
          />
        </div>
      ));
    return (
      /* Vertical: no sideways scroll and no min-w-max — the column the timeline sits in
         is what scrolls, and the bands take its full width. */
      <div ref={scrollRef} className={vertical ? 'py-1' : 'overflow-x-auto -mx-1 px-1'}>
        <div className={vertical ? 'flex flex-col items-stretch gap-1' : 'flex items-stretch gap-3 min-w-max py-2'}>
          {bands.map((band, bi) => {
            const style   = BAND[band.phase];
            const isFirst = bi === 0;
            const isLast  = bi === bands.length - 1;
            return (
              <Fragment key={band.phase}>
                {!isFirst && (
                  <div className={`flex shrink-0 text-warmgray-300 ${vertical ? 'justify-center' : 'items-center self-center'}`}>
                    <svg className={`w-6 h-6 ${vertical ? 'rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3" />
                    </svg>
                  </div>
                )}
                {/* Whole phase skipped → drained box + a 通過なし note on the label, so
                    it is legible as "this stage does not happen" at a glance. */}
                <div data-phase={band.phase} className={`rounded-2xl border px-3 pt-1.5 pb-2 ${
                  band.allCut ? 'border-warmgray-200 bg-warmgray-50/60' : style.box}`}>
                  <p className={`text-[10px] font-bold uppercase tracking-widest mb-1 ml-1 ${
                    band.allCut ? 'text-warmgray-400' : style.text}`}>
                    {style.label}
                    {band.allCut && <span className="ml-1.5 font-semibold normal-case tracking-normal">（通過なし）</span>}
                  </p>
                  <div className={vertical ? 'flex flex-col items-center' : 'flex items-start'}>
                    {isFirst && <Node name={originLabel} variant="origin" />}
                    {renderSteps(band.list, style.accent)}
                    {isLast && (<><ArrowIcon vertical={vertical} /><Node name={doneLabel} variant="done" /></>)}
                  </div>
                </div>
              </Fragment>
            );
          })}
        </div>
      </div>
    );
  }

  const shouldCollapse = !expanded && !autoCenter && steps.length > COLLAPSE_AFTER;
  // When collapsed: show first 3, collapse middle, show last 1
  const HEAD = 3;
  const visibleSteps = shouldCollapse
    ? [...steps.slice(0, HEAD), ...steps.slice(-1)]
    : steps;
  const hiddenCount = shouldCollapse ? steps.length - HEAD - 1 : 0;

  return (
    <div ref={scrollRef} className="overflow-x-auto -mx-1 px-1">
      <div className="flex items-start gap-0 min-w-max py-2">
        <Node name={originLabel} variant="origin" />

        {visibleSteps.map((step, i) => {
          const realIndex = shouldCollapse && i >= HEAD ? steps.length : i + 1;

          return (
            <div key={step.step_order} className="flex items-start">
              {/* Inject collapsed placeholder before last step when collapsed */}
              {shouldCollapse && i === HEAD && hiddenCount > 0 && (
                <CollapsedSteps count={hiddenCount} onExpand={() => setExpanded(true)} />
              )}
              <ArrowIcon dim={step.inactive} />
              <Node
                label={step.label ?? ''}
                name={step.approver_name ?? step.approver_role ?? step.label ?? `Step ${realIndex}`}
                avatarUrl={step.approver_avatar}
                variant="approver"
                index={realIndex}
                accent={accent}
                actionType={step.action_type ?? 'APPROVE'}
                actedAs={step.acted_as}
                actorName={step.actor_name}
                lang={lang}
                {...nodeState(step)}
                inactive={step.inactive}
                inactiveReason={step.inactive_reason}
              />
            </div>
          );
        })}

        <ArrowIcon />
        <Node name={doneLabel} variant="done" />
      </div>

      {/* Expand / collapse controls */}
      {steps.length > COLLAPSE_AFTER && (
        <button
          onClick={() => setExpanded(e => !e)}
          className="mt-1 text-[10px] text-ringo-400 hover:text-ringo-600 font-semibold transition-colors"
        >
          {expanded ? `▲ 折りたたむ` : `▼ すべて表示 (${steps.length}ステップ)`}
        </button>
      )}
    </div>
  );
}
