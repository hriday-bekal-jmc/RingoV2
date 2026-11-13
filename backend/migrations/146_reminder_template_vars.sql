/* ===========================================================================
   146: リマインド templates — repair what the かんたん編集 builder did to them

   Symptom (Google Chat / email): 「承認一覧を開く →」 with no working link, and a footer
   reading 「様 ｜ ｜」.

   Cause: the admin template editor's かんたん編集 regenerates the HTML from a design made
   for APPLICATION events — button href {{app_url}}, footer
   {{applicant_name}} 様 ｜ {{template_name}} ｜ {{application_number}}. A reminder is a
   per-person digest (services/reminders.ts fills user_name / count / oldest_days /
   list_url), so all of those were empty once a reminder template was saved there.
   The editor is fixed in the same release; this repairs templates already saved.

   Only exact builder output is rewritten, only for the two reminder events. Idempotent:
   after one run none of the replaced strings remain.
   =========================================================================== */

UPDATE notification_templates
SET body_html = replace(
                  replace(
                    replace(body_html,
                      '{{applicant_name}} 様 ｜ {{template_name}} ｜ {{application_number}}',
                      '{{user_name}} 様'),
                    '{{app_url}}', '{{list_url}}'),
                  '{{applicant_name}}', '{{user_name}}'),
    subject    = replace(subject, '{{applicant_name}}', '{{user_name}}'),
    updated_at = NOW()
WHERE event_type IN ('REMINDER_APPROVER', 'REMINDER_APPLICANT')
  AND (body_html LIKE '%{{app_url}}%' OR body_html LIKE '%{{applicant_name}}%' OR subject LIKE '%{{applicant_name}}%');
