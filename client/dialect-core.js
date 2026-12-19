import { DialectAdapterBase, sql } from 'kysely';

export class DuckDBAdapter extends DialectAdapterBase {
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

export function createDuckDBIntrospector(db) {
  return {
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
  };
}
