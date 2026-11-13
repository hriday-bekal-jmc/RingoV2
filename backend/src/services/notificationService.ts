// Core notification dispatcher.
//
// Usage (fire-and-forget — NEVER await):
//   notifyApplicationEvent('APP_RETURNED', appId, { actor_id: userId, comment });
//
// Recipients are resolved internally from DB based on event type:
//   - Approver events  → next PENDING step with explicit approver_id
//   - Applicant events → applications.applicant_id
//
// Template is read from notification_templates (5-min cache).
// Failure at any stage is caught + logged — never propagates to caller.

import fs   from 'fs/promises';
import path from 'path';
import { pool }                    from '../config/db';
import { env }                     from '../config/env';
import { getNotificationTemplate } from './notificationCache';
import { sendEmail }               from './emailService';
import { sendGChat, type GChatMessage } from './gchatService';

// ── Auto-resolve: source table whitelist + override cache ─────────────────────

const NOTIFY_VARS_PATH = path.resolve(__dirname, '../../../frontend/src/config/notificationVars.overrides.json');

/**
 * Whitelist of allowed sources for auto-resolve.
 * alias    = table alias already in the base fetchAppContext query
 * join     = SQL JOIN appended when this source is needed (added once per query)
 */
export const RESOLVE_SOURCES: Record<string, {
  alias:      string;
  label:      string;
  hintFields: string[];
  join?:      string;
}> = {
  application: {
    alias:      'a',
    label:      '申請',
    hintFields: ['status', 'amount', 'application_number', 'created_at'],
  },
  applicant: {
    alias:      'u',
    label:      '申請者',
    hintFields: ['full_name', 'email', 'role'],
  },
  department: {
    alias:      'd',
    label:      '部署',
    hintFields: ['name', 'code'],
  },
  template: {
    alias:      'ft',
    label:      '申請テンプレート',
    hintFields: ['title_ja', 'title', 'description_ja'],
  },
  settlement: {
    alias:      's',
    label:      '精算',
    hintFields: ['actual_amount', 'status'],
    join:       'LEFT JOIN settlements s ON s.application_id = a.id',
  },
  pending_step: {
    alias:      'ps',
    label:      '現承認ステップ',
    hintFields: ['label', 'status'],
    join:       `LEFT JOIN LATERAL (
      SELECT label, status, approver_id
      FROM approval_steps
      WHERE application_id = a.id AND status = 'PENDING'
      ORDER BY step_order ASC LIMIT 1
    ) ps ON TRUE`,
  },
};

interface ResolveConfig { source: string; field: string; fallback?: string }
interface VarOverrideEntry { key: string; resolve?: ResolveConfig }

// 30s in-memory cache — re-reads file when dev saves changes in the UI
let _varOverrideCache: { data: VarOverrideEntry[]; ts: number } | null = null;
const VAR_OVERRIDE_TTL_MS = 30_000;

async function loadVarOverrides(): Promise<VarOverrideEntry[]> {
  const now = Date.now();
  if (_varOverrideCache && now - _varOverrideCache.ts < VAR_OVERRIDE_TTL_MS) {
    return _varOverrideCache.data;
  }
  try {
    const raw    = await fs.readFile(NOTIFY_VARS_PATH, 'utf8');
    const parsed = JSON.parse(raw) as { vars?: VarOverrideEntry[] };
    const data   = Array.isArray(parsed.vars) ? parsed.vars : [];
    _varOverrideCache = { data, ts: now };
    return data;
  } catch {
    _varOverrideCache = { data: [], ts: now };
    return [];
  }
}

/** Flush the in-process cache — called immediately after dev page saves. */
export function invalidateVarOverrideCache(): void {
  _varOverrideCache = null;
}

/** Validate column/alias name — prevents SQL injection. */
function isSafeIdentifier(name: string): boolean {
  return /^[a-z_][a-z0-9_]{0,62}$/.test(name);
}

// ── Types ─────────────────────────────────────────────────────────────────────

export type NotificationEventType =
  | 'APP_SUBMITTED'
  | 'APP_APPROVED'
  | 'APP_RETURNED'
  | 'APP_REJECTED'
  | 'SETTLEMENT_SUBMITTED'
  | 'SETTLEMENT_APPROVED'
  | 'SETTLEMENT_AMOUNT_ADJUSTED'
  | 'STEP_ACTION_REQUIRED';

