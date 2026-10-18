export function readSkillCache(db, key, maxAgeMs, now = new Date()) {
  const row = db.prepare('SELECT payload_json, fetched_at FROM skill_catalog_cache WHERE cache_key = ?').get(key);
  if (!row || !Number.isFinite(Date.parse(row.fetched_at))
    || now.getTime() - Date.parse(row.fetched_at) > maxAgeMs) return null;
  try {
    return JSON.parse(row.payload_json);
  } catch {
    return null;
  }
}

export function writeSkillCache(db, key, payload, now = new Date()) {
  db.prepare(`INSERT INTO skill_catalog_cache (cache_key, payload_json, fetched_at) VALUES (?, ?, ?)
    ON CONFLICT(cache_key) DO UPDATE SET payload_json = excluded.payload_json, fetched_at = excluded.fetched_at`)
    .run(key, JSON.stringify(payload), now.toISOString());
}

export function getSkillHistory(db, days = 90, now = new Date()) {
  const cutoff = new Date(now.getTime() - days * 86400000).toISOString();
  // A failed send consumes no picks. Partial/unknown deliveries are held to
  // avoid repeating a skill that Telegram may already have accepted.
  return db.prepare(`SELECT s.* FROM digest_skill_recommendations s JOIN digests d ON d.id = s.digest_id
    WHERE julianday(COALESCE(d.published_at, d.created_at)) >= julianday(?)
      AND (d.status IN ('published', 'publish_partial') OR d.telegram_message_id IS NOT NULL
        OR (d.telegram_message_ids IS NOT NULL AND d.telegram_message_ids != '[]'))`)
    .all(cutoff);
}

export function saveDigestSkills(db, digestId, items) {
  const insert = db.prepare(`INSERT INTO digest_skill_recommendations
    (digest_id, skill_key, name, content_hash, dedup_text, recommendation_json) VALUES (?, ?, ?, ?, ?, ?)`);
  db.transaction(() => {
    for (const item of items) {
      insert.run(digestId, item.key, item.name, item.contentHash, item.dedupText, JSON.stringify(item));
    }
  })();
}
