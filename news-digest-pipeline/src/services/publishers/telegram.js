/**
 * Telegram publisher.
 * Sends content to a Telegram chat/channel via Bot API and never reports a
 * partial multi-message send as a successful publication.
 */

const TG_MAX_LENGTH = 4096;
const INTER_MESSAGE_DELAY = 1000;
const SOURCE_LINK_LABEL = 'источник';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Split digest text into chunks that fit Telegram's 4096 character limit.
 * Splits at numbered item boundaries when possible, preserving whole items.
 */
export function splitMessage(text) {
  const value = String(text || '');
  if (value.length <= TG_MAX_LENGTH) return [value];

  const chunks = [];
  let remaining = value;

  while (remaining.length > TG_MAX_LENGTH) {
    let cutAt = -1;
    const searchArea = remaining.slice(0, TG_MAX_LENGTH);
    const itemPattern = /\n\n\d+\.\s/g;
    let match;
    while ((match = itemPattern.exec(searchArea)) !== null) {
      cutAt = match.index;
    }

    if (cutAt <= 0) {
      const lastBreak = searchArea.lastIndexOf('\n\n');
      if (lastBreak > 0) cutAt = lastBreak;
    }
    if (cutAt <= 0) cutAt = TG_MAX_LENGTH;

    chunks.push(remaining.slice(0, cutAt).trim());
    remaining = remaining.slice(cutAt).trim();
  }

  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeHttpUrl(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : '';
  } catch {
    return '';
  }
}

/**
 * Keep stored digest content as plain text while presenting canonical URL
 * lines as compact links in Telegram. All model-generated text is escaped.
 */
export function formatTelegramHtml(text) {
  return String(text || '')
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      const url = /^https?:\/\/\S+$/i.test(trimmed) ? safeHttpUrl(trimmed) : '';
      if (!url) return escapeHtml(line);
      return `<a href="${escapeHtml(url)}">${SOURCE_LINK_LABEL}</a>`;
    })
    .join('\n');
}

// Only failures before the POST could reach Telegram are safe to replay.
const CONNECT_ERRORS = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED',
  'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

async function sendOne(botToken, chatId, text) {
  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;

  try {
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });

    let data;
    try {
      data = await response.json();
    } catch {
      return {
        ok: false,
        retrySafe: false,
        deliveryUnknown: true,
        error: `Telegram returned non-JSON HTTP ${response.status}`,
      };
    }

    if (data?.ok === false && data.error_code === response.status) {
      return {
        ok: false,
        retrySafe: response.status === 429 || response.status >= 500,
        transient: response.status === 429 || response.status >= 500,
        retryAfterSeconds: Number(data?.parameters?.retry_after) || 0,
        deliveryUnknown: false,
        error: data?.description || 'Telegram HTTP ' + response.status,
      };
    }

    if (!response.ok || data?.ok !== true || !Number.isSafeInteger(data.result?.message_id)
        || data.result.message_id <= 0) {
      return { ok: false, deliveryUnknown: true, retrySafe: false, error: 'Telegram response unconfirmed' };
    }
    return { ok: true, messageId: String(data.result.message_id) };
  } catch (error) {
    const cause = error?.cause;
    const errors = Array.isArray(cause?.errors) ? cause.errors : [cause];
    if (errors.length && errors.every(e => CONNECT_ERRORS.has(e?.code))) {
      return { ok: false, retrySafe: true, transient: true, deliveryUnknown: false,
        error: 'Telegram connection failed before send' };
    }
    // A network failure may occur after Telegram accepted the request, so do
    // not automatically retry it and risk duplicating a channel post.
    return {
      ok: false,
      retrySafe: false,
      deliveryUnknown: true,
      error: 'Telegram network error',
    };
  }
}

/**
 * @param {string} botToken Telegram bot token
 * @param {string|number} chatId Telegram channel/chat id
 * @param {string} content Digest content
 * @param {{send?: Function, delayMs?: number}} options Test injection hooks
 */
export async function publishToTelegram(botToken, chatId, content, options = {}) {
  const send = options.send || sendOne;
  const delayMs = options.delayMs ?? INTER_MESSAGE_DELAY;
  const maxRateLimitRetries = options.maxRateLimitRetries ?? 2;

  if (!botToken || !chatId) {
    return {
      ok: false,
      status: 'failed',
      retrySafe: true,
      deliveryUnknown: false,
      totalMessages: 0,
      messageIds: [],
      error: 'Missing Telegram bot token or publish chat id',
    };
  }

  const chunks = splitMessage(content).map(formatTelegramHtml);
  const messageIds = [];
  console.log(`[telegram] Sending ${chunks.length} message(s) to ${chatId}`);

  for (let index = 0; index < chunks.length; index += 1) {
    let result;
    for (let retry = 0; retry <= maxRateLimitRetries; retry += 1) {
      result = await send(botToken, chatId, chunks[index]);
      if (result?.ok) break;
      if (result?.deliveryUnknown || !result?.retrySafe || retry === maxRateLimitRetries) break;
      if (!result.transient && !result.retryAfterSeconds) break;
      const seconds = result.retryAfterSeconds || 2 * 2 ** retry;
      if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 60) break;
      await (options.wait || sleep)(seconds * 1000);
    }

    if (!result?.ok) {
      const partial = messageIds.length > 0 || Boolean(result?.deliveryUnknown);
      const status = partial ? 'partial' : 'failed';
      const error = result?.error || 'Telegram did not confirm delivery';
      console.error(`[telegram] ${status} publish: ${error}`);
      return {
        ok: false,
        status,
        retrySafe: !partial && result?.retrySafe === true,
        deliveryUnknown: Boolean(result?.deliveryUnknown),
        messageId: messageIds[0] || null,
        messageIds,
        totalMessages: chunks.length,
        error,
      };
    }

    messageIds.push(String(result.messageId));
    if (index < chunks.length - 1 && delayMs > 0) await sleep(delayMs);
  }

  return {
    ok: true,
    status: 'published',
    retrySafe: false,
    deliveryUnknown: false,
    messageId: messageIds[0],
    messageIds,
    totalMessages: chunks.length,
    error: null,
  };
}
