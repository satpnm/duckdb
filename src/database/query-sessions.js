import { randomUUID } from 'node:crypto';
import { ResultReturnType, StatementType } from '@duckdb/node-api';
import { readBoundedResult, resultColumns } from './result-serializer.js';
import { bindRemoteParameters, remoteResultValue } from './remote-values.js';
import { ResultCache } from './result-cache.js';
import { sqlStatementSpans } from '../../public/js/sql-statements.js';

const WRITE_TYPES_EXCLUDED = new Set([
  StatementType.SELECT,
  StatementType.TRANSACTION,
  StatementType.PREPARE,
  StatementType.SET,
  StatementType.VARIABLE_SET,
]);
const CATALOG_CHANGE_TYPES = new Set([
  StatementType.CREATE,
  StatementType.ALTER,
  StatementType.DROP,
  StatementType.CREATE_FUNC,
  StatementType.ATTACH,
  StatementType.DETACH,
]);

export class SessionError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export class QuerySessions {
  #sessions = new Map();
  #migrationLocks = new Map();
  #closing = false;

  constructor(database, onEvent = () => {}, authorized = () => true) {
    this.database = database;
    this.config = database.config;
    this.onEvent = onEvent;
    this.authorized = authorized;
    this.cache = new ResultCache(this.config);
  }

