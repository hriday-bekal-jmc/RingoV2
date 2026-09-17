// Google Chat incoming webhook dispatcher.
// Validates webhook URL prefix — only https://chat.googleapis.com/ accepted.
// Never throws — all errors are caught and logged.

const GCHAT_PREFIX = 'https://chat.googleapis.com/';

/** What a notification looks like in Chat. */
export interface GChatMessage {
  /** Bold headline — the notification subject. */
  title:     string;
  /** Body, already flattened to Chat text. Links as `<url|label>`. */
  text:      string;
  /** Absolute https URL of the RINGO mark, or undefined for a plain-text message. */
  logoUrl?:  string;
  /** Primary action; rendered as a real button when present. */
  linkUrl?:  string;
  linkLabel?: string;
}

/** Chat's card body accepts a small HTML subset — NOT the `<url|label>` syntax that
 *  plain-text messages use. Converting is required, not cosmetic: an unconverted
 *  `<https://…|見る>` is shown literally, angle brackets and all. */
export function chatTextToCardHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    /* Restore the link syntax the escape above just neutralised. */
    .replace(/&lt;(https?:[^|&]+)\|([^&]*?)&gt;/g,
      (_m, href: string, label: string) => `<a href="${href}">${label || href}</a>`)
    .replace(/&lt;(https?:[^|&]+)&gt;/g, (_m, href: string) => `<a href="${href}">${href}</a>`)
    .replace(/\n/g, '<br>');
}

/**
 * Post a notification to a Google Chat space via incoming webhook.
 *
 * Sent as a CARD, because a plain-text message cannot carry an image — Chat drops
 * `<img>` along with every other tag, which is why the webhook showed a bare
 * 「RINGO」 while the email showed the mark. A card header takes an imageUrl, so the
 * logo appears, the subject becomes a real headline, and the link becomes a button
 * instead of a URL in the prose.
 *
 * Falls back to the plain-text message if the card is refused. A card is a richer
 * payload with more ways to be rejected (an unreachable image, a malformed widget),
 * and a notification that silently does not arrive is worse than a plain one.
 *
 * Fire-and-forget safe: never throws. Errors are caught + logged.
 */
export async function sendGChat(
  webhookUrl: string,
  message:    GChatMessage | string,
): Promise<void> {
  const msg: GChatMessage = typeof message === 'string'
    ? { title: '', text: message }
    : message;
  /* The PARSED check, not startsWith. A stored URL like
     https://chat.googleapis.com@evil.com/v1/spaces/x/messages passes a prefix test
     but resolves to evil.com — and the body of this POST is the application's
     details. The strong validator already existed; the sender just wasn't using it. */
  if (!isValidGChatWebhook(webhookUrl)) {
    console.warn('[gchat] rejected webhook URL that is not a chat.googleapis.com space');
    return;
  }

  /* Identify the space in logs, never the key. With one webhook shared by many
     users a bare status code cannot be traced back to anything. */
  const space = webhookUrl.split('/spaces/')[1]?.split('/')[0] ?? 'unknown';

  /* Plain text, used as the fallback and when there is no logo to show. The title
     is bolded with Chat's own asterisk syntax. */
  const plain = [msg.title ? `*${msg.title}*` : '', msg.text].filter(Boolean).join('\n\n');

  const card = {
    cardsV2: [{
      cardId: 'ringo-notification',
      card: {
        header: {
          title:     msg.title || 'RINGO',
          subtitle:  '稟議・精算管理システム',
          imageUrl:  msg.logoUrl,
          imageType: 'SQUARE',
          imageAltText: 'RINGO',
        },
        sections: [{
          widgets: [
            { textParagraph: { text: chatTextToCardHtml(msg.text) } },
            ...(msg.linkUrl ? [{
              buttonList: {
                buttons: [{
                  text: msg.linkLabel || '開く',
                  onClick: { openLink: { url: msg.linkUrl } },
                }],
              },
            }] : []),
          ],
        }],
      },
    }],
  };

  const post = async (body: unknown): Promise<Response> => fetch(webhookUrl, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify(body),
    signal:  AbortSignal.timeout(8_000), // 8 s hard limit
  });

  try {
    /* No logo to show → nothing a card buys, so skip it and its failure modes. */
    const res = msg.logoUrl ? await post(card) : await post({ text: plain });

    if (!res.ok && msg.logoUrl) {
      const detail = await res.text().catch(() => '');
      console.warn(`[gchat] space=${space} card refused (${res.status} ${detail.slice(0, 200)}) — retrying as text`);
      const retry = await post({ text: plain });
      if (retry.ok) { console.info(`[gchat] space=${space} delivered (text fallback)`); return; }
      console.error(`[gchat] space=${space} text fallback also failed ${retry.status}`);
      return;
    }
    if (!res.ok) {
      /* Google explains the refusal in the body — revoked key, deleted space, bot
         removed. The status alone sent people hunting through app code for a bug
         that lives in the Chat space's configuration. The body carries no secret:
         the key is in the URL, which is not logged. */
      const detail = await res.text().catch(() => '');
      console.error(`[gchat] space=${space} returned ${res.status} ${detail.slice(0, 300)}`);
      return;
    }
    console.info(`[gchat] space=${space} delivered`);
  } catch (err) {
    console.error(`[gchat] space=${space} dispatch failed:`, err);
  }
}

/** Validate a user-submitted webhook URL.
 *  Checks parsed hostname — not just string prefix — to prevent @-credential SSRF bypass.
 *  e.g. https://chat.googleapis.com@evil.com/ passes startsWith but hostname is evil.com.
 */
export function isValidGChatWebhook(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' &&
           u.hostname  === 'chat.googleapis.com' &&
           u.pathname.startsWith('/v1/spaces/');
  } catch {
    return false;
  }
}
