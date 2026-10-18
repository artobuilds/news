import { config as dotenvConfig } from 'dotenv';
import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

dotenvConfig();

const __dirname = dirname(fileURLToPath(import.meta.url));
const parentDir = join(__dirname, '..');  // news-digest-pipeline root
const newsRoot = join(parentDir, '..');   // News/ directory with prompt files

// Prompts are looked up in three places, in order:
//   1. /app/prompts        — Docker volume mount
//   2. <pipeline>/prompts  — bare-metal (systemd) deploy ships them here
//   3. News/ parent dir    — local dev
const dockerPromptsDir = '/app/prompts';
const localPromptsDir = join(parentDir, 'prompts');
const promptsDir = existsSync(join(dockerPromptsDir, 'prompt.md'))
  ? dockerPromptsDir
  : existsSync(join(localPromptsDir, 'prompt.md'))
  ? localPromptsDir
  : newsRoot;

// Absolute paths to all editable source files. Exported so the settings API
// can read/write the exact same files config.js loads from.
export const paths = {
  promptsDir,
  commentaryPrompt: join(promptsDir, 'prompt.md'),
  assemblyPrompt: join(promptsDir, 'assembly_prompt.md'),
  deepPrompt: join(promptsDir, 'prompt_deep.md'),
  configMd: join(promptsDir, 'config.md'),
  env: join(parentDir, '.env'),
};

function readFileOrWarn(filePath, label) {
  try {
    return readFileSync(filePath, 'utf-8');
  } catch (err) {
    console.warn(`[config] Warning: could not read ${label} at ${filePath}`);
    return '';
  }
}

