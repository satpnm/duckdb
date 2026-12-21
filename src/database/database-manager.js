import { lstat, mkdir, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DuckDBInstance } from '@duckdb/node-api';
import { Kysely } from 'kysely';
import { CheckpointManager } from './checkpoint-manager.js';
import { duckDBDialect } from './duckdb-dialect.js';
import { acquireFileOwnership } from './file-ownership.js';
import { QueryQueueError, QueryScheduler } from './query-scheduler.js';
import { sqlString } from '../services/type-designer.js';

export const extensionCatalogSql = `SELECT extension_name AS name, loaded, installed, description,
  extension_version AS version FROM duckdb_extensions() ORDER BY loaded DESC, installed DESC, name`;
const applicationRoot = fileURLToPath(new URL('../../', import.meta.url));

async function validateFile(config) {
  try {
    if (!(await stat(config.DUCKDB_PATH)).isFile())
      throw new Error('DUCKDB_PATH must refer to a regular file');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    try {
      await lstat(config.DUCKDB_PATH);
      throw new Error('DUCKDB_PATH points to a missing symlink target');
    } catch (linkError) {
      if (linkError.code !== 'ENOENT') throw linkError;
    }
    if (!config.DUCKDB_CREATE_IF_MISSING || config.DUCKDB_READ_ONLY) {
      throw new Error(
        'Database file is missing. Set DUCKDB_CREATE_IF_MISSING=true to initialize a writable database',
      );
    }
    await mkdir(dirname(config.DUCKDB_PATH), { recursive: true });
  }
  await mkdir(config.DUCKDB_TEMP_DIRECTORY, { recursive: true });
}
export class DatabaseManager {
  config;
  instance;
  kysely;
  checkpoints;
  scheduler;
  idleConnections = [];
  activeConnections = new Set();
  sessionConnections = new Set();
  openTransactions = new Set();
  pendingSessions = 0;
  shutdownTask;
  releaseOwnership;
  reopen;
  constructor(config, instance, onCheckpointError, releaseOwnership, reopen) {
    this.config = config;
    this.instance = instance;
    this.releaseOwnership = releaseOwnership;
    this.reopen = reopen;
    this.scheduler = new QueryScheduler(config.MAX_CONCURRENT_QUERIES, config.MAX_QUEUED_QUERIES);
    this.checkpoints = new CheckpointManager(config, () => this.checkpoint(), onCheckpointError);
    this.kysely = new Kysely({
      dialect: duckDBDialect(
        (signal) => this.acquire(signal),
        () => this.checkpoints.committedWrite(),
      ),
    });
  }
  static async open(config, onCheckpointError = () => {}) {
    await validateFile(config);
    const options = {
      access_mode: config.DUCKDB_READ_ONLY ? 'READ_ONLY' : 'READ_WRITE',
      threads: String(config.DUCKDB_THREADS),
      memory_limit: config.DUCKDB_MEMORY_LIMIT,
      temp_directory: config.DUCKDB_TEMP_DIRECTORY,
      max_temp_directory_size: config.DUCKDB_MAX_TEMP_DIRECTORY_SIZE,
      allow_persistent_secrets: 'false',
    };
    // An unowned WAL can indicate a missing primary database. Keep it for recovery.
    if (!(await fileExists(config.DUCKDB_PATH)) && (await fileExists(`${config.DUCKDB_PATH}.wal`))) {
      throw new Error('Found a WAL without its database file. Restore the original database before starting');
    }
    const releaseOwnership = config.DUCKDB_READ_ONLY
      ? () => {}
      : await acquireFileOwnership(config.DUCKDB_PATH);
    let instance;
    try {
      instance = await openNativeInstance(config, options);
    } catch (error) {
      releaseOwnership();
      throw error;
    }
    const manager = new DatabaseManager(config, instance, onCheckpointError, releaseOwnership, () =>
      openNativeInstance(config, options),
    );
    try {
      await manager.withConnection(async (connection) => {
        (await connection.run('SELECT 1')).closeSync();
      });
      manager.checkpoints.start();
      return manager;
    } catch (error) {
      await manager.close(false);
      throw error;
    }
  }
  get status() {
    return {
      ...this.scheduler.status,
      connections:
        this.idleConnections.length +
        this.activeConnections.size +
        this.sessionConnections.size -
        [...this.sessionConnections].filter((connection) => this.activeConnections.has(connection)).length,
      openTransactions: this.openTransactions.size,
      sessions: this.sessionConnections.size,
      readOnly: this.config.DUCKDB_READ_ONLY,
    };
  }
  // DuckDB cannot list extensions once external access is off, so use the startup snapshot.
  get extensionCatalog() {
    return this.instance?.extensionCatalog;
  }
  async withConnection(operation, signal) {
    const lease = await this.acquire(signal);
    const interrupt = () => lease.connection.interrupt();
    signal?.addEventListener('abort', interrupt, { once: true });
    try {
      signal?.throwIfAborted();
      return await operation(lease.connection);
    } finally {
      signal?.removeEventListener('abort', interrupt);
      lease.release(true);
    }
  }
  async createSessionConnection(signal) {
    if (!this.scheduler.status.accepting) throw new QueryQueueError('SHUTTING_DOWN');
    if (this.sessionConnections.size + this.pendingSessions >= this.config.MAX_QUERY_SESSIONS) {
      throw new QueryQueueError('SESSION_LIMIT');
    }
    const admission = await this.scheduler.acquire(signal);
    try {
      if (this.sessionConnections.size + this.pendingSessions >= this.config.MAX_QUERY_SESSIONS) {
        throw new QueryQueueError('SESSION_LIMIT');
      }
      this.pendingSessions++;
      try {
        const connection = await this.instance.connect();
        if (signal?.aborted) {
          connection.closeSync();
          signal.throwIfAborted();
        }
        this.sessionConnections.add(connection);
        return connection;
      } finally {
        this.pendingSessions--;
      }
    } finally {
      admission();
    }
  }
  async useSession(connection, operation, signal) {
    const admission = await this.scheduler.acquire(signal);
    if (!this.sessionConnections.has(connection) || this.activeConnections.has(connection)) {
      admission();
      throw new Error('Query session is closed or already in use');
    }
    this.activeConnections.add(connection);
    const interrupt = () => connection.interrupt();
    signal?.addEventListener('abort', interrupt, { once: true });
    try {
      signal?.throwIfAborted();
      return await operation();
    } finally {
      signal?.removeEventListener('abort', interrupt);
      this.activeConnections.delete(connection);
      admission();
    }
  }
  setTransactionState(connection, active) {
    if (active) this.openTransactions.add(connection);
    else this.openTransactions.delete(connection);
  }
  closeSessionConnection(connection) {
    if (this.activeConnections.has(connection)) throw new Error('Cannot close a running query session');
    if (this.sessionConnections.delete(connection)) {
      // Native disconnect rolls back any outstanding transaction.
      this.openTransactions.delete(connection);
      connection.closeSync();
    }
  }
  close(finalCheckpoint = true) {
    this.shutdownTask ??= this.shutdown(finalCheckpoint);
    return this.shutdownTask;
  }
  async withFileOffline(operation) {
    if (!this.scheduler.status.accepting || this.config.DUCKDB_READ_ONLY || this.sessionConnections.size)
      return undefined;
    const release = this.scheduler.tryExclusive();
    if (!release) return undefined;
    try {
      await this.checkpointConnection();
      const [idle, current] = [this.idleConnections.splice(0), this.instance];
      for (const connection of idle) connection.closeSync();
      current.closeSync();
      this.instance = null;
      try {
        return await operation();
      } finally {
        try {
          this.instance = await this.reopen();
        } catch (error) {
          this.scheduler.stop();
          this.checkpoints.stop();
          throw error;
        }
      }
    } finally {
      release();
    }
  }
  async acquire(signal) {
    const admit = await this.scheduler.acquire(signal);
    let connection;
    try {
      connection = this.idleConnections.pop() ?? (await this.instance.connect());
      signal?.throwIfAborted();
    } catch (error) {
      connection?.closeSync();
      admit();
      throw error;
    }
    const native = connection;
    this.activeConnections.add(native);
    let released = false;
    return {
      connection: native,
      release: (discard) => {
        if (released) return;
        released = true;
        this.activeConnections.delete(native);
        try {
          if (discard || !this.scheduler.status.accepting) native.closeSync();
          else this.idleConnections.push(native);
        } finally {
          admit();
        }
      },
    };
  }
  async checkpoint() {
    if (this.openTransactions.size > 0) return false;
    const release = this.scheduler.tryExclusive();
    if (!release) return false;
    try {
      await this.checkpointConnection();
      return true;
    } finally {
      release();
    }
  }
  async checkpointConnection() {
    const connection = await this.instance.connect();
    try {
      (await connection.run('CHECKPOINT')).closeSync();
    } finally {
      connection.closeSync();
    }
  }
  async shutdown(finalCheckpoint) {
    this.scheduler.stop();
    this.checkpoints.stop();
    const started = performance.now();
    const timeoutMs = this.config.SHUTDOWN_TIMEOUT_SECONDS * 1000;
    try {
      await this.scheduler.idle(AbortSignal.timeout(Math.floor(timeoutMs / 2)));
    } catch {
      for (const connection of this.activeConnections) connection.interrupt();
      await this.scheduler.idle(
        AbortSignal.timeout(Math.max(1, Math.floor(timeoutMs - (performance.now() - started)))),
      );
    }
    for (const connection of this.sessionConnections) this.closeSessionConnection(connection);
    try {
      if (this.instance && finalCheckpoint && this.config.CHECKPOINT_ON_SHUTDOWN)
        await this.checkpoints.run('shutdown');
    } finally {
      try {
        await this.kysely.destroy();
      } finally {
        for (const connection of this.idleConnections.splice(0)) connection.closeSync();
        try {
          this.instance?.closeSync();
        } finally {
          this.releaseOwnership();
        }
      }
    }
  }
}

