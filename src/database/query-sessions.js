import { randomUUID } from 'node:crypto';
import { StatementType } from '@duckdb/node-api';
import { readBoundedResult } from './result-serializer.js';
import { ResultCache } from './result-cache.js';
import { sqlStatementSpans } from '../../public/js/sql-statements.js';

const WRITE_TYPES_EXCLUDED = new Set([
  StatementType.SELECT,
  StatementType.TRANSACTION,
  StatementType.PREPARE,
  StatementType.SET,
  StatementType.VARIABLE_SET,
]);

export class SessionError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export class QuerySessions {
  #sessions = new Map();
  #closing = false;

  constructor(database, onEvent = () => {}, authorized = () => true) {
    this.database = database;
    this.config = database.config;
    this.onEvent = onEvent;
    this.authorized = authorized;
    this.cache = new ResultCache(this.config);
  }

  async create(owner) {
    if (this.#closing) throw new SessionError(503, 'The application is shutting down');
    if (!this.authorized(owner)) throw new SessionError(401, 'Sign in to continue');
    const connection = await this.database.createSessionConnection();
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

  run(owner, id, sql, { stopOnError = true, atomic = false, explain } = {}) {
    const session = this.get(owner, id);
    if (session.active) throw new SessionError(409, 'A query is already queued or running in this tab');
    if (atomic && session.transaction !== 'idle')
      throw new SessionError(409, 'Finish the current transaction before using atomic execution');

    const queryId = randomUUID();
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(new SessionError(408, 'Query timed out')),
      this.config.QUERY_TIMEOUT_SECONDS * 1000,
    );
    timeout.unref();
    const job = { id: queryId, controller, promise: null, state: 'queued', createdAt: Date.now() };
    session.active = job;
    this.onEvent(owner, 'query.queued', { queryId, sessionId: id });
    job.promise = this.database
      .useSession(
        session.connection,
        async () => {
          job.state = 'running';
          this.onEvent(owner, 'query.started', { queryId, sessionId: id });
          let statement = sql;
          if (explain) {
            const native = await extractSql(session.connection, sql);
            if (native.count !== 1) throw new SessionError(400, 'Select exactly one statement to explain');
            statement = `EXPLAIN ${explain === 'analyze' ? 'ANALYZE ' : ''}${sql}`;
          }
          return this.#execute(session, statement, stopOnError, atomic, controller.signal);
        },
        controller.signal,
      )
      .then((results) => {
        const status = results.some((result) => result.error) ? 'failed' : 'completed';
        this.onEvent(owner, `query.${status}`, { queryId, sessionId: id });
        const result = { queryId, status, transaction: session.transaction, results };
        if (!session.closing) this.cache.remember(owner, id, result);
        return result;
      })
      .catch((error) => {
        const cancelled = controller.signal.aborted;
        const status = cancelled
          ? controller.signal.reason.status === 408
            ? 'timedOut'
            : 'cancelled'
          : 'failed';
        this.onEvent(owner, `query.${status}`, { queryId, sessionId: id });
        if (!session.closing)
          this.cache.remember(owner, id, { queryId, status, transaction: session.transaction, results: [] });
        throw cancelled ? controller.signal.reason : error;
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
  }

  #dispose(session) {
    session.closing ??= (async () => {
      try {
        if (session.active) {
          session.active.controller.abort(new SessionError(409, 'Query session closed'));
          await session.active.promise.catch(() => {});
        }
        this.database.closeSessionConnection(session.connection);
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
          if (session.transaction !== 'idle') this.#setTransaction(session, 'needsRollback');
          signal.throwIfAborted();
          results.push({ index, sql: text, durationMs: performance.now() - start, error: error.message });
          if (stopOnError || session.transaction !== 'idle') break;
        } finally {
          result?.closeSync();
          prepared?.destroySync();
        }
      }
      if (atomic && results.every((result) => !result.error)) {
        (await connection.run('COMMIT')).closeSync();
        this.#finishTransaction(session, true);
      }
      return results;
    } finally {
      if (atomic && session.transaction !== 'idle') {
        (await connection.run('ROLLBACK')).closeSync();
        this.#finishTransaction(session, false);
      }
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
        this.#finishTransaction(session, false);
      } else if (keyword === 'COMMIT' || keyword === 'END') {
        this.#finishTransaction(session, true);
      } else {
        const first = await transactionId(session.connection);
        const second = await transactionId(session.connection);
        if (first === second) this.#setTransaction(session, 'active');
        else this.#finishTransaction(session, true);
      }
    } else if (!WRITE_TYPES_EXCLUDED.has(type)) {
      if (session.transaction === 'idle') this.database.checkpoints.committedWrite();
      else session.dirty = true;
    }
  }

  #setTransaction(session, state) {
    session.transaction = state;
    this.database.setTransactionState(session.connection, state !== 'idle');
  }

  #finishTransaction(session, committed) {
    if (session.dirty && committed) this.database.checkpoints.committedWrite();
    session.dirty = false;
    this.#setTransaction(session, 'idle');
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
