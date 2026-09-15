import { describe, expect, it } from 'vitest';
import { buildCommentarySystemPrompt } from './digest-generator.js';

describe('constructive commentary prompt', () => {
  it('adds the constructive editorial contract without replacing the selected style prompt', () => {
    const prompt = buildCommentarySystemPrompt('Базовый авторский тон.', {
      constructiveDigestEnabled: true,
    });

    expect(prompt).toContain('Базовый авторский тон.');
    expect(prompt).toContain('КОНСТРУКТИВНЫЙ ДАЙДЖЕСТ');
    expect(prompt).toContain('Не выдумывай выгоду');
    expect(prompt).toContain('важное негативное');
  });

  it('leaves the prompt unchanged when constructive mode is disabled', () => {
    expect(buildCommentarySystemPrompt('  Исходный промпт.  ', {
      constructiveDigestEnabled: false,
    })).toBe('Исходный промпт.');
  });
});