async function openNativeInstance(config, options) {
  const directories = await stagingDirectories(config);
  const instance = await DuckDBInstance.create(config.DUCKDB_PATH, options);
  try {
    const connection = await instance.connect();
    try {
      if (!config.DUCKDB_EXTERNAL_ACCESS)
        instance.extensionCatalog = await restrictExternalAccess(connection, directories);
      (
        await connection.run("SET allowed_configs = ['threads', 'memory_limit', 'max_temp_directory_size']")
      ).closeSync();
      (await connection.run('SET lock_configuration = true')).closeSync();
    } finally {
      connection.closeSync();
    }
    return instance;
  } catch (error) {
    instance.closeSync();
    throw error;
  }
}

// Queries can only reach the database itself and the listed directories.
// DuckDB checks the final path, so this holds however the SQL builds it.
async function restrictExternalAccess(connection, directories) {
  // Extensions cannot be loaded after access is disabled, so load Excel import support first.
  await loadExcel(connection);
  const extensions = await connection.run(extensionCatalogSql);
  const catalog = await extensions.getRowObjectsJson();
  extensions.closeSync();
  const list = directories.map((path) => sqlString(`${path.replaceAll('\\', '/').replace(/\/$/, '')}/`));
  (await connection.run(`SET allowed_directories = [${list.join(', ')}]`)).closeSync();
  (await connection.run('SET enable_external_access = false')).closeSync();
  return catalog;
}

