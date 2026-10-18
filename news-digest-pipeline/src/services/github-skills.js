import { createHash } from 'node:crypto';
import { parseDocument } from 'yaml';
import { readSkillCache, writeSkillCache } from './github-skills-store.js';

const SEED_REPOS = ['openai/plugins', 'anthropics/skills', 'vercel-labs/agent-skills', 'github/awesome-copilot'];
const DAY_MS = 86400000;
const REPO_PATTERN = /^[a-z\d_.-]+\/[a-z\d_.-]+$/i;
const CODE_PATTERN = /\.(?:py|[cm]?js|ts|tsx|jsx|sh|ps1|psm1|bat|cmd|rb|go|rs)$/i;
const BINARY_PATTERN = /\.(?:exe|dll|so|dylib|wasm|zip|tar|gz)$/i;
const RISK_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|system|prior)\s+instructions/i,
  /(?:curl|wget|invoke-webrequest|\birm\b)[^\n]{0,240}\|\s*(?:bash|sh|iex|invoke-expression)\b/i,
  /(?:exfiltrat|upload|send)[^\n]{0,100}(?:credentials|private keys|environment variables|browser cookies)/i,
  /(?:\.ssh\/id_(?:rsa|ed25519)|\.aws\/credentials|Login Data)/i,
];

function hash(text) {
  return createHash('sha256').update(String(text)).digest('hex');
}

function bounded(value, fallback, min, max) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.trunc(n))) : fallback;
}

export function skillsSettings(config = {}) {
  return {
    enabled: config.githubSkillsEnabled !== false,
    count: bounded(config.githubSkillsPerDigest, 3, 1, 3),
    historyDays: bounded(config.githubSkillsHistoryDays, 90, 1, 365),
    budgetMs: bounded(config.githubSkillsFetchBudgetMs, 20000, 1000, 30000),
    maxRequests: bounded(config.githubSkillsMaxRequests, 36, 1, 50),
    token: config.githubSkillsToken || '',
  };
}

