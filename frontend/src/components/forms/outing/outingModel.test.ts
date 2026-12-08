/**
 * 外出届 model self-check:  npx tsx src/components/forms/outing/outingModel.test.ts
 */
import assert from 'node:assert/strict';
import { toCompanions, companionNames } from './outingModel';
import {
  blankOuting, insertVisit, removeVisit, syncSegments, autoReturn, reversedLeg, clonedLeg, clearedLeg, clonedOuting, isBlankOuting, withOuting,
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
// 直帰 ticked by hand while the claimed route ends at 会社 (定期 covers 会社⇄自宅)
assert.equal(category({ ...o, start: { kind: 'office' }, end: { kind: 'office' }, direct_end: true }, false), '直帰');
assert.equal(category({ ...o, start: { kind: 'office' }, end: { kind: 'office' }, direct_start: true }, false), '直行');
assert.equal(category({ ...o, start: { kind: 'office' }, end: { kind: 'office' }, direct_start: true, direct_end: true }, false), '直行・直帰');
assert.equal(category({ ...o, start: { kind: 'office' }, end: { kind: 'office' } }, false), '会社発着');
assert.equal(category({ ...o, start: { kind: 'other', name: '新大阪駅' }, end: { kind: 'office' }, direct_start: true }, false), '直行');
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

// ── 証左 is never copied (逆方向 / 複製 / 帰路 / 外出コピー); クリア empties in place ──
{
  const src = leg({ from: '天王寺', to: '新大阪', fare: 240, evidence: '/api/files/abc' });
  assert.equal(reversedLeg(src).evidence, undefined, '逆方向 must not copy 証左');
  assert.equal(reversedLeg(src).fare, 240, '逆方向 keeps the amount');
  assert.equal(clonedLeg(src).evidence, undefined, '複製 must not copy 証左');
  const o = blankOuting();
  o.segments[0].legs = [src];
  o.segments[1].legs = [];
  assert.ok(autoReturn(o).segments[1].legs.every((l) => l.evidence === undefined), '帰路 must not copy 証左');
  assert.ok(clonedOuting(o).segments[0].legs.every((l) => l.evidence === undefined), '外出コピー must not copy 証左');
  // 別の日にコピー: an untouched blank 外出 is replaced, anything entered is kept
  assert.ok(isBlankOuting(blankOuting()), 'fresh 外出 is blank');
  const typed = blankOuting(); typed.visits[0].name = 'X社';
  const leggy = blankOuting(); leggy.segments[0].legs[0].mode = 'train';
  assert.ok(!isBlankOuting(typed) && !isBlankOuting(leggy), 'any input = not blank');
  assert.equal(withOuting([blankOuting()], o).length, 1, 'blank target dropped');
  assert.equal(withOuting([typed, blankOuting(), leggy], o).length, 3, 'entered kept, blank dropped, copy added');
  assert.equal(withOuting([typed], o)[0], typed, 'existing 外出 untouched');
  assert.equal(src.evidence, '/api/files/abc', 'the original keeps its 証左');
  const c = clearedLeg(src);
  assert.equal(c.id, src.id, 'クリア keeps the id (stays open)');
  assert.ok(c.from === '' && c.to === '' && c.fare === '' && c.mode === '' && c.evidence === undefined, 'クリア empties it');
}
console.log('evidence/clear checks ok');

// ── 申請／精算の差分 (outingDiff) ──
{
  const { outingDiff } = await import('./outingDiff');
  const base = (): OutingData => {
    const o1 = blankOuting();
    o1.visits[0] = { ...o1.visits[0], name: 'A市役所', purpose: '打合せ' };
    o1.segments[0].legs = [leg({ id: 'L1', from: '天王寺', to: '新大阪', fare: 240 })];
    o1.segments[1].legs = [leg({ id: 'L2', from: '新大阪', to: '天王寺', fare: '' })];
    return { v: 1, days: [{ id: 'D1', date: '2026-11-20', outings: [o1] }] };
  };
  const ringi = base();
  const seeded = () => structuredClone(ringi);          // = seedOutingSettlement (ids kept)

  let s = seeded();
  let df = outingDiff(ringi, s);
  assert.equal(df.changed + df.added + df.removed.length, 0, 'unchanged copy → no marks');

  s = seeded(); s.days[0].outings[0].segments[1].legs[0].fare = 240;
  assert.equal(outingDiff(ringi, s).changed, 0, 'filling a blank 申請 amount is not a change');

  s = seeded(); s.days[0].outings[0].segments[0].legs[0].fare = 300;
  df = outingDiff(ringi, s);
  assert.equal(df.legs.get('L1')?.mark, 'changed');
  assert.equal(df.legs.get('L1')?.was?.fare, '240円');

  s = seeded(); s.days[0].outings[0].segments[0].legs[0].to = '梅田';
  assert.equal(outingDiff(ringi, s).legs.get('L1')?.was?.route, '天王寺 → 新大阪', 'route change shows the 稟議 route');

  s = seeded(); s.days.push({ ...structuredClone(ringi.days[0]), id: 'D2', date: '2026-11-21' });
  df = outingDiff(ringi, s);
  assert.equal(df.days.get('D2')?.mark, 'new', 'added 外出日 is 新規');
  assert.equal(df.added, 1, 'a new day counts once, not once per leg inside it');

  s = seeded(); s.days[0].outings.push({ ...blankOuting(), id: 'O2' });
  assert.equal(outingDiff(ringi, s).outings.get('O2')?.mark, 'new', 'added 外出 is 新規');

  s = seeded(); s.days[0].outings[0].visits[0].name = 'B市役所';
  assert.equal(outingDiff(ringi, s).visits.get(ringi.days[0].outings[0].visits[0].id)?.was, 'A市役所 ／ 打合せ', '外出先 change');

  s = seeded(); s.days[0].outings[0].segments[0].legs = [leg({ id: 'L9', from: '天王寺', to: '難波', fare: 200 })];
  df = outingDiff(ringi, s);
  assert.equal(df.legs.get('L9')?.mark, 'new', 'replaced leg = 新規 …');
  assert.equal(df.removed.length, 1, '… + the old one listed as 削除, never a fake 変更');

  s = seeded(); s.days = [];
  assert.equal(outingDiff(ringi, s).removed[0].ja.startsWith('訪問日'), true, 'removed day listed');

  // legacy settlement (seeded before ids were kept): matched by date, then position
  s = seeded();
  s.days[0].id = 'X1'; s.days[0].outings[0].id = 'X2';
  s.days[0].outings[0].segments.forEach((sg) => sg.legs.forEach((l, i) => { l.id = `X-leg-${i}-${sg.id}`; }));
  s.days[0].outings[0].segments[0].legs[0].fare = 500;
  s.days.push({ ...structuredClone(ringi.days[0]), id: 'X3', date: '2026-11-22' });
  df = outingDiff(ringi, s);
  assert.equal(df.days.get('X1'), undefined, 'legacy: same date → same day');
  assert.equal(df.days.get('X3')?.mark, 'new', 'legacy: new date → 新規');
  assert.equal([...df.legs.values()].filter((v) => v.mark === 'changed').length, 1, 'legacy: fare change found by position');
}
console.log('outingDiff checks ok');

// 同行者: picker JSON → stored companions; names line
{
  const c = toCompanions(JSON.stringify([{ id: 'u1', name: '田中 太郎', email: 'x' }, { name: ' 山田様 ' }, { name: '' }]));
  assert.deepEqual(c, [{ id: 'u1', name: '田中 太郎' }, { name: '山田様' }], 'colleague keeps id, outside person name only, blanks dropped');
  assert.deepEqual(toCompanions('not json'), []);
  assert.equal(companionNames({ id: 'd', date: '', outings: [], companions: c }), '田中 太郎、山田様');
  assert.equal(companionNames({ id: 'd', date: '', outings: [] }), '');
  console.log('companions: ok');
}

// month view: sortDays / copyToDates / dayStatus
{
  const { sortDays, copyToDates, dayStatus, blankDay } = await import('./outingModel');
  const mk = (date: string) => ({ ...blankDay(date), id: date || 'blank' });
  assert.deepEqual(sortDays([mk('2026-11-05'), mk(''), mk('2026-11-02')]).map((d) => d.date), ['2026-11-02', '2026-11-05', '']);

  const src = { ...mk('2026-11-02'), companions: [{ name: '田中' }], allowance_days: 1 as const };
  src.outings = [{ ...src.outings[0], visits: [{ id: 'v', name: 'A市役所', purpose: '打合せ' }] }];
  src.outings[0].segments[0].legs = [leg({ evidence: 'https://x' })];
  const target = mk('2026-11-03');
  const out = copyToDates([src, target], src.outings, ['2026-11-04', '2026-11-03']);
  assert.deepEqual(out.map((d) => d.date), ['2026-11-02', '2026-11-03', '2026-11-04'], 'sorted, one day per date');
  assert.equal(out[1].outings.length, 1, 'blank card on an existing day is replaced, not kept beside the copy');
  assert.equal(out[1].outings[0].visits[0].name, 'A市役所');
  assert.notEqual(out[2].outings[0].id, src.outings[0].id, 'new ids');
  assert.equal(out[2].outings[0].segments[0].legs[0].evidence, undefined, 'evidence never copied');
  assert.equal(out[2].companions, undefined, 'outing copy does not bring 同行者');
  assert.equal(copyToDates([src, target], target.outings, ['2026-11-20']).length, 2, 'a blank day copies nothing');
  const whole = copyToDates([src], src.outings, ['2026-11-09'], src);
  assert.equal(whole[1].companions?.[0].name, '田中'); assert.equal(whole[1].allowance_days, 1);

  assert.equal(dayStatus(mk('2026-11-01'), 0, []).status, 'empty');
  assert.equal(dayStatus(src, 0, []).status, 'ok');
  assert.equal(dayStatus(src, 0, [{ path: 'days[1].outings[1].visits[1].purpose', ja: '', en: '' }]).status, 'problem');
  assert.equal(dayStatus(src, 0, [{ path: 'days[10].date', ja: '', en: '' }]).status, 'ok', 'days[1] must not match days[10]');
  assert.equal(dayStatus({ ...src, outings: [{ ...src.outings[0], segments: [{ id: 's', legs: [leg({ shinkansen: true })] }, src.outings[0].segments[1]] }] }, 0, []).special, true);
  console.log('month view helpers: ok');
}
