/**
 * KOT-per-day self-check:  npx tsx src/components/forms/outing/outingKot.test.ts
 */
import assert from 'node:assert/strict';
import { kotLine as kotLineAt } from './outingKot';

/* The day under test is in the PAST unless a test says otherwise. */
const PAST = '2026-12-01';
const kotLine: typeof kotLineAt = (d, k, today = PAST) => kotLineAt(d, k, today);
import { blankOuting, type Day } from './outingModel';

const day = (startHome: boolean): Day => ({ id: 'd', date: '2026-11-20', outings: [{ ...blankOuting(), start: { kind: startHome ? 'home' : 'office' } }] });
const rec = (name: string, time: string) => ({ date: '2026-11-20', name, time: `2026-11-20T${time}:00+09:00` });

// no KOT data at all
assert.deepEqual(kotLine(day(false), undefined).hints.map((h) => h.ja), ['KOT記録なし']);

// normal office day: times read, no hints
const ok = kotLine(day(false), { date: '2026-11-20', records: [rec('出勤', '09:02'), rec('退勤', '18:10')], schedule: null, working: { workdayTypeName: '平日' } });
assert.equal(ok.clockIn, '09:02'); assert.equal(ok.clockOut, '18:10'); assert.equal(ok.hints.length, 0);

// 直行 without a KOT 直行直帰 request → advisory hint
const direct = kotLine(day(true), { date: '2026-11-20', records: [rec('出勤', '10:30')], schedule: null, working: { workdayTypeName: '平日' } });
assert.ok(direct.hints.some((h) => h.ja.includes('直行直帰')));

// 直行 WITH the request → no hint
const directOk = kotLine(day(true), { date: '2026-11-20', records: [], schedule: { scheduleName: '直行直帰' }, working: null });
assert.equal(directOk.hints.length, 0);
assert.equal(directOk.schedule, '直行直帰');

// holiday + clock error
const hol = kotLine(day(false), { date: '2026-11-20', records: [rec('出勤', '09:00')], schedule: null, working: { workdayTypeName: '法定休日', isError: true } });
assert.deepEqual(hol.hints.map((h) => h.ja), ['KOT: 休日', '打刻エラー']);

// future 訪問日 (稟議 filed in advance): no record is expected — neutral note, no warning
const fut = kotLine(day(false), undefined, '2026-11-17');
assert.equal(fut.hints.length, 0);
assert.ok(fut.note?.ja.includes('未来'));

console.log('outingKot: ok');