// Events where recipient = next pending step's assigned approver
const APPROVER_EVENTS = new Set<NotificationEventType>([
  'APP_SUBMITTED',
  'STEP_ACTION_REQUIRED',
  'SETTLEMENT_SUBMITTED',
]);

interface RecipientRow {
  id:                string;
  email:             string;
  notify_email:      boolean;
  notify_gchat:      boolean;
  gchat_webhook_url: string | null;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

export function renderTemplate(tmpl: string, vars: Record<string, string>): string {
  return tmpl.replace(/\{\{(\w+)\}\}/g, (_, key) => vars[key] ?? '');
}

/* Marker for a link while the HTML is being flattened.
   The final form is Chat's `<url|label>`, which cannot be emitted before the tag
   stripper runs — it is angle-bracketed, so it would be stripped as markup and the
   message would lose its link entirely. That is what 「申請を確認する →」 with nothing
   behind it was. A VISIBLE sentinel rather than control characters: control chars in
   source are invisible to a reader and a formatter can silently eat them.

   Three separate markers, none of which is a regex metacharacter: a `|` separator
   inside a template literal became `\|`, which a template literal reads as a plain
   `|` — so the restore pattern turned into an ALTERNATION and matched the wrong
   half, emitting `<undefined|…>`. Nothing here needs escaping. */
const LINK_MARK  = '@@RINGO_LINK@@';
const LINK_SEP   = '@@RINGO_SEP@@';
const LINK_END   = '@@RINGO_END@@';

/**
 * Assemble the Chat card: headline, body, logo, and the primary link as a button.
 *
 * The link is LIFTED OUT of the body text — Chat renders a button far better than a
 * URL sitting in prose, and leaving it in both places would show it twice. Only the
 * first one moves; a template with several keeps the rest inline.
 *
 * The header lines go too: the card header already says RINGO and 稟議・精算管理
 * システム, so repeating them in the body is the padding that made the message look
 * bloated.
 */
/** Lines that belong to the email's footer, not to the message. */
export function isEmailFooterLine(line: string): boolean {
  if (/(より|から)自動送信/.test(line)) return true;              // このメールは RINGO より自動送信…
  return /^.{0,40}様\s*([｜|].*)?$/.test(line.trim());           // 山田 太郎 様 ｜ 出張 ｜ RNG-… / 様 ｜ ｜
}

/** Exported for the self-check (notificationService.chat.test.ts). */
export { buildChatMessage };

function buildChatMessage(subject: string, bodyHtml: string): GChatMessage {
  const text = htmlToChatText(bodyHtml);

  const linkMatch = /<(https?:[^|>]+)\|([^>]*)>/.exec(text);
  const kept = text.split('\n')
    .filter((l) => l !== 'RINGO' && l !== '稟議・精算管理システム')
    .filter((l) => !linkMatch || !l.includes(linkMatch[0]))
    /* The EMAIL footer has no job in Chat: the card header already says it is RINGO, and
       the 「〇〇 様 ｜ 申請種別 ｜ 申請番号」 line repeats what the body already shows —
       or, for an event that does not fill those variables (リマインド), renders as a bare
       「様 ｜ ｜」. Only what the reader needs stays: headline, sentence, button. */
    .filter((l) => !isEmailFooterLine(l));

  /* Collapse whatever gap the removals left behind. */
  const body = kept
    .reduce<string[]>((acc, l) => {
      if (l === '' && (acc.length === 0 || acc[acc.length - 1] === '')) return acc;
      acc.push(l);
      return acc;
    }, [])
    .join('\n')
    .trim();

  return {
    title:     subject,
    text:      body,
    /* Red mark on transparent: a Chat card is white in light mode and near-black in
       dark mode, so the white email logo would vanish in one of them. */
    logoUrl:   `${env.FRONTEND_ORIGIN}/chat-logo.png`,
    linkUrl:   linkMatch?.[1],
    linkLabel: linkMatch?.[2]?.trim() || undefined,
  };
}

/**
 * Render the email body as a Google Chat message.
 *
 * The old version stripped every tag and squeezed `\n{3,}` — which never matched,
 * because the templates are stored with CRLF, so the blank runs were `\n\r\n\r\n`
 * and survived. That is the "too much spacing" in Chat. It also dropped every <a>,
 * href and all, leaving 「承認画面を開く →」 as dead text with no link anywhere in the
 * message.
 *
 * So: normalise line endings FIRST, turn anchors into Chat's own `<url|label>` link
 * syntax BEFORE tags are stripped, fold each table row into `label: value`, and
 * collapse whitespace per line as well as between lines.
 */
export function htmlToChatText(html: string): string {
  return html
    /* CRLF first — every later collapse depends on runs being pure \n. */
    .replace(/\r\n?/g, '\n')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    /* Anchors -> Chat's `<url|label>`, held as a PLACEHOLDER until the tags are
       gone. Emitting the final syntax here does not survive: it is angle-bracketed,
       so the generic tag stripper below removes it as if it were markup and the
       message loses its link entirely — which is exactly what 「申請を確認する →」
       with nothing behind it was. */
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
      (_m, href: string, label: string) => {
        const text = label.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
        return `${LINK_MARK}${href.trim()}${LINK_SEP}${text}${LINK_END}`;
      })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6])>/gi, '\n')
    /* Tab as the cell separator so a row can be folded into label: value below —
       two spaces could not be told apart from ordinary padding in the HTML. */
    .replace(/<\/td>/gi, '\t')
    .replace(/<\/tr>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    /* Links back, now that nothing else will mistake them for markup. */
    .replace(new RegExp(`${LINK_MARK}(.*?)${LINK_SEP}(.*?)${LINK_END}`, 'g'),
      (_m, href: string, text: string) => (text ? `<${href}|${text}>` : `<${href}>`))
    .split('\n')
    .map((line) => {
      const raw = line.split('\t').map((c) => c.replace(/\s+/g, ' ').trim());
      /* `</td>` always emits a tab, so every row ends with one empty slot. Drop just
         that artifact before judging the row — otherwise a single-cell heading looks
         identical to a label whose value is empty, and gets discarded with it. */
      if (raw.length > 1 && raw[raw.length - 1] === '') raw.pop();
      const cells = raw.filter(Boolean);
      if (cells.length === 0) return '';
      /* A detail row whose VALUE is empty is dropped, not rendered as a bare label.
         Not every event fills every variable — STEP_ACTION_REQUIRED passes step_name,
         APP_APPROVED does not — and an unfilled {{var}} left 「ステップ」 sitting alone
         on a line with nothing after it, which reads as a missing value rather than
         an inapplicable row. Only a row that HAD a value column counts as a row:
         a genuine single-cell line is a heading and is left alone. */
      if (raw.length > 1 && cells.length === 1) return '';
      /* 「申請者 / 田中 太郎」 reads as 「申請者: 田中 太郎」; a single cell is a
         heading or a sentence and is left alone. */
      return cells.length === 1 ? cells[0] : `${cells[0]}: ${cells.slice(1).join(' ')}`;
    })
    /* Whitespace discipline: at most one blank line, none at the edges, and NONE
       between two field rows. The templates put newlines around every <tr>, which
       turned a 7-row detail block into 14 lines of alternating text and gaps — the
       "too much spacing". Headings and sentences keep their breathing room. */
    .reduce<string[]>((acc, line, i, arr) => {
      if (line !== '') { acc.push(line); return acc; }
      if (acc.length === 0 || acc[acc.length - 1] === '') return acc;
      const isField = (t?: string) => !!t && /^[^:：]{1,24}[:：] /.test(t);
      const next = arr.slice(i + 1).find((l) => l !== '');
      if (isField(acc[acc.length - 1]) && isField(next)) return acc;
      acc.push(line);
      return acc;
    }, [])
    .join('\n')
    .trim();
}

