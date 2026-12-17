import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { qualifiedName } from '../database/identifiers.js';
import { OperationError } from './transfers.js';

export class Backups {
  constructor(database, events) {
    this.database = database;
    this.config = database.config;
    this.events = events;
    this.directory = this.config.BACKUP_DIRECTORY;
  }

  async initialize() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    if (this.config.AUTO_BACKUP_ENABLED && !this.config.DUCKDB_READ_ONLY) {
      this.timer = setInterval(
        () =>
          void this.create()
            .then(() => this.retain())
            .catch(() => {}),
        Math.min(2 ** 31 - 1, this.config.BACKUP_INTERVAL_HOURS * 3600000),
      );
      this.timer.unref();
    }
  }

  stop() {
    clearInterval(this.timer);
  }

  async settled() {
    await this.running?.catch(() => {});
  }

  async list() {
    const files = await readdir(this.directory);
    const backups = await Promise.all(
      files
        .filter((name) => /^[0-9a-f-]{36}\.json$/.test(name))
        .map(async (name) => {
          try {
            return await this.read(name.slice(0, -5));
          } catch {
            return null;
          }
        }),
    );
    return backups.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async read(id) {
    assertBackupId(id);
    try {
      return JSON.parse(await readFile(this.#metadata(id), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') throw new OperationError(404, 'Backup not found');
      throw error;
    }
  }

  file(id) {
    assertBackupId(id);
    return join(this.directory, `${id}.duckdb`);
  }

  create(owner) {
    if (this.config.DUCKDB_READ_ONLY)
      throw new OperationError(403, 'A writable database is required to checkpoint before a physical backup');
    return this.#exclusive(async () => {
      const id = randomUUID();
      const file = this.file(id);
      const partial = `${file}.partial`;
      const started = performance.now();
      this.#event(owner, 'backup.started', { id });
      try {
        const copied = await this.database.withFileOffline(async () => {
          await copyFile(this.config.DUCKDB_PATH, partial, constants.COPYFILE_EXCL);
          return true;
        });
        if (!copied)
          throw new OperationError(
            409,
            'Close all SQL tabs and let active operations finish before the physical backup',
          );
        await rename(partial, file);
        const bytes = (await stat(file)).size;
        const verification = this.config.BACKUP_VERIFY_ENABLED ? await verifyFile(file) : null;
        const backup = {
          id,
          filename: `${id}.duckdb`,
          type: 'physical',
          createdAt: new Date().toISOString(),
          bytes,
          durationMs: Math.round(performance.now() - started),
          verification,
        };
        await this.#write(backup);
        this.#event(owner, 'backup.completed', backup);
        return backup;
      } catch (error) {
        await Promise.all([rm(partial, { force: true }), rm(file, { force: true })]);
        this.#event(owner, 'backup.failed', { id });
        if (error instanceof OperationError) throw error;
        throw new OperationError(400, 'Backup failed. Check available storage and the database status.');
      }
    });
  }

  verify(id) {
    return this.#exclusive(async () => {
      const backup = await this.read(id);
      try {
        const verification = await verifyFile(this.file(id));
        if (backup.verification?.sha256 && backup.verification.sha256 !== verification.sha256) {
          throw new OperationError(409, 'Backup checksum differs from the verified copy');
        }
        backup.verification = verification;
        await this.#write(backup);
        return backup;
      } catch (error) {
        if (error instanceof OperationError) throw error;
        throw new OperationError(400, 'The backup could not be opened and verified');
      }
    });
  }

  stageRestore(id, confirmation) {
    if (confirmation !== id)
      throw new OperationError(400, 'Confirm the backup ID before preparing the restore');
    return this.#exclusive(async () => {
      const backup = await this.read(id);
      const filename = `restore-${randomUUID()}.duckdb`;
      const target = join(this.directory, filename);
      try {
        await copyFile(this.file(id), target, constants.COPYFILE_EXCL);
        const verification = await verifyFile(target);
        if (backup.verification?.sha256 && verification.sha256 !== backup.verification.sha256) {
          throw new OperationError(409, 'Restore checksum differs from the verified backup');
        }
        return { filename, verification };
      } catch (error) {
        await rm(target, { force: true });
        if (error instanceof OperationError) throw error;
        throw new OperationError(400, 'Could not verify the restore copy');
      }
    });
  }

  remove(id) {
    return this.#exclusive(async () => {
      const entry = await this.read(id);
      const verified = (await this.list()).filter((backup) => backup.verification);
      if (entry.verification && verified.length <= 1)
        throw new OperationError(
          409,
          'Create another verified backup before deleting the only verified copy',
        );
      await this.#remove(id);
    });
  }

  async retain() {
    return this.#exclusive(async () => {
      const list = await this.list();
      const newestVerified = list.find(({ verification }) => verification);
      const cutoff = Date.now() - this.config.BACKUP_RETENTION_DAYS * 86400000;
      for (const entry of list) {
        if (Date.parse(entry.createdAt) < cutoff && entry !== newestVerified) await this.#remove(entry.id);
      }
    });
  }

  #exclusive(operation) {
    if (this.running) throw new OperationError(409, 'A backup operation is already in progress');
    this.running = operation().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  #event(owner, event, detail) {
    if (owner) this.events.publish(owner, event, detail);
    else this.events.broadcast(event, detail);
  }

  #metadata(id) {
    return join(this.directory, `${id}.json`);
  }

  async #write(backup) {
    const path = this.#metadata(backup.id);
    const temp = `${path}.${randomUUID()}.partial`;
    try {
      await writeFile(temp, JSON.stringify(backup, null, 2), { flag: 'wx', mode: 0o600 });
      await rename(temp, path);
    } finally {
      await rm(temp, { force: true });
    }
  }

  async #remove(id) {
    await rm(this.file(id), { force: true });
    await rm(this.#metadata(id), { force: true });
  }
}

async function verifyFile(path) {
  const instance = await DuckDBInstance.create(path, {
    access_mode: 'READ_ONLY',
    threads: '1',
    enable_external_access: 'false',
  });
  let tables;
  try {
    const connection = await instance.connect();
    try {
      const listed = await connection.run(`SELECT schema_name, table_name FROM duckdb_tables()
        WHERE database_name = current_database() AND NOT internal ORDER BY schema_name, table_name LIMIT 21`);
      try {
        tables = await listed.getRows();
      } finally {
        listed.closeSync();
      }
      for (const identity of tables.slice(0, 20))
        (await connection.run(`SELECT * FROM ${qualifiedName(...identity)} LIMIT 1`)).closeSync();
    } finally {
      connection.closeSync();
    }
  } finally {
    instance.closeSync();
  }
  const hash = createHash('sha256');
  for await (const part of createReadStream(path)) hash.update(part);
  return {
    checkedAt: new Date().toISOString(),
    checkedTables: Math.min(20, tables.length),
    sha256: hash.digest('hex'),
  };
}

function assertBackupId(id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))
    throw new OperationError(404, 'Backup not found');
}
