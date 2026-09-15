/**
 * Self-check: the Google Chat rendering of a notification body.
 * Run: npx tsx src/services/chatMessage.test.ts   (exits non-zero on failure)
 *
 * Three faults this pins, all of them visible in the messages users received:
 *   1. the link was DROPPED — every <a> was stripped with the rest of the tags, so
 *      「申請を確認する →」 arrived as dead text with no URL anywhere;
 *   2. blank lines everywhere — the templates are stored with CRLF, so the old
 *      `\n{3,}` squeeze never matched (the runs were \n\r\n\r\n);
 *   3. a detail table rendered as label / value on separate lines with a gap
 *      between every row.
 */
import assert from 'node:assert/strict';
import { htmlToChatText } from './notificationService';

const URL = 'https://ringo.example.co.jp/applications/abc-123';

function main(): void {
  /* 1. Links reach Chat in its own <url|label> syntax. */
  const link = htmlToChatText(`<p><a href="${URL}" style="color:#fff">承認画面を開く →</a></p>`);
  assert.equal(link, `<${URL}|承認画面を開く →>`);

  /* The marker used internally must never leak, whatever the label contains. */
  assert.ok(!link.includes('@@RINGO'), 'the placeholder must be fully restored');
  assert.ok(!htmlToChatText(`<a href="${URL}">a|b</a>`).includes('@@RINGO'));

  /* A pipe in the LABEL must not break the separator. */
  assert.equal(htmlToChatText(`<a href="${URL}">見る|確認</a>`), `<${URL}|見る|確認>`);

  /* An anchor with no text still yields a usable link rather than nothing. */
  assert.equal(htmlToChatText(`<a href="${URL}"><img src="x"></a>`), `<${URL}>`);

  /* 2. CRLF templates must not produce blank-line RUNS. One blank line between
        paragraphs is wanted — prose needs the break; three were not. The old squeeze
        was written as `\n{3,}` and never matched, because with CRLF the runs are
        \n\r\n\r\n. */
  const crlf = htmlToChatText('<p>one</p>\r\n\r\n<p>two</p>\r\n\r\n\r\n<p>three</p>');
  assert.equal(crlf, 'one\n\ntwo\n\nthree', `got ${JSON.stringify(crlf)}`);
  assert.ok(!/\n\n\n/.test(crlf), 'never more than one blank line');

  /* 3. A detail table folds into compact label: value lines with NO gaps between
        them — that gap, times seven rows, was the "too much spacing". */
  const table = htmlToChatText(`
    <table>
      <tr><td>申請者</td><td>古澤</td></tr>
      <tr><td>申請番号</td><td>OVT-2026-000003</td></tr>
      <tr><td>承認進捗</td><td>◎○ ステップ 0 / 2</td></tr>
    </table>`);
  assert.equal(table, '申請者: 古澤\n申請番号: OVT-2026-000003\n承認進捗: ◎○ ステップ 0 / 2');

  /* A heading before the block keeps its blank line — the rule is about rows, not
     about removing all structure. */
  const mixed = htmlToChatText('<p>🔔 承認が必要です</p><table><tr><td>部署</td><td>総務部</td></tr></table>');
  assert.ok(mixed.startsWith('🔔 承認が必要です'), mixed);
  assert.ok(mixed.includes('部署: 総務部'));

  /* Empty block elements collapse to at most one blank line, and none at the edges
     — leading/trailing gaps are what made the message start halfway down the card. */
  const spaced = htmlToChatText('<div></div><p>a</p><div></div><div></div><p>b</p><div></div>');
  assert.equal(spaced, 'a\n\nb', `got ${JSON.stringify(spaced)}`);
  assert.ok(!spaced.startsWith('\n') && !spaced.endsWith('\n'), 'no edge blanks');
  assert.ok(!/\n\n\n/.test(spaced), 'three empty divs must not become three blanks');

  /* Entities are decoded, and script/style never leak into the message. */
  assert.equal(htmlToChatText('<style>p{color:red}</style><p>A&amp;B&nbsp;C</p>'), 'A&B C');

  console.log('chatMessage: all checks passed');
}

main();
