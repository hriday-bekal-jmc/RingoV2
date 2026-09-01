/* ===========================================================================
   104: 権限をユーザーごとに — materialise role permissions onto each user

   ロールの廃止, part 2. Capabilities and page access are moving from the ROLE to
   the USER. This migration does the DATA half only: after it runs, every user
   carries their own permissions explicitly, and the values are IDENTICAL to what
   the role was granting them. No code change here, so nothing behaves differently
   yet — that is the point. Run this, check the proof at the bottom, and only then
   deploy the code that stops consulting role_permissions.

   Done the other way round — code first — every non-admin would lose can_approve
   the moment it deployed, because absence of an ALLOW row means false.

   WHAT IT WRITES
     1. user_capability_overrides: an ALLOW row for every capability the user's role
        currently grants and the user does not already have a row for.
     2. users.nav_pages: a copy of the role's nav_pages.

   WHAT IT DELIBERATELY DOES NOT DO
     * It never touches an existing row. A DENY is the "everyone in this role except
       her" case (migration 089) and must keep winning; an existing ALLOW is already
       correct. Overwriting either would change someone's access while claiming to
       preserve it.
     * It writes nothing for is_admin users. is_admin is tier 1 in can() and stays
       absolute — an admin needs no rows, and giving them some would imply the flag
       is decomposable, which it is not.
     * It does not drop role_permissions. That table is the record of what each role
       used to grant, and the only way to explain why a user has the rows they have.

   THE CHECK CONSTRAINT HAD TO CHANGE
   user_capability_overrides allowed only can_approve / can_settle / can_admin /
   can_view_all / can_approve_all — can_submit was MISSING, so it could not be
   stored per user at all. Materialising without fixing that would silently drop
   the one capability almost every user has, and the first symptom would be nobody
   being able to submit an application.

   Re-runnable: every write is guarded on absence.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

/* ── 0. can_submit becomes storable per user ───────────────────────────────── */
ALTER TABLE user_capability_overrides
  DROP CONSTRAINT IF EXISTS user_capability_overrides_capability_check;
ALTER TABLE user_capability_overrides
  ADD CONSTRAINT user_capability_overrides_capability_check
  CHECK (capability IN ('can_submit', 'can_approve', 'can_settle',
                        'can_admin', 'can_view_all', 'can_approve_all'));


/* ── 1. per-user page access ───────────────────────────────────────────────── */
ALTER TABLE users ADD COLUMN IF NOT EXISTS nav_pages TEXT[];

COMMENT ON COLUMN users.nav_pages IS
  'Pages this user may open. NULL = fall back to role_permissions.nav_pages (only during the migration window); after 104 every row has a value.';


/* ── 2. capture the BEFORE picture so the proof can compare ────────────────── */
DROP TABLE IF EXISTS _perm_before;
CREATE TEMP TABLE _perm_before AS
SELECT u.id AS user_id, u.full_name, c.cap,
       /* today's effective value: admin wins, then DENY, then ALLOW, then the role */
       CASE
         WHEN u.is_admin THEN TRUE
         WHEN EXISTS (SELECT 1 FROM user_capability_overrides o
                       WHERE o.user_id = u.id AND o.capability = c.cap AND o.effect = 'DENY')
           THEN FALSE
         WHEN EXISTS (SELECT 1 FROM user_capability_overrides o
                       WHERE o.user_id = u.id AND o.capability = c.cap AND o.effect = 'ALLOW')
           THEN TRUE
         ELSE COALESCE(
           CASE c.cap
             WHEN 'can_submit'      THEN rp.can_submit
             WHEN 'can_approve'     THEN rp.can_approve
             WHEN 'can_settle'      THEN rp.can_settle
             WHEN 'can_admin'       THEN rp.can_admin
             WHEN 'can_view_all'    THEN rp.can_view_all
             WHEN 'can_approve_all' THEN rp.can_approve_all
           END, FALSE)
       END AS effective
  FROM users u
  CROSS JOIN (VALUES ('can_submit'), ('can_approve'), ('can_settle'),
                     ('can_admin'), ('can_view_all'), ('can_approve_all')) AS c(cap)
  LEFT JOIN role_permissions rp ON rp.role = u.role
 WHERE u.deleted_at IS NULL;


