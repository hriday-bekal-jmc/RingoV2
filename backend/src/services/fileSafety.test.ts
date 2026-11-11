/**
 * Upload safety check:  npx vitest run src/services/fileSafety.test.ts
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { isBlockedFilename, resolveMime, servingHeaders, isAiReadable } from './fileSafety';

const b = (...x: (number | string)[]) =>
  Buffer.concat(x.map((v) => (typeof v === 'string' ? Buffer.from(v, 'latin1') : Buffer.from([v]))));

const JPEG = b(0xff, 0xd8, 0xff, 0xe0, 'JFIF');
const PNG  = b(0x89, 'PNG', 0x0d, 0x0a, 0x1a, 0x0a, 'IHDR');
const PDF  = b('%PDF-1.7\n');
const HEIC = b(0, 0, 0, 0x18, 'ftypheic', 0, 0, 0, 0);
const WEBP = b('RIFF', 0, 0, 0, 0, 'WEBPVP8 ');
const HTML = b('<html><script>alert(1)</script>');

test('upload safety', () => {
// blocked programs, everything else allowed
assert.equal(isBlockedFilename('virus.EXE'), true);
assert.equal(isBlockedFilename('run.ps1'), true);
assert.equal(isBlockedFilename('見積書.xlsx'), false);
assert.equal(isBlockedFilename('data.csv'), false);
assert.equal(isBlockedFilename('README'), false);

// bytes decide
assert.equal(resolveMime('image/jpeg', JPEG), 'image/jpeg');
assert.equal(resolveMime('application/octet-stream', PDF), 'application/pdf', 'real PDF recognised despite claim');
assert.equal(resolveMime('', HEIC), 'image/heic');
assert.equal(resolveMime('image/webp', WEBP), 'image/webp');
assert.equal(resolveMime('image/png', PNG), 'image/png');
assert.equal(resolveMime('image/jpeg', HTML), 'application/octet-stream', 'HTML pretending to be JPEG');
assert.equal(resolveMime('application/pdf', HTML), 'application/octet-stream', 'HTML pretending to be PDF');
assert.equal(resolveMime('text/csv', b('a,b\n1,2')), 'text/csv', 'unverifiable type kept');
assert.equal(resolveMime('text/html\r\nX: y', HTML), 'application/octet-stream', 'malformed type never reaches a header');

// serving
assert.deepEqual(servingHeaders('image/png'), { type: 'image/png', disposition: 'inline', sandbox: true });
assert.deepEqual(servingHeaders('application/pdf'), { type: 'application/pdf', disposition: 'inline', sandbox: false });
assert.equal(servingHeaders('text/html').disposition, 'attachment', 'HTML downloads, never renders');
assert.equal(servingHeaders('image/svg+xml').disposition, 'attachment', 'SVG can carry script');
assert.equal(servingHeaders('image/heic').disposition, 'attachment');
assert.equal(servingHeaders(null).type, 'application/octet-stream');

// AI
assert.equal(isAiReadable('application/pdf'), true);
assert.equal(isAiReadable('image/heic'), true);
assert.equal(isAiReadable('application/vnd.ms-excel'), false);

});
