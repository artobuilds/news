import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatTelegramHtml, publishToTelegram, splitMessage } from './telegram.js';

const multiPartContent = `${'A'.repeat(3900)}\n\n2. ${'B'.repeat(500)}`;

describe('Telegram publisher', () => {
  afterEach(() => vi.unstubAllGlobals());

  const accepted = id => ({ ok: true, json: async () => ({ ok: true, result: { message_id: id } }) });
  const failure = code => new TypeError('fetch failed', { cause: { code } });

  it('retries only the disconnected chunk, preserving earlier confirmations', async () => {
    const request = vi.fn().mockResolvedValueOnce(accepted(1))
      .mockRejectedValueOnce(failure('UND_ERR_CONNECT_TIMEOUT')).mockResolvedValueOnce(accepted(2));
    vi.stubGlobal('fetch', request);
    const wait = vi.fn();
    const result = await publishToTelegram('token', 'chat', multiPartContent, { wait, delayMs: 0 });
    expect(result.messageIds).toEqual(['1', '2']);
    const [a, b] = splitMessage(multiPartContent).map(formatTelegramHtml);
    expect(request.mock.calls.map(([, req]) => JSON.parse(req.body).text)).toEqual([a, b, b]);
    expect(wait).toHaveBeenCalledWith(2000);
  });

  it('limits retries when DNS stays unavailable', async () => {
    const request = vi.fn().mockRejectedValue(failure('EAI_AGAIN'));
    vi.stubGlobal('fetch', request);
    const wait = vi.fn();
    const result = await publishToTelegram('token', 'chat', 'text', { wait });
    expect(result.ok).toBe(false);
    expect(request).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls).toEqual([[2000], [4000]]);
  });

  it('never replays after a lost acknowledgement', async () => {
    const request = vi.fn().mockRejectedValue(failure('ECONNRESET'));
    vi.stubGlobal('fetch', request);
    const result = await publishToTelegram('token', 'chat', 'text', { wait: vi.fn() });
    expect(result).toMatchObject({ deliveryUnknown: true, retrySafe: false });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('hides canonical URL lines behind a safe Source link', () => {
    const html = formatTelegramHtml([
      '#новости  1. AI & automation < launch',
      'https://example.com/story?a=1&b=2',
      '',
      '#ИИ #технологии',
    ].join('\n'));

    expect(html).toContain('AI &amp; automation &lt; launch');
    expect(html).toContain('<a href="https://example.com/story?a=1&amp;b=2">источник</a>');
    expect(html).not.toContain('\nhttps://example.com/story');
  });

  it('keeps the final actions block when a long digest is split into chunks', () => {
    const actions = [
      'Три действия из сегодняшних новостей:',
      '1) Сохранить рабочие шаблоны.',
      '2) Проверить настройки приватности.',
      '3) Сравнить независимые тесты.',
    ].join('\n');
    const content = `${multiPartContent}\n\n${actions}`;
    const chunks = splitMessage(content);

    expect(chunks).toHaveLength(2);
    expect(chunks.at(-1)).toContain(actions);
    expect(chunks.join('\n\n')).toContain(actions);
  });

  it('confirms all chunks before reporting success', async () => {
    const chunks = splitMessage(multiPartContent);
    const sent = [];
    const result = await publishToTelegram('token', 'chat', multiPartContent, {
      delayMs: 0,
      send: async (_token, _chat, text) => {
        sent.push(text);
        return { ok: true, messageId: sent.length };
      },
    });

    expect(chunks).toHaveLength(2);
    expect(sent).toHaveLength(2);
    expect(result).toMatchObject({
      ok: true,
      status: 'published',
      totalMessages: 2,
      messageIds: ['1', '2'],
    });
  });

  it('returns partial instead of success when a later chunk fails', async () => {
    let call = 0;
    const result = await publishToTelegram('token', 'chat', multiPartContent, {
      delayMs: 0,
      send: async () => {
        call += 1;
        return call === 1
          ? { ok: true, messageId: 101 }
          : { ok: false, retrySafe: true, deliveryUnknown: false, error: 'Forbidden' };
      },
    });

    expect(result).toMatchObject({
      ok: false,
      status: 'partial',
      retrySafe: false,
      messageIds: ['101'],
      error: 'Forbidden',
    });
  });

  it('treats an unknown delivery outcome as partial and non-retryable', async () => {
    const result = await publishToTelegram('token', 'chat', 'single message', {
      delayMs: 0,
      send: async () => ({
        ok: false,
        retrySafe: false,
        deliveryUnknown: true,
        error: 'connection reset',
      }),
    });

    expect(result).toMatchObject({
      ok: false,
      status: 'partial',
      retrySafe: false,
      deliveryUnknown: true,
    });
  });

  it('honors Telegram retry_after before retrying a rate-limited chunk', async () => {
    let call = 0;
    const result = await publishToTelegram('token', 'chat', 'single message', {
      delayMs: 0,
      maxRateLimitRetries: 2,
      send: async () => {
        call += 1;
        return call === 1
          ? { ok: false, retrySafe: true, retryAfterSeconds: 0.001, error: 'Too Many Requests' }
          : { ok: true, messageId: 202 };
      },
    });

    expect(call).toBe(2);
    expect(result).toMatchObject({ ok: true, messageIds: ['202'] });
  });
});
