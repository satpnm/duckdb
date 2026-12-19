import { readBoundedResult } from '../database/result-serializer.js';
import { qualifiedName } from '../database/identifiers.js';
import { compileVisualFilter } from '../database/visual-filter.js';
import { sql } from 'kysely';

export class BrowseError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export class TableBrowser {
  constructor(database) {
    this.database = database;
  }

  async metadata(schema, name, kind = 'table') {
    const db = this.database.kysely;
    const sources = {
      table: sql`SELECT sql, comment, estimated_size::VARCHAR AS estimate FROM duckdb_tables()
        WHERE database_name = current_database() AND schema_name = ${schema} AND table_name = ${name}`,
      view: sql`SELECT sql, comment FROM duckdb_views()
        WHERE schema_name = ${schema} AND view_name = ${name} AND
          (database_name = current_database() OR (database_name = 'system' AND schema_name IN ('information_schema', 'pg_catalog')))
        ORDER BY (database_name = current_database()) DESC LIMIT 1`,
      index: sql`SELECT sql, comment FROM duckdb_indexes()
        WHERE database_name = current_database() AND schema_name = ${schema} AND index_name = ${name}`,
      sequence: sql`SELECT sql, comment FROM duckdb_sequences()
        WHERE database_name = current_database() AND schema_name = ${schema} AND sequence_name = ${name}`,
      macro: sql`SELECT comment, macro_definition AS definition, parameters FROM duckdb_functions()
        WHERE database_name = current_database() AND schema_name = ${schema} AND function_name = ${name}`,
      type: sql`SELECT comment, logical_type AS definition FROM duckdb_types()
        WHERE database_name = current_database() AND schema_name = ${schema} AND type_name = ${name}`,
    };
    const {
      rows: [object],
    } = await sources[kind].execute(db);
    if (!object) throw new BrowseError(404, 'Database object not found');
    if (kind !== 'table' && kind !== 'view')
      return { ...object, columns: [], indexes: [], constraints: [], primaryKey: [] };

    const [columns, constraints, indexes] = await Promise.all([
      sql`SELECT column_name AS name, data_type AS type, is_nullable AS nullable, column_default AS "default", comment,
          is_generated AS generated, generation_expression AS expression
        FROM duckdb_columns() WHERE schema_name = ${schema} AND table_name = ${name} AND
          (database_name = current_database() OR (database_name = 'system' AND schema_name IN ('information_schema', 'pg_catalog')))
        ORDER BY column_index`.execute(db),
      sql`SELECT constraint_name AS name, constraint_type AS type, constraint_text AS definition,
          constraint_column_names AS columns, referenced_table AS "references"
        FROM duckdb_constraints() WHERE database_name = current_database()
          AND schema_name = ${schema} AND table_name = ${name} ORDER BY constraint_index`.execute(db),
      sql`SELECT index_name AS name, is_unique AS "unique", expressions, sql
        FROM duckdb_indexes() WHERE database_name = current_database()
          AND schema_name = ${schema} AND table_name = ${name} ORDER BY index_name`.execute(db),
    ]);
    const normalize = (value) => (Array.isArray(value) ? value : (value?.items ?? []));
    const keys = constraints.rows.map((row) => ({ ...row, columns: normalize(row.columns) }));
    const primaryKey = keys.find((row) => row.type === 'PRIMARY KEY')?.columns ?? [];
    const notNull = new Set(
      columns.rows.filter(({ nullable }) => nullable === false).map(({ name }) => name),
    );
    const rowKey = primaryKey.length
      ? primaryKey
      : (keys.find((row) => row.type === 'UNIQUE' && row.columns.every((column) => notNull.has(column)))
          ?.columns ?? []);
    return {
      ...object,
      columns: columns.rows,
      constraints: keys,
      indexes: indexes.rows,
      primaryKey,
      rowKey,
    };
  }

  async page(schema, name, { where, order, limit, offset, filter }, signal) {
    const config = this.database.config;
    if (limit > config.MAX_PAGE_SIZE)
      throw new BrowseError(400, `Page size cannot exceed ${config.MAX_PAGE_SIZE}`);
    return this.database.withConnection(async (connection) => {
      const target = qualifiedName(schema, name);
      await validateClauses(connection, where, order);
      const { expression, bindings } = compileVisualFilter(filter);
      const conditions = conditionSql(where, expression);
      const statement =
        `SELECT * FROM ${target}${conditions}${order ? ` ORDER BY ${order}\n` : ''}` +
        ` LIMIT $${bindings.length + 1} OFFSET $${bindings.length + 2}`;
      const parameters = [...bindings, limit + 1, offset];
      const result = await connection.stream(statement, parameters);
      try {
        const page = await readBoundedResult(result, {
          maxRows: limit + 1,
          maxBytes: config.MAX_QUERY_RESULT_SIZE_MB * 1048576,
          signal,
        });
        return {
          ...page,
          rows: page.rows.slice(0, limit),
          hasNext: page.rows.length > limit || page.truncated,
          limit,
          offset,
          query: { sql: statement, parameters },
        };
      } finally {
        result.closeSync();
      }
    }, signal);
  }

  async count(schema, name, where, signal, filter) {
    return this.database.withConnection(async (connection) => {
      await validateClauses(connection, where, '');
      const { expression, bindings } = compileVisualFilter(filter);
      const statement = `SELECT count(*)::VARCHAR FROM ${qualifiedName(schema, name)}${conditionSql(where, expression)}`;
      const result = await connection.run(statement, bindings);
      try {
        return { count: (await result.getRows())[0][0] };
      } finally {
        result.closeSync();
      }
    }, signal);
  }
}

function conditionSql(where, expression) {
  const conditions = [where && `(${where}\n)`, expression].filter(Boolean);
  return conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
}

export async function validateClauses(connection, where, order) {
  if (!where && !order) return;
  const sentinel = 'SELECT 1';
  const probe = `${sentinel}${where ? ` WHERE (${where}\n)` : ''}${order ? ` ORDER BY ${order}\n` : ''}`;
  const result = await connection.run('SELECT json_serialize_sql($1)', [probe]);
  let parsed;
  try {
    parsed = JSON.parse((await result.getRows())[0][0]);
  } finally {
    result.closeSync();
  }
  const statement = parsed.statements?.[0];
  const node = statement?.node;
  const expectedOrder = order ? 1 : 0;
  if (
    parsed.error ||
    parsed.statements.length !== 1 ||
    node?.type !== 'SELECT_NODE' ||
    node.from_table?.type !== 'EMPTY' ||
    node.select_list.length !== 1 ||
    node.select_list[0].literal?.text !== '1' ||
    node.cte_map.map.length ||
    node.group_expressions.length ||
    node.having ||
    node.qualify ||
    node.sample ||
    Boolean(node.where_clause) !== Boolean(where) ||
    statement.named_param_map.length ||
    node.modifiers.length !== expectedOrder ||
    node.modifiers.some(({ type }) => type !== 'ORDER_MODIFIER')
  ) {
    throw new BrowseError(
      400,
      'Enter a WHERE expression and an ORDER BY list without additional SQL clauses or parameters',
    );
  }
}
