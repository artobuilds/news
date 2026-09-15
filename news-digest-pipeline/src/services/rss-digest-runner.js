import { createHash } from 'crypto';
import config from '../config.js';
import {
  deleteArticle,
  deleteDigestAndReleaseArticles,
  getDb,
  getDigest,
  insertArticle,
  recordDuplicateArticle,
  resetArticlesForRetry,
} from '../db/index.js';
import { generateDigest } from './digest-generator.js';
import { publishDigest } from './publishers/index.js';
import { resolveHistoricalDuplicates } from './semantic-dedup.js';

const DEFAULT_MIN_ARTICLES = 23;
const DEFAULT_HARD_MIN_ARTICLES = 15;
const DEFAULT_CONSTRUCTIVE_MIN_ARTICLES = 8;
const DEFAULT_IMPORTANT_NEGATIVE_MAX_PERCENT = 20;
const DEFAULT_MAX_ARTICLES = 25;
const DEFAULT_GADGET_ARTICLES = 5;
const DEFAULT_APPLE_ARTICLES = 0;
const DEFAULT_MARKETPLACE_ARTICLES = 1;
const DEFAULT_WORK_MARKET_ARTICLES = 7;
const DEFAULT_WORK_MARKET_MAX_AGE_HOURS = 36;
const DEFAULT_MAX_AGE_HOURS = 36;
const DEFAULT_FALLBACK_MAX_AGE_HOURS = 72;
const DEFAULT_MAX_PER_SOURCE = 2;
const DEFAULT_RECOVERY_MAX_AGE_HOURS = 120;
const DEFAULT_RECOVERY_MAX_PER_SOURCE = 2;
const DEFAULT_FETCH_RETRIES = 2;
const FETCH_CANDIDATES = 80;
const FEED_TIMEOUT_MS = 15000;
const DEFAULT_EVENT_HISTORY_DAYS = 30;

const WORK_MARKET_CATEGORIES = new Set(['upwork', 'fiverr', 'linkedin', 'freelance-market']);
const workMarketFeedTerms = [
  'ai', 'automation', 'freelance', 'freelancer', 'gig economy', 'independent work', 'contractor',
  'contingent workforce', 'future of work', 'remote work', 'hiring', 'jobs', 'job market', 'labor market',
  'talent marketplace', 'skills demand', 'upwork', 'fiverr', 'linkedin', 'n8n', 'zapier', 'make.com',
];
const strictFreelanceFeedTerms = [
  'freelance', 'freelancer', 'gig economy', 'independent work', 'contractor', 'contingent workforce',
  'talent marketplace', 'creator economy', 'upwork', 'fiverr',
];
const blockedSocialPublisherDomains = [
  'facebook.com',
  'instagram.com',
  'linkedin.com',
  'quora.com',
  'reddit.com',
  'threads.net',
  'tiktok.com',
  'twitter.com',
  'x.com',
  'youtube.com',
];
const trustedWorkMarketPublisherDomains = [
  'reuters.com', 'apnews.com', 'bbc.com', 'bbc.co.uk', 'axios.com', 'bloomberg.com',
  'cnbc.com', 'wsj.com', 'nytimes.com', 'ft.com', 'theguardian.com', 'fortune.com',
  'fastcompany.com', 'businessinsider.com', 'forbes.com', 'techcrunch.com',
  'theverge.com', 'wired.com', 'zdnet.com', 'arstechnica.com', 'venturebeat.com',
  'techradar.com', 'thenextweb.com', 'theregister.com', 'semafor.com', 'pymnts.com',
  'hrdive.com', 'worklife.news', 'allwork.space', 'freelanceinformer.com',
  'hiringlab.org', 'dev.ua', 'indianexpress.com', 'gulfbusiness.com', 'tnglobal.com',
];

