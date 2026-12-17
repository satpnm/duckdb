import { z } from 'zod';
import { qualifiedName } from '../database/identifiers.js';
import {
  createTableSql,
  designIdentifier,
  DesignError,
  designType,
  primitiveTypes,
  validateScalarExpression,
} from '../services/type-designer.js';
import { identifier } from './catalog-routes.js';
import { editRecords } from '../services/records.js';
import { ok } from './respond.js';

const expression = z.string().trim().min(1).max(8000);
const typeNode = z.record(z.string(), z.unknown());
const column = z.object({
  name: identifier,
  type: typeNode,
  nullable: z.boolean().optional(),
  unique: z.boolean().optional(),
  generated: expression.optional(),
  defaultExpression: expression.optional(),
});
const key = z.array(identifier).min(1).max(64);
const definition = z.object({
  name: identifier,
  columns: z.array(column).min(1).max(256),
  primaryKey: key.optional(),
  uniqueKeys: z.array(key).max(32).optional(),
  checks: z.array(expression).max(32).optional(),
  foreignKeys: z
    .array(
      z.object({
        columns: key,
        schema: identifier.optional(),
        table: identifier,
        targetColumns: key,
      }),
    )
    .max(32)
    .optional(),
  ifNotExists: z.boolean().optional(),
});
const alter = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('renameTable'), name: identifier }),
  z.object({ operation: z.literal('renameColumn'), column: identifier, name: identifier }),
  z.object({ operation: z.literal('dropColumn'), column: identifier }),
  z.object({ operation: z.literal('addColumn'), column }),
  z.object({ operation: z.literal('changeType'), column: identifier, type: typeNode }),
  z.object({ operation: z.literal('setDefault'), column: identifier, expression }),
  z.object({ operation: z.literal('comment'), column: identifier.optional(), comment: z.string().max(8000) }),
  z.object({ operation: z.enum(['dropDefault', 'setNotNull', 'dropNotNull']), column: identifier }),
]);

export function registerDesignerRoutes(api, database, events) {
  api.get('/types', (req, res) => ok(req, res, { primitive: primitiveTypes }));
  api.post('/types/validate', async (req, res) => {
    const input = typeNode.parse(req.body);
    ok(
      req,
      res,
      await designOperation(database, async (connection) => {
        const type = await designType(connection, input);
        const result = await connection.run(`SELECT CAST(NULL AS ${type})`);
        try {
          return { type, logicalType: result.columnTypeJson(0) };
        } finally {
          result.closeSync();
        }
      }),
    );
  });
  api.post('/schemas/:schema/tables/:table/records', async (req, res) => {
    const schema = identifier.parse(req.params.schema);
    const table = identifier.parse(req.params.table);
    const values = z.record(z.string(), z.unknown());
    const body = z
      .object({
        confirmation: identifier.optional(),
        changes: z
          .array(
            z.discriminatedUnion('operation', [
              z.object({ operation: z.literal('insert'), values }),
              z.object({ operation: z.literal('update'), original: values, values }),
              z.object({ operation: z.literal('delete'), original: values }),
            ]),
          )
          .min(1)
          .max(100),
      })
      .parse(req.body);
    if (body.changes.some(({ operation }) => operation === 'delete') && body.confirmation !== table) {
      throw new DesignError('Confirm deletion with the table name');
    }
    ok(req, res, await editRecords(database, schema, table, body.changes));
  });
  for (const preview of [true, false]) {
    api.post(preview ? '/schemas/:schema/tables/preview' : '/schemas/:schema/tables', async (req, res) => {
      const schema = identifier.parse(req.params.schema);
      const table = definition.parse(req.body);
      const sql = await designOperation(
        database,
        async (connection) => {
          const statement = await createTableSql(connection, schema, table);
          if (!preview) (await connection.run(statement)).closeSync();
          return statement;
        },
        !preview,
      );
      if (!preview) events.broadcast('catalog.changed', { schema });
      ok(req, res, { sql, name: table.name }, preview ? 200 : 201);
    });
  }
  api.patch('/schemas/:schema/tables/:table', async (req, res) => {
    const schema = identifier.parse(req.params.schema);
    const table = identifier.parse(req.params.table);
    const change = alter.parse(req.body?.change);
    const preview = req.body?.preview === true;
    if (
      !preview &&
      ['dropColumn', 'changeType'].includes(change.operation) &&
      req.body?.confirmation !== table
    ) {
      throw new DesignError('Type the table name to confirm this change');
    }
    const sql = await designOperation(
      database,
      async (connection) => {
        const target = qualifiedName(schema, table);
        const statement =
          change.operation === 'comment'
            ? `COMMENT ON ${change.column ? `COLUMN ${target}.${designIdentifier(change.column)}` : `TABLE ${target}`} IS '${change.comment.replaceAll("'", "''")}'`
            : `ALTER TABLE ${target} ${await alterClause(connection, change)}`;
        const extracted = await connection.extractStatements(statement);
        if (extracted.count !== 1) throw new DesignError('Expected a single ALTER TABLE statement');
        if (!preview) (await connection.run(statement)).closeSync();
        return statement;
      },
      !preview,
    );
    if (!preview) events.broadcast('catalog.changed', { schema });
    ok(req, res, { sql });
  });
  for (const [action, method] of [
    ['drop', 'delete'],
    ['truncate', 'post'],
  ]) {
    api[method](
      `/schemas/:schema/tables/:table${action === 'truncate' ? '/truncate' : ''}`,
      async (req, res) => {
        const schema = identifier.parse(req.params.schema);
        const table = identifier.parse(req.params.table);
        if (req.body?.confirmation !== table)
          throw new DesignError('Type the table name to confirm this operation');
        const statement = `${action === 'drop' ? 'DROP' : 'TRUNCATE'} TABLE ${qualifiedName(schema, table)}`;
        await designOperation(
          database,
          async (connection) => (await connection.run(statement)).closeSync(),
          true,
        );
        events.broadcast('catalog.changed', { schema });
        ok(req, res, { sql: statement });
      },
    );
  }
}

