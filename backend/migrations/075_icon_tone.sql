-- Icon picker for the Form Builder (frontend components/admin/IconPicker.tsx).
--
-- `icon` used to hold a free-typed emoji (VARCHAR(8), see migration 019); from
-- now on it holds one of the line-icon names in
-- frontend/src/components/common/Icon.tsx (e.g. 'plane', 'user-plus') — some
-- of which exceed 8 chars, so the column is widened first.
-- `icon_tone` is new: one of 'ringo' | 'mustard' | 'warm' (frontend ActionButton
-- Tone), driving the tinted icon-chip color. Both are admin-editable per
-- template going forward instead of requiring a migration per form.
--
-- The old `gradient` column is left untouched (unused by the current UI, kept
-- for backward compatibility / rollback safety — not worth a drop+migration).

ALTER TABLE form_templates ALTER COLUMN icon TYPE VARCHAR(24);
ALTER TABLE form_templates ADD COLUMN IF NOT EXISTS icon_tone TEXT;
ALTER TABLE form_templates DROP CONSTRAINT IF EXISTS form_templates_icon_tone_check;
ALTER TABLE form_templates ADD CONSTRAINT form_templates_icon_tone_check
  CHECK (icon_tone IS NULL OR icon_tone IN ('ringo', 'mustard', 'warm'));

-- Backfill current templates to match frontend/src/config/templateTones.ts,
-- so existing forms already look right without an admin re-picking anything.
UPDATE form_templates SET icon = 'file',      icon_tone = 'warm'    WHERE code = 'UKAGAISHO';
UPDATE form_templates SET icon = 'plane',     icon_tone = 'ringo'   WHERE code = 'BUSINESS_TRIP';
UPDATE form_templates SET icon = 'sun',       icon_tone = 'warm'    WHERE code = 'OFFICE_OVERTIME';
UPDATE form_templates SET icon = 'cart',      icon_tone = 'mustard' WHERE code = 'EQUIPMENT_PURCHASE';
UPDATE form_templates SET icon = 'laptop',    icon_tone = 'warm'    WHERE code = 'PC_CHECKOUT';
UPDATE form_templates SET icon = 'calendar',  icon_tone = 'warm'    WHERE code = 'LEAVE_REQUEST';
UPDATE form_templates SET icon = 'clock',     icon_tone = 'warm'    WHERE code = 'TARDINESS';
UPDATE form_templates SET icon = 'warning',   icon_tone = 'ringo'   WHERE code = 'SHIMATSUSHO';
UPDATE form_templates SET icon = 'wallet',    icon_tone = 'mustard' WHERE code = 'EXPENSE_CLAIM';
UPDATE form_templates SET icon = 'train',     icon_tone = 'mustard' WHERE code = 'TRANSPORT_EXPENSE';
UPDATE form_templates SET icon = 'sparkle',   icon_tone = 'mustard' WHERE code = 'RECREATION';
UPDATE form_templates SET icon = 'user',      icon_tone = 'warm'    WHERE code = 'ADDRESS_CHANGE';
UPDATE form_templates SET icon = 'wallet',    icon_tone = 'warm'    WHERE code = 'SALARY_BANK';
UPDATE form_templates SET icon = 'route',     icon_tone = 'warm'    WHERE code = 'COMMUTE_CHANGE';
UPDATE form_templates SET icon = 'user-plus', icon_tone = 'warm'    WHERE code = 'ONBOARDING';
UPDATE form_templates SET icon = 'gift',      icon_tone = 'mustard' WHERE code = 'IWAI_GRANT';
UPDATE form_templates SET icon = 'glass',     icon_tone = 'mustard' WHERE code = 'ENTERTAINMENT';
UPDATE form_templates SET icon = 'clipboard', icon_tone = 'mustard' WHERE code = 'MEETING_RECORD';
UPDATE form_templates SET icon = 'file',      icon_tone = 'warm'    WHERE code = 'INQUIRY';
UPDATE form_templates SET icon = 'laptop',    icon_tone = 'warm'    WHERE code = 'PC_TAKEOUT';
UPDATE form_templates SET icon = 'calendar',  icon_tone = 'warm'    WHERE code = 'LEAVE';
UPDATE form_templates SET icon = 'warning',   icon_tone = 'ringo'   WHERE code = 'INCIDENT_REPORT';
