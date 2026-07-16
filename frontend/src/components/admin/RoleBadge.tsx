import { ROLE_MAP, type Role } from '../../config/permissions';
import { useRoles } from '../../hooks/useRoles';
import { useLang } from '../../context/LanguageContext';

// Fixed colors for the 12 system roles — reflects the actual hierarchy
// (ADMIN/PRESIDENT darkest, MEMBER lightest), so kept as explicit, curated
// values rather than derived.
const SYSTEM_COLORS: Record<string, string> = {
  ADMIN:              'bg-ringo-500 text-white',
  PRESIDENT:          'bg-warmgray-800 text-white',
  SENMU:              'bg-indigo-500 text-white',
  SHITSUCHO:          'bg-violet-600 text-white',
  GM:                 'bg-violet-500 text-white',
  SENIOR_MANAGER:     'bg-sky-600 text-white',
  MANAGER:            'bg-sky-500 text-white',
  SUB_MANAGER:        'bg-sky-400 text-white',
  SUB_MANAGER_TSUKI:  'bg-teal-500 text-white',
  LEADER:             'bg-teal-400 text-white',
  SUB_LEADER:         'bg-emerald-400 text-white',
  CHIEF:              'bg-emerald-300 text-emerald-900',
  MEMBER:             'bg-surface-200 text-warmgray-600',
};

// Custom (admin-created) roles have no curated color — pick a stable one from
// a small palette by hashing the role code, so distinct custom roles are at
// least visually distinguishable instead of all falling back to flat gray.
const CUSTOM_PALETTE = [
  'bg-rose-400 text-white',
  'bg-amber-500 text-white',
  'bg-lime-500 text-white',
  'bg-cyan-500 text-white',
  'bg-fuchsia-500 text-white',
  'bg-orange-500 text-white',
];

function customColor(role: string): string {
  let hash = 0;
  for (let i = 0; i < role.length; i++) hash = (hash * 31 + role.charCodeAt(i)) >>> 0;
  return CUSTOM_PALETTE[hash % CUSTOM_PALETTE.length];
}

export function RoleBadge({ role }: { role: string }) {
  const { t, lang } = useLang();
  const { data: dbRoles = [] } = useRoles();
  const dbRole = dbRoles.find((r) => r.code === role);
  const dbLabel = dbRole ? (lang === 'en' ? dbRole.label_en : dbRole.label_ja) : undefined;
  const label = t(`role_${role}`) !== `role_${role}` ? t(`role_${role}`) : (dbLabel ?? ROLE_MAP[role as Role]?.label ?? role);
  const color = SYSTEM_COLORS[role] ?? customColor(role);
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${color}`}>
      {label}
    </span>
  );
}