async function resolveRecipientIds(
  eventType:     NotificationEventType,
  applicationId: string,
): Promise<string[]> {
  if (APPROVER_EVENTS.has(eventType)) {
    // Only explicitly-assigned approvers — role-based (null approver_id) steps are too broad
    const r = await pool.query<{ approver_id: string }>(
      `SELECT approver_id FROM approval_steps
       WHERE application_id = $1 AND status = 'PENDING' AND approver_id IS NOT NULL
       ORDER BY step_order ASC LIMIT 1`,
      [applicationId],
    );
    return r.rows[0]?.approver_id ? [r.rows[0].approver_id] : [];
  } else {
    const r = await pool.query<{ applicant_id: string }>(
      `SELECT applicant_id FROM applications WHERE id = $1`,
      [applicationId],
    );
    return r.rows[0]?.applicant_id ? [r.rows[0].applicant_id] : [];
  }
}

async function fetchAppContext(applicationId: string): Promise<Record<string, string> | null> {
  try {
    // Build dynamic SELECT columns + JOINs from user-defined resolve configs
    const varOverrides    = await loadVarOverrides();
    const dynamicSelects: string[] = [];
    const dynamicJoins:   string[] = [];
    const joinAdded = new Set<string>();

    for (const v of varOverrides) {
      if (!v.resolve) continue;
      const { source, field, fallback } = v.resolve;
      const src = RESOLVE_SOURCES[source];
      if (!src)                    continue;   // unknown source → skip
      if (!isSafeIdentifier(field)) continue;  // unsafe field → skip
      if (!isSafeIdentifier(v.key)) continue;  // unsafe output key → skip

      if (src.join && !joinAdded.has(source)) {
        dynamicJoins.push(src.join);
        joinAdded.add(source);
      }
      const textExpr = `${src.alias}.${field}::text`;
      const coalesced = fallback !== undefined
        ? `COALESCE(${textExpr}, '${fallback.replace(/'/g, "''")}')`
        : `COALESCE(${textExpr}, '')`;
      dynamicSelects.push(`${coalesced} AS "${v.key}"`);
    }

    const r = await pool.query(
      `SELECT
         u.full_name                                     AS applicant_name,
         COALESCE(a.application_number, '未発行')        AS application_number,
         COALESCE(ft.title_ja, ft.title, '—')           AS template_name,
         COALESCE(d.name, '—')                          AS department_name
         ${dynamicSelects.length ? ',\n         ' + dynamicSelects.join(',\n         ') : ''}
       FROM applications a
       JOIN users u           ON u.id  = a.applicant_id
       JOIN form_templates ft ON ft.id = a.template_id
       LEFT JOIN departments d ON d.id = u.department_id
       ${dynamicJoins.join('\n       ')}
       WHERE a.id = $1`,
      [applicationId],
    );
    if (r.rows.length === 0) return null;
    return {
      ...(r.rows[0] as Record<string, string>),
      app_url: `${env.FRONTEND_ORIGIN}/applications/${applicationId}`,
      /* The RINGO mark for the email header — white line art on transparent, so it
         reads on the red bar. A public static asset, because an email client fetches
         it as an anonymous third party: anything behind auth renders as a broken
         image. Chat strips <img>, so there the header is just the wordmark. */
      logo_url: `${env.FRONTEND_ORIGIN}/email-logo.png`,
    };
  } catch (err) {
    console.error('[notify] fetchAppContext failed:', err);
    return null;
  }
}

