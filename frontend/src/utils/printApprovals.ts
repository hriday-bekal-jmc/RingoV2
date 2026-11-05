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