  async create(owner, signal) {
    if (this.#closing) throw new SessionError(503, 'The application is shutting down');
    if (!this.authorized(owner)) throw new SessionError(401, 'Sign in to continue');
    const connection = await this.database.createSessionConnection(signal);
    if (this.#closing) {
      this.database.closeSessionConnection(connection);
      throw new SessionError(503, 'The application is shutting down');
    }
    if (!this.authorized(owner)) {
      this.database.closeSessionConnection(connection);
      throw new SessionError(401, 'Sign in to continue');
    }
    const session = {
      id: randomUUID(),
      owner,
      connection,
      transaction: 'idle',
      dirty: false,
      catalogDirty: false,
      lastUsed: Date.now(),
    };
    this.#sessions.set(session.id, session);
    return this.describe(session);
  }

  get(owner, id) {
    const session = this.#sessions.get(id);
    if (!session || session.closing || session.owner !== owner)
      throw new SessionError(404, 'Query session not found');
    return session;
  }

  list(owner) {
    return [...this.#sessions.values()]
      .filter((session) => session.owner === owner && !session.closing)
      .map((session) => this.describe(session));
  }

  describe(session) {
    return { id: session.id, transaction: session.transaction, activeQuery: session.active?.id ?? null };
  }

  acquireMigrationLock(owner, id, schema) {
    const session = this.get(owner, id);
    if (this.#closing) throw new SessionError(503, 'The application is shutting down');
    if (session.active || session.transaction !== 'idle')
      throw new SessionError(409, 'Acquire the migration lock before starting a transaction');
    if (session.migrationSchema)
      throw new SessionError(409, 'This connection already holds a migration lock');
    // DuckDB identifiers are case insensitive. All migration runners in the
    // same schema share a lock regardless of their migration table names.
    const key = schema.toLowerCase();
    if (this.#migrationLocks.has(key))
      throw new SessionError(
        409,
        `Migrations are already running in schema ${schema}; retry after they finish`,
      );
    this.#migrationLocks.set(key, session.id);
    session.migrationSchema = key;
    session.lastUsed = Date.now();
  }

  releaseMigrationLock(owner, id) {
    const session = this.get(owner, id);
    if (session.active || session.transaction !== 'idle')
      throw new SessionError(409, 'Finish the migration transaction before releasing its lock');
    this.#releaseMigrationLock(session);
    session.lastUsed = Date.now();
  }

  #releaseMigrationLock(session) {
    if (this.#migrationLocks.get(session.migrationSchema) === session.id)
      this.#migrationLocks.delete(session.migrationSchema);
    session.migrationSchema = undefined;
  }

  run(owner, id, sql, { stopOnError = true, atomic = false, explain } = {}) {
    const session = this.get(owner, id);
    if (atomic && session.transaction !== 'idle')
      throw new SessionError(409, 'Finish the current transaction before using atomic execution');

    return this.#startJob(
      session,
      async (signal) => {
        let statement = sql;
        if (explain) {
          const native = await extractSql(session.connection, sql);
          if (native.count !== 1) throw new SessionError(400, 'Select exactly one statement to explain');
          statement = `EXPLAIN ${explain === 'analyze' ? 'ANALYZE ' : ''}${sql}`;
        }
        return this.#execute(session, statement, stopOnError, atomic, signal);
      },
      {
        complete: (queryId, results) => {
          const status = results.some((result) => result.error) ? 'failed' : 'completed';
          const result = { queryId, status, transaction: session.transaction, results };
          if (!session.closing) this.cache.remember(owner, id, result);
          return { status, result };
        },
        fail: (queryId, status) => {
          if (!session.closing)
            this.cache.remember(owner, id, {
              queryId,
              status,
              transaction: session.transaction,
              results: [],
            });
        },
      },
    );
  }

  runRemote(owner, id, sql, parameters, { stream, write, signal }) {
    const session = this.get(owner, id);
    return this.#startJob(
      session,
      (jobSignal) => this.#executeRemote(session, sql, parameters, stream, write, jobSignal),
      { signal },
    );
  }

  #startJob(session, execute, { complete, fail, signal: externalSignal } = {}) {
    if (session.active)
      throw new SessionError(409, 'A query is already queued or running on this connection');
    const { owner, id } = session;

    const queryId = randomUUID();
    const controller = new AbortController();
    const signal = externalSignal ? AbortSignal.any([controller.signal, externalSignal]) : controller.signal;
    const timeout = setTimeout(
      () => controller.abort(new SessionError(408, 'Query timed out')),
      this.config.QUERY_TIMEOUT_SECONDS * 1000,
    );
    timeout.unref();
    const job = {
      id: queryId,
      controller,
      remote: Boolean(externalSignal),
      promise: null,
      state: 'queued',
      createdAt: Date.now(),
    };
    session.active = job;
    this.onEvent(owner, 'query.queued', { queryId, sessionId: id });
    job.promise = this.database
      .useSession(
        session.connection,
        async () => {
          job.state = 'running';
          this.onEvent(owner, 'query.started', { queryId, sessionId: id });
          return execute(signal);
        },
        signal,
      )
      .then((value) => {
        const { status, result } = complete?.(queryId, value) ?? { status: 'completed', result: value };
        this.onEvent(owner, `query.${status}`, { queryId, sessionId: id });
        return result;
      })
      .catch((error) => {
        const cancelled = signal.aborted;
        const status = cancelled ? (signal.reason?.status === 408 ? 'timedOut' : 'cancelled') : 'failed';
        this.onEvent(owner, `query.${status}`, { queryId, sessionId: id });
        fail?.(queryId, status);
        throw cancelled ? signal.reason : error;
      })
      .finally(() => {
        clearTimeout(timeout);
        session.active = null;
        session.lastUsed = Date.now();
      });
    return job.promise;
  }

  cancel(owner, id) {
    const session = this.get(owner, id);
    if (!session.active) return false;
    session.active.controller.abort(new SessionError(409, 'Query cancelled'));
    return true;
  }

  active(owner) {
    return [...this.#sessions.values()]
      .filter((session) => session.owner === owner && session.active)
      .map(({ id, active }) => ({
        queryId: active.id,
        sessionId: id,
        status: active.state,
        createdAt: active.createdAt,
      }));
  }

  async close(owner, id) {
    return this.#dispose(this.get(owner, id));
  }

  async closeOwner(owner) {
    await Promise.all(
      [...this.#sessions.values()]
        .filter((session) => session.owner === owner)
        .map((session) => this.#dispose(session)),
    );
    this.cache.clear(owner);
  }

  async expireIdle(before) {
    this.cache.sweep();
    await Promise.all(
      [...this.#sessions.values()]
        .filter((session) => !session.active && session.lastUsed < before)
        .map((session) => this.#dispose(session)),
    );
  }

  stop() {
    this.#closing = true;
    for (const session of this.#sessions.values()) {
      if (session.active?.remote)
        session.active.controller.abort(new SessionError(503, 'The application is shutting down'));
    }
  }

  #dispose(session) {
    session.closing ??= (async () => {
      try {
        if (session.active) {
          session.active.controller.abort(new SessionError(409, 'Query session closed'));
          await session.active.promise.catch(() => {});
        }
        this.database.closeSessionConnection(session.connection);
        this.#releaseMigrationLock(session);
      } finally {
        this.cache.clear(session.owner, session.id);
        this.#sessions.delete(session.id);
      }
    })();
    return session.closing;
  }

  async #execute(session, sql, stopOnError, atomic, signal) {
    const { connection } = session;
    const parsed = await extractSql(connection, sql);
    const spans = sqlStatementSpans(sql);
    const knownSpans = spans.length === parsed.count;
    if (!parsed.count) throw new SessionError(400, 'Enter at least one SQL statement');
    if (parsed.count > 100) throw new SessionError(400, 'Run at most 100 statements at a time');
    if (
      atomic &&
      (!knownSpans ||
        spans.some(({ keyword }) =>
          ['BEGIN', 'START', 'COMMIT', 'END', 'ROLLBACK', 'ABORT', 'SAVEPOINT', 'RELEASE'].includes(keyword),
        ))
    ) {
      throw new SessionError(400, 'Atomic execution requires a batch without explicit transaction commands');
    }
    const results = [];
    let remaining = this.config.MAX_QUERY_RESULT_SIZE_MB * 1024 * 1024;
    if (atomic) {
      (await connection.run('BEGIN')).closeSync();
      this.#setTransaction(session, 'active');
    }
    try {
      for (let index = 0; index < parsed.count; index++) {
        signal.throwIfAborted();
        const start = performance.now();
        const span = knownSpans ? spans[index] : null;
        const text = span ? sql.slice(span.start, span.end).trim() : null;
        let prepared;
        let result;
        try {
          prepared = await parsed.prepare(index);
          signal.throwIfAborted();
          const type = prepared.statementType;
          if (atomic && type === StatementType.TRANSACTION)
            throw new SessionError(400, 'Explicit transaction commands cannot be nested');
          result = await prepared.stream();
          await this.#trackStatement(session, type, span?.keyword, result);
          const body = await readBoundedResult(result, {
            maxRows: this.config.MAX_QUERY_RESULT_ROWS,
            maxBytes: remaining,
            signal,
          });
          remaining = Math.max(0, remaining - Buffer.byteLength(JSON.stringify(body)));
          results.push({ index, sql: text, durationMs: performance.now() - start, ...body });
        } catch (error) {
          const inTransaction = session.transaction !== 'idle';
          result?.closeSync();
          await this.#afterFailure(session);
          signal.throwIfAborted();
          results.push({ index, sql: text, durationMs: performance.now() - start, error: error.message });
          if (stopOnError || inTransaction) break;
        } finally {
          result?.closeSync();
          prepared?.destroySync();
        }
      }
      if (atomic && results.every((result) => !result.error)) {
        const start = performance.now();
        try {
          (await connection.run('COMMIT')).closeSync();
          this.#finishTransaction(session, true);
        } catch (error) {
          await this.#afterFailure(session);
          results.push({
            index: parsed.count,
            sql: 'COMMIT',
            durationMs: performance.now() - start,
            error: error.message,
          });
        }
      }
      return results;
    } finally {
      if (atomic && session.transaction !== 'idle') {
        (await connection.run('ROLLBACK')).closeSync();
        this.#finishTransaction(session, false);
      }
    }
  }

  async #executeRemote(session, sql, parameters, stream, write, signal) {
    const { connection } = session;
    let prepared;
    let result;
    try {
      const parsed = await extractSql(connection, sql);
      if (parsed.count !== 1)
        throw new SessionError(400, 'Remote queries must contain exactly one SQL statement');
      // Kysely rolls back after a failed commit. DuckDB has already done so, and
      // reporting that second error would hide why the commit failed.
      const keyword = sqlStatementSpans(sql)[0]?.keyword;
      const commitFailed = session.commitFailed;
      session.commitFailed = false;
      if (commitFailed && (keyword === 'ROLLBACK' || keyword === 'ABORT')) {
        await write(`${JSON.stringify({ type: 'columns', columns: [] })}\n`, signal);
        return { affectedRows: null, transaction: session.transaction, catalogChanged: false };
      }
      prepared = await parsed.prepare(0);
      signal.throwIfAborted();
      bindRemoteParameters(prepared, parameters);
      result = await prepared.stream();
      const type = prepared.statementType;
      const catalogChanged = await this.#trackStatement(session, type, keyword, result);
      const returnsRows = result.returnType === ResultReturnType.QUERY_RESULT;
      const columns = returnsRows ? resultColumns(result) : [];
      if (returnsRows) result.deduplicatedColumnNames().forEach((key, index) => (columns[index].key = key));
      const maxBytes = this.config.MAX_QUERY_RESULT_SIZE_MB * 1024 * 1024;
      let totalBytes = 0;
      let rowCount = 0;
      const send = async (frame) => {
        const line = `${JSON.stringify(frame)}\n`;
        const bytes = Buffer.byteLength(line);
        if (bytes > maxBytes || (!stream && totalBytes + bytes > maxBytes))
          throw new SessionError(
            413,
            'Remote query result exceeds the configured size limit; use streaming or a narrower query',
          );
        if (!stream) totalBytes += bytes;
        await write(line, signal);
      };
      await send({ type: 'columns', columns });
      if (returnsRows) {
        for await (const chunk of result) {
          for (let index = 0; index < chunk.rowCount; index++) {
            signal.throwIfAborted();
            if (!stream && ++rowCount > this.config.MAX_QUERY_RESULT_ROWS)
              throw new SessionError(
                413,
                'Remote query result exceeds the configured row limit; use streaming or a LIMIT',
              );
            await send({ type: 'row', row: chunk.convertRowValues(index, remoteResultValue) });
          }
        }
      }
      // Close the native result before sending completion so the same lease can
      // immediately accept its next query once the client receives this frame.
      const affectedRows =
        result.returnType === ResultReturnType.CHANGED_ROWS ? String(result.rowsChanged) : null;
      result.closeSync();
      return { affectedRows, transaction: session.transaction, catalogChanged };
    } catch (error) {
      const inTransaction = session.transaction !== 'idle';
      result?.closeSync();
      await this.#afterFailure(session);
      const keyword = sqlStatementSpans(sql)[0]?.keyword;
      session.commitFailed =
        inTransaction && session.transaction === 'idle' && (keyword === 'COMMIT' || keyword === 'END');
      signal.throwIfAborted();
      if (error instanceof SessionError) throw error;
      throw new SessionError(400, error.message);
    } finally {
      result?.closeSync();
      prepared?.destroySync();
    }
  }

  async #trackStatement(session, type, keyword, result) {
    if (type === StatementType.TRANSACTION) {
      // Transaction commands have no useful stream and DuckDB disallows a second
      // statement while a stream is open. Close it before querying native state.
      result.closeSync();
      if (keyword === 'BEGIN' || keyword === 'START') {
        this.#setTransaction(session, 'active');
      } else if (keyword === 'ROLLBACK' || keyword === 'ABORT') {
        return this.#finishTransaction(session, false);
      } else if (keyword === 'COMMIT' || keyword === 'END') {
        return this.#finishTransaction(session, true);
      } else {
        const first = await transactionId(session.connection);
        const second = await transactionId(session.connection);
        if (first === second) this.#setTransaction(session, 'active');
        else return this.#finishTransaction(session, true);
      }
    } else if (!WRITE_TYPES_EXCLUDED.has(type)) {
      if (session.transaction === 'idle') {
        this.database.checkpoints.committedWrite();
        return CATALOG_CHANGE_TYPES.has(type);
      }
      session.dirty = true;
      if (CATALOG_CHANGE_TYPES.has(type)) session.catalogDirty = true;
    }
    return false;
  }

  // A failed COMMIT ends the native transaction, while other failures leave it
  // open until ROLLBACK. Ask DuckDB which happened.
  async #afterFailure(session) {
    if (session.transaction === 'idle') return;
    let open = true;
    try {
      open = (await transactionId(session.connection)) === (await transactionId(session.connection));
    } catch {
      // An aborted transaction rejects every statement until it is rolled back.
    }
    if (open) this.#setTransaction(session, 'needsRollback');
    else this.#finishTransaction(session, false);
  }

  #setTransaction(session, state) {
    session.transaction = state;
    this.database.setTransactionState(session.connection, state !== 'idle');
  }

  #finishTransaction(session, committed) {
    const catalogChanged = committed && session.catalogDirty;
    if (session.dirty && committed) this.database.checkpoints.committedWrite();
    session.dirty = false;
    session.catalogDirty = false;
    this.#setTransaction(session, 'idle');
    return catalogChanged;
  }
}

async function transactionId(connection) {
  const result = await connection.run('SELECT current_transaction_id()');
  try {
    return (await result.getRows())[0][0];
  } finally {
    result.closeSync();
  }
}

async function extractSql(connection, sql) {
  try {
    return await connection.extractStatements(sql);
  } catch (error) {
    throw new SessionError(400, error.message);
  }
}