export interface StepRow {
  step_order: number;
  status:     string;
  label:      string;
  /** 'APPROVE' gates the application; 'CONFIRM' is an acknowledgment that never does. */
  action_type: string | null;
  /** Phase group: 'RINGI' | 'SETTLEMENT' (NULL on very old rows = RINGI). */
  stage:       string | null;
  approver_name: string | null;
}

async function fetchRouteProgress(applicationId: string): Promise<Record<string, string>> {
  try {
    /* THE PHASE THIS IS ABOUT, derived from the steps themselves.

       The query was hardcoded to `stage = 'RINGI'`, so a settlement notification
       described the 稟議 route: 精算1/2/3 were invisible and the figure counted
       approvals that had finished weeks earlier.

       Derived rather than read from a column: `applications` has no current_stage —
       the API computes it — and querying one would have thrown straight into the
       catch below, which returns {} and would have silently emptied EVERY progress
       variable in the message. The phase is the one holding the step being waited
       on, or the furthest stage reached once nothing is pending. */
    const r = await pool.query<StepRow>(
      /* action_type is the other half of the fix. 精算管理 and 確認必須 are
         acknowledge-only: they never block, and they can sit WAITING long after the
         phase is approved. Counting them made 「ステップ 3 / 4」 out of a route with
         three approvals and one circulation — a number that could never reach 4/4 and
         that overstated what was still owed. The count is of steps that GATE the
         application; the acks are reported separately below. */
      `SELECT s.step_order, s.status, s.label, s.action_type, s.stage,
              u.full_name AS approver_name
       FROM approval_steps s
       LEFT JOIN users u ON u.id = s.approver_id
       WHERE s.application_id = $1
         AND s.status != 'CANCELLED'
       ORDER BY s.step_order ASC`,
      [applicationId],
    );
    return summarizeRouteProgress(r.rows);
  } catch (err) {
    console.error('[notify] fetchRouteProgress failed:', err);
    return {};
  }
}

