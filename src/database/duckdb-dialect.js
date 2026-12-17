import { ResultReturnType, StatementType } from '@duckdb/node-api';
import { CompiledQuery, DialectAdapterBase, PostgresQueryCompiler, sql } from 'kysely';
class DuckDBAdapter extends DialectAdapterBase {
  get supportsTransactionalDdl() {
    return true;
  }
  get supportsReturning() {
    return true;
  }
  async acquireMigrationLock() {
    throw new Error('Kysely migrations are disabled for the managed database');
  }
  async releaseMigrationLock() {}
}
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
    createIntrospector: (db) => ({
      async getSchemas() {
        return (
          await sql`SELECT schema_name AS name FROM duckdb_schemas()
     WHERE database_name = current_database() AND NOT internal`.execute(db)
        ).rows;
      },
      async getTables() {
        const { rows } =
          await sql`SELECT t.table_schema, t.table_name, t.table_type, c.column_name, c.data_type,
     c.is_nullable, c.column_default
     FROM information_schema.tables t JOIN information_schema.columns c
      USING (table_catalog, table_schema, table_name)
     WHERE t.table_catalog = current_database()
     ORDER BY t.table_schema, t.table_name, c.ordinal_position`.execute(db);
        const tables = new Map();
        for (const row of rows) {
          const key = JSON.stringify([row.table_schema, row.table_name]);
          let table = tables.get(key);
          if (!table) {
            table = {
              schema: row.table_schema,
              name: row.table_name,
              isView: row.table_type === 'VIEW',
              isForeign: false,
              columns: [],
            };
            tables.set(key, table);
          }
          table.columns.push({
            name: row.column_name,
            dataType: row.data_type,
            isNullable: row.is_nullable === 'YES',
            hasDefaultValue: row.column_default !== null,
            isAutoIncrementing: row.column_default?.startsWith('nextval(') ?? false,
          });
        }
        return [...tables.values()];
      },
    }),
  };
}