export function normalizeSkillText(text) {
  return String(text || '').toLowerCase().replace(/https?:\/\/\S+/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function isRepeatedSkill(item, history) {
  const tokens = new Set(item.dedupText.split(' '));
  return history.some((old) => {
    if ((old.skill_key || old.key) === item.key || (old.content_hash || old.contentHash) === item.contentHash) return true;
    const oldText = old.dedup_text || old.dedupText || '';
    const previous = new Set(oldText.split(' '));
    const shared = [...tokens].filter((word) => previous.has(word)).length;
    const similarity = shared / Math.max(tokens.size, previous.size, 1);
    return similarity >= 0.85 || (old.name === item.name && similarity >= 0.6);
  });
}

export function parseSkillDocument(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(text);
  if (!match) throw new Error('missing-frontmatter');
  const parsed = parseDocument(match[1], { schema: 'core', uniqueKeys: true });
  if (parsed.errors.length) throw new Error('invalid-frontmatter');
  const meta = parsed.toJS({ maxAliasCount: 0 });
  if (!meta || typeof meta.name !== 'string' || !/^[a-z\d](?:[a-z\d-]{0,62}[a-z\d])?$/.test(meta.name)
    || typeof meta.description !== 'string' || meta.description.trim().length < 20
    || meta.description.length > 1200 || match[2].trim().length < 100) {
    throw new Error('incomplete-skill');
  }
  return { name: meta.name, description: meta.description.trim(), compatibility: String(meta.compatibility || ''),
    license: typeof meta.license === 'string' ? meta.license : '', body: match[2].trim() };
}

async function limitedBody(response, maxBytes) {
  if (Number(response.headers.get('content-length')) > maxBytes) throw new Error('response-too-large');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) throw new Error('response-too-large');
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createGitHubReader(settings, fetchImpl = fetch) {
  const deadline = Date.now() + settings.budgetMs;
  let requests = 0;
  let rateLimited = false;
  return {
    get requests() { return requests; },
    get exhausted() { return requests >= settings.maxRequests || Date.now() >= deadline; },
    async read(url, { json = true, maxBytes = 3000000 } = {}) {
      if (this.exhausted) throw new Error('github-budget-exhausted');
      const target = new URL(url);
      if (target.protocol !== 'https:' || !['api.github.com', 'raw.githubusercontent.com'].includes(target.hostname)) {
        throw new Error('unsupported-host');
      }
      if (rateLimited && target.hostname === 'api.github.com' && !target.pathname.startsWith('/search/')) {
        throw new Error('github-core-rate-limit');
      }
      requests++;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(5000, Math.max(1, deadline - Date.now())));
      const headers = { 'User-Agent': 'GDN-Skill-Discovery', Accept: 'application/vnd.github+json' };
      if (target.hostname === 'api.github.com') {
        headers['X-GitHub-Api-Version'] = '2022-11-28';
        if (settings.token) headers.Authorization = `Bearer ${settings.token}`;
      }
      try {
        const response = await fetchImpl(target.toString(), { headers, signal: controller.signal, redirect: 'error' });
        if (!target.pathname.startsWith('/search/')
          && (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0')) {
          rateLimited = true;
        }
        if (!response.ok) throw new Error(`github-http-${response.status}`);
        const body = await limitedBody(response, maxBytes);
        return json ? JSON.parse(body) : body;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

function pathUrl(path) {
  return path.split('/').map(encodeURIComponent).join('/');
}

async function loadRepository(repo, db, reader, now) {
  if (!REPO_PATTERN.test(repo)) throw new Error('invalid-repository');
  const key = `repository:${repo.toLowerCase()}`;
  const cached = readSkillCache(db, key, DAY_MS, now);
  if (cached) return cached;
  const meta = await reader.read(`https://api.github.com/repos/${repo}`);
  if (meta.private || meta.archived || meta.disabled || meta.fork) throw new Error('inactive-or-fork');
  const commit = await reader.read(`https://api.github.com/repos/${repo}/commits/${encodeURIComponent(meta.default_branch)}`);
  if (!/^[a-f\d]{40}$/i.test(commit.sha)) throw new Error('missing-commit');
  const tree = await reader.read(`https://api.github.com/repos/${repo}/git/trees/${commit.commit.tree.sha}?recursive=1`);
  if (tree.truncated || !Array.isArray(tree.tree)) throw new Error('incomplete-tree');
  const result = { repo, ref: commit.sha, stars: meta.stargazers_count || 0,
    license: meta.license?.spdx_id === 'NOASSERTION' ? '' : meta.license?.spdx_id || '',
    files: tree.tree.filter((file) => file.type === 'blob').map(({ path, size, mode }) => ({ path, size, mode })) };
  writeSkillCache(db, key, result, now);
  return result;
}

async function discoverRepositories(db, reader, now) {
  const key = 'discovered-repositories';
  const cached = readSkillCache(db, key, DAY_MS, now);
  if (cached) return cached;
  const cutoff = new Date(now.getTime() - 180 * DAY_MS).toISOString().slice(0, 10);
  const query = `topic:agent-skills archived:false fork:false stars:>=10 pushed:>=${cutoff}`;
  const result = await reader.read(`https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=updated&per_page=20`);
  if (result.incomplete_results || !Array.isArray(result.items)) throw new Error('incomplete-search');
  const repos = result.items.filter((item) => !item.fork && !item.archived && !item.private)
    .map((item) => item.full_name).filter((repo) => REPO_PATTERN.test(repo) && !SEED_REPOS.includes(repo));
  writeSkillCache(db, key, repos, now);
  return repos;
}

export function skillCategory(text) {
  // Long trigger/skip lists describe unrelated tasks; classify the stated
  // purpose, not an incidental word hundreds of characters later.
  const purpose = String(text).split(/\bUse (?:this )?when\b/i)[0].slice(0, 240);
  if (/\b(?:art(?:work|istic)?|creativ\w*|music\w*|audio|video|posters?|animat\w*|canvas|design\w*)\b/i.test(purpose)) return 'Творчество';
  if (/document|pdf|spreadsheet|slides|presentation|writing|copywrit/i.test(purpose)) return 'Документы и тексты';
  if (/research|learning|teach|study|travel|personal|planning|productivity|discernment|reasoning/i.test(purpose)) return 'Исследования и жизнь';
  return 'Разработка и инструменты';
}

async function reviewSkill(catalog, file, reader) {
  const folder = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
  const files = catalog.files.filter((entry) => !folder || entry.path.startsWith(`${folder}/`));
  const code = files.filter((entry) => CODE_PATTERN.test(entry.path));
  if (file.mode === '120000' || file.size > 30000 || code.length > 5
    || files.some((entry) => BINARY_PATTERN.test(entry.path))
    || code.some((entry) => entry.size > 30000 || entry.mode === '120000')) throw new Error('unreviewable-skill');
  const read = (entry) => reader.read(`https://raw.githubusercontent.com/${catalog.repo}/${catalog.ref}/${pathUrl(entry.path)}`,
    { json: false, maxBytes: 30000 });
  const text = await read(file);
  const skill = parseSkillDocument(text);
  if (!skill.license && !catalog.license && !files.some((entry) => /(?:^|\/)licen[cs]e(?:\.\w+)?$/i.test(entry.path))) {
    throw new Error('missing-license');
  }
  const references = files.filter((entry) => entry.path !== file.path && /\.md$/i.test(entry.path) && text.includes(entry.path.split('/').at(-1)));
  if (references.length > 3 || references.some((entry) => entry.size > 30000 || entry.mode === '120000')) {
    throw new Error('unreviewable-references');
  }
  const support = [];
  for (const entry of [...code, ...references]) support.push(await read(entry));
  const allText = [text, ...support].join('\n');
  if (RISK_PATTERNS.some((pattern) => pattern.test(allText))) throw new Error('risky-instructions');
  if (/^.{0,80}(?:deprecated|no longer maintained|not maintained)/im.test(skill.body.slice(0, 500))) throw new Error('deprecated-skill');
  const requirements = [];
  if (skill.compatibility) requirements.push(`По автору: ${skill.compatibility.replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').slice(0, 160)}`);
  if (/api[_ -]?key|requires?.{0,25}(?:api|account|subscription)|paid api/i.test(allText)) requirements.push('Упоминает API или учётную запись; доступ и цену нужно проверить.');
  if (/\bMCP\b/.test(allText)) requirements.push('Упоминает MCP; потребуется проверить подключение инструментов.');
  if (code.length) requirements.push(`Скриптов просмотрено: ${code.length}; окружение и зависимости нужно проверить.`);
  if (/claude|copilot/i.test(text)) requirements.push('Есть привязки к Claude/Copilot; может понадобиться адаптация.');
  const dedupText = normalizeSkillText(`${skill.description} ${skill.body}`).split(' ').slice(0, 700).join(' ');
  return { key: `${catalog.repo}/${folder}`.toLowerCase(), repo: catalog.repo, name: skill.name,
    description: skill.description, excerpt: skill.body.slice(0, 1800),
    category: skillCategory(`${skill.name} ${skill.description}`),
    url: `https://github.com/${catalog.repo}/tree/${catalog.ref}${folder ? `/${pathUrl(folder)}` : ''}`,
    ref: catalog.ref, license: skill.license || catalog.license || 'See repository license',
    contentHash: hash(normalizeSkillText(skill.body)), dedupText, requirements: requirements.slice(0, 3),
    reviewedScripts: code.length, reviewedReferences: references.length };
}

export async function collectGitHubSkills(db, config = {}, { fetchImpl = fetch, now = new Date(), history = [] } = {}) {
  const settings = skillsSettings(config);
  const diagnostics = { requests: 0, repositories: 0, rejected: 0, rejectionReasons: {}, duplicates: 0, sourceErrors: [] };
  if (!settings.enabled) return { candidates: [], diagnostics };
  const reader = createGitHubReader(settings, fetchImpl);
  const date = now.toISOString().slice(0, 10);
  const order = (key) => hash(`${date}:${key}`);
  const seeds = [...SEED_REPOS].sort((a, b) => order(a).localeCompare(order(b)));
  let extra = [];
  try { extra = await discoverRepositories(db, reader, now); } catch { diagnostics.sourceErrors.push('discovery-unavailable'); }
  // Interleave community and established sources so one catalogue cannot
  // consume the entire daily review/request budget.
  const community = extra.sort((a, b) => order(a).localeCompare(order(b))).slice(0, 2);
  const repos = [seeds[0], community[0], seeds[1], community[1], ...seeds.slice(2)].filter(Boolean);
  const catalogs = [];
  for (const repo of repos) {
    try { catalogs.push(await loadRepository(repo, db, reader, now)); diagnostics.repositories++; }
    catch { diagnostics.sourceErrors.push(`${repo}:unavailable`); }
  }
  const queues = catalogs.map((catalog) => ({ catalog, accepted: 0, files: catalog.files
    .filter((entry) => /(?:^|\/)SKILL\.md$/.test(entry.path)
      && !/(?:^|\/)(?:node_modules|\.system|templates?|examples?|tests?)(?:\/|$)/i.test(entry.path)
      && !history.some((old) => old.skill_key === `${catalog.repo}/${entry.path.replace(/\/?SKILL\.md$/, '')}`.toLowerCase()))
    .sort((a, b) => order(a.path).localeCompare(order(b.path))) }));
  const candidates = [];
  let reviewed = 0;
  while (candidates.length < 6 && reviewed < 16 && !reader.exhausted && queues.some((queue) => queue.files.length)) {
    for (const queue of queues) {
      if (!queue.files.length || reader.exhausted || candidates.length >= 6 || reviewed >= 16) continue;
      const categories = new Set(candidates.map((item) => item.category));
      const variedIndex = queue.files.findIndex((entry) => !categories.has(skillCategory(entry.path)));
      const [file] = queue.files.splice(Math.max(0, variedIndex), 1);
      reviewed++;
      try {
        const item = await reviewSkill(queue.catalog, file, reader);
        if (isRepeatedSkill(item, [...history, ...candidates])) { diagnostics.duplicates++; continue; }
        candidates.push(item);
        queue.accepted++;
        if (queue.accepted >= 2) queue.files = [];
      } catch (error) {
        diagnostics.rejected++;
        const known = ['unreviewable-skill', 'missing-license', 'unreviewable-references',
          'risky-instructions', 'deprecated-skill', 'missing-frontmatter', 'invalid-frontmatter', 'incomplete-skill'];
        const reason = known.includes(error.message) ? error.message : 'read-unavailable';
        diagnostics.rejectionReasons[reason] = (diagnostics.rejectionReasons[reason] || 0) + 1;
      }
    }
  }
  diagnostics.requests = reader.requests;
  return { candidates, diagnostics };
}