/**
 * The progress figures, as a pure function of the step rows.
 *
 * Split out so it can be checked without a database — see
 * notificationProgress.test.ts. The query above is the only part that needs one.
 */
export function summarizeRouteProgress(rows: StepRow[]): Record<string, string> {
    if (rows.length === 0) return {};

    /* SETTLEMENT sorts after RINGI, which is also the order they run in. */
    const stageOf = (s: StepRow): string => s.stage ?? 'RINGI';
    const pendingAnywhere = rows.find((s) => s.status === 'PENDING');
    const stage = pendingAnywhere
      ? stageOf(pendingAnywhere)
      : (rows.some((s) => stageOf(s) === 'SETTLEMENT') ? 'SETTLEMENT' : 'RINGI');

    const all = rows.filter((s) => stageOf(s) === stage);
    if (all.length === 0) return {};

    // Latest round only (highest floor(step_order/100))
    const maxRound    = Math.max(...all.map((s) => Math.floor(s.step_order / 100)));
    const round       = all.filter((s) => Math.floor(s.step_order / 100) === maxRound);
    const latest      = round.filter((s) => s.action_type !== 'CONFIRM');
    const acks        = round.filter((s) => s.action_type === 'CONFIRM');
    const total       = latest.length;
    const doneCount   = latest.filter((s) => s.status === 'APPROVED').length;
    /* The step actually being waited on — a pending ACK is not blocking anything, so
       a blocking step is preferred when both exist. */
    const pendingStep = latest.find((s) => s.status === 'PENDING')
                     ?? acks.find((s) => s.status === 'PENDING');

    // Unicode dot string: ● done, ◎ current/pending, ○ waiting, ✗ returned.
    // Same set as the count — an ack dot in here would not match the "x / y".
    const dots = latest
      .map((s) =>
        s.status === 'APPROVED'                               ? '●' :
        s.status === 'PENDING'                               ? '◎' :
        s.status === 'RETURNED' || s.status === 'REJECTED'  ? '✗' :
        '○',
      )
      .join('');

    const remaining = Math.max(0, total - doneCount);
    return {
      route_progress:          `ステップ ${doneCount} / ${total}`,
      route_dots:              dots,
      /* Clamped: with every step approved this was total + 1 — 「4 / 3」. */
      route_step_number:       String(Math.min(doneCount + 1, total)),
      route_total_steps:       String(total),
      route_remaining:         String(remaining),
      /* Acks are stated, never folded into the approval count. */
      route_ack_pending:       String(acks.filter((s) => s.status !== 'APPROVED').length),
      route_phase:             stage === 'SETTLEMENT' ? '精算' : '稟議',
      current_step:            pendingStep?.label          ?? '',
      current_step_approver:   pendingStep?.approver_name  ?? '',
    };
}

async function fetchRecipients(userIds: string[]): Promise<RecipientRow[]> {
  if (userIds.length === 0) return [];
  try {
    const r = await pool.query<RecipientRow>(
      `SELECT id, email, notify_email, notify_gchat, gchat_webhook_url
       FROM users
       WHERE id = ANY($1::uuid[]) AND is_active = TRUE AND deleted_at IS NULL`,
      [userIds],
    );
    return r.rows;
  } catch (err) {
    console.error('[notify] fetchRecipients failed:', err);
    return [];
  }
}

async function resolveActorName(actorId: string): Promise<string> {
  try {
    const r = await pool.query<{ full_name: string }>(
      `SELECT full_name FROM users WHERE id = $1`,
      [actorId],
    );
    return r.rows[0]?.full_name ?? '';
  } catch { return ''; }
}

// ── Public API ─────────────────────────────────────────────────────────────────

/**
 * Send one template to one user, through that user's own channels (notify_email /
 * notify_gchat). Not tied to an application — used by the 未処理リマインド digest
 * (services/reminders.ts). Awaited by its caller, but never throws.
 */
