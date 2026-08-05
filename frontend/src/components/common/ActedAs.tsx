/**
 * Provenance UI for an approval step: who the route REQUIRED vs who actually acted, and
 * under what authority (approval_steps.acted_as, migration 092).
 *
 * One component so the detail timeline, the admin modal and the history list can never
 * disagree about what a 代理承認 looks like.
 *
 *   SELF        the assigned approver acted → nothing to show
 *   PROXY       代理承認    — a downstream approver covered for them (violet, matches the
 *                            existing proxy inbox accent)
 *   ADMIN       管理者代行  — is_admin override
 *   APPROVE_ALL 全社承認    — company-wide approval capability
 */
import UserAvatar from './UserAvatar';

export type ActedAs = 'SELF' | 'PROXY' | 'ADMIN' | 'APPROVE_ALL';

/** True when the actor was NOT the person the route asked for. */
export const isOverride = (actedAs?: string | null): boolean =>
  actedAs === 'PROXY' || actedAs === 'ADMIN' || actedAs === 'APPROVE_ALL';

// Static class strings — Tailwind cannot see names built at runtime.
const STYLES: Record<Exclude<ActedAs, 'SELF'>, {
  ja: string; en: string; pill: string; box: string; icon: string;
}> = {
  PROXY: {
    ja: '代理承認', en: 'Proxy',
    pill: 'bg-violet-100 text-violet-700 ring-violet-200',
    box:  'border-violet-200 bg-violet-50/60',
    icon: '↔',
  },
  ADMIN: {
    ja: '管理者代行', en: 'Admin override',
    pill: 'bg-ringo-100 text-ringo-700 ring-ringo-200',
    box:  'border-ringo-200 bg-ringo-50/60',
    icon: '⚑',
  },
  APPROVE_ALL: {
    ja: '全社承認', en: 'Company-wide',
    pill: 'bg-amber-100 text-amber-800 ring-amber-200',
    box:  'border-amber-200 bg-amber-50/60',
    icon: '⚑',
  },
};

const styleOf = (actedAs?: string | null) =>
  isOverride(actedAs) ? STYLES[actedAs as Exclude<ActedAs, 'SELF'>] : null;

/** Compact label — for table cells and dense rows. */
export function ActedAsPill({ actedAs, lang }: { actedAs?: string | null; lang: string }) {
  const s = styleOf(actedAs);
  if (!s) return null;
  return (
    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full ring-1 text-[10px] font-bold leading-none whitespace-nowrap ${s.pill}`}>
      <span aria-hidden>{s.icon}</span>{lang === 'en' ? s.en : s.ja}
    </span>
  );
}

/**
 * Full provenance box: the actor, the pill, and the approver they acted for. Renders
 * nothing for a normal (SELF) approval, so callers can drop it in unconditionally.
 */
export function ActedForBox({
  actedAs, actorName, actorAvatar, assignedName, assignedAvatar, lang,
}: {
  actedAs?: string | null;
  actorName?: string | null;
  actorAvatar?: string | null;
  assignedName?: string | null;
  assignedAvatar?: string | null;
  lang: string;
}) {
  const s = styleOf(actedAs);
  if (!s) return null;
  return (
    <div className={`mt-2 rounded-xl border px-2.5 py-2 ${s.box}`}>
      <div className="flex items-center gap-1.5 flex-wrap">
        <UserAvatar name={actorName || '?'} avatarUrl={actorAvatar ?? undefined} size={5} />
        <span className="text-xs font-bold text-warmgray-800">{actorName || '—'}</span>
        <ActedAsPill actedAs={actedAs} lang={lang} />
      </div>
      <div className="flex items-center gap-1.5 mt-1.5 pl-0.5">
        <span className="text-[10px] font-semibold text-warmgray-500 shrink-0">
          {lang === 'en' ? 'Acted for' : '本来の承認者'}
        </span>
        <UserAvatar name={assignedName || '?'} avatarUrl={assignedAvatar ?? undefined} size={4} className="opacity-60" />
        <span className="text-[11px] text-warmgray-500 truncate">{assignedName || '—'}</span>
      </div>
    </div>
  );
}
