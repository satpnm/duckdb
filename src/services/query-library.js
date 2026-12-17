import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class QueryLibrary {
  static async open(config) {
    await mkdir(config.APP_METADATA_DIRECTORY, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(config.APP_METADATA_DIRECTORY, 'studio.sqlite'));
    try {
      db.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS query_history (
          id TEXT PRIMARY KEY, username TEXT NOT NULL, sql_text TEXT NOT NULL,
          status TEXT NOT NULL, duration_ms INTEGER NOT NULL, executed_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS history_user_time ON query_history (username, executed_at DESC);
        CREATE TABLE IF NOT EXISTS saved_query (
          id TEXT PRIMARY KEY, username TEXT NOT NULL, name TEXT NOT NULL, folder TEXT NOT NULL,
          description TEXT NOT NULL, tags_json TEXT NOT NULL, sql_text TEXT NOT NULL,
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
      `);
      return new QueryLibrary(db, config);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  constructor(db, config) {
    this.db = db;
    this.config = config;
  }

  record(username, id, sql, status, duration) {
    if (!this.config.QUERY_HISTORY_ENABLED) return;
    this.db
      .prepare('INSERT INTO query_history VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, username, sql, status, Math.round(duration), Date.now());
    this.db
      .prepare(
        `DELETE FROM query_history WHERE username = ? AND id IN (
      SELECT id FROM query_history WHERE username = ? ORDER BY executed_at DESC, id DESC LIMIT -1 OFFSET ?
    )`,
      )
      .run(username, username, this.config.QUERY_HISTORY_LIMIT);
  }

  history(username, search, status) {
    const cutoff = Date.now() - this.config.QUERY_HISTORY_RETENTION_DAYS * 86400000;
    if (!this.config.QUERY_HISTORY_ENABLED) return [];
    this.db.prepare('DELETE FROM query_history WHERE executed_at < ?').run(cutoff);
    return this.db
      .prepare(
        `SELECT id, sql_text AS sql, status, duration_ms AS durationMs, executed_at AS executedAt
      FROM query_history WHERE username = ? AND instr(lower(sql_text), lower(?)) > 0 AND (? = '' OR status = ?)
      ORDER BY executed_at DESC, id DESC LIMIT 200`,
      )
      .all(username, search, status, status);
  }

  clearHistory(username, id) {
    if (id) this.db.prepare('DELETE FROM query_history WHERE username = ? AND id = ?').run(username, id);
    else this.db.prepare('DELETE FROM query_history WHERE username = ?').run(username);
  }

  list(username, search = '') {
    return this.db
      .prepare(
        `SELECT id, name, folder, description, tags_json AS tags, sql_text AS sql,
      created_at AS createdAt, updated_at AS updatedAt FROM saved_query WHERE username = ?
        AND (instr(lower(name || ' ' || folder || ' ' || tags_json), lower(?)) > 0)
      ORDER BY folder, name, id LIMIT 1000`,
      )
      .all(username, search)
      .map((row) => ({ ...row, tags: JSON.parse(row.tags) }));
  }

  save(username, entry, id) {
    const now = Date.now();
    if (id) {
      const changed = this.db
        .prepare(
          `UPDATE saved_query SET name = ?, folder = ?, description = ?, tags_json = ?,
        sql_text = ?, updated_at = ? WHERE username = ? AND id = ?`,
        )
        .run(
          entry.name,
          entry.folder,
          entry.description,
          JSON.stringify(entry.tags),
          entry.sql,
          now,
          username,
          id,
        );
      return changed.changes ? id : null;
    }
    const { total } = this.db
      .prepare('SELECT count(*) AS total FROM saved_query WHERE username = ?')
      .get(username);
    if (total >= 1000) throw new Error('Saved query limit reached');
    const key = randomUUID();
    this.db
      .prepare('INSERT INTO saved_query VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(
        key,
        username,
        entry.name,
        entry.folder,
        entry.description,
        JSON.stringify(entry.tags),
        entry.sql,
        now,
        now,
      );
    return key;
  }

  remove(username, id) {
    return !!this.db.prepare('DELETE FROM saved_query WHERE username = ? AND id = ?').run(username, id)
      .changes;
  }

  import(username, entries) {
    this.db.exec('BEGIN');
    try {
      const ids = entries.map((entry) => this.save(username, entry));
      this.db.exec('COMMIT');
      return ids;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close() {
    this.db.close();
  }
}
