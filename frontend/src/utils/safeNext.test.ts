/** Self-check: post-login return path. Run: npx tsx src/utils/safeNext.test.ts */
import { safeNext } from './safeNext';

const eq = (a: unknown, b: unknown, msg: string) => {
  if (a !== b) throw new Error(`${msg}: ${String(a)} !== ${String(b)}`);
};

eq(safeNext('/applications/abc'), '/applications/abc', '同一サイトのパスは通す');
eq(safeNext('/applications/abc?print=1'), '/applications/abc?print=1', 'クエリ付きも可');
for (const bad of ['//evil.com', '/\\evil.com', 'https://evil.com', 'javascript:alert(1)',
                   'evil.com', '/a\\b', '/x\n', '/login?next=/x', '', null, undefined]) {
  eq(safeNext(bad as any), '/dashboard', `拒否: ${JSON.stringify(bad)}`);
}
console.log('safeNext: all checks passed');
