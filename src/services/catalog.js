import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { sql } from 'kysely';
import { quoteIdentifier } from '../database/identifiers.js';

export class Catalog {
  constructor(database) {
    this.database = database;
    this.db = database.kysely;
  }

  async info() {
    const { rows } = await sql`SELECT version() AS version, current_database() AS catalog,
      current_setting('memory_limit') AS "effectiveMemoryLimit"`.execute(this.db);
    const path = this.database.config.DUCKDB_PATH;
    const [main, wal] = await Promise.all([size(path), size(`${path}.wal`)]);
    return {
      ...rows[0],
      filename: basename(path),
      fileBytes: main,
      walBytes: wal,
      appName: this.database.config.APP_NAME,
      memoryLimit: this.database.config.DUCKDB_MEMORY_LIMIT,
      defaultSchema: this.database.config.DUCKDB_DEFAULT_SCHEMA,
      pageSize: this.database.config.DEFAULT_PAGE_SIZE,
      maxPageSize: this.database.config.MAX_PAGE_SIZE,
      extensionsEnabled:
        this.database.config.DUCKDB_ENABLE_EXTERNAL_ACCESS &&
        this.database.config.DUCKDB_ALLOW_EXTENSION_INSTALLATION,
      ...this.database.status,
      checkpoint: this.database.checkpoints.status,
    };
  }

  async schemas() {
    const { rows } = await sql`SELECT schema_name AS name,
        (database_name = 'system' OR (internal AND schema_name <> current_schema())) AS internal, comment
      FROM duckdb_schemas() WHERE database_name = current_database()
        OR (database_name = 'system' AND schema_name IN ('information_schema', 'pg_catalog'))
      ORDER BY internal, schema_name`.execute(this.db);
    return rows;
  }

  async createSchema(name, ifNotExists = false) {
    const clause = ifNotExists ? sql`IF NOT EXISTS ` : sql``;
    await sql`CREATE SCHEMA ${clause}${sql.raw(quoteIdentifier(name))}`.execute(this.db);
  }

  async dropSchema(name, cascade) {
    await sql`DROP SCHEMA ${sql.raw(quoteIdentifier(name))} ${sql.raw(cascade ? 'CASCADE' : 'RESTRICT')}`.execute(
      this.db,
    );
  }

  async objects(schema) {
    const { rows } = await sql`
      WITH objects AS (
        SELECT database_name, schema_name, table_name AS name, 'table' AS kind FROM duckdb_tables() WHERE NOT internal
        UNION ALL SELECT database_name, schema_name, view_name, 'view' FROM duckdb_views()
          WHERE NOT internal OR (database_name = 'system' AND schema_name IN ('information_schema', 'pg_catalog'))
        UNION ALL SELECT database_name, schema_name, index_name, 'index' FROM duckdb_indexes()
        UNION ALL SELECT database_name, schema_name, sequence_name, 'sequence' FROM duckdb_sequences()
        UNION ALL SELECT database_name, schema_name, function_name, 'macro'
          FROM duckdb_functions() WHERE function_type IN ('macro', 'table_macro') AND NOT internal
        UNION ALL SELECT database_name, schema_name, type_name, 'type' FROM duckdb_types() WHERE NOT internal
      )
      SELECT DISTINCT name, kind FROM objects
      WHERE schema_name = ${schema} AND
        (database_name = current_database() OR (database_name = 'system' AND schema_name IN ('information_schema', 'pg_catalog')))
      ORDER BY kind, lower(name), name`.execute(this.db);
    return rows;
  }

  async suggestions(schema) {
    const { rows } = await sql`
      SELECT DISTINCT name, kind FROM (
        SELECT schema_name AS name, 'schema' AS kind FROM duckdb_schemas()
          WHERE database_name = current_database() AND NOT internal
        UNION ALL SELECT table_name, 'table' FROM duckdb_tables()
          WHERE database_name = current_database() AND schema_name = ${schema} AND NOT internal
        UNION ALL SELECT view_name, 'view' FROM duckdb_views()
          WHERE database_name = current_database() AND schema_name = ${schema} AND NOT internal
        UNION ALL SELECT column_name, 'column' FROM duckdb_columns()
          WHERE database_name = current_database() AND schema_name = ${schema} AND NOT internal
        UNION ALL SELECT type_name, 'type' FROM duckdb_types()
          WHERE database_name = current_database() AND schema_name = ${schema} AND NOT internal
        UNION ALL SELECT function_name, 'function' FROM duckdb_functions()
          WHERE function_type IN ('scalar', 'aggregate', 'table', 'macro')
      )
      ORDER BY CASE kind WHEN 'schema' THEN 0 WHEN 'table' THEN 1 WHEN 'column' THEN 2 ELSE 3 END, name
      LIMIT 1500`.execute(this.db);
    return rows;
  }
}

async function size(path) {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
}