export const sources = [
  { name: 'TechCrunch AI', brand: 'TechCrunch', url: 'https://techcrunch.com/category/artificial-intelligence/feed/' },
  { name: 'VentureBeat AI', url: 'https://venturebeat.com/category/ai/feed/' },
  { name: 'The Verge AI', brand: 'The Verge', url: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml' },
  { name: 'Ars Technica', brand: 'Ars Technica', url: 'https://feeds.arstechnica.com/arstechnica/technology-lab' },
  { name: 'MIT News AI', url: 'https://news.mit.edu/topic/mitartificial-intelligence2-rss.xml' },
  { name: 'OpenAI News', url: 'https://openai.com/news/rss.xml' },
  { name: 'Google AI Blog', brand: 'Google', url: 'https://blog.google/technology/ai/rss/' },
  { name: 'NVIDIA Blog', url: 'https://blogs.nvidia.com/feed/' },
  { name: 'Hugging Face', url: 'https://huggingface.co/blog/feed.xml' },
  { name: 'Wired AI', url: 'https://www.wired.com/feed/tag/ai/latest/rss' },
  { name: 'ZDNet AI', url: 'https://www.zdnet.com/topic/artificial-intelligence/rss.xml' },
  { name: 'IEEE Spectrum AI', brand: 'IEEE Spectrum', url: 'https://spectrum.ieee.org/feeds/topic/artificial-intelligence.rss' },
  { name: 'MIT Technology Review AI', url: 'https://www.technologyreview.com/topic/artificial-intelligence/feed/' },
  { name: '404 Media', url: 'https://www.404media.co/rss/' },
  { name: 'Google DeepMind', brand: 'Google', url: 'https://deepmind.google/blog/rss.xml' },
  {
    name: 'Google Research',
    brand: 'Google',
    url: 'https://research.google/blog/rss/',
    minSummaryLength: 0,
    enrichArticleSummary: true,
  },
  { name: 'Microsoft Research', url: 'https://www.microsoft.com/en-us/research/feed/' },
  { name: 'The Decoder', url: 'https://the-decoder.com/feed/' },
  { name: 'Simon Willison', url: 'https://simonwillison.net/atom/everything/' },
  { name: 'BBC Technology', url: 'https://feeds.bbci.co.uk/news/technology/rss.xml' },
  { name: 'The Register AI/ML', url: 'https://www.theregister.com/software/ai_ml/headlines.atom' },
  // Official engineering/research feeds widen the pool without introducing a
  // generic news search that could pull politics or low-quality reposts.
  { name: 'GitHub Blog', brand: 'GitHub', url: 'https://github.blog/feed/' },
  { name: 'GitHub Changelog', brand: 'GitHub', url: 'https://github.blog/changelog/feed/' },
  { name: 'Mozilla Hacks', url: 'https://hacks.mozilla.org/feed/' },
  { name: 'Meta Engineering', url: 'https://engineering.fb.com/feed/' },
  { name: 'Google Developers Blog', brand: 'Google', url: 'https://developers.googleblog.com/feeds/posts/default?alt=rss' },
  { name: 'Cloudflare Blog', url: 'https://blog.cloudflare.com/rss/' },
  { name: 'TechCrunch Security', brand: 'TechCrunch', url: 'https://techcrunch.com/category/security/feed/' },
  { name: 'BleepingComputer', url: 'https://www.bleepingcomputer.com/feed/' },
  { name: 'SecurityWeek', url: 'https://www.securityweek.com/feed/' },
  { name: 'The Hacker News', url: 'https://thehackernews.com/feeds/posts/default' },
  { name: 'Krebs on Security', url: 'https://krebsonsecurity.com/feed/' },
  { name: 'InfoQ', url: 'https://feed.infoq.com/' },
  { name: 'Docker Blog', url: 'https://www.docker.com/blog/feed/' },
  { name: 'Stack Overflow Blog', url: 'https://stackoverflow.blog/feed/' },
  { name: 'The New Stack', url: 'https://thenewstack.io/feed/' },
  { name: 'Hackaday', category: 'gadgets', url: 'https://hackaday.com/blog/feed/' },
  { name: 'TechCrunch Gadgets', brand: 'TechCrunch', category: 'gadgets', url: 'https://techcrunch.com/category/gadgets/feed/' },
  { name: 'Ars Technica Gear & Gadgets', brand: 'Ars Technica', category: 'gadgets', url: 'https://feeds.arstechnica.com/arstechnica/gadgets' },
  { name: 'The Verge Gadgets', brand: 'The Verge', category: 'gadgets', url: 'https://www.theverge.com/rss/gadgets/index.xml' },
  { name: 'Engadget', category: 'gadgets', url: 'https://www.engadget.com/rss.xml' },
  { name: '9to5Google', category: 'gadgets', url: 'https://9to5google.com/feed/' },
  { name: 'Android Authority', category: 'gadgets', url: 'https://www.androidauthority.com/feed/' },
  { name: 'GSMArena', category: 'gadgets', url: 'https://www.gsmarena.com/rss-news-reviews.php3' },
  { name: 'The Robot Report', category: 'gadgets', url: 'https://www.therobotreport.com/feed/' },
  { name: 'IEEE Spectrum Robotics', brand: 'IEEE Spectrum', category: 'gadgets', url: 'https://spectrum.ieee.org/feeds/topic/robotics.rss' },
  {
    name: 'Google News Upwork Market',
    category: 'upwork',
    usePublisherAsBrand: true,
    url: 'https://news.google.com/rss/search?q=%22Upwork%22%20(freelance%20OR%20freelancer%20OR%20hiring%20OR%20jobs%20OR%20demand%20OR%20fees%20OR%20policy)%20-site%3Aupwork.com%20-site%3Ainvestors.upwork.com%20when%3A3d&hl=en-US&gl=US&ceid=US%3Aen',
    requiredTitleTerms: ['upwork'],
    blockedTitleFragments: ['[hiring]', 'job opening', 'apply now', 'vacancy', '@lifted'],
    allowedPublisherDomains: trustedWorkMarketPublisherDomains,
    blockedPublisherDomains: ['upwork.com', ...blockedSocialPublisherDomains],
  },
  {
    name: 'Redwater Upwork Automation Market',
    category: 'upwork',
    url: 'https://upwork.redwaterrev.com/rss.xml',
    minSummaryLength: 0,
    enrichArticleSummary: true,
    requiredAnyTerms: workMarketFeedTerms,
  },
  {
    name: 'Google News Fiverr Market',
    category: 'fiverr',
    usePublisherAsBrand: true,
    url: 'https://news.google.com/rss/search?q=%22Fiverr%22%20(freelance%20OR%20freelancer%20OR%20hiring%20OR%20jobs%20OR%20demand%20OR%20fees%20OR%20policy)%20-site%3Afiverr.com%20-site%3Ainvestors.fiverr.com%20when%3A3d&hl=en-US&gl=US&ceid=US%3Aen',
    requiredTitleTerms: ['fiverr'],
    blockedTitleFragments: ['promo code', 'coupon', 'apk', 'how to make money', 'insider sells shares'],
    allowedPublisherDomains: trustedWorkMarketPublisherDomains,
    blockedPublisherDomains: ['fiverr.com', ...blockedSocialPublisherDomains],
  },
  {
    name: 'Google News LinkedIn Work Market',
    category: 'linkedin',
    usePublisherAsBrand: true,
    url: 'https://news.google.com/rss/search?q=%22LinkedIn%22%20(hiring%20OR%20jobs%20OR%20freelance%20OR%20workforce%20OR%20AI%20OR%20automation)%20-site%3Alinkedin.com%20-site%3Anews.linkedin.com%20when%3A3d&hl=en-US&gl=US&ceid=US%3Aen',
    requiredTitleTerms: ['linkedin'],
    allowedPublisherDomains: trustedWorkMarketPublisherDomains,
    blockedPublisherDomains: blockedSocialPublisherDomains,
  },
  { name: 'LinkedIn Pressroom', category: 'linkedin', format: 'linkedin-pressroom', url: 'https://news.linkedin.com/' },
  {
    name: 'Google News Freelance Market',
    category: 'freelance-market',
    usePublisherAsBrand: true,
    url: 'https://news.google.com/rss/search?q=(%22freelance%20market%22%20OR%20%22gig%20economy%22%20OR%20%22independent%20work%22%20OR%20%22contingent%20workforce%22)%20(AI%20OR%20automation%20OR%20hiring%20OR%20demand%20OR%20rates%20OR%20jobs)%20when%3A2d&hl=en-US&gl=US&ceid=US%3Aen',
    requiredAnyTerms: strictFreelanceFeedTerms,
    allowedPublisherDomains: trustedWorkMarketPublisherDomains,
    blockedPublisherDomains: blockedSocialPublisherDomains,
  },
  {
    name: 'Google News AI Automation Work',
    category: 'freelance-market',
    usePublisherAsBrand: true,
    url: 'https://news.google.com/rss/search?q=(%22AI%20automation%22%20OR%20%22AI%20agents%22%20OR%20n8n%20OR%20Zapier%20OR%20%22Make.com%22)%20(freelance%20OR%20jobs%20OR%20hiring%20OR%20demand%20OR%20skills)%20when%3A2d&hl=en-US&gl=US&ceid=US%3Aen',
    requiredAnyTerms: strictFreelanceFeedTerms,
    allowedPublisherDomains: trustedWorkMarketPublisherDomains,
    blockedPublisherDomains: blockedSocialPublisherDomains,
  },
  {
    name: 'Google News Freelance Platforms',
    category: 'freelance-market',
    usePublisherAsBrand: true,
    url: 'https://news.google.com/rss/search?q=(%22Upwork%22%20OR%20%22Fiverr%22%20OR%20%22Toptal%22%20OR%20%22Contra%22%20OR%20%22Freelancer.com%22)%20(freelance%20OR%20marketplace%20OR%20AI%20OR%20automation%20OR%20hiring%20OR%20fees%20OR%20policy)%20when%3A3d&hl=en-US&gl=US&ceid=US%3Aen',
    requiredAnyTerms: strictFreelanceFeedTerms,
    allowedPublisherDomains: trustedWorkMarketPublisherDomains,
    blockedPublisherDomains: ['upwork.com', 'fiverr.com', 'freelancer.com', ...blockedSocialPublisherDomains],
  },
  {
    name: 'Indeed Hiring Lab',
    category: 'freelance-market',
    url: 'https://www.hiringlab.org/feed/',
    requiredAnyTerms: strictFreelanceFeedTerms,
  },
  {
    name: 'Allwork Space Workforce',
    brand: 'Allwork Space',
    category: 'freelance-market',
    url: 'https://allwork.space/category/workforce/feed/',
    requiredAnyTerms: strictFreelanceFeedTerms,
  },
  {
    name: 'Allwork Space Tech',
    brand: 'Allwork Space',
    category: 'freelance-market',
    url: 'https://allwork.space/category/tech/feed/',
    requiredAnyTerms: strictFreelanceFeedTerms,
  },
  { name: 'Freelancers Union', category: 'freelance-market', url: 'https://blog.freelancersunion.org/rss/' },
  {
    name: 'Freelance Informer',
    category: 'freelance-market',
    url: 'https://www.freelanceinformer.com/feed/',
    requiredAnyTerms: workMarketFeedTerms,
  },
  {
    name: 'PYMNTS Freelance Market',
    category: 'freelance-market',
    url: 'https://www.pymnts.com/feed/',
    requiredAnyTerms: strictFreelanceFeedTerms,
  },
  { name: 'Freelancing.eu', category: 'freelance-market', url: 'https://freelancingeu.substack.com/feed' },
];

const techTerms = [
  'ai', 'artificial intelligence', 'openai', 'anthropic', 'claude', 'gpt', 'gemini', 'deepmind', 'llm',
  'agent', 'model', 'robot', 'robotics', 'automation', 'software', 'coding', 'cybersecurity', 'security',
  'chip', 'semiconductor', 'nvidia', 'gpu', 'cloud', 'startup', 'data center', 'machine learning', 'neural',
  'copilot', 'cursor', 'perplexity', 'quantum', 'privacy', 'data', 'platform', 'developer', 'api',
];

const gadgetTerms = [
  'gadget', 'device', 'hardware', 'smartphone', 'phone', 'laptop', 'tablet', 'wearable', 'smartwatch',
  'earbuds', 'headphones', 'camera', 'drone', 'smart home', 'robot vacuum', 'foldable', 'vr', 'ar',
  'consumer electronics',
];

const appleEcosystemTerms = [
  'apple', 'iphone', 'ipad', 'imac', 'macbook', 'mac mini', 'mac pro', 'macos', 'airpods',
  'homepod', 'watchos', 'vision pro', 'visionos', 'apple intelligence', 'mac studio',
  'apple watch', 'apple silicon', 'siri', 'ios', 'ipados', 'airtag',
];

const appleHighImpactTerms = [
  'announce', 'announced', 'introduce', 'introduced', 'launch', 'launched', 'release', 'released',
  'major update', 'security', 'vulnerability', 'zero-day', 'exploit', 'patch', 'recall', 'acquire',
  'acquisition', 'antitrust', 'regulator', 'new chip', 'm-series', 'apple intelligence',
];

const appleLowSignalTerms = [
  'rumor', 'rumour', 'leak', 'leaks', 'tips', 'ways to', 'how to', 'deal', 'discount', 'sale', 'review', 'first look',
  'accessory', 'case', 'cover', 'battery life', 'best apps', 'wallpaper',
];

const marketplaceTerms = [
  'upwork', 'fiverr', 'linkedin', 'freelance', 'freelancer', 'freelancing', 'talent marketplace',
  'talent', 'client', 'contractor', 'gig', 'gigs', 'hiring', 'job search', 'professional network',
  'professional', 'workforce', 'creator economy', 'proposal', 'connects',
];

const constructiveActionTerms = [
  'launch', 'release', 'ship', 'introduce', 'unveil', 'roll out', 'rollout', 'deploy', 'publish',
  'expand', 'add', 'support', 'upgrade', 'update', 'improve', 'build', 'create', 'develop', 'demonstrate',
  'achieve', 'approve', 'restore', 'recover', 'fund', 'invest', 'grow', 'adopt', 'enters production',
  'запуст', 'выпуст', 'представ', 'добав', 'улучш', 'созда', 'разработ', 'восстанов', 'одобр',
];

const constructiveBenefitTerms = [
  'open source', 'open-source', 'open weights', 'available', 'faster', 'cheaper', 'lower cost', 'cuts cost',
  'save time', 'time saving', 'accessible', 'accessibility', 'repairable', 'repairability', 'safer',
  'protect', 'prevent', 'detect', 'block', 'patch', 'fix', 'efficiency', 'efficient', 'performance',
  'longer battery', 'energy saving', 'reduce waste', 'privacy preserving', 'transparency', 'disclosure',
  'открыт', 'быстр', 'дешев', 'доступн', 'безопасн', 'защит', 'исправ', 'эконом', 'прозрачн',
];

const constructiveOpportunityTerms = [
  'demand grows', 'demand rises', 'higher demand', 'hiring grows', 'hiring rises', 'new jobs',
  'rates rise', 'skills demand', 'funding', 'grant', 'expands access', 'available to', 'opportunity',
  'спрос раст', 'новые ваканс', 'ставки раст', 'финансирован', 'грант', 'новые возможност',
];

const constructiveKnowledgeTerms = [
  'research', 'study', 'report', 'benchmark', 'dataset', 'evidence', 'discovery', 'breakthrough',
  'evaluation', 'survey', 'tutorial', 'blueprint', 'guide', 'данные', 'исследован', 'отчет', 'отчёт',
  'опрос', 'руководств', 'открытие', 'прорыв',
];

const constructiveEvidenceTerms = [
  'model', 'tool', 'feature', 'api', 'platform', 'device', 'hardware', 'software', 'chip', 'service',
  'system', 'product', 'framework', 'workflow', 'application', 'interface', 'agent', 'assistant',
  'display', 'controller', 'smartphone', 'laptop', 'wearable', 'robot', 'camera',
  'jobs', 'hiring', 'demand', 'rates', 'skills', 'модель', 'инструмент', 'функци', 'платформ',
  'устройств', 'сервис', 'систем', 'продукт', 'ваканс', 'найм', 'спрос', 'навык',
];

const negativeEventTerms = [
  'hack', 'breach', 'data leak', 'leak', 'exploit', 'vulnerability', 'malware', 'ransomware',
  'scam', 'fraud', 'abuse', 'deepfake', 'outage', 'downtime', 'layoff', 'job cuts', 'fired',
  'lawsuit', 'sues', 'mass surveillance', 'user surveillance', 'workplace surveillance', 'price hike',
  'paywall', 'ban', 'recall', 'stolen', 'theft', 'exfiltrat', 'account takeover', 'crackdown',
  'time bomb', 'could kill', 'will kill', 'may kill', 'mess with', 'breaks', 'failure', 'fails',
  'bug', 'defect', 'high-risk',
  'unhealthy', 'addiction', 'harassment', 'discrimination', 'attack', 'взлом', 'утечк', 'уязвим',
  'мошен', 'скам', 'слежк', 'увольнен', 'сокращен', 'сбой', 'запрет', 'отзыв', 'атак',
];

const importantNegativeTerms = [
  'critical', 'zero-day', 'actively exploited', 'data breach', 'ransomware', 'widespread',
  'global outage', 'millions', 'regulator', 'regulation', 'antitrust', 'court', 'recall',
  'national security', 'layoff', 'job cuts', 'mass', 'large-scale', 'security vulnerability',
  'privacy violation', 'hack', 'breach', 'attack', 'критическ', 'нулевого дня', 'массов',
  'exfiltrat', 'credential theft', 'message theft', 'account takeover', 'crackdown', 'time bomb',
  'регулятор', 'антимонопол',
  'миллион', 'взлом', 'утечк', 'уязвим', 'увольнен',
];

const negativeResolutionPatterns = [
  /\bpatch(?:es|ed|ing)?\b/i,
  /\bfix(?:es|ed|ing)?\b/i,
  /\bblock(?:s|ed|ing)?\b/i,
  /\bprevent(?:s|ed|ing)?\b/i,
  /\bprotect(?:s|ed|ing)?\b/i,
  /\brestore(?:s|d|ing)?\b/i,
  /\brecover(?:s|ed|ing)?\b/i,
  /\bshuts? down\b/i,
  /\btakes? down\b/i,
  /\btakedown\b/i,
  /\bremoves? (?:malware|a scam|scams|malicious)\b/i,
  /\bdisables? malicious\b/i,
  /\b(?:transparency|labels?|safeguards?|mitigation|remediation)\b/i,
  /\bworkarounds?\b/i,
  /(?:исправ|заблок|предотврат|защит|восстанов|отключ|удал|маркиров)[а-яё]*/i,
];

const promotionalHypeTerms = [
  'revolutionary', 'game-changing', 'world-leading', 'transformative', 'reimagine', 'unlock',
  'empower', 'unprecedented', 'comments on', 'without announcing', 'no concrete', 'vague', 'rumor',
  'speculation', 'tease', 'techcrunch disrupt', 'register before', 'save up to', "don't miss",
  'reserve your seat', 'join us at', 'subscription', 'premium plan', 'paid plan', 'pricing plan',
  'ceo says', 'ceo tells', 'ceo comments', 'seems to feel', 'opinion', 'магическ', 'революцион',
  'меняет правила игры', 'беспрецедент',
];

const nonTechTerms = [
  'election', 'president', 'prime minister', 'parliament', 'congress', 'government', 'politics', 'political',
  'war', 'battlefield', 'military', 'missile', 'ceasefire', 'sanction', 'invasion', 'protest', 'diplomacy',
  'ukraine', 'russia', 'gaza', 'israel', 'iran', 'china tariffs', 'celebrity', 'football', 'basketball',
  'movie review', 'royal family', 'crime', 'murder',
];

const titleStopWords = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'by', 'for', 'from', 'in', 'into', 'is', 'it', 'of', 'on', 'or',
  'the', 'to', 'with', 'your', 'new', 'this', 'that', 'how', 'why', 'what', 'will', 'its', 'after', 'about',
  'available', 'both', 'capable', 'compare', 'compared', 'first', 'here', 'made', 'make', 'makes',
  'model', 'more', 'most', 'one',
  'как', 'что', 'это', 'для', 'или', 'при', 'про', 'без', 'под', 'над', 'уже', 'еще', 'ещё', 'его', 'ее',
  'её', 'они', 'она', 'оно', 'этот', 'эта', 'эти', 'который', 'которая', 'которые', 'после', 'перед',
]);

