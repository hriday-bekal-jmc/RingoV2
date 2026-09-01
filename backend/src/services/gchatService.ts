// Google Chat incoming webhook dispatcher.
// Validates webhook URL prefix — only https://chat.googleapis.com/ accepted.
// Never throws — all errors are caught and logged.

const GCHAT_PREFIX = 'https://chat.googleapis.com/';

/**
 * Post a plain-text card message to a Google Chat space via incoming webhook.
 * Fire-and-forget safe: never throws. Errors are caught + logged.
 */
export async function sendGChat(
  webhookUrl: string,
  text:       string,
): Promise<void> {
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

  try {
    const res = await fetch(webhookUrl, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ text }),
      signal:  AbortSignal.timeout(8_000), // 8 s hard limit
    });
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
