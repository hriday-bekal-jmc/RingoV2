// Icon + tone per template code. Since backend/migrations 072, `icon` and
// `icon_tone` are admin-editable per template (Form Builder → Icon picker)
// and are the source of truth — this file is now only the fallback for
// templates that predate the picker or haven't been customized yet.
import { ICON_NAMES, type IconName } from '../components/common/Icon';
import type { Tone } from '../components/common/ActionButton';

interface TemplateTone { icon: IconName; tone: Tone }

export const TONE_OPTIONS: Tone[] = ['ringo', 'mustard', 'warm'];
const TONE_SET = new Set<string>(TONE_OPTIONS);
const ICON_SET = new Set<string>(ICON_NAMES);

const TEMPLATE_TONES: Record<string, TemplateTone> = {
  // Current codes (see backend/migrations 059-070)
  UKAGAISHO:          { icon: 'file',      tone: 'warm' },    // 伺書
  BUSINESS_TRIP:      { icon: 'plane',     tone: 'ringo' },   // 出張伺い
  OFFICE_OVERTIME:    { icon: 'sun',       tone: 'warm' },    // 事務所閉鎖時・早出・作業延長
  EQUIPMENT_PURCHASE: { icon: 'cart',      tone: 'mustard' }, // 備品・消耗品購入
  PC_CHECKOUT:        { icon: 'laptop',    tone: 'warm' },    // PC持ち出し
  LEAVE_REQUEST:      { icon: 'calendar',  tone: 'warm' },    // 有休・代休・特別休暇
  TARDINESS:          { icon: 'clock',     tone: 'warm' },    // 遅刻・早退
  SHIMATSUSHO:        { icon: 'warning',   tone: 'ringo' },   // 始末書
  EXPENSE_CLAIM:      { icon: 'wallet',    tone: 'mustard' }, // 立替精算申請
  TRANSPORT_EXPENSE:  { icon: 'train',     tone: 'mustard' }, // 交通費精算
  RECREATION:         { icon: 'sparkle',   tone: 'mustard' }, // レクリエーション費補助
  ADDRESS_CHANGE:     { icon: 'user',      tone: 'warm' },    // 住所変更届
  SALARY_BANK:        { icon: 'wallet',    tone: 'warm' },    // 給与振込口座
  COMMUTE_CHANGE:     { icon: 'route',     tone: 'warm' },    // 通勤変更届
  ONBOARDING:         { icon: 'user-plus', tone: 'warm' },    // 入社時申請
  IWAI_GRANT:         { icon: 'gift',      tone: 'mustard' }, // 祝い金補助申請
  ENTERTAINMENT:      { icon: 'glass',     tone: 'mustard' }, // 接待交際費
  MEETING_RECORD:     { icon: 'clipboard', tone: 'mustard' }, // 会議内容確認書

  // Legacy codes — some older submitted applications / seed data may still
  // reference these even where the active template was replaced above.
  INQUIRY:            { icon: 'file',      tone: 'warm' },
  PC_TAKEOUT:         { icon: 'laptop',    tone: 'warm' },
  LEAVE:              { icon: 'calendar',  tone: 'warm' },
  INCIDENT_REPORT:    { icon: 'warning',   tone: 'ringo' },
};

const DEFAULT_TONE: TemplateTone = { icon: 'file', tone: 'warm' };

export function templateTone(code: string | undefined): TemplateTone {
  return (code ? TEMPLATE_TONES[code] : undefined) ?? DEFAULT_TONE;
}

/**
 * Resolve a template's icon + tone, preferring the admin-set DB values
 * (`icon`, `icon_tone`) and falling back to the static per-code map above
 * only when they're missing or hold an unrecognized/legacy value.
 */
export function resolveTemplateIconTone(tmpl: {
  code?: string;
  icon?: string | null;
  icon_tone?: string | null;
}): TemplateTone {
  const icon = tmpl.icon && ICON_SET.has(tmpl.icon) ? (tmpl.icon as IconName) : undefined;
  const tone = tmpl.icon_tone && TONE_SET.has(tmpl.icon_tone) ? (tmpl.icon_tone as Tone) : undefined;
  if (icon && tone) return { icon, tone };
  const fallback = templateTone(tmpl.code);
  return { icon: icon ?? fallback.icon, tone: tone ?? fallback.tone };
}
