import { qualifiedName, quoteIdentifier } from '../database/identifiers.js';

export const primitiveTypes = [
  'BOOLEAN',
  'TINYINT',
  'SMALLINT',
  'INTEGER',
  'BIGINT',
  'HUGEINT',
  'UTINYINT',
  'USMALLINT',
  'UINTEGER',
  'UBIGINT',
  'UHUGEINT',
  'BIGNUM',
  'FLOAT',
  'DOUBLE',
  'VARCHAR',
  'BLOB',
  'BIT',
  'DATE',
  'TIME',
  'TIMETZ',
  'TIMESTAMP',
  'TIMESTAMP_S',
  'TIMESTAMP_MS',
  'TIMESTAMP_NS',
  'TIMESTAMPTZ',
  'INTERVAL',
  'UUID',
  'JSON',
];

const scalarNames = new Set(primitiveTypes);
const marker = '__studio_value';

export class DesignError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function sqlString(value) {
  if (typeof value !== 'string' || value.includes('\0')) throw new DesignError('Invalid SQL text value');
  return "'" + value.replaceAll("'", "''") + "'";
}

export function designIdentifier(name) {
  if (typeof name !== 'string' || !name.length || name.length > 256 || name.includes('\0'))
    throw new DesignError('Invalid identifier');
  return quoteIdentifier(name);
}

export async function designType(connection, type, depth = 0, budget = { nodes: 0 }) {
  if (!type || typeof type !== 'object' || depth > 12 || ++budget.nodes > 512)
    throw new DesignError('Type definition exceeds the nesting or field limit');
  const child = (value) => designType(connection, value, depth + 1, budget);
  switch (type.kind) {
    case 'scalar':
      if (!scalarNames.has(type.name)) throw new DesignError('Choose a supported basic type');
      return type.name;
    case 'decimal': {
      const { width, scale } = type;
      if (
        !Number.isInteger(width) ||
        width < 1 ||
        width > 38 ||
        !Number.isInteger(scale) ||
        scale < 0 ||
        scale > width
      ) {
        throw new DesignError('Decimal precision must be 1–38, with scale between zero and precision');
      }
      return `DECIMAL(${width}, ${scale})`;
    }
    case 'array':
      if (!Number.isInteger(type.length) || type.length < 1 || type.length > 100000)
        throw new DesignError('Enter a positive fixed ARRAY length');
      return `${await child(type.valueType)}[${type.length}]`;
    case 'list':
      return `${await child(type.valueType)}[]`;
    case 'struct':
    case 'union': {
      if (!Array.isArray(type.fields) || !type.fields.length || type.fields.length > 256)
        throw new DesignError('Add at least one field or member');
      const names = new Set();
      const fields = [];
      for (const field of type.fields) {
        const name = designIdentifier(field?.name);
        const key = field.name.toLowerCase();
        if (names.has(key)) throw new DesignError('Field and member names must be unique');
        names.add(key);
        fields.push(`${name} ${await child(field.type)}`);
      }
      return `${type.kind.toUpperCase()}(${fields.join(', ')})`;
    }
    case 'map':
      return `MAP(${await child(type.keyType)}, ${await child(type.valueType)})`;
    case 'enum':
      if (
        !Array.isArray(type.values) ||
        !type.values.length ||
        type.values.length > 256 ||
        new Set(type.values).size !== type.values.length
      )
        throw new DesignError('ENUM labels must be present and unique');
      return `ENUM(${type.values.map(sqlString).join(', ')})`;
    case 'named':
      return [type.schema, type.name].map(designIdentifier).join('.');
    case 'custom':
      return validateCustomType(connection, type.expression);
    default:
      throw new DesignError('Choose a DuckDB data type');
  }
}

export async function validateCustomType(connection, expression) {
  if (typeof expression !== 'string' || expression.length > 8000 || !expression.trim()) {
    throw new DesignError('Enter a DuckDB type expression up to 8,000 characters');
  }
  const query = `SELECT CAST(NULL AS ${expression}\n) AS ${marker}`;
  const target = await selectExpression(connection, query);
  if (
    target.type !== 'OPERATOR_CAST' ||
    target.child?.literal?.kind !== 'NULL_LITERAL' ||
    target.type_expr?.class !== 'TYPE'
  )
    throw new DesignError('Enter a data type without a SQL statement');
  const result = await connection.run(query);
  try {
    return result.columnType(0).toString();
  } finally {
    result.closeSync();
  }
}

export async function validateScalarExpression(connection, expression) {
  if (typeof expression !== 'string' || !expression.trim() || expression.length > 8000) {
    throw new DesignError('Enter a SQL expression up to 8,000 characters');
  }
  await selectExpression(connection, `SELECT (${expression}\n) AS ${marker}`);
  return `(${expression}\n)`;
}