const tokenAliases = new Map([
  ['hacked', 'hack'],
  ['hacking', 'hack'],
  ['hacks', 'hack'],
  ['breached', 'breach'],
  ['breaches', 'breach'],
  ['models', 'model'],
  ['agents', 'agent'],
  ['systems', 'system'],
  ['updates', 'update'],
  ['updated', 'update'],
  ['launches', 'launch'],
  ['launched', 'launch'],
  ['deepfakes', 'deepfake-abuse'],
  ['deepfake', 'deepfake-abuse'],
  ['nonconsensual', 'deepfake-abuse'],
  ['nudes', 'deepfake-abuse'],
  ['nude', 'deepfake-abuse'],
  ['undress', 'deepfake-abuse'],
]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clampInteger(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function resolveRssSettings(appConfig = config, { recoveryMode = false } = {}) {
  const maxArticles = clampInteger(appConfig.maxArticlesPerDigest, DEFAULT_MAX_ARTICLES, 1, 30);
  const minArticles = Math.min(
    maxArticles,
    clampInteger(appConfig.minArticlesPerDigest, DEFAULT_MIN_ARTICLES, 1, maxArticles),
  );
  const constructiveModeEnabled = appConfig.constructiveDigestEnabled !== false
    && appConfig.constructiveDigestEnabled !== 'false';
  const configuredHardMinArticles = Math.min(
    minArticles,
    clampInteger(appConfig.hardMinArticlesPerDigest, DEFAULT_HARD_MIN_ARTICLES, 1, minArticles),
  );
  const constructiveMinArticles = Math.min(
    minArticles,
    clampInteger(
      appConfig.constructiveMinArticlesPerDigest,
      DEFAULT_CONSTRUCTIVE_MIN_ARTICLES,
      1,
      minArticles,
    ),
  );
  const hardMinArticles = constructiveModeEnabled
    ? Math.min(configuredHardMinArticles, constructiveMinArticles)
    : configuredHardMinArticles;

  const maxAgeHours = clampInteger(
    appConfig.rssMaxArticleAgeHours,
    DEFAULT_MAX_AGE_HOURS,
    1,
    168,
  );
  const regularFallbackMaxAgeHours = Math.max(
    maxAgeHours,
    clampInteger(
      appConfig.rssFallbackMaxArticleAgeHours,
      DEFAULT_FALLBACK_MAX_AGE_HOURS,
      maxAgeHours,
      168,
    ),
  );
  const regularMaxPerSource = clampInteger(
    appConfig.rssMaxArticlesPerSource,
    DEFAULT_MAX_PER_SOURCE,
    1,
    maxArticles,
  );
  const expandedFallbackMaxAgeHours = recoveryMode
    ? Math.max(
      regularFallbackMaxAgeHours,
      clampInteger(
        appConfig.rssRecoveryMaxArticleAgeHours,
        DEFAULT_RECOVERY_MAX_AGE_HOURS,
        regularFallbackMaxAgeHours,
        168,
      ),
    )
    : regularFallbackMaxAgeHours;
  // Constructive mode publishes a shorter edition instead of filling it with
  // older stories. The legacy fallback remains available when the mode is off.
  const fallbackMaxAgeHours = constructiveModeEnabled
    ? maxAgeHours
    : expandedFallbackMaxAgeHours;
  const maxPerSource = recoveryMode
    ? Math.max(
      regularMaxPerSource,
      clampInteger(
        appConfig.rssRecoveryMaxArticlesPerSource,
        DEFAULT_RECOVERY_MAX_PER_SOURCE,
        regularMaxPerSource,
        maxArticles,
      ),
    )
    : regularMaxPerSource;

  return {
    minArticles,
    hardMinArticles,
    configuredHardMinArticles,
    constructiveMinArticles,
    constructiveModeEnabled,
    importantNegativeMaxPercent: clampInteger(
      appConfig.importantNegativeMaxPercent,
      DEFAULT_IMPORTANT_NEGATIVE_MAX_PERCENT,
      0,
      40,
    ),
    maxArticles,
    maxAgeHours,
    fallbackMaxAgeHours,
    maxPerSource,
    recoveryMode,
    gadgetArticlesPerDigest: clampInteger(
      appConfig.gadgetArticlesPerDigest,
      DEFAULT_GADGET_ARTICLES,
      0,
      maxArticles,
    ),
    appleArticlesPerDigest: clampInteger(
      appConfig.appleArticlesPerDigest,
      DEFAULT_APPLE_ARTICLES,
      0,
      maxArticles,
    ),
    marketplaceArticlesPerDigest: clampInteger(
      appConfig.marketplaceArticlesPerDigest,
      DEFAULT_MARKETPLACE_ARTICLES,
      0,
      maxArticles,
    ),
    workMarketArticlesPerDigest: clampInteger(
      appConfig.workMarketArticlesPerDigest,
      DEFAULT_WORK_MARKET_ARTICLES,
      0,
      maxArticles,
    ),
    workMarketMaxAgeHours: clampInteger(
      appConfig.workMarketMaxArticleAgeHours,
      DEFAULT_WORK_MARKET_MAX_AGE_HOURS,
      1,
      maxAgeHours,
    ),
    fetchRetries: clampInteger(appConfig.rssFetchRetries, DEFAULT_FETCH_RETRIES, 0, 5),
  };
}

export function selectCandidatesWithFallback(
  items,
  settings,
  excludedUrls = new Set(),
  priorArticles = [],
) {
  const select = (maxAgeHours) => selectDigestCandidatesDetailed(items, {
    maxAgeHours,
    maxPerSource: settings.maxPerSource,
    limit: FETCH_CANDIDATES,
    gadgetArticlesPerDigest: settings.gadgetArticlesPerDigest,
    appleArticlesPerDigest: settings.appleArticlesPerDigest,
    marketplaceArticlesPerDigest: settings.marketplaceArticlesPerDigest,
    workMarketArticlesPerDigest: settings.workMarketArticlesPerDigest,
    workMarketMaxAgeHours: settings.workMarketMaxAgeHours,
    constructiveModeEnabled: settings.constructiveModeEnabled,
    importantNegativeMaxPercent: settings.importantNegativeMaxPercent,
    maxArticles: settings.maxArticles,
    excludedUrls,
    priorArticles,
  });

  const primary = select(settings.maxAgeHours);
  if (primary.selected.length >= settings.hardMinArticles
      || settings.fallbackMaxAgeHours <= settings.maxAgeHours) {
    return {
      candidates: primary.selected,
      rejectedDuplicates: primary.rejectedDuplicates,
      laneStats: primary.laneStats,
      fallbackUsed: false,
      effectiveMaxAgeHours: settings.maxAgeHours,
    };
  }

  const fallback = select(settings.fallbackMaxAgeHours);
  return {
    candidates: fallback.selected,
    rejectedDuplicates: fallback.rejectedDuplicates,
    laneStats: fallback.laneStats,
    fallbackUsed: true,
    effectiveMaxAgeHours: settings.fallbackMaxAgeHours,
  };
}

export function classifyArticleCount(count, settings) {
  if (count < settings.hardMinArticles) return 'insufficient';
  if (count < settings.minArticles) return 'degraded';
  return 'full';
}

export class InsufficientArticlesError extends Error {
  constructor(message, metrics = {}) {
    super(message);
    this.name = 'InsufficientArticlesError';
    this.retryable = false;
    this.metrics = metrics;
  }
}

function decodeXml(value = '') {
  return String(value)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function stripHtml(value = '') {
  return decodeXml(value)
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function readTag(block, name) {
  const match = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i'));
  return match ? decodeXml(match[1]).trim() : '';
}

function readAttr(block, tagName, attrName) {
  const match = block.match(new RegExp(`<${tagName}\\b[^>]*\\b${attrName}=["']([^"']+)["'][^>]*>`, 'i'));
  return match ? decodeXml(match[1]).trim() : '';
}

function readUrl(block) {
  const alternate = block.match(/<link\b[^>]*\brel=["']alternate["'][^>]*\bhref=["']([^"']+)["'][^>]*>/i)
    || block.match(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\brel=["']alternate["'][^>]*>/i);
  if (alternate) return decodeXml(alternate[1]).trim();
  return readAttr(block, 'link', 'href') || readTag(block, 'link') || readTag(block, 'guid');
}

function normalizeUrl(value) {
  try {
    const url = new URL(value);
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|mc_)/i.test(key)) url.searchParams.delete(key);
    }
    url.hash = '';
    return url.toString();
  } catch {
    return '';
  }
}

export function isBlockedPublisher(source, publisherUrl) {
  const blockedDomains = Array.isArray(source?.blockedPublisherDomains)
    ? source.blockedPublisherDomains
    : [];
  if (!blockedDomains.length || !publisherUrl) return false;
  try {
    const hostname = new URL(publisherUrl).hostname.toLowerCase().replace(/^www\./, '');
    return blockedDomains.some((domain) => {
      const normalized = String(domain || '').toLowerCase().replace(/^www\./, '');
      return hostname === normalized || hostname.endsWith(`.${normalized}`);
    });
  } catch {
    return false;
  }
}

function isAllowedPublisher(source, publisherUrl) {
  const allowedDomains = Array.isArray(source?.allowedPublisherDomains)
    ? source.allowedPublisherDomains
    : [];
  if (!allowedDomains.length) return true;
  if (!publisherUrl) return false;
  try {
    const hostname = new URL(publisherUrl).hostname.toLowerCase().replace(/^www\./, '');
    return allowedDomains.some((domain) => {
      const normalized = String(domain || '').toLowerCase().replace(/^www\./, '');
      return hostname === normalized || hostname.endsWith(`.${normalized}`);
    });
  } catch {
    return false;
  }
}

function containsTerm(text, term) {
  const normalizedTerm = String(term || '').trim().toLowerCase();
  if (!normalizedTerm) return false;
  if (normalizedTerm.length > 3) return text.includes(normalizedTerm);

  const escaped = normalizedTerm
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\s+/g, '\\s+');
  return new RegExp(`(^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, 'i').test(text);
}

function matchesRequiredSourceTerms(item, source) {
  const title = String(item.title || '').toLowerCase();
  const blockedTitleFragments = Array.isArray(source?.blockedTitleFragments)
    ? source.blockedTitleFragments
    : [];
  if (blockedTitleFragments.some((fragment) => title.includes(String(fragment).toLowerCase()))) return false;

  const requiredTerms = Array.isArray(source?.requiredAnyTerms) ? source.requiredAnyTerms : [];
  const text = `${item.title || ''} ${item.summary || ''}`.toLowerCase();
  if (requiredTerms.length > 0 && !requiredTerms.some((term) => containsTerm(text, term))) return false;

  const requiredTitleTerms = Array.isArray(source?.requiredTitleTerms) ? source.requiredTitleTerms : [];
  return requiredTitleTerms.length === 0
    || requiredTitleTerms.some((term) => containsTerm(title, term));
}

export function parseFeed(xml, source) {
  const sourceName = typeof source === 'string' ? source : source.name;
  const category = typeof source === 'string' ? 'ai-tech' : (source.category || 'ai-tech');
  const minSummaryLength = typeof source === 'string'
    ? 80
    : Math.max(0, Number(source.minSummaryLength ?? 80));
  const blocks = [
    ...(xml.match(/<item\b[\s\S]*?<\/item>/gi) || []),
    ...(xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || []),
  ];

  return blocks.map((block) => {
    const title = stripHtml(readTag(block, 'title'));
    const url = normalizeUrl(readUrl(block));
    const summary = stripHtml(
      readTag(block, 'description')
      || readTag(block, 'summary')
      || readTag(block, 'content:encoded')
      || readTag(block, 'content')
    );
    const publishedAt = readTag(block, 'pubDate') || readTag(block, 'updated') || readTag(block, 'published') || '';
    const publisher = stripHtml(readTag(block, 'source'));
    const publisherUrl = normalizeUrl(readAttr(block, 'source', 'url'));
    const sourceBrand = source?.usePublisherAsBrand
      ? (publisher || source.brand || sourceName)
      : (source?.brand || sourceName);
    return {
      title,
      url,
      summary,
      publishedAt,
      source: sourceName,
      sourceBrand,
      category,
      publisher,
      publisherUrl,
    };
  }).filter((item) => item.title
    && item.url
    && item.summary.length >= minSummaryLength
    && isAllowedPublisher(source, item.publisherUrl)
    && !isBlockedPublisher(source, item.publisherUrl)
    && matchesRequiredSourceTerms(item, source));
}

export function extractMetaDescription(html) {
  const tags = String(html || '').match(/<meta\b[^>]*>/gi) || [];
  const descriptions = new Map();
  for (const tag of tags) {
    const key = (readAttr(tag, 'meta', 'name') || readAttr(tag, 'meta', 'property')).toLowerCase();
    const content = stripHtml(readAttr(tag, 'meta', 'content'));
    if (key && content) descriptions.set(key, content);
  }
  return descriptions.get('description')
    || descriptions.get('og:description')
    || descriptions.get('twitter:description')
    || '';
}

export function extractArticleLead(html) {
  const paragraphs = String(html || '').match(/<p\b[^>]*>[\s\S]*?<\/p>/gi) || [];
  return paragraphs
    .map((paragraph) => stripHtml(paragraph))
    .find((paragraph) => paragraph.length >= 80 && paragraph.length <= 1200)
    || '';
}

async function hydrateShortSummaries(items, source) {
  const limit = clampInteger(source.summaryEnrichmentLimit, 12, 1, 20);
  const candidates = items.slice(0, limit);
  const hydrated = await Promise.all(candidates.map(async (item) => {
    if (item.summary.length >= 80) return item;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);
    try {
      const response = await fetch(item.url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; GDN/1.0)',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        },
      });
      if (!response.ok) return null;
      const html = await response.text();
      const summary = extractMetaDescription(html) || extractArticleLead(html);
      return summary.length >= 80 ? { ...item, summary } : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }));

  return [
    ...hydrated.filter(Boolean),
    ...items.slice(limit).filter((item) => item.summary.length >= 80),
  ];
}

function readClassTag(block, tagName, className) {
  const match = block.match(new RegExp(
    `<${tagName}\\b[^>]*\\bclass=["'][^"']*\\b${className}\\b[^"']*["'][^>]*>([\\s\\S]*?)<\\/${tagName}>`,
    'i',
  ));
  return match ? decodeXml(match[1]).trim() : '';
}

export function parseLinkedInPressroom(html, source = { name: 'LinkedIn Pressroom', category: 'linkedin', url: 'https://news.linkedin.com/' }) {
  const sourceName = typeof source === 'string' ? source : source.name;
  const category = typeof source === 'string' ? 'linkedin' : (source.category || 'linkedin');
  const baseUrl = typeof source === 'string' ? 'https://news.linkedin.com/' : source.url;
  const blocks = [
    ...(html.match(/<article\b[\s\S]*?<\/article>/gi) || []),
    ...(html.match(/<li\b[^>]*\bcmp-post-list__item\b[\s\S]*?<\/li>/gi) || []),
  ];

  return blocks.map((block) => {
    const headline = block.match(
      /<a\b(?=[^>]*\b(?:post-headline|cmp-post-card__title-link)\b)(?=[^>]*\bhref=["']([^"']+)["'])[^>]*>([\s\S]*?)<\/a>/i,
    );
    if (!headline) return null;
    const rawUrl = headline[1];
    const url = normalizeUrl(new URL(rawUrl, baseUrl).toString());
    const title = stripHtml(headline[2]);
    const summary = stripHtml(
      readClassTag(block, 'p', 'post-summary')
      || readClassTag(block, 'p', 'cmp-post-card__description'),
    );
    const publishedAt = readAttr(block, 'time', 'datetime')
      || stripHtml(readClassTag(block, 'time', 'date'))
      || stripHtml(readClassTag(block, 'time', 'cmp-post-card__date'));
    return {
      title,
      url,
      summary,
      publishedAt,
      source: sourceName,
      sourceBrand: source?.brand || sourceName,
      category,
    };
  }).filter((item) => item && item.title && item.url && item.summary.length >= 80);
}

function countTerms(text, terms) {
  return terms.reduce((count, term) => count + (containsTerm(text, term) ? 1 : 0), 0);
}

function countPatterns(text, patterns) {
  return patterns.reduce((count, pattern) => count + (pattern.test(text) ? 1 : 0), 0);
}

export function scoreEditorialValue(item) {
  const titleText = String(item?.title || '').toLowerCase();
  const text = [titleText, item?.summary || item?.content].filter(Boolean).join(' ').toLowerCase();
  const category = item?.category || item?.feedCategory || 'ai-tech';
  const actionScore = countTerms(text, constructiveActionTerms);
  const benefitScore = countTerms(text, constructiveBenefitTerms);
  const opportunityScore = countTerms(text, constructiveOpportunityTerms);
  const knowledgeScore = countTerms(text, constructiveKnowledgeTerms);
  const evidenceScore = countTerms(text, constructiveEvidenceTerms);
  const negativeScore = countTerms(text, negativeEventTerms);
  const importantNegativeScore = countTerms(text, importantNegativeTerms);
  // A negative article is considered resolved only when the headline itself
  // describes the remedy. Mentions such as "memory protection" in an attack
  // description must not turn an active incident into a positive story.
  const resolutionScore = countPatterns(titleText, negativeResolutionPatterns);
  const hypeScore = countTerms(text, promotionalHypeTerms);

  let constructiveScore = (Math.min(actionScore, 2) * 2)
    + (Math.min(benefitScore, 2) * 2)
    + (Math.min(opportunityScore, 2) * 2)
    + (Math.min(knowledgeScore, 2) * 2)
    + Math.min(evidenceScore, 2)
    - (Math.min(hypeScore, 2) * 2);

  if (category === 'gadgets' && negativeScore === 0 && evidenceScore > 0) constructiveScore += 2;
  if (WORK_MARKET_CATEGORIES.has(category) && negativeScore === 0 && evidenceScore > 0) {
    constructiveScore += 2;
  }

  let editorialClass = 'other';
  if (negativeScore > 0 && resolutionScore > 0 && constructiveScore >= 3) {
    editorialClass = 'constructive';
  } else if (negativeScore > 0 && importantNegativeScore > 0) {
    editorialClass = 'important-negative';
  } else if (negativeScore > 0) {
    editorialClass = 'ordinary-negative';
  } else if (constructiveScore >= 3) {
    editorialClass = 'constructive';
  }

  return {
    editorialClass,
    constructiveScore,
    negativeScore,
    importantNegativeScore,
    resolutionScore,
    hypeScore,
    editorialRankScore: editorialClass === 'constructive'
      ? 12 + Math.min(constructiveScore, 8)
      : editorialClass === 'important-negative' ? -4 : -20,
  };
}

export function isConstructiveDigestItem(meta) {
  return meta?.editorialClass === 'constructive' || meta?.editorialClass === 'important-negative';
}

export function scoreItem(item, maxAgeHours = DEFAULT_MAX_AGE_HOURS) {
  const text = [item.title, item.summary, item.source].join(' ').toLowerCase();
  const category = item.category || item.feedCategory || 'ai-tech';
  const baseTechScore = techTerms.reduce((sum, term) => sum + (containsTerm(text, term) ? 3 : 0), 0);
  const gadgetScore = category === 'gadgets'
    ? gadgetTerms.reduce((sum, term) => sum + (containsTerm(text, term) ? 3 : 0), 0)
    : 0;
  const marketplaceScore = WORK_MARKET_CATEGORIES.has(category)
    ? marketplaceTerms.reduce((sum, term) => sum + (containsTerm(text, term) ? 3 : 0), 0)
    : 0;
  const techScore = baseTechScore + gadgetScore + marketplaceScore;
  const nonTechScore = nonTechTerms.reduce((sum, term) => sum + (containsTerm(text, term) ? 4 : 0), 0);
  const appleImportanceScore = scoreAppleImportance(item);
  const timestamp = Date.parse(item.publishedAt);
  const ageHours = Number.isNaN(timestamp) ? maxAgeHours + 1 : Math.max(0, (Date.now() - timestamp) / 3600000);
  const recencyScore = Math.max(0, maxAgeHours - ageHours) / 6;
  const editorial = scoreEditorialValue(item);
  return {
    score: techScore + recencyScore - nonTechScore + appleImportanceScore,
    ageHours,
    techScore,
    gadgetScore,
    marketplaceScore,
    nonTechScore,
    appleImportanceScore,
    category,
    ...editorial,
  };
}

export function isAppleEcosystemItem(item) {
  const text = [item?.title, item?.summary].filter(Boolean).join(' ').toLowerCase();
  return appleEcosystemTerms.some((term) => containsTerm(text, term));
}

export function scoreAppleImportance(item) {
  if (!isAppleEcosystemItem(item)) return 0;
  const text = [item?.title, item?.summary].filter(Boolean).join(' ').toLowerCase();
  const highImpact = appleHighImpactTerms.filter((term) => containsTerm(text, term)).length;
  const lowSignal = appleLowSignalTerms.filter((term) => containsTerm(text, term)).length;
  return (highImpact * 4) - (lowSignal * 5) - (highImpact === 0 ? 2 : 0);
}

export function isFreshTechItem(meta, maxAgeHours = DEFAULT_MAX_AGE_HOURS) {
  if (meta.ageHours > maxAgeHours || meta.techScore < 3) return false;
  if (WORK_MARKET_CATEGORIES.has(meta.category) && meta.marketplaceScore < 3) return false;
  // A primarily political/news item is rejected even when it mentions AI once.
  return !(meta.nonTechScore >= 4 && meta.techScore < 9);
}

function titleTokens(title) {
  return new Set(
    String(title || '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .split(/\s+/)
      .map((word) => tokenAliases.get(word) || word)
      .filter((word) => word.length > 2 && !titleStopWords.has(word))
  );
}

function tokenSimilarity(a, b) {
  if (a.size === 0 || b.size === 0) return { score: 0, shared: 0, sharedTokens: [] };
  let intersection = 0;
  const sharedTokens = [];
  for (const word of a) {
    if (!b.has(word)) continue;
    intersection += 1;
    sharedTokens.push(word);
  }
  return {
    score: intersection / (a.size + b.size - intersection),
    shared: intersection,
    sharedTokens,
  };
}

export function titleSimilarity(left, right) {
  return tokenSimilarity(titleTokens(left), titleTokens(right)).score;
}

function eventTokens(item) {
  return titleTokens([item.title, item.summary || item.content].filter(Boolean).join(' '));
}

export function eventSimilarity(left, right) {
  const title = tokenSimilarity(titleTokens(left.title), titleTokens(right.title));
  const combined = tokenSimilarity(eventTokens(left), eventTokens(right));
  const duplicate = title.score >= 0.58
    || (title.shared >= 4 && title.score >= 0.34)
    || (title.shared >= 3 && combined.score >= 0.32)
    || (title.shared >= 2 && title.score >= 0.4 && combined.score >= 0.38);
  return {
    duplicate,
    score: Math.max(title.score, combined.score),
    titleScore: title.score,
    combinedScore: combined.score,
    sharedTitleTokens: title.shared,
  };
}

export function buildEventFingerprint(item) {
  const normalized = [...eventTokens(item)].sort().slice(0, 16).join('|');
  return createHash('sha256').update(normalized || String(item.url || '')).digest('hex').slice(0, 24);
}

function findEventDuplicate(item, references) {
  let best = null;
  for (const reference of references) {
    const similarity = eventSimilarity(item, reference);
    if (!similarity.duplicate || (best && best.similarity.score >= similarity.score)) continue;
    best = { reference, similarity };
  }
  return best;
}

export function applyConstructiveMixPolicy(items, settings = {}) {
  const enabled = settings.constructiveModeEnabled !== false
    && settings.constructiveModeEnabled !== 'false';
  if (!enabled) {
    return {
      selected: [...items],
      stats: {
        enabled: false,
        constructive: items.length,
        importantNegative: 0,
        trimmedImportantNegative: 0,
      },
    };
  }

  const limit = clampInteger(
    settings.maxArticles ?? settings.editorialLimit ?? settings.limit,
    DEFAULT_MAX_ARTICLES,
    1,
    100,
  );
  const maxNegativePercent = clampInteger(
    settings.importantNegativeMaxPercent,
    DEFAULT_IMPORTANT_NEGATIVE_MAX_PERCENT,
    0,
    40,
  );
  const prepared = items.map((item) => ({
    ...item,
    meta: item.meta || scoreItem(item, settings.maxAgeHours || DEFAULT_MAX_AGE_HOURS),
  }));
  const constructiveCount = prepared.filter((item) => item.meta.editorialClass === 'constructive').length;
  const eligibleNegativeCount = prepared
    .filter((item) => item.meta.editorialClass === 'important-negative').length;
  const positivesInOneDigest = Math.min(constructiveCount, limit);
  const maxByDigest = Math.floor(limit * maxNegativePercent / 100);
  const maxByRatio = maxNegativePercent === 0
    ? 0
    : Math.floor(positivesInOneDigest * maxNegativePercent / (100 - maxNegativePercent));
  const importantNegativeLimit = Math.min(maxByDigest, maxByRatio);
  let importantNegative = 0;
  const selected = [];

  for (const item of prepared) {
    if (item.meta.editorialClass === 'constructive') {
      selected.push(item);
      continue;
    }
    if (item.meta.editorialClass === 'important-negative'
        && importantNegative < importantNegativeLimit) {
      selected.push(item);
      importantNegative += 1;
    }
  }

  return {
    selected,
    stats: {
      enabled: true,
      constructive: selected.length - importantNegative,
      importantNegative,
      importantNegativeLimit,
      trimmedImportantNegative: Math.max(0, eligibleNegativeCount - importantNegative),
      excludedNonConstructive: prepared.length - constructiveCount - eligibleNegativeCount,
      maxNegativePercent,
    },
  };
}

export function selectDiverseCandidatesDetailed(items, settings = {}) {
  const maxAgeHours = settings.maxAgeHours || DEFAULT_MAX_AGE_HOURS;
  const maxPerSource = settings.maxPerSource || DEFAULT_MAX_PER_SOURCE;
  const limit = settings.limit || FETCH_CANDIDATES;
  const appleLimit = clampInteger(
    settings.appleArticlesPerDigest,
    DEFAULT_APPLE_ARTICLES,
    0,
    limit,
  );
  const excludedUrls = settings.excludedUrls instanceof Set
    ? settings.excludedUrls
    : new Set(settings.excludedUrls || []);
  const seenUrls = new Set();
  const selected = [];
  const rejectedDuplicates = [];
  const priorArticles = Array.isArray(settings.priorArticles) ? settings.priorArticles : [];
  const sourceCounts = settings.initialSourceCounts instanceof Map
    ? new Map(settings.initialSourceCounts)
    : new Map(Object.entries(settings.initialSourceCounts || {}));
  const sourceKey = (item) => item.sourceBrand || item.source;
  let appleCount = clampInteger(settings.initialAppleCount, 0, 0, limit);
  const constructiveModeEnabled = settings.constructiveModeEnabled !== false
    && settings.constructiveModeEnabled !== 'false';

  const ranked = items
    .map((item) => ({ ...item, meta: item.meta || scoreItem(item, maxAgeHours) }))
    .filter((item) => isFreshTechItem(item.meta, maxAgeHours))
    .filter((item) => !constructiveModeEnabled || isConstructiveDigestItem(item.meta))
    .sort((a, b) => {
      const editorialDelta = constructiveModeEnabled
        ? b.meta.editorialRankScore - a.meta.editorialRankScore
        : 0;
      return editorialDelta || b.meta.score - a.meta.score || a.meta.ageHours - b.meta.ageHours;
    });

  for (const item of ranked) {
    if (selected.length >= limit || seenUrls.has(item.url) || excludedUrls.has(item.url)) continue;
    const appleItem = isAppleEcosystemItem(item);
    if (appleItem && item.meta.appleImportanceScore <= 0) continue;
    if (appleItem && appleCount >= appleLimit) continue;
    const brand = sourceKey(item);
    if ((sourceCounts.get(brand) || 0) >= maxPerSource) continue;
    const match = findEventDuplicate(item, [...priorArticles, ...selected]);
    if (match) {
      rejectedDuplicates.push({
        ...item,
        duplicateOf: match.reference.url,
        duplicateReason: priorArticles.includes(match.reference)
          ? 'recent-event'
          : 'same-batch-event',
        eventFingerprint: match.reference.eventFingerprint
          || match.reference.event_fingerprint
          || buildEventFingerprint(match.reference),
        similarity: match.similarity,
      });
      continue;
    }

    seenUrls.add(item.url);
    sourceCounts.set(brand, (sourceCounts.get(brand) || 0) + 1);
    if (appleItem) appleCount += 1;
    selected.push({ ...item, eventFingerprint: buildEventFingerprint(item) });
  }

  return { selected, rejectedDuplicates };
}

export function selectDiverseCandidates(items, settings = {}) {
  return selectDiverseCandidatesDetailed(items, settings).selected;
}

export function isGadgetItem(item) {
  return item?.category === 'gadgets' || item?.feedCategory === 'gadgets';
}

export function scoreDigestLead(item) {
  const text = [item.title, item.summary].join(' ').toLowerCase();
  const ai = ['ai', 'artificial intelligence', 'llm', 'machine learning', 'automation', 'robotics']
    .some((term) => containsTerm(text, term));
  const event = /\b(?:launch(?:es|ed)?|releas(?:e|es|ed)|introduc(?:e|es|ed)|open.source|breakthrough)\b/.test(text);
  const impact = /\b(?:actively exploited|data breach|zero.day|critical vulnerability|security patch)\b/.test(text);
  const lowSignal = /\b(?:rumou?rs?|leaks?|reviews?|deals?|discounts?|tips|how to|best apps)\b/.test(text);
  const meta = scoreItem(item);
  return (ai ? 6 : 0) + (event ? 6 : 0) + (impact ? 8 : 0) - (lowSignal ? 15 : 0)
    + Math.min(6, meta.techScore / 3) + Math.max(0, 36 - meta.ageHours) / 6
    + meta.editorialRankScore;
}

// Lane reservations choose membership, not editorial priority. Move one
// strong core story to the front without changing the selected set or quotas.
export function promoteDigestLead(items) {
  const nonApple = items.filter((item) => !isAppleEcosystemItem(item));
  const constructive = nonApple.filter((item) => (
    (item.meta || scoreItem(item)).editorialClass === 'constructive'
  ));
  const eligible = constructive.length ? constructive : nonApple;
  const core = eligible.filter((item) => (item.category || item.feedCategory || 'ai-tech') === 'ai-tech');
  const ranked = [...(core.length ? core : eligible)].sort((a, b) =>
    scoreDigestLead(b) - scoreDigestLead(a)
    || (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0)
    || String(a.url).localeCompare(String(b.url)));
  const lead = ranked[0];
  return lead ? [lead, ...items.filter((item) => item !== lead)] : [...items];
}

/**
 * Reserve the requested candidates for each configured lane before filling
 * the remaining slots from the general AI/tech pool.
 */
export function selectDigestCandidatesDetailed(items, settings = {}) {
  const limit = settings.limit || FETCH_CANDIDATES;
  const maxAgeHours = settings.maxAgeHours || DEFAULT_MAX_AGE_HOURS;
  const gadgetTarget = clampInteger(
    settings.gadgetArticlesPerDigest,
    DEFAULT_GADGET_ARTICLES,
    0,
    limit,
  );
  const appleLimit = clampInteger(
    settings.appleArticlesPerDigest,
    DEFAULT_APPLE_ARTICLES,
    0,
    limit,
  );
  const workMarketTarget = clampInteger(
    settings.workMarketArticlesPerDigest,
    DEFAULT_WORK_MARKET_ARTICLES,
    0,
    limit,
  );
  const workMarketMaxAgeHours = Math.min(
    maxAgeHours,
    clampInteger(
      settings.workMarketMaxAgeHours,
      DEFAULT_WORK_MARKET_MAX_AGE_HOURS,
      1,
      maxAgeHours,
    ),
  );
  const platformMinimumTarget = clampInteger(
    settings.marketplaceArticlesPerDigest,
    DEFAULT_MARKETPLACE_ARTICLES,
    0,
    workMarketTarget || limit,
  );
  const laneTargets = [
    {
      category: 'gadgets',
      target: gadgetTarget,
      maxAgeHours,
    },
    ...(workMarketTarget > 0 ? ['upwork', 'fiverr', 'linkedin'].map((category) => ({
      category,
      target: platformMinimumTarget,
      maxAgeHours: workMarketMaxAgeHours,
    })) : []),
  ].filter((lane) => lane.target > 0);

  if (laneTargets.length === 0 && workMarketTarget === 0) {
    const diverse = selectDiverseCandidatesDetailed(items, settings);
    const editorial = applyConstructiveMixPolicy(diverse.selected, settings);
    return {
      ...diverse,
      selected: editorial.selected,
      laneStats: [],
      editorialStats: editorial.stats,
    };
  }

  const selected = [];
  const rejectedDuplicates = [];
  const activeLaneCategories = new Set(laneTargets.map((lane) => lane.category));
  if (workMarketTarget > 0) {
    for (const category of WORK_MARKET_CATEGORIES) activeLaneCategories.add(category);
  }
  const laneStats = [];
  let remaining = limit;
  let priorArticles = [...(settings.priorArticles || [])];
  const sourceCounts = new Map();
  let appleCount = 0;
  const sourceKey = (item) => item.sourceBrand || item.source;
  const baseExcludedUrls = settings.excludedUrls instanceof Set
    ? settings.excludedUrls
    : new Set(settings.excludedUrls || []);

  const selectLane = (laneItems, target, laneMaxAgeHours) => {
    const laneLimit = Math.min(target, remaining);
    const freshCount = laneItems
      .map((item) => ({ ...item, meta: item.meta || scoreItem(item, laneMaxAgeHours) }))
      .filter((item) => isFreshTechItem(item.meta, laneMaxAgeHours))
      .length;
    if (laneLimit <= 0) return { selected: [], rejectedDuplicates: [], freshCount };

    const laneResult = selectDiverseCandidatesDetailed(laneItems, {
      ...settings,
      maxAgeHours: laneMaxAgeHours,
      limit: laneLimit,
      priorArticles,
      initialSourceCounts: sourceCounts,
      initialAppleCount: appleCount,
      appleArticlesPerDigest: appleLimit,
      excludedUrls: new Set([
        ...baseExcludedUrls,
        ...selected.map((item) => item.url),
      ]),
    });
    selected.push(...laneResult.selected);
    rejectedDuplicates.push(...laneResult.rejectedDuplicates);
    for (const item of laneResult.selected) {
      const brand = sourceKey(item);
      sourceCounts.set(brand, (sourceCounts.get(brand) || 0) + 1);
      if (isAppleEcosystemItem(item)) appleCount += 1;
    }
    remaining -= laneResult.selected.length;
    priorArticles = [...priorArticles, ...laneResult.selected];
    return { ...laneResult, freshCount };
  };

  for (const lane of laneTargets) {
    if (remaining <= 0) break;
    const alreadySelectedForMarket = selected.filter((item) => WORK_MARKET_CATEGORIES.has(
      item.category || item.feedCategory || 'ai-tech',
    )).length;
    const target = WORK_MARKET_CATEGORIES.has(lane.category)
      ? Math.min(lane.target, Math.max(0, workMarketTarget - alreadySelectedForMarket))
      : lane.target;
    const laneItems = items.filter((item) => (item.category || item.feedCategory || 'ai-tech') === lane.category);
    const laneResult = selectLane(laneItems, target, lane.maxAgeHours);
    laneStats.push({
      category: lane.category,
      target: lane.target,
      fetched: laneItems.length,
      fresh: laneResult.freshCount,
      selected: laneResult.selected.length,
      duplicates: laneResult.rejectedDuplicates.length,
    });
  }

  if (workMarketTarget > 0) {
    const workMarketItems = items.filter((item) => WORK_MARKET_CATEGORIES.has(
      item.category || item.feedCategory || 'ai-tech',
    ));
    const selectedBeforeFill = selected.filter((item) => WORK_MARKET_CATEGORIES.has(
      item.category || item.feedCategory || 'ai-tech',
    )).length;
    const fillResult = selectLane(
      workMarketItems,
      Math.max(0, workMarketTarget - selectedBeforeFill),
      workMarketMaxAgeHours,
    );
    laneStats.push({
      category: 'work-market',
      categories: [...WORK_MARKET_CATEGORIES],
      target: workMarketTarget,
      fetched: workMarketItems.length,
      fresh: fillResult.freshCount,
      selected: selectedBeforeFill + fillResult.selected.length,
      duplicates: fillResult.rejectedDuplicates.length,
    });
  }

  const coreItems = items.filter((item) => !activeLaneCategories.has(item.category || item.feedCategory || 'ai-tech'));
  const coreResult = remaining > 0
    ? selectDiverseCandidatesDetailed(coreItems, {
      ...settings,
      limit: remaining,
      priorArticles,
      initialSourceCounts: sourceCounts,
      initialAppleCount: appleCount,
      appleArticlesPerDigest: appleLimit,
      excludedUrls: new Set([
        ...baseExcludedUrls,
        ...selected.map((item) => item.url),
      ]),
    })
    : { selected: [], rejectedDuplicates: [] };

  const editorial = applyConstructiveMixPolicy([...selected, ...coreResult.selected], settings);
  const finalLaneStats = laneStats.map((lane) => {
    const categories = Array.isArray(lane.categories) ? lane.categories : [lane.category];
    return {
      ...lane,
      selected: editorial.selected.filter((item) => categories.includes(
        item.category || item.feedCategory || 'ai-tech',
      )).length,
    };
  });

  return {
    selected: editorial.selected,
    rejectedDuplicates: [...rejectedDuplicates, ...coreResult.rejectedDuplicates],
    laneStats: finalLaneStats,
    editorialStats: editorial.stats,
  };
}

export async function fetchFeedOnce(source) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);
  try {
    const response = await fetch(source.url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; GDN/1.0)',
        Accept: 'application/rss+xml, application/xml, text/xml, text/html;q=0.9, */*;q=0.8',
      },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.text();
    if (source.format === 'linkedin-pressroom') return parseLinkedInPressroom(body, source);
    const items = parseFeed(body, source);
    return source.enrichArticleSummary ? hydrateShortSummaries(items, source) : items;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFeed(source, retries) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fetchFeedOnce(source);
    } catch (error) {
      lastError = error;
      if (attempt < retries) await sleep(Math.min(1000 * (2 ** attempt), 5000));
    }
  }
  throw lastError;
}

function semanticLaneStats(laneStats, selected, rejected) {
  return laneStats.map((lane) => {
    const categories = Array.isArray(lane.categories) ? lane.categories : [lane.category];
    const belongsToLane = (item) => categories.includes(item.category || item.feedCategory);
    return {
      ...lane,
      selected: selected.filter(belongsToLane).length,
      duplicates: (lane.duplicates || 0) + rejected.filter(belongsToLane).length,
    };
  });
}

function addUsage(left = {}, right = {}) {
  return {
    inputTokens: (left.inputTokens || 0) + (right.inputTokens || 0),
    outputTokens: (left.outputTokens || 0) + (right.outputTokens || 0),
  };
}

async function selectCandidatesWithSemanticFallback(
  items,
  settings,
  excludedUrls,
  priorArticles,
) {
  const selectAtAge = async (maxAgeHours) => {
    const batch = selectDigestCandidatesDetailed(items, {
      maxAgeHours,
      maxPerSource: settings.maxPerSource,
      limit: FETCH_CANDIDATES,
      gadgetArticlesPerDigest: settings.gadgetArticlesPerDigest,
      appleArticlesPerDigest: settings.appleArticlesPerDigest,
      marketplaceArticlesPerDigest: settings.marketplaceArticlesPerDigest,
      workMarketArticlesPerDigest: settings.workMarketArticlesPerDigest,
      workMarketMaxAgeHours: settings.workMarketMaxAgeHours,
      constructiveModeEnabled: settings.constructiveModeEnabled,
      importantNegativeMaxPercent: settings.importantNegativeMaxPercent,
      maxArticles: settings.maxArticles,
      excludedUrls,
      // Cross-day history needs an update-aware verdict. Obvious same-batch
      // duplicates are removed here; ambiguous pairs receive the same semantic
      // verdict in the next step.
      priorArticles: [],
    });
    const semantic = await resolveHistoricalDuplicates({
      candidates: batch.selected,
      priorArticles,
      similarityFn: eventSimilarity,
      appConfig: config,
      maxPairs: clampInteger(config.semanticDedupMaxPairs, 40, 0, 100),
    });
    const editorial = applyConstructiveMixPolicy(semantic.selected, {
      ...settings,
      maxAgeHours,
    });
    return {
      selected: editorial.selected,
      rejectedDuplicates: [...batch.rejectedDuplicates, ...semantic.rejected],
      laneStats: semanticLaneStats(batch.laneStats, editorial.selected, semantic.rejected),
      semanticDecisionStats: semantic.stats,
      semanticUsage: semantic.usage,
      editorialStats: editorial.stats,
    };
  };

  const primary = await selectAtAge(settings.maxAgeHours);
  if (primary.selected.length >= settings.hardMinArticles
      || settings.fallbackMaxAgeHours <= settings.maxAgeHours) {
    return {
      candidates: primary.selected,
      rejectedDuplicates: primary.rejectedDuplicates,
      laneStats: primary.laneStats,
      semanticDecisionStats: primary.semanticDecisionStats,
      semanticUsage: primary.semanticUsage,
      editorialStats: primary.editorialStats,
      fallbackUsed: false,
      effectiveMaxAgeHours: settings.maxAgeHours,
    };
  }

  const fallback = await selectAtAge(settings.fallbackMaxAgeHours);
  return {
    candidates: fallback.selected,
    rejectedDuplicates: fallback.rejectedDuplicates,
    laneStats: fallback.laneStats,
    semanticDecisionStats: fallback.semanticDecisionStats,
    semanticUsage: addUsage(primary.semanticUsage, fallback.semanticUsage),
    editorialStats: fallback.editorialStats,
    fallbackUsed: true,
    effectiveMaxAgeHours: settings.fallbackMaxAgeHours,
  };
}

async function collectCandidates(settings, excludedUrls = new Set(), priorArticles = []) {
  const feedResults = await Promise.all(sources.map(async (source) => {
    try {
      return { source, items: await fetchFeed(source, settings.fetchRetries), error: null };
    } catch (error) {
      return { source, items: [], error: error.message };
    }
  }));

  const sourceErrors = feedResults
    .filter((result) => result.error)
    .map((result) => `${result.source.name}: ${result.error}`);
  const sourceDiagnostics = feedResults.map(({ source, items, error }) => {
    const scoredItems = items.map((item) => ({ ...item, meta: scoreItem(item, settings.maxAgeHours) }));
    const fallbackScoredItems = items.map((item) => ({ ...item, meta: scoreItem(item, settings.fallbackMaxAgeHours) }));
    const datedItems = items
      .filter((item) => !Number.isNaN(Date.parse(item.publishedAt)))
      .sort((left, right) => Date.parse(right.publishedAt) - Date.parse(left.publishedAt));
    return {
      name: source.name,
      category: source.category || 'ai-tech',
      fetched: items.length,
      fresh: scoredItems.filter((item) => isFreshTechItem(item.meta, settings.maxAgeHours)).length,
      freshAtFallback: fallbackScoredItems.filter((item) => isFreshTechItem(item.meta, settings.fallbackMaxAgeHours)).length,
      constructiveEligible: scoredItems.filter((item) => (
        isFreshTechItem(item.meta, settings.maxAgeHours) && isConstructiveDigestItem(item.meta)
      )).length,
      latestPublishedAt: datedItems[0]?.publishedAt || null,
      error,
    };
  });

  const {
    candidates,
    rejectedDuplicates,
    laneStats,
    semanticDecisionStats,
    semanticUsage,
    editorialStats,
    fallbackUsed,
    effectiveMaxAgeHours,
  } = await selectCandidatesWithSemanticFallback(
    feedResults.flatMap((result) => result.items),
    settings,
    excludedUrls,
    priorArticles,
  );

  const publicationMode = classifyArticleCount(candidates.length, settings);
  if (publicationMode === 'insufficient') {
    throw new InsufficientArticlesError(
      'Only ' + candidates.length + ' fresh, diverse AI/tech, gadget, and platform candidates were collected; '
      + 'hard floor is ' + settings.hardMinArticles + '. Source errors: '
      + (sourceErrors.join('; ') || 'none'),
      {
        candidateCount: candidates.length,
        sourceErrors,
        sourceDiagnostics,
        laneStats,
        semanticDecisionStats,
        publicationMode,
        fallbackUsed,
        effectiveMaxAgeHours,
        recoveryMode: settings.recoveryMode,
      },
    );
  }

  return {
    candidates,
    rejectedDuplicates,
    sourceErrors,
    sourceDiagnostics,
    laneStats,
    semanticDecisionStats,
    semanticUsage,
    editorialStats,
    publicationMode,
    fallbackUsed,
    effectiveMaxAgeHours,
  };
}

function getArticlesByIds(db, ids) {
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT * FROM articles WHERE id IN (${placeholders})`).all(...ids);
  const byId = new Map(rows.map((article) => [article.id, article]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

function canReuseArticle(article) {
  return article.source === 'railway-rss'
    && !article.digest_id
    && ['new', 'error'].includes(article.status);
}

function getDedupHistory(db) {
  const existing = db.prepare(
    `SELECT id, url, title, content, source, status, digest_id,
            event_fingerprint, created_at
     FROM articles
     WHERE url IS NOT NULL`,
  ).all();
  const historyDays = clampInteger(
    config.semanticDedupHistoryDays,
    DEFAULT_EVENT_HISTORY_DAYS,
    1,
    90,
  );
  const cutoff = Date.now() - historyDays * 86400000;
  const isRecentUsedRss = (article) => article.source === 'railway-rss'
    && article.digest_id
    && article.status === 'used'
    && Date.parse(`${article.created_at}Z`) >= cutoff;

  // Failed, unattached RSS entries remain retryable. All other URLs are
  // excluded before diversity caps. Recent published URLs instead go through
  // the update-aware semantic verdict, so a materially updated source page is
  // not blocked merely because its canonical URL stayed the same.
  const excludedUrls = new Set(existing
    .filter((article) => !canReuseArticle(article) && !isRecentUsedRss(article))
    .map((article) => article.url));

  const priorArticles = existing
    .filter(isRecentUsedRss)
    .map((article) => ({
      ...article,
      summary: article.content || '',
      eventFingerprint: article.event_fingerprint,
    }));

  return { excludedUrls, priorArticles };
}

function storageUrlForCandidate(db, item) {
  const existing = db.prepare('SELECT id FROM articles WHERE url = ?').get(item.url);
  if (!existing || item.semanticVerdict !== 'update') return item.url;
  try {
    const url = new URL(item.url);
    const fingerprint = item.eventFingerprint || buildEventFingerprint(item);
    url.hash = `gdn-update-${new Date().toISOString().slice(0, 10)}-${fingerprint.slice(0, 8)}`;
    return url.toString();
  } catch {
    return item.url;
  }
}

/**
 * Collect, generate, and publish one daily RSS digest. The automation route
 * owns the run lock; this function remains usable for a controlled manual job.
 */
export async function runDailyRssDigest({ onDigestReady, onProgress, recoveryMode = false } = {}) {
  const settings = resolveRssSettings(config, { recoveryMode });
  const db = getDb();
  const { excludedUrls, priorArticles } = getDedupHistory(db);
  const {
    candidates,
    rejectedDuplicates,
    sourceErrors,
    sourceDiagnostics,
    laneStats,
    semanticDecisionStats,
    semanticUsage,
    editorialStats,
    publicationMode: collectedMode,
    fallbackUsed,
    effectiveMaxAgeHours,
  } = await collectCandidates(settings, excludedUrls, priorArticles);
  const duplicateReasons = rejectedDuplicates.reduce((counts, item) => {
    counts[item.duplicateReason] = (counts[item.duplicateReason] || 0) + 1;
    return counts;
  }, {});
  if (onProgress) {
    await onProgress('collected', {
      candidateCount: candidates.length,
      semanticDuplicateCount: rejectedDuplicates.length,
      duplicateReasons,
      sourceErrorCount: sourceErrors.length,
      sourceDiagnostics,
      laneStats,
      semanticDecisionStats,
      editorialStats,
      publicationMode: collectedMode,
      fallbackUsed,
      effectiveMaxAgeHours,
      recoveryMode: settings.recoveryMode,
    });
  }
  const selectedArticleIds = [];
  const selectedItems = [];
  const insertedArticleIds = [];
  let exactDuplicates = 0;
  let reused = 0;

  for (const item of candidates) {
    if (selectedArticleIds.length >= settings.maxArticles) break;

    const content = [
      `Заголовок: ${item.title}`,
      `Источник: ${item.source}`,
      `Редакционный тип: ${item.meta?.editorialClass === 'important-negative' ? 'важное негативное событие' : 'конструктивное событие'}`,
      `Краткое описание: ${item.summary}`,
    ].join('\n\n').slice(0, 6000);

    const result = insertArticle({
      url: storageUrlForCandidate(db, item),
      title: item.title,
      content,
      source: 'railway-rss',
      eventFingerprint: item.eventFingerprint,
    });

    if (result.duplicate) {
      exactDuplicates += 1;
      if (canReuseArticle(result) && !selectedArticleIds.includes(result.id)) {
        if (result.status === 'error') resetArticlesForRetry([result.id]);
        selectedArticleIds.push(result.id);
        selectedItems.push({ ...item, articleId: result.id });
        reused += 1;
      }
      continue;
    }

    insertedArticleIds.push(result.id);
    selectedArticleIds.push(result.id);
    selectedItems.push({ ...item, articleId: result.id });
  }

  const selectedMode = classifyArticleCount(selectedArticleIds.length, settings);
  const duplicates = exactDuplicates + rejectedDuplicates.length;
  if (selectedMode === 'insufficient') {
    for (const articleId of insertedArticleIds) deleteArticle(articleId);
    throw new InsufficientArticlesError(
      'Only ' + selectedArticleIds.length + ' new or safely retryable articles were available; '
      + 'hard floor is ' + settings.hardMinArticles + '. Duplicates: ' + duplicates + '.',
      {
        selectedCount: selectedArticleIds.length,
        duplicates,
        semanticDuplicates: rejectedDuplicates.length,
        duplicateReasons,
        publicationMode: selectedMode,
        sourceDiagnostics,
        laneStats,
      },
    );
  }

  const orderedIds = promoteDigestLead(selectedItems).map((item) => item.articleId);
  const articles = getArticlesByIds(db, orderedIds);
  const articleMode = classifyArticleCount(articles.length, settings);
  if (articleMode === 'insufficient') {
    for (const articleId of insertedArticleIds) deleteArticle(articleId);
    throw new InsufficientArticlesError(
      'Article lookup returned ' + articles.length + '; hard floor is ' + settings.hardMinArticles + '.',
      { selectedCount: articles.length, publicationMode: articleMode },
    );
  }
  if (onProgress) {
    await onProgress('selected', {
      candidateCount: candidates.length,
      selectedCount: articles.length,
      duplicates,
      semanticDuplicates: rejectedDuplicates.length,
      duplicateReasons,
      reused,
      sourceDiagnostics,
      laneStats,
      semanticDecisionStats,
      editorialStats,
      publicationMode: articleMode,
    });
  }

  let digestId;
  try {
    digestId = await generateDigest(db, articles, config, semanticUsage);
  } catch (error) {
    resetArticlesForRetry(selectedArticleIds);
    throw error;
  }

  const digest = getDigest(digestId);
  const digestMode = classifyArticleCount(digest?.articles_count || 0, settings);
  if (!digest || digestMode === 'insufficient') {
    if (digestId) deleteDigestAndReleaseArticles(digestId);
    resetArticlesForRetry(selectedArticleIds);
    throw new InsufficientArticlesError(
      'Digest generated only ' + (digest?.articles_count || 0) + ' publishable articles; '
      + 'hard floor is ' + settings.hardMinArticles + '. Articles were returned to the queue.',
      { generatedCount: digest?.articles_count || 0, publicationMode: digestMode },
    );
  }

  let recordedDuplicates = 0;
  for (const item of rejectedDuplicates) {
    const content = [
      `Заголовок: ${item.title}`,
      `Источник: ${item.source}`,
      `Краткое описание: ${item.summary}`,
    ].join('\n\n').slice(0, 6000);
    const recorded = recordDuplicateArticle({
      url: item.url,
      title: item.title,
      content,
      source: 'railway-rss',
      eventFingerprint: item.eventFingerprint,
      duplicateOf: item.duplicateOf,
      duplicateReason: item.duplicateReason,
    });
    if (recorded.recorded) recordedDuplicates += 1;
  }

  // Keep successful digest articles attached, but retry only the model failures
  // on a later run instead of leaving them permanently in the error state.
  const failedArticleIds = getArticlesByIds(db, selectedArticleIds)
    .filter((article) => article.status === 'error')
    .map((article) => article.id);
  resetArticlesForRetry(failedArticleIds);

  if (onDigestReady) await onDigestReady(digestId);
  const published = await publishDigest(digest, config, ['telegram']);

  return {
    ok: Boolean(published.telegram?.ok),
    collected: candidates.length,
    selected: articles.length,
    duplicates,
    exactDuplicates,
    semanticDuplicates: rejectedDuplicates.length,
    semanticDecisionStats,
    editorialStats,
    duplicateReasons,
    recordedDuplicates,
    reused,
    modelRetriesQueued: failedArticleIds.length,
    publicationMode: digestMode,
    degraded: digestMode === 'degraded',
    preferredMinimum: settings.minArticles,
    fallbackUsed,
    effectiveMaxAgeHours,
    recoveryMode: settings.recoveryMode,
    hardMinimum: settings.hardMinArticles,
    constructiveModeEnabled: settings.constructiveModeEnabled,
    sourceDiagnostics,
    laneStats,
    digestId,
    published: { telegram: published.telegram || null },
    sourceErrors,
  };
}