export async function sendTemplateToUser(
  eventType: string,
  userId:    string,
  vars:      Record<string, string>,
): Promise<'sent' | 'inactive' | 'no-channel' | 'failed'> {
  try {
    const template = await getNotificationTemplate(eventType);
    if (!template || !template.is_active) return 'inactive';
    const [r] = await fetchRecipients([userId]);
    if (!r) return 'no-channel';

    const allVars = {
      date: new Date().toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric' }),
      logo_url: `${env.FRONTEND_ORIGIN}/email-logo.png`,
      ...vars,
    };
    const subject = renderTemplate(template.subject, allVars);
    const body    = renderTemplate(template.body_html, allVars);

    const dispatches: Promise<void>[] = [];
    if (r.notify_email) dispatches.push(sendEmail(r.email, subject, body));
    if (r.notify_gchat && r.gchat_webhook_url) dispatches.push(sendGChat(r.gchat_webhook_url, buildChatMessage(subject, body)));
    if (dispatches.length === 0) return 'no-channel';
    const results = await Promise.allSettled(dispatches);
    return results.some((x) => x.status === 'fulfilled') ? 'sent' : 'failed';
  } catch (err) {
    console.error(`[notify] sendTemplateToUser ${eventType} → ${userId} failed:`, err);
    return 'failed';
  }
}

/**
 * Fire-and-forget notification dispatch.
 * Call WITHOUT await — never blocks the approval flow.
 *
 * extraVars special keys:
 *   actor_id  → resolved to actor_name via DB lookup
 *   comment   → shown in return/reject templates
 *   step_name → current step label
 */
export function notifyApplicationEvent(
  eventType:     NotificationEventType,
  applicationId: string,
  extraVars:     Record<string, string> = {},
): void {
  _dispatch(eventType, applicationId, extraVars).catch((err) => {
    console.error(`[notify] unhandled error ${eventType}/${applicationId}:`, err);
  });
}

async function _dispatch(
  eventType:     NotificationEventType,
  applicationId: string,
  extraVars:     Record<string, string>,
): Promise<void> {
  console.info(`[notify] ▶ ${eventType} app=${applicationId}`);

  const [recipientIds, template, appCtx, routeProgress] = await Promise.all([
    resolveRecipientIds(eventType, applicationId),
    getNotificationTemplate(eventType),
    fetchAppContext(applicationId),
    fetchRouteProgress(applicationId),
  ]);

  if (!template || !template.is_active) {
    console.warn(`[notify] ✗ SKIP — template missing or inactive for ${eventType}`); return;
  }
  if (!appCtx) {
    console.warn(`[notify] ✗ SKIP — fetchAppContext returned null (app not found?) for ${applicationId}`); return;
  }
  if (recipientIds.length === 0) {
    console.warn(`[notify] ✗ SKIP — no recipients for ${eventType}/${applicationId}. For APP_SUBMITTED: step must have approver_id set (not role-based)`); return;
  }
  console.info(`[notify] recipients=${recipientIds.join(',')}`);

  let actorName = extraVars.actor_name ?? '';
  if (!actorName && extraVars.actor_id) {
    actorName = await resolveActorName(extraVars.actor_id);
  }

  const vars: Record<string, string> = {
    ...appCtx,
    ...routeProgress,
    actor_name: actorName,
    comment:    extraVars.comment   ?? '',
    // Fall back to the live pending-step label so STEP_ACTION_REQUIRED emails
    // (which don't pass step_name explicitly) still fill the ステップ row.
    step_name:  extraVars.step_name ?? routeProgress.current_step ?? '',
    date:       new Date().toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric' }),
    ...extraVars,
  };

  const renderedSubject  = renderTemplate(template.subject,   vars);
  const renderedBodyHtml = renderTemplate(template.body_html, vars);

  const recipients = await fetchRecipients(recipientIds);
  if (recipients.length === 0) return;

  /* Built once for all recipients — the body is identical and flattening it walks
     the whole template. */
  const chatMessage = buildChatMessage(renderedSubject, renderedBodyHtml);

  const dispatches: Promise<void>[] = [];
  for (const r of recipients) {
    if (r.notify_email) {
      console.info(`[notify] → email to ${r.email}`);
      dispatches.push(sendEmail(r.email, renderedSubject, renderedBodyHtml));
    } else {
      console.info(`[notify] ⊘ email skipped for ${r.email} (notify_email=false)`);
    }
    if (r.notify_gchat && r.gchat_webhook_url) {
      console.info(`[notify] → gchat webhook for ${r.email}`);
      dispatches.push(sendGChat(r.gchat_webhook_url, chatMessage));
    } else if (r.notify_gchat && !r.gchat_webhook_url) {
      console.info(`[notify] ⊘ gchat skipped for ${r.email} (no webhook URL saved)`);
    }
  }

  await Promise.allSettled(dispatches);
  console.info(`[notify] ✓ ${eventType} dispatched ${dispatches.length} message(s)`);
}
