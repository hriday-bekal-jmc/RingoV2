/**
 * Self-check: 証拠添付フィールド の値コーデック.
 * Run: npx tsx src/utils/evidenceValue.test.ts   (exits non-zero on failure)
 *
 * Worth pinning because the failure modes are silent and destroy the evidence rather
 * than refusing it:
 *
 *  · THE SEPARATOR. A 乗換案内 URL carries a long query string and can legitimately
 *    contain a comma. Comma-joining — which the existing file field does safely, since
 *    /api/files/<uuid> never contains one — would split one link into two broken ones.
 *    The field would still look full. The approver would click a dead link and have no
 *    way to know what the real one was.
 *
 *  · THE COPY FILTER. A file reference copied into 精算 points at an uploaded_files row
 *    owned by the 稟議, and fileCleanup re-assigns application_id by scanning form_data.
 *    Copying one is not a duplicate, it is a steal.
 */
import {
  parseEvidence, serializeEvidence, copyableEvidence,
  appendEvidence, removeEvidence, isUploadLine, isUrlLine,
} from './evidenceValue';
import { copyRingiToSettlement } from './copyRingiToSettlement';

/* Local, so this file needs no node types and stays inside the app's own typecheck —
   same shim as timelineRounds.test.ts / settlementDiff.test.ts. */
const assert = {
  equal(a: unknown, b: unknown, msg = '') {
    if (a !== b) throw new Error(`${msg}\n  actual:   ${JSON.stringify(a)}\n  expected: ${JSON.stringify(b)}`);
  },
  deepEqual(a: unknown, b: unknown, msg = '') {
    const [x, y] = [JSON.stringify(a), JSON.stringify(b)];
    if (x !== y) throw new Error(`${msg}\n  actual:   ${x}\n  expected: ${y}`);
  },
};

const FILE_A = '/api/files/11111111-1111-1111-1111-111111111111';
const FILE_B = '/api/files/22222222-2222-2222-2222-222222222222';

/* The real link from the spec sheet. Note the commas it contains. */
const JORUDAN =
  'https://www.jorudan.co.jp/norikae/cgi/nori.cgi?Sok=1&pg=0&eki1=%E5%A4%A7%E9%98%AA&eki2=%E6%B7%80%E5%B1%8B%E6%A9%8B';
const COMMA_URL = 'https://example.com/map?ll=34.69,135.50&q=a,b,c';

function main(): void {
  /* ── Classification ───────────────────────────────────────────────────────── */
  assert.equal(isUploadLine(FILE_A), true);
  assert.equal(isUploadLine('/uploads/legacy.png'), true, '旧パスも添付として扱う');
  assert.equal(isUploadLine(JORUDAN), false);
  assert.equal(isUrlLine(JORUDAN), true);
  assert.equal(isUrlLine('http://example.com'), true);
  /* A bare host is rejected rather than silently given a scheme — guessing is how a
     link ends up pointing nowhere. */
  assert.equal(isUrlLine('jorudan.co.jp'), false, 'スキームなしはURLではない');

  /* ── THE COMMA CASE — the whole reason the separator is a newline ─────────── */
  {
    const stored = serializeEvidence(parseEvidence(COMMA_URL));
    assert.equal(stored, COMMA_URL, 'カンマを含むURLが分割されない');
    const items = parseEvidence(stored);
    assert.equal(items.length, 1, 'カンマを含むURLは1件のまま');
    assert.equal(items[0].value, COMMA_URL);
  }

  /* ── Round trip, mixed kinds, order preserved ─────────────────────────────── */
  {
    const stored = [FILE_A, JORUDAN, FILE_B].join('\n');
    const items = parseEvidence(stored);
    assert.deepEqual(items.map((i) => i.kind), ['upload', 'url', 'upload'], '種類を取り違えない');
    assert.equal(serializeEvidence(items), stored, '順序を維持して往復する');
    assert.equal(items[1].label, 'www.jorudan.co.jp', 'URLはホスト名を見出しにする');
  }

  /* ── Degenerate input: the field renders before anyone touches it ─────────── */
  assert.deepEqual(parseEvidence(undefined), []);
  assert.deepEqual(parseEvidence(null), []);
  assert.deepEqual(parseEvidence(''), []);
  assert.deepEqual(parseEvidence('   '), []);
  assert.deepEqual(parseEvidence(42), [], '文字列以外で落ちない');
  assert.equal(serializeEvidence([]), '', '空は空文字 — 改行だけにしない');
  /* A value that has been through a textarea or a CSV comes back with \r and blanks. */
  assert.equal(parseEvidence(`${FILE_A}\r\n\n${JORUDAN}\r\n`).length, 2, '空行と \\r を捨てる');

  /* ── Append / remove ──────────────────────────────────────────────────────── */
  {
    let v = '';
    v = appendEvidence(v, FILE_A);
    v = appendEvidence(v, JORUDAN);
    assert.equal(parseEvidence(v).length, 2);
    /* Re-pasting the same link must not produce two rows the approver has to compare. */
    v = appendEvidence(v, JORUDAN);
    assert.equal(parseEvidence(v).length, 2, '同じ値は重複追加しない');
    v = appendEvidence(v, '   ');
    assert.equal(parseEvidence(v).length, 2, '空の追加は無視する');

    v = removeEvidence(v, FILE_A);
    assert.deepEqual(parseEvidence(v).map((i) => i.value), [JORUDAN], '指定した1件だけ消える');
    /* Removing the last item must leave '' — otherwise showOnDetail treats the field as
       non-empty and the detail page prints an empty box. */
    assert.equal(removeEvidence(v, JORUDAN), '', '最後の1件を消すと空文字');
  }

  /* ── The copy filter ──────────────────────────────────────────────────────── */
  {
    const mixed = [FILE_A, JORUDAN, FILE_B, COMMA_URL].join('\n');
    assert.equal(copyableEvidence(mixed), [JORUDAN, COMMA_URL].join('\n'),
      'URLだけが精算へ引き継がれる');
    assert.equal(copyableEvidence([FILE_A, FILE_B].join('\n')), '',
      '添付のみなら何も引き継がない');
    assert.equal(copyableEvidence(''), '');
  }

  /* ── Through the real copier, not just the codec ──────────────────────────
     The filter has to fire in BOTH copy paths. A top-level field and a repeat-group
     child are separate code paths in copyRingiToSettlement, and getting one right
     proves nothing about the other. */
  {
    const ringi = [
      { name: 'proof', type: 'evidence' },
      { name: 'legs',  type: 'repeat_group',
        fields: [{ name: 'fare', type: 'number' }, { name: 'rp', type: 'evidence' }] },
    ];
    const settle = JSON.parse(JSON.stringify(ringi));

    const out = copyRingiToSettlement(
      {
        proof: [FILE_A, JORUDAN].join('\n'),
        legs: [
          { id: 'r1', fare: 280, rp: [FILE_B, COMMA_URL].join('\n') },
          { id: 'r2', fare: 190, rp: FILE_A },
        ],
      },
      ringi, settle,
    ).values as Record<string, any>;

    assert.equal(out.proof, JORUDAN, '最上位: URLだけが残る');
    assert.equal(out.legs[0].rp, COMMA_URL, '明細行: URLだけが残る');
    assert.equal(out.legs[0].fare, 280, '他の列は通常どおりコピーされる');
    /* Attachments only → nothing to carry → the key is absent, not an empty string,
       so the settlement field reads as never-filled rather than as deliberately blank. */
    assert.equal('rp' in out.legs[1], false, '添付のみの行はキーごと落ちる');
  }

  console.log('evidenceValue: all checks passed');
}

main();
