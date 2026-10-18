# GitHub skills in the daily digest

The optional section adds up to three Russian skill recommendations after the news.
It does not count toward the news quota. It runs inside the existing application;
no new n8n workflow, paid scraper, skill installation or script execution is needed.

## Discovery and review

- Public GitHub REST search finds recently active `agent-skills` repositories.
- Seed catalogues: `openai/plugins`, `anthropics/skills`, `vercel-labs/agent-skills`,
  and `github/awesome-copilot`. Community sources are interleaved with these.
- Repository metadata and trees are cached for 24 hours in SQLite. Each review
  pins the commit SHA and reads the actual `SKILL.md`, local scripts and referenced
  Markdown within fixed size/request budgets. Incomplete or oversized reviews,
  archived/forked repositories and obvious risky instructions are skipped.
- This is a static preliminary review, not a security guarantee or a Codex runtime
  test. Each recommendation states this and lists detected setup requirements.
- A single bounded model request selects and describes up to three candidates.
  Repository content is untrusted input. The model supplies prose and candidate IDs;
  canonical GitHub links and review labels come from the application.

## History and failures

`digest_skill_recommendations` links picks to a digest, with content fingerprints
for copied/renamed skills. Published and partial/unknown Telegram deliveries enter
the 90-day history. A failed send consumes no picks; a safe retry sends the already
saved digest, without another discovery/model request. Deleting a digest cascades
only its skill records. `skill_catalog_cache` is an independent, recreatable cache.

GitHub, parsing, model or skill-history failures omit only this section. Existing
news generation and publication continue. Successful skill model usage, including
invalid JSON responses, is included in the digest's token/cost accounting. As with
other provider calls, a network timeout may be billed by the provider without
returning usage; that cannot be measured locally.

## Configuration

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `GITHUB_SKILLS_ENABLED` | `true` | Enable the optional section |
| `GITHUB_SKILLS_PER_DIGEST` | `3` | Maximum picks, clamped to 1-3 |
| `GITHUB_SKILLS_HISTORY_DAYS` | `90` | Publication history window |
| `GITHUB_SKILLS_FETCH_BUDGET_MS` | `20000` | Overall GitHub time limit, at most 30 s |
| `GITHUB_SKILLS_MAX_REQUESTS` | `36` | HTTP request cap, at most 50 |
| `GITHUB_SKILLS_TOKEN` | empty | Optional token for public GitHub reads only |

The optional model call uses the existing configured model, low reasoning on
OpenAI, at most 2400 output tokens and a 15-second request timeout with no retries.
Diagnostics are recorded in the digest generation log. Source errors never
include raw response bodies or authentication headers.

Local read-only source preview (Node 22+):

```powershell
node tools/preview-github-skills.js
```

This preview uses an in-memory database and makes no paid model calls or Telegram
sends. It shows review candidates, not translated, runtime-tested recommendations.
To test the Russian descriptions with one paid request to the existing configured
model, use `node tools/preview-github-skills.js --describe`. It still sends nothing
to Telegram, does not modify the application database, and reports returned tokens.
