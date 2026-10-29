/**
 * Self-check: 未処理リマインド day logic.
 * Run: npx tsx src/services/reminders.test.ts   (exits non-zero on failure)
 *
 * Calendar for the cases: 2026-11 — Mon 2, Tue 3 = 文化の日 (祝日), Wed 4, Thu 5, Fri 6,
 * Sat 7 / Sun 8, Mon 9.
 */
import assert from 'node:assert/strict';
import {
  isDue, seenRecently, previousWorkingDay, workingDaysAfter, toJstYmd, toJstHm,
  type ReminderSettings,
} from './reminders';
import type { Calendar } from './workingDays';

const cal: Calendar = { holidays: new Map([['2026-11-03', 'PUBLIC']]), workdays: new Set() };
const once:  ReminderSettings = { send_time: '09:00', first_after_days: 2, repeat_every_days: null };
const daily: ReminderSettings = { ...once, repeat_every_days: 1 };
const every2: ReminderSettings = { ...once, repeat_every_days: 2 };

/* 所定労働日 counting skips the 祝日 and the weekend. */
assert.equal(workingDaysAfter('2026-11-02', '2026-11-04', cal), 1, 'Tue is 文化の日 → only Wed counts');
assert.equal(workingDaysAfter('2026-11-05', '2026-11-09', cal), 2, 'Fri + Mon, weekend skipped');
assert.equal(workingDaysAfter('2026-11-05', '2026-11-05', cal), 0, 'same day = 0');

/* 初回通知: 2 所定労働日 must have passed. */
assert.equal(isDue('2026-11-02', null, '2026-11-04', cal, once), false, 'Mon→Wed over the 祝日: 1 day, not yet');
assert.equal(isDue('2026-11-02', null, '2026-11-05', cal, once), true,  'Mon→Thu: 2 days, due');
assert.equal(isDue('2026-11-05', null, '2026-11-06', cal, once), false, 'one day only');
assert.equal(isDue('2026-11-05', null, '2026-11-09', cal, once), true,  'Thu→Mon across the weekend: 2 days');

/* 再通知 modes. */
assert.equal(isDue('2026-11-02', '2026-11-05', '2026-11-06', cal, once), false, '再通知しない: never again');
assert.equal(isDue('2026-11-02', '2026-11-05', '2026-11-30', cal, once), false, '再通知しない: even weeks later');
assert.equal(isDue('2026-11-02', '2026-11-05', '2026-11-06', cal, daily), true, '毎営業日: next working day');
assert.equal(isDue('2026-11-02', '2026-11-05', '2026-11-05', cal, daily), false, '毎営業日: not twice in a day');
assert.equal(isDue('2026-11-02', '2026-11-05', '2026-11-06', cal, every2), false, '2営業日ごと: 1 day later no');
assert.equal(isDue('2026-11-02', '2026-11-05', '2026-11-09', cal, every2), true, '2営業日ごと: Fri + Mon');

/* 除外条件: used RINGO on the previous 所定労働日 (or since). */
assert.equal(previousWorkingDay('2026-11-09', cal), '2026-11-06', 'Mon → previous is Fri');
assert.equal(previousWorkingDay('2026-11-04', cal), '2026-11-02', 'Wed → previous skips the 祝日');
assert.equal(seenRecently('2026-11-06', '2026-11-09', cal), true,  'seen Friday → skip Monday');
assert.equal(seenRecently('2026-11-08', '2026-11-09', cal), true,  'seen Sunday → also saw it');
assert.equal(seenRecently('2026-11-09', '2026-11-09', cal), true,  'seen this morning → skip');
assert.equal(seenRecently('2026-11-05', '2026-11-09', cal), false, 'last seen Thursday → remind');
assert.equal(seenRecently(null, '2026-11-09', cal), false, 'never seen → remind');

/* JST conversion: 2026-11-08 23:30 UTC is Monday 08:30 in Tokyo. */
assert.equal(toJstYmd(new Date('2026-11-08T23:30:00Z')), '2026-11-09');
assert.equal(toJstHm(new Date('2026-11-08T23:30:00Z')), '08:30');

console.log('reminders: all checks passed');
process.exit(0);
