import { randomUUID } from 'node:crypto';
import { mkdir, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { acquireFileOwnership } from '../database/file-ownership.js';

export class QueryLibrary {
  static async open(config) {
    await mkdir(config.APP_METADATA_DIRECTORY, { recursive: true, mode: 0o700 });
    const directory = await realpath(config.APP_METADATA_DIRECTORY);
    const path = join(directory, 'studio-metadata.duckdb');
    if ((await canonicalPath(path)) === (await realpath(config.DUCKDB_PATH)))
      throw new Error('Application metadata must use a separate DuckDB file');
    const releaseOwnership = await acquireFileOwnership(path);
    let instance;
    let connection;
    try {
      instance = await DuckDBInstance.create(path, { access_mode: 'READ_WRITE', threads: '1' });
      connection = await instance.connect();
      const library = new QueryLibrary(instance, connection, config, releaseOwnership);
      await library.#initialize(directory);
      return library;
    } catch (error) {
      try {
        connection?.closeSync();
        instance?.closeSync();
      } finally {
        releaseOwnership();
      }
      throw error;
    }
  }

  constructor(instance, connection, config, releaseOwnership) {
    this.instance = instance;
    this.connection = connection;
    this.config = config;
    this.releaseOwnership = releaseOwnership;
    this.pending = Promise.resolve();
  }

  async #initialize(directory) {
    await this.#execute(`
      CREATE TABLE IF NOT EXISTS query_history (
        id VARCHAR PRIMARY KEY, username VARCHAR NOT NULL, sql_text VARCHAR NOT NULL,
        status VARCHAR NOT NULL, duration_ms BIGINT NOT NULL, executed_at BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS history_user_time ON query_history (username, executed_at);
      CREATE TABLE IF NOT EXISTS saved_query (
        id VARCHAR PRIMARY KEY, username VARCHAR NOT NULL, name VARCHAR NOT NULL, folder VARCHAR NOT NULL,
        description VARCHAR NOT NULL, tags_json VARCHAR NOT NULL, sql_text VARCHAR NOT NULL,
        created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS metadata_migrations (name VARCHAR PRIMARY KEY);
    `);
    const migration = 'legacy-query-library';
    if ((await this.#rows('SELECT name FROM metadata_migrations WHERE name = ?', [migration])).length) return;
    const legacy = join(directory, 'studio.sqlite');
    await this.#transaction(async () => {
      if (await exists(legacy)) {
        // Only installations upgrading from the old store need this one-time, read-only conversion.
        const { DatabaseSync } = await import('node:sqlite');
        const source = new DatabaseSync(legacy, { readOnly: true });
        try {
          source.exec('BEGIN');
          for (const row of source.prepare('SELECT * FROM query_history').iterate()) {
            await this.#execute(
              'INSERT INTO query_history VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
              [row.id, row.username, row.sql_text, row.status, row.duration_ms, row.executed_at],
            );
          }
          for (const row of source.prepare('SELECT * FROM saved_query').iterate()) {
            await this.#execute(
              'INSERT INTO saved_query VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
              [
                row.id,
                row.username,
                row.name,
                row.folder,
                row.description,
                row.tags_json,
                row.sql_text,
                row.created_at,
                row.updated_at,
              ],
            );
          }
        } finally {
          source.close();
        }
      }
      await this.#execute('INSERT INTO metadata_migrations VALUES (?)', [migration]);
    });
  }

  #enqueue(operation) {
    if (this.closeTask) return Promise.reject(new Error('Query library is closed'));
    const result = this.pending.then(operation);
    this.pending = result.catch(() => {});
    return result;
  }

  async #rows(sql, parameters = []) {
    const result = await this.connection.run(sql, parameters);
    try {
      return await result.getRowObjects();
    } finally {
      result.closeSync();
    }
  }

  async #execute(sql, parameters = []) {
    const result = await this.connection.run(sql, parameters);
    try {
      return result.rowsChanged;
    } finally {
      result.closeSync();
    }
  }

  async #transaction(operation) {
    await this.#execute('BEGIN');
    try {
      const value = await operation();
      await this.#execute('COMMIT');
      return value;
    } catch (error) {
      await this.#execute('ROLLBACK');
      throw error;
    }
  }

  record(username, id, sql, status, duration) {
    if (!this.config.QUERY_HISTORY_ENABLED) return Promise.resolve();
    return this.#enqueue(() =>
      this.#transaction(async () => {
        await this.#execute('INSERT INTO query_history VALUES (?, ?, ?, ?, ?, ?)', [
          id,
          username,
          sql,
          status,
          Math.round(duration),
          Date.now(),
        ]);
        await this.#execute(
          `DELETE FROM query_history WHERE username = ? AND id IN (
          SELECT id FROM query_history WHERE username = ? ORDER BY executed_at DESC, id DESC OFFSET ?
        )`,
          [username, username, this.config.QUERY_HISTORY_LIMIT],
        );
      }),
    );
  }

  history(username, search, status) {
    if (!this.config.QUERY_HISTORY_ENABLED) return Promise.resolve([]);
    return this.#enqueue(async () => {
      const cutoff = Date.now() - this.config.QUERY_HISTORY_RETENTION_DAYS * 86400000;
      await this.#execute('DELETE FROM query_history WHERE executed_at < ?', [cutoff]);
      const rows = await this.#rows(
        `SELECT id, sql_text AS sql, status, duration_ms AS "durationMs", executed_at AS "executedAt"
        FROM query_history WHERE username = ? AND instr(lower(sql_text), lower(?)) > 0 AND (? = '' OR status = ?)
        ORDER BY executed_at DESC, id DESC LIMIT 200`,
        [username, search, status, status],
      );
      return rows.map((row) => ({
        ...row,
        durationMs: Number(row.durationMs),
        executedAt: Number(row.executedAt),
      }));
    });
  }

  clearHistory(username, id) {
    return this.#enqueue(() =>
      id
        ? this.#execute('DELETE FROM query_history WHERE username = ? AND id = ?', [username, id])
        : this.#execute('DELETE FROM query_history WHERE username = ?', [username]),
    );
  }

  list(username, search = '') {
    return this.#enqueue(async () => {
      const rows = await this.#rows(
        `SELECT id, name, folder, description, tags_json AS tags, sql_text AS sql,
        created_at AS "createdAt", updated_at AS "updatedAt" FROM saved_query WHERE username = ?
          AND instr(lower(name || ' ' || folder || ' ' || tags_json), lower(?)) > 0
        ORDER BY folder, name, id LIMIT 1000`,
        [username, search],
      );
      return rows.map((row) => ({
        ...row,
        tags: JSON.parse(row.tags),
        createdAt: Number(row.createdAt),
        updatedAt: Number(row.updatedAt),
      }));
    });
  }

  save(username, entry, id) {
    return this.#enqueue(() => this.#save(username, entry, id));
  }

  async #save(username, entry, id) {
    const now = Date.now();
    const values = [entry.name, entry.folder, entry.description, JSON.stringify(entry.tags), entry.sql];
    if (id) {
      const changed = await this.#execute(
        `UPDATE saved_query SET name = ?, folder = ?, description = ?, tags_json = ?,
        sql_text = ?, updated_at = ? WHERE username = ? AND id = ?`,
        [...values, now, username, id],
      );
      return changed ? id : null;
    }
    const [{ total }] = await this.#rows('SELECT count(*) AS total FROM saved_query WHERE username = ?', [
      username,
    ]);
    if (total >= 1000) throw new Error('Saved query limit reached');
    const key = randomUUID();
    await this.#execute('INSERT INTO saved_query VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      key,
      username,
      ...values,
      now,
      now,
    ]);
    return key;
  }

  remove(username, id) {
    return this.#enqueue(async () =>
      Boolean(await this.#execute('DELETE FROM saved_query WHERE username = ? AND id = ?', [username, id])),
    );
  }

  import(username, entries) {
    return this.#enqueue(() =>
      this.#transaction(async () => {
        const ids = [];
        for (const entry of entries) ids.push(await this.#save(username, entry));
        return ids;
      }),
    );
  }

  close() {
    this.closeTask ??= this.pending.then(() => {
      try {
        this.connection.closeSync();
      } finally {
        try {
          this.instance.closeSync();
        } finally {
          this.releaseOwnership();
        }
      }
    });
    return this.closeTask;
  }
}

async function canonicalPath(path) {
  try {
    return await realpath(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return path;
  }
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return false;
  }
}
