import { ResultReturnType, StatementType } from '@duckdb/node-api';
import { CompiledQuery, PostgresQueryCompiler } from 'kysely';
import { createDuckDBIntrospector, DuckDBAdapter } from '../../client/duckdb-dialect.js';
class ManagedConnection {
  lease;
  onCommit;
  inTransaction = false;
  wrote = false;
  failed = false;
  constructor(lease, onCommit) {
    this.lease = lease;
    this.onCommit = onCommit;
  }
  async executeQuery(query, options) {
    const signal = options?.signal;
    signal?.throwIfAborted();
    const interrupt = () => this.lease.connection.interrupt();
    signal?.addEventListener('abort', interrupt, { once: true });
    try {
      const result = await this.lease.connection.run(query.sql, [...query.parameters]);
      try {
        if (
          result.statementType !== StatementType.SELECT &&
          result.statementType !== StatementType.TRANSACTION &&
          result.statementType !== StatementType.EXPLAIN
        ) {
          if (this.inTransaction) this.wrote = true;
          else this.onCommit();
        }
        return {
          rows: result.returnType === ResultReturnType.QUERY_RESULT ? await result.getRowObjects() : [],
          numAffectedRows:
            result.returnType === ResultReturnType.CHANGED_ROWS ? BigInt(result.rowsChanged) : undefined,
        };
      } finally {
        result.closeSync();
      }
    } catch (error) {
      this.failed = true;
      throw error;
    } finally {
      signal?.removeEventListener('abort', interrupt);
    }
  }
  async *streamQuery(query, chunkSize, options) {
    const signal = options?.signal;
    signal?.throwIfAborted();
    const interrupt = () => this.lease.connection.interrupt();
    signal?.addEventListener('abort', interrupt, { once: true });
    try {
      const result = await this.lease.connection.stream(query.sql, [...query.parameters]);
      try {
        if (result.statementType !== StatementType.SELECT) {
          if (this.inTransaction) this.wrote = true;
          else this.onCommit();
        }
        for await (const rows of result.yieldRowObjects()) {
          for (let offset = 0; offset < rows.length; offset += chunkSize) {
            signal?.throwIfAborted();
            yield { rows: rows.slice(offset, offset + chunkSize) };
          }
        }
      } finally {
        result.closeSync();
      }
    } catch (error) {
      this.failed = true;
      throw error;
    } finally {
      signal?.removeEventListener('abort', interrupt);
    }
  }
  async begin() {
    await this.executeQuery(CompiledQuery.raw('BEGIN TRANSACTION'));
    this.inTransaction = true;
  }
  async commit() {
    await this.executeQuery(CompiledQuery.raw('COMMIT'));
    this.inTransaction = false;
    if (this.wrote) this.onCommit();
    this.wrote = false;
  }
  async rollback() {
    await this.executeQuery(CompiledQuery.raw('ROLLBACK'));
    this.inTransaction = false;
    this.wrote = false;
  }
  release() {
    this.lease.release(this.failed || this.inTransaction);
  }
}
export function duckDBDialect(acquire, onCommit) {
  return {
    createAdapter: () => new DuckDBAdapter(),
    createQueryCompiler: () => new PostgresQueryCompiler(),
    createDriver: () => ({
      async init() {},
      async acquireConnection(options) {
        return new ManagedConnection(await acquire(options?.signal), onCommit);
      },
      async releaseConnection(connection) {
        connection.release();
      },
      async beginTransaction(connection, settings) {
        if (settings.isolationLevel || settings.accessMode)
          throw new Error('Custom Kysely transaction settings are unsupported');
        await connection.begin();
      },
      async commitTransaction(connection) {
        await connection.commit();
      },
      async rollbackTransaction(connection) {
        await connection.rollback();
      },
      async destroy() {},
    }),
    createIntrospector: createDuckDBIntrospector,
  };
}