async function loadExcel(connection) {
  for (const statements of [['LOAD excel'], ['INSTALL excel', 'LOAD excel']]) {
    try {
      for (const statement of statements) (await connection.run(statement)).closeSync();
      return;
    } catch {
      // Without the extension (for example offline on first start) only Excel import is unavailable.
    }
  }
}

async function allowedDirectories(config, sensitive) {
  const root = await realpath(applicationRoot);
  const code = ['src', 'public', 'client', 'scripts', 'node_modules'].map((name) => join(root, name));
  const protectedPaths = [...sensitive, ...code];
  const workingFiles = [root, await realpath(process.cwd()), resolve('.env')];
  const allowed = [];
  for (const path of config.DUCKDB_ALLOWED_DIRECTORIES) {
    await mkdir(path, { recursive: true });
    const canonical = await realpath(path);
    if (
      workingFiles.some((target) => contains(canonical, target)) ||
      protectedPaths.some((target) => contains(canonical, target) || contains(target, canonical))
    ) {
      throw new Error(
        `DUCKDB_ALLOWED_DIRECTORIES entry ${path} overlaps the application, database, backup, log, temporary or metadata paths`,
      );
    }
    allowed.push(path, canonical);
  }
  return allowed;
}

async function stagingDirectories(config) {
  const staging = [config.IMPORT_DIRECTORY, config.EXPORT_DIRECTORY];
  const privatePaths = [
    config.DUCKDB_PATH,
    config.DUCKDB_TEMP_DIRECTORY,
    config.APP_METADATA_DIRECTORY,
    config.BACKUP_DIRECTORY,
    config.LOG_DIRECTORY,
  ];
  const canonical = await Promise.all(
    staging.map(async (path) => {
      await mkdir(path, { recursive: true, mode: 0o700 });
      return realpath(path);
    }),
  );
  const sensitive = await Promise.all(
    privatePaths.map(async (path) => {
      try {
        return await realpath(path);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return path;
      }
    }),
  );
  if (
    canonical.some((path) => sensitive.some((target) => contains(path, target) || contains(target, path)))
  ) {
    throw new Error(
      'Import and export staging directories must be separate from the database, backup, log, temporary and metadata paths',
    );
  }
  if (config.DUCKDB_EXTERNAL_ACCESS) return [];
  return [...new Set([...staging, ...canonical, ...(await allowedDirectories(config, sensitive))])];
}

function contains(parent, child) {
  const childPath = relative(parent, child);
  return childPath !== '..' && !childPath.startsWith(`..${sep}`) && !isAbsolute(childPath);
}
async function fileExists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}
