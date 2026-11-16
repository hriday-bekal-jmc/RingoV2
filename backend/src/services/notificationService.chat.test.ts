/**
 * Google Chat card for a リマインド — the message that arrived with a dead 「承認一覧を開く →」
 * and a footer of 「様 ｜ ｜」.   npx vitest run src/services/notificationService.chat.test.ts
 */
import { describe, expect, it } from 'vitest';
import { buildChatMessage, isEmailFooterLine, renderTemplate } from './notificationService';

/* What the admin editor's かんたん編集 generated for EVERY event, reminders included. */
const builderOutput = (link: string, footer: string) => `<!DOCTYPE html><html><body><table>
  <tr><td><h1>⏰ 未処理の承認待ちまたは確認待ちがあります</h1>
  <p style="margin:0 0 24px 0;font-size:14px;">あなたの対応待ちが <strong>{{count}}件</strong> あります。</p>
  <table><tr><td><a href="${link}" style="display:inline-block;">承認一覧を開く →</a></td></tr></table></td></tr>
  <tr><td><p>${footer}</p><p>このメールは RINGO より自動送信されています。</p></td></tr>
</table></body></html>`;

const reminderVars = { user_name: '山田 太郎', count: '6', oldest_days: '3', list_url: 'https://ringo.example.com/approvals' };

describe('reminder Chat card', () => {
  it('the broken template reproduces the report: no link, 「様 ｜ ｜」 (now dropped as footer)', () => {
    const html = renderTemplate(builderOutput('{{app_url}}', '{{applicant_name}} 様 ｜ {{template_name}} ｜ {{application_number}}'), reminderVars);
    const msg = buildChatMessage('【RINGO】未処理の承認待ち', html);
    expect(msg.linkUrl).toBeUndefined();               // href="" → the dead link the user saw
    expect(msg.text).not.toMatch(/様\s*｜/);             // footer no longer leaks into Chat
  });

  it('the repaired template (migration 146 / fixed editor) gives a working button and a clean body', () => {
    const html = renderTemplate(builderOutput('{{list_url}}', '{{user_name}} 様'), reminderVars);
    const msg = buildChatMessage('【RINGO】未処理の承認待ち', html);
    expect(msg.linkUrl).toBe('https://ringo.example.com/approvals');
    expect(msg.linkLabel).toBe('承認一覧を開く →');
    expect(msg.text).toContain('6件');
    expect(msg.text).not.toContain('自動送信');
    expect(msg.text).not.toContain('様');
  });

  it('footer detection leaves real sentences alone', () => {
    expect(isEmailFooterLine('このメールは RINGO より自動送信されています。')).toBe(true);
    expect(isEmailFooterLine('様 ｜ ｜')).toBe(true);
    expect(isEmailFooterLine('山田 太郎 様 ｜ 出張申請 ｜ BT-2026-000001')).toBe(true);
    expect(isEmailFooterLine('あなたの対応待ちが 6件 あります。')).toBe(false);
    expect(isEmailFooterLine('申請者: 山田 太郎')).toBe(false);
  });
});

/* Even an UNREPAIRED template (before migration 146) works once the reminder also fills
   app_url / applicant_name (services/reminders.ts). */
describe('unrepaired reminder template + alias vars', () => {
  it('gets a working button and no footer noise', () => {
    const vars = { user_name: '山田 太郎', count: '15', oldest_days: '3', list_url: 'https://ringo.example.com/approvals',
                   app_url: 'https://ringo.example.com/approvals', applicant_name: '山田 太郎' };
    const html = renderTemplate(builderOutput('{{app_url}}', '{{applicant_name}} 様 ｜ {{template_name}} ｜ {{application_number}}'), vars);
    const msg = buildChatMessage('【RINGO】未処理の承認待ち', html);
    expect(msg.linkUrl).toBe('https://ringo.example.com/approvals');
    expect(msg.text).not.toMatch(/様|自動送信/);
  });
});
