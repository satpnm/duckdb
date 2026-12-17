import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { qualifiedName, quoteIdentifier } from '../database/identifiers.js';
import { readBoundedResult } from '../database/result-serializer.js';
import { sqlString, validateCustomType } from './type-designer.js';
import { validateClauses } from './table-browser.js';
import { compileVisualFilter } from '../database/visual-filter.js';
import { valueSql } from '../database/value-binding.js';
import { reliableKey } from './records.js';

export class OperationError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const uploadFormats = new Set(['csv', 'tsv', 'json', 'ndjson', 'parquet', 'xlsx']);
const stagedFile =
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:-rejected)?\.(csv|tsv|json|ndjson|parquet|xlsx)$/;

export class Transfers {
  #jobs = new Map();
  #closed = false;

  constructor(database, events) {
    this.database = database;
    this.config = database.config;
    this.events = events;
  }

  async upload(owner, request, filename) {
    this.#ensureSpace(owner);
    const format = extname(filename).slice(1).toLowerCase();
    if (!uploadFormats.has(format))
      throw new OperationError(415, 'Choose CSV, TSV, JSON, NDJSON, Parquet or Excel');
    if (this.config.DUCKDB_READ_ONLY) throw new OperationError(403, 'The database is read only');
    if (this.#closed) throw new OperationError(503, 'Application is shutting down');

    const id = randomUUID();
    const path = join(this.config.IMPORT_DIRECTORY, `${id}.${format}`);
    const controller = new AbortController();
    const job = {
      owner,
      id,
      format,
      filename,
      path,
      kind: 'import',
      controller,
      status: 'uploading',
      updatedAt: Date.now(),
      bytes: 0,
    };
    const maxBytes = this.config.MAX_UPLOAD_SIZE_MB * 1048576;
    if (Number(request.headers['content-length']) > maxBytes)
      throw new OperationError(413, 'File exceeds the configured upload limit');
    this.#jobs.set(id, job);
    const limit = new Transform({
      transform(chunk, _encoding, done) {
        job.bytes += chunk.length;
        if (job.bytes > maxBytes) done(new OperationError(413, 'File exceeds the configured upload limit'));
        else done(null, chunk);
      },
    });
    try {
      job.work = pipeline(request, limit, createWriteStream(path, { flags: 'wx', mode: 0o600 }), {
        signal: controller.signal,
      });
      await job.work;
      if (!job.bytes) throw new OperationError(400, 'The uploaded file is empty');
      this.#state(job, 'uploaded');
      return this.publicJob(job);
    } catch (error) {
      await this.#remove(job);
      throw error;
    } finally {
      job.work = null;
    }
  }

  async preview(owner, id, options) {
    const job = this.get(owner, id, 'import');
    if (job.status !== 'uploaded') throw new OperationError(409, 'Upload a source before previewing');
    return this.database.withConnection(async (connection) => {
      try {
        const result = await connection.stream(`SELECT * FROM ${reader(job, options, false)} LIMIT 21`);
        try {
          return await readBoundedResult(result, {
            maxRows: 20,
            maxBytes: 1048576,
            signal: job.controller.signal,
          });
        } finally {
          result.closeSync();
        }
      } catch (error) {
        throw new OperationError(400, this.#message(error));
      }
    }, this.#signal(job));
  }

  import(owner, id, options) {
    const job = this.get(owner, id, 'import');
    if (job.status !== 'uploaded') throw new OperationError(409, 'An uploaded file is required');
    if (options.mode === 'replace' && options.confirmation !== options.table)
      throw new OperationError(400, 'Confirm replacement with the table name');
    this.#start(job, async (connection) => {
      const source = reader(job, options, options.skipInvalid);
      const target = qualifiedName(options.schema, options.table);
      const select = `SELECT ${await projection(connection, options.mapping)} FROM ${source}`;
      await execute(connection, 'BEGIN');
      let committed = false;
      try {
        if (options.mode === 'replace') await execute(connection, `DELETE FROM ${target}`);
        const into =
          options.duplicates === 'update'
            ? 'INSERT OR REPLACE INTO'
            : options.duplicates === 'ignore'
              ? 'INSERT OR IGNORE INTO'
              : 'INSERT INTO';
        const sql =
          options.mode === 'create'
            ? `CREATE TABLE ${target} AS ${select}`
            : `${into} ${target} BY NAME ${select}`;
        const rows = await execute(connection, sql);
        let rejected = 0;
        if (options.skipInvalid && (job.format === 'csv' || job.format === 'tsv')) {
          const result = await connection.run('SELECT count(*) FROM reject_errors');
          try {
            rejected = Number((await result.getRows())[0][0]);
          } finally {
            result.closeSync();
          }
          if (rejected) {
            job.report = join(this.config.EXPORT_DIRECTORY, `${job.id}-rejected.csv`);
            await execute(
              connection,
              `COPY (SELECT * FROM reject_errors) TO ${sqlString(job.report)} (FORMAT CSV, HEADER true)`,
            );
          }
        }
        await execute(connection, 'COMMIT');
        committed = true;
        this.database.checkpoints.committedWrite();
        this.events.broadcast('catalog.changed', { schema: options.schema });
        job.summary = { rows, rejected };
      } finally {
        if (!committed) await execute(connection, 'ROLLBACK');
      }
    });
    return this.publicJob(job);
  }

  export(owner, options) {
    this.#ensureSpace(owner);
    const id = randomUUID();
    const job = {
      id,
      owner,
      format: options.format,
      kind: 'export',
      controller: new AbortController(),
      filename: `${options.table.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80) || 'table'}.${options.format}`,
      path: join(this.config.EXPORT_DIRECTORY, `${id}.${options.format}`),
      status: 'queued',
      updatedAt: Date.now(),
    };
    this.#jobs.set(id, job);
    this.#start(job, async (connection) => {
      const { schema, table, where, order, columns, format, spreadsheetSafe } = options;
      await validateClauses(connection, where, order);
      const target = qualifiedName(schema, table);
      const csv = format === 'csv' || format === 'tsv';
      const selected = await exportProjection(connection, target, columns, csv && spreadsheetSafe);
      const { expression, bindings } = compileVisualFilter(options.filter);
      const selectedRows = options.selected?.length
        ? await selectedRowsSql(connection, schema, table, target, options.selected, bindings)
        : '';
      const conditions = [where && `(${where}\n)`, expression, selectedRows].filter(Boolean);
      const query = `SELECT ${selected} FROM ${target}${conditions.length ? ` WHERE ${conditions.join(' AND ')}` : ''}${order ? ` ORDER BY ${order}\n` : ''}`;
      const extra = csv
        ? `FORMAT CSV, HEADER ${options.header}, DELIMITER ${sqlString(format === 'tsv' ? '\t' : options.delimiter)}`
        : format === 'parquet'
          ? 'FORMAT PARQUET'
          : `FORMAT JSON, ARRAY ${format === 'json'}`;
      const rows = await execute(
        connection,
        `COPY (${query}) TO ${sqlString(job.path)} (${extra})`,
        bindings,
      );
      job.bytes = (await stat(job.path)).size;
      job.summary = { rows };
    });
    return this.publicJob(job);
  }

  get(owner, id, kind) {
    const job = this.#jobs.get(id);
    if (!job || job.owner !== owner || job.kind !== kind)
      throw new OperationError(404, 'Operation not found');
    return job;
  }

  cancel(owner, id, kind) {
    const job = this.get(owner, id, kind);
    if (!job.work) return false;
    job.controller.abort(new OperationError(409, 'Operation cancelled'));
    return true;
  }

  publicJob(job) {
    const { id, kind, format, filename, status, error, summary, bytes, updatedAt } = job;
    return {
      id,
      kind,
      format,
      filename,
      status,
      error,
      summary,
      bytes,
      updatedAt,
      hasRejectedRecords: Boolean(job.report),
    };
  }

  stop() {
    this.#closed = true;
    for (const job of this.#jobs.values())
      if (job.work) job.controller.abort(new OperationError(503, 'Application is shutting down'));
  }

  async settled() {
    await Promise.allSettled([...this.#jobs.values()].map(({ work }) => work));
  }

  async clear(owner) {
    const jobs = [...this.#jobs.values()].filter((job) => job.owner === owner);
    for (const job of jobs) job.controller.abort(new OperationError(409, 'Session ended'));
    await Promise.allSettled(jobs.map(({ work }) => work));
    await Promise.all(jobs.map((job) => this.#remove(job)));
  }

  async cleanup() {
    const cutoff = Date.now() - this.config.TEMP_FILE_RETENTION_HOURS * 3600000;
    await Promise.all(
      [...this.#jobs.values()]
        .filter((job) => !job.work && job.updatedAt < cutoff)
        .map((job) => this.#remove(job)),
    );
    const tracked = new Set([...this.#jobs.values()].flatMap((job) => [job.path, job.report]));
    for (const directory of new Set([this.config.IMPORT_DIRECTORY, this.config.EXPORT_DIRECTORY])) {
      const files = await readdir(directory, { withFileTypes: true });
      for (const entry of files) {
        if (!entry.isFile() || !stagedFile.test(entry.name)) continue;
        const path = join(directory, entry.name);
        if (tracked.has(path)) continue;
        try {
          if ((await stat(path)).mtimeMs < cutoff) await rm(path, { force: true });
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
    }
  }

  #signal(job) {
    return AbortSignal.any([
      job.controller.signal,
      AbortSignal.timeout(this.config.QUERY_TIMEOUT_SECONDS * 1000),
    ]);
  }

  #start(job, operation) {
    if (this.#closed) throw new OperationError(503, 'Application is shutting down');
    const signal = this.#signal(job);
    this.#state(job, 'queued');
    job.work = this.database
      .withConnection(async (connection) => {
        this.#state(job, 'running');
        await operation(connection);
      }, signal)
      .then(() => this.#state(job, 'completed'))
      .catch(async (error) => {
        job.error = this.#message(signal.aborted ? signal.reason : error);
        this.#state(job, signal.aborted ? 'cancelled' : 'failed');
        if (job.kind === 'export') await rm(job.path, { force: true });
        if (job.report) {
          await rm(job.report, { force: true });
          job.report = undefined;
        }
      })
      .catch(() => {})
      .finally(() => {
        job.work = null;
      });
  }

  #state(job, value) {
    job.status = value;
    job.updatedAt = Date.now();
    this.events.publish(job.owner, `${job.kind}.${value}`, this.publicJob(job));
  }

  #ensureSpace(owner) {
    if (this.#closed) throw new OperationError(503, 'Application is shutting down');
    if (
      this.#jobs.size >= 128 ||
      [...this.#jobs.values()].filter((job) => job.owner === owner).length >= 24
    ) {
      throw new OperationError(429, 'Transfer limit reached. Finish or clear previous transfers.');
    }
  }

  async discard(owner, id, kind) {
    const job = this.get(owner, id, kind);
    if (job.work) throw new OperationError(409, 'Cancel the operation before removing it');
    await this.#remove(job);
  }

  async #remove(job) {
    if (job.report) await rm(job.report, { force: true });
    await rm(job.path, { force: true });
    this.#jobs.delete(job.id);
  }

  #message(error) {
    let message = String(error?.message ?? 'Operation failed').slice(0, 1800);
    for (const path of [
      this.config.IMPORT_DIRECTORY,
      this.config.EXPORT_DIRECTORY,
      this.config.DUCKDB_PATH,
    ]) {
      message = message
        .replaceAll(path, '[managed path]')
        .replaceAll(path.replaceAll('\\', '/'), '[managed path]');
    }
    return message;
  }
}

async function selectedRowsSql(connection, schema, table, target, selected, bindings) {
  const keys = await reliableKey(connection, schema, table);
  const result = await connection.run(`SELECT * FROM ${target} LIMIT 0`);
  let types;
  try {
    types = new Map(result.columnNames().map((name, index) => [name, result.columnType(index)]));
  } finally {
    result.closeSync();
  }
  if (selected.some((record) => keys.some((key) => !Object.hasOwn(record, key) || record[key] === null))) {
    throw new OperationError(400, 'Selected rows require complete, non-null key values');
  }
  return (
    '(' +
    selected
      .map(
        (record) =>
          '(' +
          keys
            .map((key) => `${quoteIdentifier(key)} = ${valueSql(record[key], types.get(key), bindings)}`)
            .join(' AND ') +
          ')',
      )
      .join(' OR ') +
    ')'
  );
}

function reader(job, options, reject) {
  const path = sqlString(job.path);
  switch (job.format) {
    case 'csv':
    case 'tsv': {
      const delimiter = options.delimiter || (job.format === 'tsv' ? '\t' : '');
      const parameters = [
        delimiter && `delim=${sqlString(delimiter)}`,
        options.header !== undefined && `header=${options.header}`,
        options.quote !== undefined && `quote=${sqlString(options.quote)}`,
        options.escape !== undefined && `escape=${sqlString(options.escape)}`,
        options.nullText !== undefined && `nullstr=${sqlString(options.nullText)}`,
        options.dateFormat && `dateformat=${sqlString(options.dateFormat)}`,
        options.timestampFormat && `timestampformat=${sqlString(options.timestampFormat)}`,
        reject && 'store_rejects=true',
      ].filter(Boolean);
      return `read_csv(${[path, ...parameters].join(', ')})`;
    }
    case 'json':
      return `read_json_auto(${path})`;
    case 'ndjson':
      return `read_json_auto(${path}, format='newline_delimited')`;
    case 'parquet':
      return `read_parquet(${path})`;
    case 'xlsx':
      return `read_xlsx(${path})`;
    default:
      throw new OperationError(415, 'Unsupported source format');
  }
}

async function projection(connection, mapping) {
  if (!mapping?.length) return '*';
  const columns = [];
  for (const item of mapping) {
    const source = quoteIdentifier(item.source);
    const expression = item.type
      ? `CAST(${source} AS ${await validateCustomType(connection, item.type)})`
      : source;
    columns.push(`${expression} AS ${quoteIdentifier(item.destination)}`);
  }
  return columns.join(', ');
}

async function exportProjection(connection, target, columns, safe) {
  if (!safe) return columns?.length ? columns.map(quoteIdentifier).join(', ') : '*';
  const source = await connection.run(`SELECT * FROM ${target} LIMIT 0`);
  try {
    const names = columns?.length ? columns : source.columnNames();
    const types = new Map(
      source.columnNames().map((name, index) => [name, source.columnType(index).toString()]),
    );
    return names
      .map((name) => {
        const column = quoteIdentifier(name);
        return types.get(name) === 'VARCHAR'
          ? `CASE WHEN regexp_matches(${column}, '^[=+@\\-\\t\\r]') THEN concat('''', ${column}) ELSE ${column} END AS ${column}`
          : column;
      })
      .join(', ');
  } finally {
    source.closeSync();
  }
}

async function execute(connection, sql, parameters) {
  const result = await connection.run(sql, parameters);
  try {
    const rows = await result.getRowsJson();
    return rows[0]?.[0] ?? String(result.rowsChanged);
  } finally {
    result.closeSync();
  }
}