/* ── 3. materialise: an ALLOW row wherever the ROLE is what grants it ──────── */
INSERT INTO user_capability_overrides (user_id, capability, effect, granted_by)
SELECT u.id, c.cap, 'ALLOW', NULL
  FROM users u
  CROSS JOIN (VALUES ('can_submit'), ('can_approve'), ('can_settle'),
                     ('can_admin'), ('can_view_all'), ('can_approve_all')) AS c(cap)
  JOIN role_permissions rp ON rp.role = u.role
 WHERE u.deleted_at IS NULL
   AND NOT u.is_admin          /* tier 1 covers them; rows would imply the flag is divisible */
   AND COALESCE(
         CASE c.cap
           WHEN 'can_submit'      THEN rp.can_submit
           WHEN 'can_approve'     THEN rp.can_approve
           WHEN 'can_settle'      THEN rp.can_settle
           WHEN 'can_admin'       THEN rp.can_admin
           WHEN 'can_view_all'    THEN rp.can_view_all
           WHEN 'can_approve_all' THEN rp.can_approve_all
         END, FALSE)
   /* Never overwrite: a DENY must keep winning, an ALLOW is already right. */
   AND NOT EXISTS (SELECT 1 FROM user_capability_overrides o
                    WHERE o.user_id = u.id AND o.capability = c.cap);


/* ── 4. page access ────────────────────────────────────────────────────────── */
UPDATE users u
   SET nav_pages = rp.nav_pages
  FROM role_permissions rp
 WHERE rp.role = u.role
   AND u.nav_pages IS NULL
   AND rp.nav_pages IS NOT NULL;

/* Anyone whose role has no nav_pages row still needs a value, or the code that
   stops consulting the role would show them an app with no pages at all. The
   dashboard is the floor: it is what every role in this database already has. */
UPDATE users SET nav_pages = ARRAY['/dashboard']
 WHERE nav_pages IS NULL AND deleted_at IS NULL;


/* ── 5. PROOF: effective permissions must be identical, per user, per capability
        Anything listed here is a user whose access WOULD change when the code
        stops reading role_permissions. The list must be empty. ─────────────── */
SELECT b.full_name, b.cap,
       b.effective AS before,
       CASE
         WHEN u.is_admin THEN TRUE
         WHEN EXISTS (SELECT 1 FROM user_capability_overrides o
                       WHERE o.user_id = u.id AND o.capability = b.cap AND o.effect = 'DENY')
           THEN FALSE
         ELSE EXISTS (SELECT 1 FROM user_capability_overrides o
                       WHERE o.user_id = u.id AND o.capability = b.cap AND o.effect = 'ALLOW')
       END AS after_role_tier_removed
  FROM _perm_before b
  JOIN users u ON u.id = b.user_id
 WHERE b.effective <> (
       CASE
         WHEN u.is_admin THEN TRUE
         WHEN EXISTS (SELECT 1 FROM user_capability_overrides o
                       WHERE o.user_id = u.id AND o.capability = b.cap AND o.effect = 'DENY')
           THEN FALSE
         ELSE EXISTS (SELECT 1 FROM user_capability_overrides o
                       WHERE o.user_id = u.id AND o.capability = b.cap AND o.effect = 'ALLOW')
       END)
 ORDER BY b.full_name, b.cap;

/* Users still without pages — must be zero. */
SELECT count(*) AS users_with_no_pages
  FROM users WHERE nav_pages IS NULL AND deleted_at IS NULL;

DROP TABLE _perm_before;

COMMIT;
