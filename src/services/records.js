import { qualifiedName, quoteIdentifier } from '../database/identifiers.js';
import { valueSql } from '../database/value-binding.js';
import { DesignError } from './type-designer.js';

export async function editRecords(database, schema, table, changes) {
  if (database.config.DUCKDB_READ_ONLY) throw new DesignError('The database is read only', 403);
  const target = qualifiedName(schema, table);
  try {
    return await database.withConnection(
      async (connection) => {
        const columns = await columnTypes(connection, target);
        const keys = changes.some((change) => change.operation !== 'insert')
          ? await reliableKey(connection, schema, table)
          : [];
        let count = 0;
        (await connection.run('BEGIN')).closeSync();
        let committed = false;
        try {
          for (const change of changes) {
            const parameters = [];
            const bind = (name, value) => {
              const type = columns.get(name);
              if (!type) throw new DesignError(`Unknown column: ${name}`);
              return valueSql(value, type, parameters);
            };
            const rows = await changeRows(connection, target, change, columns, keys, bind, parameters);
            if (rows !== 1)
              throw new DesignError(
                'A record was changed or removed since this page was loaded. Refresh and try again.',
                409,
              );
            count += rows;
          }
          (await connection.run('COMMIT')).closeSync();
          committed = true;
          database.checkpoints.committedWrite();
          return { affectedRows: count };
        } finally {
          if (!committed) (await connection.run('ROLLBACK')).closeSync();
        }
      },
      AbortSignal.timeout(database.config.QUERY_TIMEOUT_SECONDS * 1000),
    );
  } catch (error) {
    if (error instanceof DesignError || error.code) throw error;
    throw new DesignError(error.message);
  }
}

async function columnTypes(connection, table) {
  const probe = await connection.run(`SELECT * FROM ${table} LIMIT 0`);
  try {
    return new Map(probe.columnNames().map((name, index) => [name, probe.columnType(index)]));
  } finally {
    probe.closeSync();
  }
}

export async function reliableKey(connection, schema, name) {
  const result = await connection.run(
    `SELECT c.constraint_column_names FROM duckdb_constraints() c
    WHERE c.database_name = current_database() AND c.schema_name = $1 AND c.table_name = $2
      AND (c.constraint_type = 'PRIMARY KEY' OR (c.constraint_type = 'UNIQUE' AND NOT EXISTS (
        SELECT 1 FROM duckdb_columns() n WHERE n.database_name = c.database_name AND n.schema_name = c.schema_name
          AND n.table_name = c.table_name AND n.is_nullable AND list_contains(c.constraint_column_names, n.column_name)
      )))
    ORDER BY (c.constraint_type = 'PRIMARY KEY') DESC, len(c.constraint_column_names), c.constraint_index LIMIT 1`,
    [schema, name],
  );
  try {
    const keys = (await result.getRowsJson())[0]?.[0];
    if (!keys?.length)
      throw new DesignError(
        'Editing or deleting individual rows requires a primary key or a unique non-null key',
        409,
      );
    return keys;
  } finally {
    result.closeSync();
  }
}

async function changeRows(connection, target, change, columns, keys, bind, parameters) {
  let statement;
  if (change.operation === 'insert') {
    const names = Object.keys(change.values ?? {});
    statement = names.length
      ? `INSERT INTO ${target} (${names.map(quoteIdentifier).join(', ')})
      VALUES (${names.map((name) => bind(name, change.values[name])).join(', ')})`
      : `INSERT INTO ${target} DEFAULT VALUES`;
  } else {
    const { original } = change;
    if (!original || keys.some((key) => !Object.hasOwn(original, key) || original[key] === null)) {
      throw new DesignError('Provide the original non-null values of the record key');
    }
    const edited = Object.keys(change.values ?? {});
    if (change.operation === 'update' && !edited.length) throw new DesignError('Select a column to update');
    const comparison = new Set([
      ...keys,
      ...(change.operation === 'update' ? edited.filter((key) => Object.hasOwn(original, key)) : []),
    ]);
    const comparisons = [...comparison].map((name) => {
      if (!columns.has(name)) throw new DesignError(`Unknown column: ${name}`);
      return `${quoteIdentifier(name)} IS NOT DISTINCT FROM ${bind(name, original[name])}`;
    });
    const where = comparisons.join(' AND ');
    statement =
      change.operation === 'delete'
        ? `DELETE FROM ${target} WHERE ${where}`
        : `UPDATE ${target} SET ${edited.map((name) => `${quoteIdentifier(name)} = ${bind(name, change.values[name])}`).join(', ')} WHERE ${where}`;
  }
  const result = await connection.run(statement, parameters);
  try {
    return result.rowsChanged;
  } finally {
    result.closeSync();
  }
}
