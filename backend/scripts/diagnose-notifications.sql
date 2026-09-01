/* ===========================================================================
   DIAGNOSTIC — users, notifications, 日当. READ ONLY.

   Run against prod and paste the whole output back:
     psql "$DATABASE_URL" -f backend/scripts/diagnose-notifications.sql

   Nothing here writes. No row is modified, no cache is cleared.

   SECRETS: Google Chat webhook URLs contain a live token that can post into
   your space. They are NEVER printed in full — only the space id and a short
   fingerprint, which is enough to tell whether two users share one webhook
   without exposing the key. Safe to paste anywhere.

   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */


/* ── 1. Are the migrations this code needs actually applied? ────────────────
   The most common "production-only bug" in this app. Each of the three must be 1,
   and both "missing" counts must be 0. Anything else means the code is running
   against a schema it was not written for. */
SELECT '1. schema' AS section;
SELECT
  (SELECT count(*) FROM information_schema.columns
    WHERE table_name='users' AND column_name='daily_allowance_rate')      AS m103_user_rate,
  (SELECT count(*) FROM information_schema.columns
    WHERE table_name='users' AND column_name='nav_pages')                 AS m104_nav_pages,
  (SELECT count(*) FROM information_schema.columns
    WHERE table_name='settlements' AND column_name='daily_rate_applied')  AS m105_rate_snapshot,
  (SELECT count(*) FROM users WHERE daily_allowance_rate IS NULL)         AS users_missing_rate,
  /* to_jsonb so section 1 itself cannot abort on a pre-104 schema — which is
     exactly the case it exists to detect. */
  (SELECT count(*) FROM users
    WHERE to_jsonb(users) ->> 'nav_pages' IS NULL AND deleted_at IS NULL) AS users_missing_pages;


/* ── 2. THE NOTIFICATION KILL SWITCH ────────────────────────────────────────
   _dispatch() returns immediately when the template row is missing or
   is_active = false — nothing is sent, to anyone, by either channel. This is
   the first thing to check when "no notifications at all". */
SELECT '2. notification templates' AS section;
SELECT event_type, is_active,
       length(coalesce(subject,''))   AS subject_len,
       length(coalesce(body_html,'')) AS body_len,
       updated_at
  FROM notification_templates
 ORDER BY is_active, event_type;


/* ── 3. Per-user notification settings ──────────────────────────────────────
   email is sent when notify_email = true.
   Google Chat is sent ONLY when notify_gchat = true AND a webhook is saved. */
SELECT '3. users' AS section;
SELECT u.full_name,
       u.email,
       split_part(u.email, '@', 2)                       AS email_domain,
       d.name                                            AS department,
       u.role,
       u.is_admin,
       u.is_active,
       u.daily_allowance_rate                            AS daily_rate,
       u.notify_email,
       u.notify_gchat,
       (u.gchat_webhook_url IS NOT NULL)                 AS has_webhook,
       /* space id + 6-char fingerprint of the key. Same value = same webhook. */
       CASE WHEN u.gchat_webhook_url IS NULL THEN NULL
            ELSE split_part(split_part(u.gchat_webhook_url, '/spaces/', 2), '/', 1)
                 || ' #' || substr(md5(u.gchat_webhook_url), 1, 6) END AS webhook_id,
       CASE WHEN u.notify_gchat AND u.gchat_webhook_url IS NULL
              THEN 'GCHAT ON BUT NO WEBHOOK -> silently skipped'
            WHEN NOT u.notify_gchat AND NOT u.notify_email
              THEN 'BOTH CHANNELS OFF -> this user gets nothing'
            ELSE '' END                                  AS problem,
       (u.password_hash IS NOT NULL)                     AS can_password_login,
       (u.google_oauth_sub IS NOT NULL)                  AS can_google_login,
       /* Read through to_jsonb so this still runs where migration 104 has not been
          applied yet — a missing column reads as NULL instead of aborting the whole
          script. NULL here therefore means EITHER "104 not run" (see section 1) or
          "this user has no pages". */
       to_jsonb(u) ->> 'nav_pages'                       AS nav_pages,
       (SELECT string_agg(o.capability || ':' || o.effect, ' ' ORDER BY o.capability)
          FROM user_capability_overrides o WHERE o.user_id = u.id) AS capabilities
  FROM users u
  LEFT JOIN departments d ON d.id = u.department_id
 WHERE u.deleted_at IS NULL
 ORDER BY u.is_active DESC, d.name NULLS FIRST, u.full_name;


