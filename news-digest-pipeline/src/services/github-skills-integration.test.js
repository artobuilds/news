import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  saved: {}, section: vi.fn(), history: vi.fn(), model: vi.fn(),
  file: vi.fn(), assign: vi.fn(),
}));
vi.mock('fs', async (original) => ({ ...await original(), writeFileSync: state.file, mkdirSync: vi.fn() }));
vi.mock('@anthropic-ai/sdk', () => ({ default: class {
  messages = { create: state.model };
} }));
vi.mock('../db/index.js', () => ({
  updateArticleStatus: vi.fn(), updateArticleCommentary: vi.fn(),
  createDigest: vi.fn((fields) => { state.saved = { id: 'd1', ...fields, articles_count: fields.articlesCount }; return 'd1'; }),
  updateDigest: vi.fn((_id, fields) => Object.assign(state.saved, fields)),
  assignArticlesToDigest: state.assign,
  getDigests: vi.fn(() => []), getDigest: vi.fn(() => state.saved),
}));
vi.mock('./github-skills-store.js', async (original) => ({ ...await original(), saveDigestSkills: state.history }));
vi.mock('./github-skills-section.js', async (original) => ({ ...await original(), buildGitHubSkillsSection: state.section }));

import { callModel, generateDigest } from './digest-generator.js';

const config = { llmVendor: 'anthropic', claudeModel: 'claude-haiku-4-5-20251001',
  commentaryPrompt: 'comment', assemblyPrompt: 'assemble', hashtagsSuffix: '#ИИ', telegramBotToken: '' };
const article = { id: 'a1', title: 'Новость', url: 'https://example.com/news', commentary: 'Исходная технологическая новость.' };

beforeEach(() => {
  vi.clearAllMocks();
  state.saved = {};
  state.history.mockReset();
  state.model.mockResolvedValue({ content: [{ type: 'text', text: '#новости  1. Исходная технологическая новость.\nhttps://example.com/news\n\n#ИИ' }],
    usage: { input_tokens: 30, output_tokens: 20 } });
});

describe('skills section inside the existing digest', () => {
  it('preserves news generation and file output when the optional service throws', async () => {
    state.section.mockRejectedValue(new Error('unavailable'));
    expect(await generateDigest({}, [article], config)).toBe('d1');
    expect(state.saved.content).toContain('Исходная технологическая новость.');
    expect(state.saved.articles_count).toBe(1);
    expect(state.saved.input_tokens).toBe(30);
    expect(state.assign).toHaveBeenCalledWith(['a1'], 'd1');
    expect(state.file).toHaveBeenCalledOnce();
  });

  it('includes skills without reducing the news quota, tracks usage and saves the same text', async () => {
    const items = [{ key: 'source/skill' }];
    state.section.mockResolvedValue({ items, text: 'Находки GitHub: скиллы для Codex\n\n1. Новый скилл',
      inputTokens: 100, outputTokens: 60, diagnostics: { state: 'ready', selected: 1 } });
    await generateDigest({}, [article], config);
    expect(state.saved.content).toContain('Находки GitHub');
    expect(state.saved.content.endsWith('#ИИ')).toBe(true);
    expect(state.saved).toMatchObject({ articles_count: 1, input_tokens: 130, output_tokens: 80, status: 'draft' });
    expect(state.history).toHaveBeenCalledWith({}, 'd1', items);
    expect(state.file.mock.calls[0][1]).toBe(state.saved.content);
    expect(state.model).toHaveBeenCalledOnce();
  });

  it('omits only skills if saving their delivery history fails', async () => {
    state.section.mockResolvedValue({ items: [{ key: 'source/skill' }], text: 'Находки GitHub',
      inputTokens: 100, outputTokens: 60, diagnostics: { state: 'ready' } });
    state.history.mockImplementation(() => { throw new Error('storage issue'); });
    await generateDigest({}, [article], config);
    expect(state.saved.content).not.toContain('Находки GitHub');
    expect(state.saved.input_tokens).toBe(130);
    expect(state.saved.generation_log).toContain('history save failed');
    expect(state.assign).toHaveBeenCalledOnce();
  });

  it('honors the optional call timeout and disables retries on that request', async () => {
    state.model.mockRejectedValue({ status: 429 });
    await expect(callModel(config, { system: 'summary', user: 'data', maxTokens: 2400, timeoutMs: 15000 })).rejects.toMatchObject({ status: 429 });
    expect(state.model).toHaveBeenCalledOnce();
    expect(state.model.mock.calls[0][1]).toEqual({ timeout: 15000, maxRetries: 0 });
  });
});
