/**
 * PDF 承認欄 — which steps a printed application shows.
 *
 * 「承認経路は最終承認分のみ（差し戻し内容は記載しない）」「承認者と承認日時のみ」:
 *   · per phase (RINGI / SETTLEMENT), the LATEST round only — a returned round is
 *     history, not the approval the document stands on;
 *   · only steps that were actually completed (APPROVED, which is also what an
 *     acknowledgment 確認 is stored as) — no empty boxes for who is still owed;
 *   · who ACTED, not who was assigned (a 代理 / 管理者代行 is marked, never hidden).
 * Comments are never part of the result.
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
}

export function printApprovals(steps: PrintStep[], stage: 'RINGI' | 'SETTLEMENT'): PrintBox[] {
  const mine = steps.filter((s) => s.stage === stage);
  if (mine.length === 0) return [];
  const last = Math.max(...mine.map((s) => roundOf(s.step_order)));
  return mine
    .filter((s) => roundOf(s.step_order) === last && s.status === 'APPROVED')
    .sort((a, b) => a.step_order - b.step_order)
    .map((s) => ({
      key:        `${s.stage}-${s.step_order}`,
      label:      s.label,
      name:       s.actor_name ?? s.approver_name ?? '—',
      department: s.actor_department ?? null,
      at:         s.acted_at,
      ack:        s.action_type === 'CONFIRM',
      override:   s.acted_as && s.acted_as !== 'SELF' ? s.acted_as : null,
    }));
}
