/**
 * Self-check: PDF 承認欄 step selection.
 * Run: npx tsx src/utils/printApprovals.test.ts   (exits non-zero on failure)
 */
import { printApprovals, sealName, collectAttachments, type PrintStep } from './printApprovals';

const eq = (a: unknown, b: unknown, msg: string) => {
  const [x, y] = [JSON.stringify(a), JSON.stringify(b)];
  if (x !== y) throw new Error(`${msg}\n  actual:   ${x}\n  expected: ${y}`);
};
const st = (o: Partial<PrintStep> & { step_order: number }): PrintStep => ({
  stage: 'RINGI', label: `承認${o.step_order % 100}`, status: 'APPROVED',
  approver_name: 'A', acted_at: '2026-10-07T01:00:00Z', ...o,
});

/* Round 1 approved 1 step then was RETURNED at step 2; round 2 is the real approval. */
const steps: PrintStep[] = [
  st({ step_order: 101, approver_name: '内木' }),
  st({ step_order: 102, status: 'RETURNED', approver_name: '柳本' }),
  st({ step_order: 201, approver_name: '内木' }),
  st({ step_order: 202, approver_name: '柳本', actor_name: '藤原', acted_as: 'ADMIN' }),
  st({ step_order: 203, status: 'PENDING', approver_name: '古澤' }),
  st({ step_order: 204, action_type: 'CONFIRM', label: '確認必須1', approver_name: '南部' }),
  st({ step_order: 205, stage: 'SETTLEMENT', approver_name: '土居' }),
];

const r = printApprovals(steps, 'RINGI');
eq(r.map((b) => b.key), ['RINGI-201', 'RINGI-202', 'RINGI-204'], '最終ラウンドの承認済のみ（差し戻し回・未承認は出さない）');
eq(r[1].name, '藤原', '実際に操作した人を表示');
eq(r[1].override, 'ADMIN', '管理者代行は印を付ける');
eq(r[0].override, null, '本人承認は印なし');
eq(r[2].ack, true, '確認ステップは確認として');
eq(printApprovals(steps, 'SETTLEMENT').map((b) => b.name), ['土居'], 'フェーズごとに分ける');
eq(printApprovals([], 'RINGI'), [], '空でも落ちない');
/* 印鑑の文字 */
eq(sealName('藤原 志帆'), '藤原', '空白の前が姓');
eq(sealName('古澤由理子'), '古澤', '空白なしは先頭2文字');
eq(sealName('H. Bekal'), 'H.', '英字名も空白の前');
eq(sealName(''), '—', '空は—');

/* 添付ファイル一覧: form order, repeat rows labelled, duplicates once, unknown id kept */
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const C = '33333333-3333-3333-3333-333333333333';
const att = collectAttachments(
  [
    { name: 'g', type: 'field_group', fields: [{ name: 'quote', label: '見積書', type: 'file' }] },
    { name: 'receipts', label: '領収書', type: 'repeat_group' },
  ],
  { quote: `/api/files/${A}`, receipts: [{ f: `/api/files/${B}` }, { f: `/api/files/${A},/api/files/${C}` }] },
  [{ id: A, original_name: 'mitsumori.pdf', file_size: 1000 }, { id: B, original_name: 'r1.jpg', file_size: 2000 }],
  (f) => f.label, (g, r) => `${g} ${r}行目`,
);
eq(att.map((a) => `${a.no}:${a.field}:${a.name}`),
  ['1:見積書:mitsumori.pdf', '2:領収書 1行目:r1.jpg', '3:領収書 2行目:null'], '順序・行ラベル・重複除外');
console.log('printApprovals: all checks passed');
