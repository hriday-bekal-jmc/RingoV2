/**
 * 外出届 model self-check:  npx tsx src/components/forms/outing/outingModel.test.ts
 */
import assert from 'node:assert/strict';
import {
  blankOuting, insertVisit, removeVisit, syncSegments, autoReturn, reversedLeg,
  legFare, outingTotal, totals, category, needsSpecialConfirm, problems, dayLabel,
  upgradeLeg, isSpecialLeg,
  type Leg, type OutingData,
} from './outingModel';
import { legProblems } from '../transit/transitModel';
import fixture from '../../../../../backend/src/services/customForms/outing.fixture.json';

const leg = (p: Partial<Leg>): Leg => ({ id: 'x', mode: 'train', from: 'A', to: 'B', fare: 240, pass: { use: 'none' }, ...p });

// segments always = visits + 1
let o = blankOuting();
assert.equal(o.segments.length, 2);
o = insertVisit(o, 0);
assert.equal(o.visits.length, 2); assert.equal(o.segments.length, 3);
o = removeVisit(o, 1);
assert.equal(o.visits.length, 1); assert.equal(o.segments.length, 2);
assert.equal(removeVisit(o, 0).visits.length, 1, 'last visit cannot be removed');
assert.equal(syncSegments({ ...o, segments: [] }).segments.length, 2);

// money: 定期 全区間 is free — unless 新幹線・特急 is on top; partial uses the typed fare
assert.equal(legFare(leg({ pass: { use: 'all' } })), 0);
assert.equal(legFare(leg({ pass: { use: 'all' }, shinkansen: true, fare: 3000 })), 3000, '新幹線 charge is never covered');
assert.equal(legFare(leg({ pass: { use: 'partial', from: 'A', to: 'C' }, fare: 120 })), 120);
assert.equal(legFare(leg({ mode: 'other', pass: { use: 'all' }, fare: 900 })), 900, 'その他 has no pass → fare counts');
assert.equal(legFare(leg({ fare: '' })), 0);

// old 11-mode drafts open as 5 modes + flags
assert.deepEqual([upgradeLeg(leg({ mode: 'shinkansen' as never })).mode, upgradeLeg(leg({ mode: 'shinkansen' as never })).shinkansen], ['train', true]);
assert.equal(upgradeLeg(leg({ mode: 'company_car' as never })).mode, 'car');
assert.equal(upgradeLeg(leg({ mode: 'taxi' as never })).mode, 'other');

// その他 needs only its 内容; 車 + 高速 needs both ICs; mode must be chosen at 精算
assert.deepEqual(legProblems(leg({ mode: 'other', from: 'タクシー', to: '' }), 'settlement', { evidence_required: false }), []);
assert.deepEqual(legProblems(leg({ mode: 'car', highway: true }), 'settlement', { evidence_required: false }), ['ic']);
assert.ok(legProblems(leg({ mode: '' }), 'settlement').includes('mode_missing'));
assert.deepEqual(legProblems(leg({ mode: '' }), 'ringi'), [], 'mode is optional at 申請');
assert.ok(isSpecialLeg(leg({ express: true })) && isSpecialLeg(leg({ mode: 'airplane' })) && !isSpecialLeg(leg({})));

// 区分
assert.equal(category({ ...o, start: { kind: 'home' } }, false), '直行');
assert.equal(category({ ...o, end: { kind: 'home' } }, false), '直帰');
assert.equal(category({ ...o, start: { kind: 'home' }, end: { kind: 'home' } }, false), '直行・直帰');
assert.equal(category(o, false), '会社発着');

// reverse + auto return
const r = reversedLeg(leg({ from: '天王寺', to: '新大阪', pass: { use: 'partial', from: '天王寺', to: '梅田' } }));
assert.equal(r.from, '新大阪'); assert.equal(r.to, '天王寺'); assert.equal(r.pass.from, '梅田');
o.segments[0].legs = [leg({ from: '梅田', to: 'B駅' }), leg({ mode: 'bus', from: 'B駅', to: 'B社前' })];
const back = autoReturn(o).segments[1].legs;
assert.deepEqual(back.map((l) => [l.mode, l.from, l.to]), [['bus', 'B社前', 'B駅'], ['train', 'B駅', '梅田']]);
o.segments[1].legs = back;
assert.equal(outingTotal(o), 960);
assert.equal(outingTotal({ ...o, other_cost: 500 }), 1460, 'その他費用 counts');

// totals: 日当 only at 精算, at the rate of THAT date
const data: OutingData = { v: 1, days: [
  { id: 'd1', date: '2026-11-20', allowance_days: 1, outings: [o] },
  { id: 'd2', date: '2026-11-24', allowance_days: 0.5, outings: [o] },
] };
const rate = (d: string) => (d < '2026-11-21' ? 2000 : 2200);
assert.deepEqual(totals(data, 'ringi', rate).grand, 1920);
assert.deepEqual(totals(data, 'settlement', rate).grand, 1920 + 2000 + 1100);

// 申請 confirmation trigger
assert.equal(needsSpecialConfirm(data), false);
o.segments[1].legs = [];
assert.equal(needsSpecialConfirm(data), true, 'segment with no route');
o.segments[1].legs = [leg({ shinkansen: true })];
assert.equal(needsSpecialConfirm(data), true, '新幹線 needs approval');
o.segments[1].legs = [leg({ mode: 'car', highway: true })];
assert.equal(needsSpecialConfirm(data), true, '高速道路');

// checks: visits always; route / fare / evidence only at 精算
o.visits[0] = { id: 'v', name: '', purpose: '' };
assert.ok(problems(data, 'ringi').some((p) => p.path.endsWith('visits[1].name')));
assert.ok(!problems(data, 'ringi').some((p) => p.path.endsWith('.fare')));
o.segments[1].legs = [leg({ fare: '' })];
assert.ok(problems(data, 'settlement').some((p) => p.path.endsWith('.fare')));
assert.ok(problems({ ...data, days: [data.days[0], { ...data.days[0], id: 'd3' }] }, 'ringi').some((p) => p.ja.includes('重複')));

assert.equal(dayLabel('2026-11-20', false), '11月20日（金）');
console.log('outingModel: ok');

// Same fixture the SERVER prices (backend customForms/outing.test.ts) — totals cannot drift.
{
  const t = totals(fixture.data as unknown as OutingData, 'settlement', (d) => (d >= '2026-11-21' ? 2200 : 2000));
  assert.deepEqual(t.days.map(({ transport, allowance, total }) => ({ transport, allowance, total })), fixture.expect.days);
  assert.deepEqual([t.transport, t.allowance, t.grand], [fixture.expect.transport, fixture.expect.allowance, fixture.expect.grand]);
}
console.log('outing fixture ok');
