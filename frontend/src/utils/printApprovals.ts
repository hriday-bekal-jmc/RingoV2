/**
 * PDF 承認欄 — which steps a printed application shows.
 *
 * 「承認経路は最終承認分のみ（差し戻し内容は記載しない）」「承認者と承認日時のみ」:
 *   · per phase (RINGI / SETTLEMENT), the LATEST round only — a returned round is
 *     history, not the approval the document stands on;
 *   · only steps that were actually decided (APPROVED, which is also what an
 *     acknowledgment 確認 is stored as, or the REJECTED step that ended it) — no empty
 *     boxes for who is still owed;
 *   · who ACTED, not who was assigned (a 代理 / 管理者代行 is marked, never hidden).
 * Comments are never part of a box — the one reason that IS printed (却下理由 /
 * 取り消し理由) belongs to the 決裁結果, see finalDecision below.
 */
import { roundOf } from './timelineRounds';

export interface PrintStep {
  step_order: number;
  stage: string;
  label: string;
  status: string;
  action_type?: string | null;
  approver_name: string | null;
  actor_name?: string | null;
  actor_department?: string | null;
  acted_as?: string | null;
  acted_at: string | null;
  comment?: string | null;
}

export interface PrintBox {
  key:        string;
  label:      string;
  name:       string;
  department: string | null;
  at:         string | null;
  /** 確認-only step (精算管理 / 確認必須). */
  ack:        boolean;
  /** Someone other than the assigned approver acted (代理 / 管理者代行 / 全社承認). */
  override:   string | null;
  /** The step that rejected the application — stamped 却下, not 承認. */
  rejected:   boolean;
}

/** A step's name; old rows can have none — never print a blank box header. */
const stepLabel = (s: PrintStep) => s.label?.trim() || `ステップ${s.step_order % 100}`;

export function printApprovals(steps: PrintStep[], stage: 'RINGI' | 'SETTLEMENT'): PrintBox[] {
  const mine = steps.filter((s) => s.stage === stage);
  if (mine.length === 0) return [];
  const last = Math.max(...mine.map((s) => roundOf(s.step_order)));
  return mine
    .filter((s) => roundOf(s.step_order) === last && (s.status === 'APPROVED' || s.status === 'REJECTED'))
    .sort((a, b) => a.step_order - b.step_order)
    .map((s) => ({
      key:        `${s.stage}-${s.step_order}`,
      label:      stepLabel(s),
      name:       s.actor_name ?? s.approver_name ?? '—',
      department: s.actor_department ?? null,
      at:         s.acted_at,
      ack:        s.action_type === 'CONFIRM',
      override:   s.acted_as && s.acted_as !== 'SELF' ? s.acted_as : null,
      rejected:   s.status === 'REJECTED',
    }));
}

/**
 * PDF 決裁結果 — how the application ENDED, in one box: 「承認だけでなく、最終決裁の内容
 * （却下した人・日時など）もPDFで確認できるようにする」.
 * Final outcome only — 「差し戻しの途中の情報はいらないが最終の情報は必要」 — so a returned
 * round never appears, and an application still in progress (申請中 / 差し戻し / 精算待ち)
 * has no decision yet → null, no box.
 */
export type DecisionKind = 'REJECTED' | 'CANCELLED' | 'APPROVED' | 'SETTLEMENT_APPROVED' | 'COMPLETED';
export interface FinalDecision {
  kind:     DecisionKind;
  /** Who decided (the actor, not the assignee). Null when nobody is on record. */
  by:       string | null;
  /** The route step that decided (承認3, 精算1 …). */
  step:     string | null;
  stage:    'RINGI' | 'SETTLEMENT' | null;
  at:       string | null;
  override: string | null;
  /** 却下理由 / 取り消し理由 / 未精算完了の理由 — the one comment the PDF prints. */
  reason:   string | null;
  transfer_date: string | null;
  /** 未精算のまま完了. */
  waived:   boolean;
}
export interface DecisionApp {
  status: string;
  steps: PrintStep[];
  completed_at?: string | null;
  transfer_date?: string | null;
  cancelled_at?: string | null;
  cancel_reason?: string | null;
  cancelled_by_name?: string | null;
  settlement_waived_at?: string | null;
  settlement_waive_reason?: string | null;
  settlement_waived_by_name?: string | null;
}

