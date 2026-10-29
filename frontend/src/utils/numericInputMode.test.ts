/**
 * Self-check: plain number fields typed with the Japanese IME on.
 * Run: npx tsx src/utils/numericInputMode.test.ts   (exits non-zero on failure)
 */
import { toNumberText, toNumberValue } from './numericInputMode';

const eq = (a: unknown, b: unknown, msg: string) => {
  if (a !== b) throw new Error(`${msg}\n  actual:   ${String(a)}\n  expected: ${String(b)}`);
};

eq(toNumberText('８０００'), '8000', '全角数字は半角に');
eq(toNumberText('8,000円'), '8000', 'カンマ・単位は落とす');
eq(toNumberText('12.3'), '123', '整数欄は小数点を受け付けない');
eq(toNumberText('１２．３', true), '12.3', '小数欄は全角ピリオドも可');
eq(toNumberText('1.2.3', true), '1.23', '小数点は一つだけ');
eq(toNumberText('-5'), '5', '負数は既定で不可');
eq(toNumberText('－５', false, true), '-5', '負数許可なら全角マイナスも可');
eq(toNumberText('5-', false, true), '5', 'マイナスは先頭のみ');
eq(toNumberValue(''), '', '空は空');
eq(toNumberValue('-'), '', '途中入力は空');
eq(toNumberValue('12.'), 12, '入力途中の小数点');
eq(toNumberValue('0'), 0, 'ゼロは値');
console.log('numericInputMode: all checks passed');