function parseConfigMd(text) {
  const result = {
    hashtag: '#новости',
    courseMention: '',
    boundaryIntent: '',
    hashtagsSuffix: '',
  };

  if (!text) return result;

  const sections = text.split(/^## /m);

  for (const section of sections) {
    const lines = section.trim().split('\n');
    const heading = lines[0]?.trim().toLowerCase() || '';
    const body = lines.slice(1).join('\n').trim();

    if (heading.startsWith('хэштеги в конце') || heading.startsWith('хештеги в конце')) {
      result.hashtagsSuffix = body.trim();
    } else if (heading.startsWith('хэштег') || heading.startsWith('хештег')) {
      result.hashtag = body.trim() || '#новости';
    } else if (heading.includes('упоминание курса')) {
      result.courseMention = body.trim();
    } else if (heading.includes('граница') || heading.includes('отписка')) {
      result.boundaryIntent = body.trim();
    }
  }

  // Extract hashtags suffix from boundary section or end of file
  const hashtagMatch = text.match(/добавлять в конце поста хе[шс]теги:\s*\n+([\s\S]*?)(?:\n##|\n\n\n|$)/i);
  if (hashtagMatch) {
    result.hashtagsSuffix = hashtagMatch[1].trim();
  }

  return result;
}

/**
 * Build the full settings object from the current environment and source files.
 * Pure read — does not mutate anything.
 */
function buildConfig() {
  const commentaryPrompt = readFileOrWarn(paths.commentaryPrompt, 'prompt.md');
  const assemblyPrompt = readFileOrWarn(paths.assemblyPrompt, 'assembly_prompt.md');
  const deepPrompt = readFileOrWarn(paths.deepPrompt, 'prompt_deep.md');
  const configMdRaw = readFileOrWarn(paths.configMd, 'config.md');
  const parsedConfig = parseConfigMd(configMdRaw);

  return {
    port: parseInt(process.env.PORT || '3000', 10),
    apiSecretKey: process.env.API_SECRET_KEY || '',
    anthropicApiKey: process.env.ANTHROPIC_API_KEY || '',
    falKey: process.env.FAL_KEY || '',
    claudeModel: process.env.CLAUDE_MODEL || 'claude-sonnet-4-20250514',

    // LLM vendor selection. claudeModel above is the active model id, shared by
    // both vendors (it just holds whatever model id the user picked).
    llmVendor: process.env.LLM_VENDOR || 'anthropic', // 'anthropic' | 'openai'
    anthropicBaseUrl: process.env.ANTHROPIC_BASE_URL || '',
    openaiBaseUrl: process.env.OPENAI_BASE_URL || '',
    openaiApiKey: process.env.OPENAI_API_KEY || '', // secret
    // Used only by the OpenAI Responses API. High keeps the daily digest
    // quality-focused without paying the latency and token cost of max.
    openaiReasoningEffort: process.env.LLM_REASONING_EFFORT || 'high',
    geminiApiKey: process.env.GEMINI_API_KEY || '', // secret (planned integrations)
    dbPath: process.env.DB_PATH || './data/news-digest.db',
    ntfyTopic: process.env.NTFY_TOPIC || '',
    articleThreshold: parseInt(process.env.ARTICLE_THRESHOLD || '15', 10),
    minArticlesPerDigest: parseInt(process.env.MIN_ARTICLES_PER_DIGEST || '23', 10),
    hardMinArticlesPerDigest: parseInt(process.env.MIN_PUBLISHABLE_ARTICLES || '15', 10),
    constructiveDigestEnabled: process.env.CONSTRUCTIVE_DIGEST_ENABLED !== 'false',
    constructiveMinArticlesPerDigest: parseInt(process.env.CONSTRUCTIVE_MIN_ARTICLES || '8', 10),
    importantNegativeMaxPercent: parseInt(process.env.IMPORTANT_NEGATIVE_MAX_PERCENT || '20', 10),
    maxArticlesPerDigest: parseInt(process.env.MAX_ARTICLES_PER_DIGEST || '25', 10),
    gadgetArticlesPerDigest: parseInt(process.env.GADGET_ARTICLES_PER_DIGEST || '5', 10),
    appleArticlesPerDigest: parseInt(process.env.APPLE_ARTICLES_PER_DIGEST || '0', 10),
    marketplaceArticlesPerDigest: parseInt(process.env.MARKETPLACE_ARTICLES_PER_DIGEST || '1', 10),
    workMarketArticlesPerDigest: parseInt(process.env.WORK_MARKET_ARTICLES_PER_DIGEST || '7', 10),
    workMarketMaxArticleAgeHours: parseInt(process.env.WORK_MARKET_MAX_ARTICLE_AGE_HOURS || '36', 10),
    rssMaxArticleAgeHours: parseInt(process.env.RSS_MAX_ARTICLE_AGE_HOURS || '36', 10),
    rssFallbackMaxArticleAgeHours: parseInt(process.env.RSS_FALLBACK_MAX_ARTICLE_AGE_HOURS || '72', 10),
    rssMaxArticlesPerSource: parseInt(process.env.RSS_MAX_ARTICLES_PER_SOURCE || '2', 10),
    rssRecoveryMaxArticleAgeHours: parseInt(process.env.RSS_RECOVERY_MAX_ARTICLE_AGE_HOURS || '120', 10),
    rssRecoveryMaxArticlesPerSource: parseInt(process.env.RSS_RECOVERY_MAX_ARTICLES_PER_SOURCE || '2', 10),
    rssFetchRetries: parseInt(process.env.RSS_FETCH_RETRIES || '2', 10),
    semanticDedupEnabled: process.env.SEMANTIC_DEDUP_ENABLED !== 'false',
    semanticDedupHistoryDays: parseInt(process.env.SEMANTIC_DEDUP_HISTORY_DAYS || '30', 10),
    semanticDedupMaxPairs: parseInt(process.env.SEMANTIC_DEDUP_MAX_PAIRS || '40', 10),

    githubSkillsEnabled: process.env.GITHUB_SKILLS_ENABLED !== 'false',
    githubSkillsPerDigest: parseInt(process.env.GITHUB_SKILLS_PER_DIGEST || '3', 10),
    githubSkillsHistoryDays: parseInt(process.env.GITHUB_SKILLS_HISTORY_DAYS || '90', 10),
    githubSkillsFetchBudgetMs: parseInt(process.env.GITHUB_SKILLS_FETCH_BUDGET_MS || '20000', 10),
    githubSkillsMaxRequests: parseInt(process.env.GITHUB_SKILLS_MAX_REQUESTS || '36', 10),
    // Optional public-repository token, never personal browser credentials.
    githubSkillsToken: process.env.GITHUB_SKILLS_TOKEN || '',

    // Public marketplace research runs in Apify Cloud. No marketplace login,
    // cookies, browser profile, or private account data is ever supplied.
    apifyApiToken: process.env.APIFY_API_TOKEN || '',
    apifyWeeklyMarketEnabled: process.env.APIFY_WEEKLY_MARKET_ENABLED === 'true',
    apifyUpworkEnabled: process.env.APIFY_UPWORK_ENABLED === 'true',
    apifyUpworkMaxItems: parseInt(process.env.APIFY_UPWORK_MAX_ITEMS || '30', 10),
    apifyUpworkKeywords: process.env.APIFY_UPWORK_KEYWORDS
      || 'n8n Make.com Zapier AI automation AI agent',
    apifyFiverrEnabled: process.env.APIFY_FIVERR_ENABLED === 'true',
    apifyFiverrMaxItems: parseInt(process.env.APIFY_FIVERR_MAX_ITEMS || '30', 10),
    apifyFiverrWeekday: parseInt(process.env.APIFY_FIVERR_WEEKDAY || '1', 10),
    apifyFiverrQueries: (process.env.APIFY_FIVERR_QUERIES
      || 'n8n automation|Make.com automation|AI agent automation')
      .split('|')
      .map((value) => value.trim())
      .filter(Boolean),
    checkIntervalMs: parseInt(process.env.CHECK_INTERVAL_MS || '60000', 10),
    // The daily n8n workflow owns collection and generation in production.
    autoQueueEnabled: process.env.AUTO_QUEUE_ENABLED === 'true',
    nodeEnv: process.env.NODE_ENV || 'development',

    // Active commentary scenario for Phase A: 'sarcastic' (prompt.md) or
    // 'architect' (prompt_deep.md). Assembly (Phase B) is scenario-independent.
    activeScenario: process.env.ACTIVE_SCENARIO || 'sarcastic',

    // Publishers
    facebookPageId: process.env.FACEBOOK_PAGE_ID || '',
    facebookPageAccessToken: process.env.FACEBOOK_PAGE_ACCESS_TOKEN || '',
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
    telegramChatId: process.env.TELEGRAM_CHAT_ID || '',
    telegramPublishChatId: process.env.TELEGRAM_PUBLISH_CHAT_ID || '',
    telegramAlertChatId: process.env.TELEGRAM_ALERT_CHAT_ID || '',
    n8nDailyTriggerSecret: process.env.N8N_DAILY_TRIGGER_SECRET || '',
    n8nWeeklyTriggerSecret: process.env.N8N_WEEKLY_TRIGGER_SECRET || '',
    youtubeAccessToken: process.env.YOUTUBE_ACCESS_TOKEN || '',
    youtubeChannelId: process.env.YOUTUBE_CHANNEL_ID || '',

    // Planned integrations (placeholders for status display only — pipelines
    // are not implemented yet).
    instagramAccessToken: process.env.INSTAGRAM_ACCESS_TOKEN || '',
    instagramAccountId: process.env.INSTAGRAM_ACCOUNT_ID || '',
    tiktokAccessToken: process.env.TIKTOK_ACCESS_TOKEN || '',

    // Telegram webhook
    telegramWebhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET || '',
    baseUrl: process.env.BASE_URL || '',

    // Raw config.md text (kept for the settings editor)
    configMdRaw,

    // Prompts (loaded from parent directory files)
    commentaryPrompt,
    assemblyPrompt,
    deepPrompt,

    // Parsed config.md values
    hashtag: parsedConfig.hashtag,
    courseMention: parsedConfig.courseMention,
    boundaryIntent: parsedConfig.boundaryIntent,
    hashtagsSuffix: parsedConfig.hashtagsSuffix,
  };
}

// Live config object. NOT frozen — importers hold this reference and read
// properties at call time, so reloadConfig() mutating it in place propagates.
const appConfig = buildConfig();

/**
 * Reload configuration in place: re-read .env (override existing process.env),
 * re-read the four source files, re-parse config.md, then reassign every
 * property on the SAME appConfig object so existing importers see new values.
 * Returns the same appConfig reference.
 */
export function reloadConfig() {
  dotenvConfig({ path: paths.env, override: true });
  const fresh = buildConfig();

  // Drop properties that no longer exist, then copy fresh values in place.
  for (const key of Object.keys(appConfig)) {
    if (!(key in fresh)) delete appConfig[key];
  }
  Object.assign(appConfig, fresh);

  return appConfig;
}

export default appConfig;