async function designOperation(database, operation, write = false) {
  if (write && database.config.DUCKDB_READ_ONLY) throw new DesignError('The database is read only', 403);
  try {
    return await database.withConnection(
      async (connection) => {
        const value = await operation(connection);
        if (write) database.checkpoints.committedWrite();
        return value;
      },
      AbortSignal.timeout(database.config.QUERY_TIMEOUT_SECONDS * 1000),
    );
  } catch (error) {
    if (error instanceof DesignError || error.code) throw error;
    throw new DesignError(error.message);
  }
}

async function alterClause(connection, change) {
  switch (change.operation) {
    case 'renameTable':
      return `RENAME TO ${designIdentifier(change.name)}`;
    case 'renameColumn':
      return `RENAME COLUMN ${designIdentifier(change.column)} TO ${designIdentifier(change.name)}`;
    case 'dropColumn':
      return `DROP COLUMN ${designIdentifier(change.column)}`;
    case 'addColumn': {
      const column = change.column;
      const name = designIdentifier(column.name);
      const type = await designType(connection, column.type);
      if (column.unique || column.generated)
        throw new DesignError('Adding UNIQUE or generated columns is unavailable in ALTER TABLE');
      const defaultValue = column.defaultExpression
        ? ` DEFAULT ${await validateScalarExpression(connection, column.defaultExpression)}`
        : '';
      return `ADD COLUMN ${name} ${type}${defaultValue}${column.nullable === false ? ' NOT NULL' : ''}`;
    }
    case 'changeType':
      return `ALTER COLUMN ${designIdentifier(change.column)} SET DATA TYPE ${await designType(connection, change.type)}`;
    case 'setDefault':
      return `ALTER COLUMN ${designIdentifier(change.column)} SET DEFAULT ${await validateScalarExpression(connection, change.expression)}`;
    case 'dropDefault':
      return `ALTER COLUMN ${designIdentifier(change.column)} DROP DEFAULT`;
    case 'setNotNull':
      return `ALTER COLUMN ${designIdentifier(change.column)} SET NOT NULL`;
    case 'dropNotNull':
      return `ALTER COLUMN ${designIdentifier(change.column)} DROP NOT NULL`;
    default:
      throw new DesignError('Unknown table alteration');
  }
}
