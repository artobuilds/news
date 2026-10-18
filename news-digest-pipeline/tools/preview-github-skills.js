// Public discovery uses a memory DB and never sends to Telegram. Descriptions
// use the existing model/API only with the explicit --describe flag.
// Node 22+ is needed only for this developer preview, not for the server.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { collectGitHubSkills } from '../src/services/github-skills.js';

const db = new DatabaseSync(':memory:');
db.exec(readFileSync(new URL('../src/db/schema.sql', import.meta.url), 'utf8'));
try {
  const { candidates, diagnostics } = await collectGitHubSkills(db);
  console.log(JSON.stringify({ diagnostics, candidates: candidates.map((item) => ({
    name: item.name, repo: item.repo, category: item.category, description: item.description,
    requirements: item.requirements, reviewedScripts: item.reviewedScripts,
    reviewedReferences: item.reviewedReferences, url: item.url,
  })) }, null, 2));
  if (process.argv.includes('--describe')) {
    const config = (await import('../src/config.js')).default;
    const { callModel } = await import('../src/services/digest-generator.js');
    const { buildGitHubSkillsSection } = await import('../src/services/github-skills-section.js');
    const section = await buildGitHubSkillsSection(db, config, {
      collect: async () => ({ candidates, diagnostics }),
      callModel: (options) => callModel({ ...config, openaiReasoningEffort: 'low' }, options),
    });
    console.log(JSON.stringify({ state: section.diagnostics.state, inputTokens: section.inputTokens,
      outputTokens: section.outputTokens, selected: section.items.length }, null, 2));
    if (section.text) console.log(`\n${section.text}`);
  }
} finally {
  db.close();
}
