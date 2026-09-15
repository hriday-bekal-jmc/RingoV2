/* ===========================================================================
   109: メール通知のヘッダーを 🍎 から RINGO ロゴへ

   Every notification_templates row opens with 「🍎 RINGO」 — the generic Apple
   emoji, which is also rendered differently by every mail client and is not the
   product's mark. Replaced with the real line-art apple, as a white-on-
   transparent PNG served from the frontend origin.

   WHY AN <img> AND NOT AN INLINE SVG: mail clients do not render SVG (Gmail
   strips it outright), and CID attachments would mean touching every send path.
   A PNG at an absolute https URL is what every client supports. It is fetched by
   the client as an anonymous third party, so it has to be a PUBLIC static asset —
   /email-logo.png, alongside the favicon — and never anything behind auth, which
   renders as a broken-image icon.

   WHITE line art on transparent, because the header bar is #b83227: the red mark
   would be invisible on it, and the white-square app icon would look like a hole
   punched in the bar.

   SURGICAL, not a rewrite. These rows are editable in 管理画面 → 通知, so this
   replaces the emoji ONLY and leaves every other byte of an admin's HTML alone.
   A full-body overwrite would silently discard their edits.

   {{logo_url}} is resolved by notificationService (FRONTEND_ORIGIN +
   /email-logo.png), so the URL follows the environment instead of being baked in.
   Google Chat strips <img>, so the Chat message header is simply 「RINGO」.

   Idempotent: after it runs there is no 🍎 left to match, and the <img> is only
   inserted where the emoji was. Paste-safe: block comments only, no backslash
   meta-commands.
   =========================================================================== */

BEGIN;

UPDATE notification_templates
   SET body_html = replace(
         body_html,
         E'\U0001F34E RINGO',
         '<img src="{{logo_url}}" width="26" height="26" alt="RINGO"'
         || ' style="vertical-align:middle;margin-right:8px;border:0;outline:none;text-decoration:none;" />'
         || 'RINGO'
       ),
       updated_at = NOW()
 WHERE position(E'\U0001F34E RINGO' in body_html) > 0;

/* Any remaining bare emoji (a template whose header was reworded) still becomes
   the mark, so no row is left with a mixed identity. */
UPDATE notification_templates
   SET body_html = replace(
         body_html,
         E'\U0001F34E',
         '<img src="{{logo_url}}" width="26" height="26" alt="RINGO"'
         || ' style="vertical-align:middle;margin-right:8px;border:0;outline:none;text-decoration:none;" />'
       ),
       updated_at = NOW()
 WHERE position(E'\U0001F34E' in body_html) > 0;


/* ── PROOF: no template still carries the emoji, and every one carries the mark.
      apple_emoji_left must be 0 and with_logo must equal templates. ─────────── */
SELECT count(*)                                                            AS templates,
       count(*) FILTER (WHERE position(E'\U0001F34E' in body_html) > 0)    AS apple_emoji_left,
       count(*) FILTER (WHERE position('{{logo_url}}' in body_html) > 0)   AS with_logo
  FROM notification_templates;

COMMIT;