const asStage = (s: string): FinalDecision['stage'] => (s === 'RINGI' || s === 'SETTLEMENT' ? s : null);
const fromStep = (s: PrintStep | undefined) => ({
  by:       s ? s.actor_name ?? s.approver_name ?? null : null,
  step:     s ? stepLabel(s) : null,
  stage:    s ? asStage(s.stage) : null,
  at:       s?.acted_at ?? null,
  override: s?.acted_as && s.acted_as !== 'SELF' ? s.acted_as : null,
});
/** The last real approval (not a 確認) of a phase's latest round. */
function lastApproval(steps: PrintStep[], stage: 'RINGI' | 'SETTLEMENT'): PrintStep | undefined {
  const mine = steps.filter((s) => s.stage === stage);
  if (mine.length === 0) return undefined;
  const last = Math.max(...mine.map((s) => roundOf(s.step_order)));
  return mine
    .filter((s) => roundOf(s.step_order) === last && s.status === 'APPROVED' && s.action_type !== 'CONFIRM')
    .sort((a, b) => b.step_order - a.step_order)[0];
}
const text = (v: string | null | undefined) => v?.trim() || null;

export function finalDecision(app: DecisionApp): FinalDecision | null {
  const none = { reason: null, transfer_date: null, waived: false };
  const nobody = { by: null, step: null, stage: null, at: null, override: null };
  const steps = app.steps ?? [];
  switch (app.status) {
    case 'REJECTED': {
      /* The newest REJECTED step is the one that ended it (step_order grows each round). */
      const s = steps.filter((x) => x.status === 'REJECTED').sort((a, b) => b.step_order - a.step_order)[0];
      return { ...none, kind: 'REJECTED', ...fromStep(s), reason: text(s?.comment) };
    }
    case 'CANCELLED':
      return { ...none, ...nobody, kind: 'CANCELLED', by: app.cancelled_by_name ?? null,
               at: app.cancelled_at ?? null, reason: text(app.cancel_reason) };
    case 'APPROVED':
      return { ...none, kind: 'APPROVED', ...fromStep(lastApproval(steps, 'RINGI')) };
    case 'SETTLEMENT_APPROVED':
      return { ...none, kind: 'SETTLEMENT_APPROVED', ...fromStep(lastApproval(steps, 'SETTLEMENT')) };
    case 'COMPLETED': {
      if (app.settlement_waived_at) {
        return { ...none, ...nobody, kind: 'COMPLETED', waived: true, by: app.settlement_waived_by_name ?? null,
                 at: app.settlement_waived_at, reason: text(app.settlement_waive_reason) };
      }
      const s = lastApproval(steps, 'SETTLEMENT') ?? lastApproval(steps, 'RINGI');
      return { ...none, kind: 'COMPLETED', ...fromStep(s), at: app.completed_at ?? s?.acted_at ?? null,
               transfer_date: app.transfer_date ?? null };
    }
    default:
      return null;
  }
}

/** The text inside a 印鑑: the surname — the part before the first space, else the first
 *  two characters (names are often stored without a space: 古澤由理子 → 古澤). */
export function sealName(name: string | null | undefined): string {
  const n = (name ?? '').trim();
  if (!n) return '—';
  const first = n.split(/[\s　]+/)[0];
  return first !== n ? first : Array.from(n).slice(0, 2).join('');
}

export interface PrintFile { id: string; original_name: string; file_size: number | null; receipt_no?: string | null }
export interface Attachment {
  no: number; id: string; field: string; name: string | null; size: number | null;
  /** 領収書番号 (migration 143), when the file is a numbered receipt. */
  receipt_no?: string | null;
}

const FILE_ID = /\/api\/files\/([0-9a-f-]{36})/gi;

/**
 * 添付ファイル一覧 — every file this record references, in form order.
 * Top-level fields in schema order (field_groups opened); a repeat row's files are
 * labelled via rowLabel (「領収書 2行目」). A file referenced twice is listed once,
 * where first seen. An id with no metadata row is still listed, name null.
 */
export function collectAttachments(
  fields: any[] | null | undefined,
  data: Record<string, any> | null | undefined,
  files: PrintFile[] | null | undefined,
  label: (f: any) => string,
  rowLabel: (groupLabel: string, row: number) => string,
): Attachment[] {
  const byId = new Map((files ?? []).map((f) => [f.id.toLowerCase(), f]));
  const out: Attachment[] = [];
  const seen = new Set<string>();
  const add = (where: string, value: unknown) => {
    for (const m of JSON.stringify(value ?? '').matchAll(FILE_ID)) {
      const id = m[1].toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      const f = byId.get(id);
      out.push({ no: out.length + 1, id, field: where, name: f?.original_name ?? null, size: f?.file_size ?? null,
                 receipt_no: f?.receipt_no ?? null });
    }
  };
  const walk = (list: any[]) => {
    for (const f of list) {
      if (f?.type === 'field_group') { walk(f.fields ?? []); continue; }
      const v = data?.[f?.name];
      if (f?.type === 'repeat_group' && Array.isArray(v)) {
        v.forEach((row, i) => add(rowLabel(label(f), i + 1), row));
      } else {
        add(label(f), v);
      }
    }
  };
  walk(fields ?? []);
  return out;
}