async function selectExpression(connection, query) {
  const serialized = await connection.run('SELECT json_serialize_sql($1)', [query]);
  let plan;
  try {
    plan = JSON.parse((await serialized.getRows())[0][0]);
  } finally {
    serialized.closeSync();
  }
  const statement = plan.statements?.[0];
  const node = statement?.node;
  const target = node?.select_list?.[0];
  if (
    plan.error ||
    plan.statements.length !== 1 ||
    node?.type !== 'SELECT_NODE' ||
    node.select_list.length !== 1 ||
    node.from_table?.type !== 'EMPTY' ||
    node.where_clause ||
    node.modifiers.length ||
    node.cte_map.map.length ||
    node.group_expressions.length ||
    node.having ||
    node.qualify ||
    node.sample ||
    statement.named_param_map.length ||
    target?.alias !== marker
  ) {
    throw new DesignError('Enter a single SQL expression');
  }
  return target;
}

export async function createTableSql(connection, schema, definition) {
  const { name, columns, primaryKey = [], uniqueKeys = [], checks = [], foreignKeys = [] } = definition;
  const target = qualifiedName(schema, name);
  const seen = new Set();
  const definitions = [];
  const budget = { nodes: 0 };
  for (const column of columns) {
    const identifier = designIdentifier(column.name);
    if (seen.has(column.name.toLowerCase())) throw new DesignError('Column names must be unique');
    seen.add(column.name.toLowerCase());
    const type = await designType(connection, column.type, 0, budget);
    const clauses = [identifier, type];
    if (column.generated && column.defaultExpression)
      throw new DesignError('Generated columns cannot have a default expression');
    if (column.generated)
      clauses.push('GENERATED ALWAYS AS', await validateScalarExpression(connection, column.generated));
    if (column.defaultExpression)
      clauses.push('DEFAULT', await validateScalarExpression(connection, column.defaultExpression));
    if (column.nullable === false) clauses.push('NOT NULL');
    if (column.unique) clauses.push('UNIQUE');
    definitions.push(clauses.join(' '));
  }
  const keyColumns = (key) => {
    if (!key.length || !key.every((column) => seen.has(column.toLowerCase())))
      throw new DesignError('Key references an unknown column');
    return key.map(designIdentifier).join(', ');
  };
  if (primaryKey.length) definitions.push(`PRIMARY KEY (${keyColumns(primaryKey)})`);
  for (const key of uniqueKeys) definitions.push(`UNIQUE (${keyColumns(key)})`);
  for (const check of checks) definitions.push(`CHECK ${await validateScalarExpression(connection, check)}`);
  for (const reference of foreignKeys) {
    if (reference.columns.length !== reference.targetColumns.length)
      throw new DesignError('Foreign key column counts must match');
    const foreignTable = qualifiedName(reference.schema ?? schema, reference.table);
    definitions.push(
      `FOREIGN KEY (${keyColumns(reference.columns)}) REFERENCES ${foreignTable} (${reference.targetColumns.map(designIdentifier).join(', ')})`,
    );
  }
  const statement = `CREATE TABLE ${definition.ifNotExists ? 'IF NOT EXISTS ' : ''}${target} (\n  ${definitions.join(',\n  ')}\n)`;
  const native = await connection.extractStatements(statement);
  if (native.count !== 1) throw new DesignError('Table definition must create a single table');
  return statement;
}

export async function createTableDefinition(connection, schema, definition, preview = false) {
  const statement = await createTableSql(connection, schema, definition);
  const ensureSequence =
    definition.ensureIdSequence &&
    definition.columns.some(({ defaultExpression }) => defaultExpression === "nextval('id_seq')");
  if (!ensureSequence) {
    if (!preview) (await connection.run(statement)).closeSync();
    return statement;
  }

  // The sequence and table must be created together, and the preview must never modify the catalog.
  if (!preview) (await connection.run('BEGIN')).closeSync();
  try {
    const statements = [];
    if (!(definition.ifNotExists && (await tableExists(connection, schema, definition.name)))) {
      statements.push(`CREATE SEQUENCE IF NOT EXISTS ${qualifiedName(schema, 'id_seq')} START 1`);
    }
    statements.push(statement);
    if (!preview) {
      for (const sql of statements) (await connection.run(sql)).closeSync();
      (await connection.run('COMMIT')).closeSync();
    }
    return statements.join(';\n\n');
  } catch (error) {
    if (!preview) {
      try {
        (await connection.run('ROLLBACK')).closeSync();
      } catch {
        // The managed connection is discarded if the transaction was already aborted.
      }
    }
    throw error;
  }
}

async function tableExists(connection, schema, name) {
  const result = await connection.run(
    `SELECT EXISTS (SELECT 1 FROM duckdb_tables() WHERE database_name = current_database()
      AND lower(schema_name) = lower($1) AND lower(table_name) = lower($2))`,
    [schema, name],
  );
  try {
    return (await result.getRows())[0][0];
  } finally {
    result.closeSync();
  }
}