/* ── 4. Do several people share one webhook? ────────────────────────────────
   A shared webhook means every one of those users' notifications land in the
   SAME Google Chat space — and if that one token is revoked, all of them go
   silent at once. */
SELECT '4. webhook sharing' AS section;
SELECT split_part(split_part(gchat_webhook_url, '/spaces/', 2), '/', 1)
         || ' #' || substr(md5(gchat_webhook_url), 1, 6) AS webhook_id,
       count(*)                                          AS users_sharing_it,
       string_agg(full_name, ', ' ORDER BY full_name)    AS users
  FROM users
 WHERE gchat_webhook_url IS NOT NULL AND deleted_at IS NULL
 GROUP BY gchat_webhook_url
 ORDER BY count(*) DESC;


/* ── 5. Are the addresses real? ─────────────────────────────────────────────
   SMTP cannot deliver to a domain that does not exist. Seeded accounts often
   carry placeholder domains, and every send to them fails. */
SELECT '5. email domains' AS section;
SELECT split_part(email, '@', 2) AS domain, count(*) AS users,
       CASE WHEN split_part(email, '@', 2) IN ('test.com','example.com','localhost')
            THEN 'NOT DELIVERABLE' ELSE '' END AS note
  FROM users WHERE deleted_at IS NULL
 GROUP BY 1 ORDER BY 2 DESC;


/* ── 6. Can a notification even find a recipient? ───────────────────────────
   Approver events resolve to the next PENDING step's approver_id. A step with
   a NULL approver_id notifies nobody, whatever the user settings say. */
SELECT '6. pending steps without an approver' AS section;
SELECT a.application_number, a.status, s.step_order, s.label, s.stage, s.slot_type
  FROM approval_steps s
  JOIN applications a ON a.id = s.application_id
 WHERE s.status = 'PENDING' AND s.approver_id IS NULL
 ORDER BY a.created_at DESC
 LIMIT 20;


/* ── 7. Recent activity — who SHOULD have been notified lately ──────────────
   Cross-check against your inbox / the Chat space for the same period. */
SELECT '7. recent applications' AS section;
SELECT a.application_number, a.status, a.created_at,
       app_u.full_name AS applicant,
       app_u.notify_email AS applicant_email_on,
       app_u.notify_gchat AS applicant_gchat_on,
       (SELECT string_agg(au.full_name || CASE WHEN au.notify_email THEN ' [mail]' ELSE ' [NO mail]' END
                          || CASE WHEN au.notify_gchat AND au.gchat_webhook_url IS NOT NULL
                                  THEN ' [chat]' ELSE ' [NO chat]' END, ', ')
          FROM approval_steps s2
          JOIN users au ON au.id = s2.approver_id
         WHERE s2.application_id = a.id AND s2.status = 'PENDING') AS pending_approvers
  FROM applications a
  JOIN users app_u ON app_u.id = a.applicant_id
 ORDER BY a.created_at DESC
 LIMIT 15;


/* ── 8. 日当 sanity ─────────────────────────────────────────────────────────
   The rate a settlement was computed with is stored per settlement from
   migration 105. NULL = submitted before it, which is expected for old rows. */
SELECT '8. daily allowance' AS section;
SELECT u.daily_allowance_rate AS rate, count(*) AS users
  FROM users u WHERE u.deleted_at IS NULL
 GROUP BY 1 ORDER BY 1 NULLS FIRST;

SELECT a.application_number, u.full_name, s.actual_amount,
       /* Same guard: NULL where migration 105 has not been applied. */
       to_jsonb(s) ->> 'daily_rate_applied' AS rate_used_at_submission,
       u.daily_allowance_rate AS rate_now
  FROM settlements s
  JOIN applications a ON a.id = s.application_id
  JOIN users u ON u.id = a.applicant_id
 ORDER BY s.created_at DESC
 LIMIT 10;
