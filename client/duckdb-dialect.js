import { CompiledQuery, DialectAdapterBase, PostgresQueryCompiler, sql } from 'kysely';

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

class RemoteDuckDBAdapter extends DuckDBAdapter {
  async acquireMigrationLock(db, options) {
    // Acquiring before BEGIN ensures that the migration sees the committed
    // history of the previous owner of this schema's lock.
    if (db.isTransaction) throw new Error('Run the remote Migrator outside an existing transaction');
    await db
      .getExecutor()
      .provideConnection((connection) => connection.acquireMigrationLock(options.lockTableSchema ?? 'main'));
  }

  async releaseMigrationLock(db) {
    await db.getExecutor().provideConnection((connection) => connection.releaseMigrationLock());
  }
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

// Wire values use tagged containers so that user-provided object keys never
// conflict with protocol metadata. Primitive JSON values remain primitives.
function encodeParameter(value, depth = 0) {
  if (depth > 20) throw new TypeError('Parameter nesting exceeds 20 levels');
  const encode = (item) => encodeParameter(item, depth + 1);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { type: 'number', value: String(value) };
    if (Object.is(value, -0)) return { type: 'number', value: '-0' };
    if (Number.isInteger(value) && !Number.isSafeInteger(value))
      throw new TypeError('Use bigint or a string for integers outside the safe JavaScript range');
    return value;
  }
  if (typeof value === 'bigint') return { type: 'bigint', value: String(value) };
  if (value instanceof Date) return { type: 'date', value: value.toISOString() };
  if (value instanceof Uint8Array) return { type: 'binary', value: Buffer.from(value).toString('base64') };
  if (Array.isArray(value)) return { type: 'array', value: Array.from(value, encode) };
  if (value instanceof Map)
    return { type: 'map', value: [...value].map(([key, item]) => [encode(key), encode(item)]) };
  if (value && [Object.prototype, null].includes(Object.getPrototypeOf(value)))
    return { type: 'object', value: Object.entries(value).map(([key, item]) => [key, encode(item)]) };
  throw new TypeError(
    'Unsupported remote SQL parameter. Use a supported JavaScript value or an explicit SQL cast.',
  );
}

function decodeResult(value) {
  if (value === null || typeof value !== 'object') return value;
  switch (value.type) {
    case 'bigint':
      return BigInt(value.value);
    case 'number':
      return Number(value.value);
    case 'binary':
      return Buffer.from(value.value, 'base64');
    case 'array':
      return value.value.map(decodeResult);
    case 'object':
      return Object.fromEntries(value.value.map(([key, item]) => [key, decodeResult(item)]));
    case 'map':
      return new Map(value.value.map(([key, item]) => [decodeResult(key), decodeResult(item)]));
    case 'variant':
      return value.value;
    default:
      throw new Error('Invalid remote DuckDB result value');
  }
}

export class DuckDBRemoteError extends Error {
  constructor(message, status, code = 'REMOTE_QUERY') {
    super(message);
    this.name = 'DuckDBRemoteError';
    this.status = status;
    this.code = code;
  }
}

export class DuckDBRemoteDialect {
  #config;

  constructor({ url, username, password }) {
    const address = new URL(url);
    if (
      !['http:', 'https:'].includes(address.protocol) ||
      address.username ||
      address.password ||
      address.search ||
      address.hash
    )
      throw new TypeError('Provide a Studio HTTP(S) URL without embedded credentials, query, or fragment');
    if (typeof username !== 'string' || !username || typeof password !== 'string' || !password)
      throw new TypeError('Studio username and password are required');
    this.#config = {
      url: new URL(`${address.pathname.replace(/\/$/, '')}/api/v1/`, address),
      username,
      password,
    };
  }

  createAdapter() {
    return new RemoteDuckDBAdapter();
  }
  createQueryCompiler() {
    return new PostgresQueryCompiler();
  }
  createIntrospector(db) {
    return createDuckDBIntrospector(db);
  }
  createDriver() {
    return new RemoteDriver(this.#config);
  }
}

class RemoteDriver {
  #transport;
  #connections = new Set();
  #destroyed = false;

  constructor(config) {
    this.#transport = new StudioTransport(config);
  }

  async init() {}

  async acquireConnection(options) {
    if (this.#destroyed) throw new Error('Remote DuckDB driver is destroyed');
    const connection = await this.#transport.connect(options?.signal);
    if (this.#destroyed) {
      await connection.close();
      throw new Error('Remote DuckDB driver is destroyed');
    }
    this.#connections.add(connection);
    return connection;
  }

  async releaseConnection(connection) {
    this.#connections.delete(connection);
    await connection.close();
  }

  async beginTransaction(connection, settings) {
    if (settings.isolationLevel || settings.accessMode)
      throw new Error('Custom Kysely transaction settings are unsupported');
    await connection.executeQuery(CompiledQuery.raw('BEGIN TRANSACTION'));
  }

  async commitTransaction(connection) {
    await connection.executeQuery(CompiledQuery.raw('COMMIT'));
  }

  async rollbackTransaction(connection) {
    await connection.executeQuery(CompiledQuery.raw('ROLLBACK'));
  }

  async destroy() {
    this.#destroyed = true;
    await Promise.all([...this.#connections].map((connection) => this.releaseConnection(connection)));
    await this.#transport.destroy();
  }
}

class StudioTransport {
  #config;
  #session;
  #loginTask;

  constructor(config) {
    this.#config = config;
  }

  async request(path, { method = 'GET', body, session, signal, query = false } = {}) {
    const timeout = query
      ? signal
      : signal
        ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
        : AbortSignal.timeout(30000);
    const response = await fetch(new URL(path, this.#config.url), {
      method,
      redirect: 'error',
      signal: timeout,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(session ? { Cookie: session.cookie, 'X-CSRF-Token': session.csrf } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (query && response.ok) return response;
    const result = await response.json().catch(() => null);
    if (!response.ok || !result?.success) {
      throw new DuckDBRemoteError(
        result?.error?.message ?? 'Studio request failed',
        response.status,
        result?.error?.code,
      );
    }
    return { data: result.data, response };
  }

  async authenticate() {
    if (this.#session?.expiresAt > Date.now() + 1000) return this.#session;
    this.#loginTask ??= this.request('auth/login', {
      method: 'POST',
      body: { username: this.#config.username, password: this.#config.password },
    })
      .then(({ data, response }) => {
        const cookie = response.headers
          .getSetCookie()
          .map((header) => /^studio_session=[\w-]{43}(?=;|$)/.exec(header)?.[0])
          .find(Boolean);
        if (!cookie || typeof data.csrf !== 'string' || !Number.isFinite(data.expiresAt))
          throw new Error('Studio did not return a valid authenticated session');
        this.#session = { cookie, csrf: data.csrf, expiresAt: data.expiresAt };
        return this.#session;
      })
      .finally(() => {
        this.#loginTask = undefined;
      });
    return this.#loginTask;
  }

  async connect(signal) {
    signal?.throwIfAborted();
    let session = await this.authenticate();
    const create = () => this.request('remote/connections', { method: 'POST', session, signal });
    let result;
    try {
      result = await create();
    } catch (error) {
      // Authentication failed before a connection was allocated. Renewing here
      // cannot replay a query or transaction on a replacement connection.
      if (error.status !== 401) throw error;
      if (this.#session === session) this.#session = undefined;
      session = await this.authenticate();
      result = await create();
    }
    return new RemoteConnection(this, session, result.data.id);
  }

  async destroy() {
    await this.#loginTask?.catch(() => {});
    if (this.#session) {
      const session = this.#session;
      this.#session = undefined;
      await this.request('auth/logout', { method: 'POST', session }).catch(() => {});
    }
  }
}

class RemoteConnection {
  #transport;
  #session;
  #id;
  #closeTask;
  #migrationLocked = false;

  constructor(transport, session, id) {
    this.#transport = transport;
    this.#session = session;
    this.#id = id;
  }

  async executeQuery(query, options) {
    const rows = [];
    let numAffectedRows;
    for await (const frame of this.#results(query, false, options?.signal)) {
      if (frame.type === 'row') rows.push(frame.row);
      else if (frame.affectedRows !== null) numAffectedRows = BigInt(frame.affectedRows);
    }
    return { rows, numAffectedRows };
  }

  async *streamQuery(query, chunkSize, options) {
    let rows = [];
    let bytes = 0;
    for await (const frame of this.#results(query, true, options?.signal)) {
      if (frame.type !== 'row') continue;
      rows.push(frame.row);
      bytes += frame.bytes;
      if (rows.length >= chunkSize || bytes >= 1024 * 1024) {
        yield { rows };
        rows = [];
        bytes = 0;
      }
    }
    if (rows.length) yield { rows };
  }

  async *#results(query, stream, signal) {
    if (this.#closeTask) throw new Error('Remote DuckDB connection is closed');
    const response = await this.#transport.request(`query-sessions/${this.#id}/remote`, {
      method: 'POST',
      body: { sql: query.sql, parameters: query.parameters.map((value) => encodeParameter(value)), stream },
      session: this.#session,
      signal,
      query: true,
    });
    let columns;
    let complete = false;
    for await (const { frame, bytes } of readFrames(response)) {
      if (frame.type === 'error') throw new DuckDBRemoteError(frame.message, frame.status);
      if (complete) throw new Error('Unexpected frame after remote query completion');
      if (frame.type === 'columns' && !columns && Array.isArray(frame.columns)) columns = frame.columns;
      else if (
        frame.type === 'row' &&
        columns &&
        Array.isArray(frame.row) &&
        frame.row.length === columns.length
      ) {
        yield {
          type: 'row',
          row: Object.fromEntries(
            columns.map((column, index) => [column.key, decodeResult(frame.row[index])]),
          ),
          bytes,
        };
      } else if (frame.type === 'complete' && columns) {
        complete = true;
        yield frame;
      } else throw new Error('Invalid remote DuckDB response');
    }
    if (!complete) throw new Error('Remote query response ended before completion');
  }

  async cancelQuery() {
    await this.#transport.request(`query-sessions/${this.#id}/cancel`, {
      method: 'POST',
      session: this.#session,
    });
  }

  async killSession() {
    await this.close();
  }

  async acquireMigrationLock(schema) {
    await this.#transport.request(`query-sessions/${this.#id}/migration-lock`, {
      method: 'POST',
      body: { schema },
      session: this.#session,
    });
    this.#migrationLocked = true;
  }

  async releaseMigrationLock() {
    if (!this.#migrationLocked) return;
    this.#migrationLocked = false;
    try {
      await this.#transport.request(`query-sessions/${this.#id}/migration-lock`, {
        method: 'DELETE',
        session: this.#session,
      });
    } catch {
      // Closing the owned session also releases its lock, after rolling back
      // any unfinished transaction. Preserve the migration's original result.
      await this.close();
    }
  }

  close() {
    // If the server or network failed, the session is reclaimed by auth or idle
    // expiration. Cleanup errors must not make a completed mutation appear failed.
    this.#closeTask ??= this.#transport
      .request(`query-sessions/${this.#id}`, { method: 'DELETE', session: this.#session })
      .catch(() => {});
    return this.#closeTask;
  }
}

async function* readFrames(response) {
  if (!response.body || !response.headers.get('content-type')?.startsWith('application/x-ndjson')) {
    await response.body?.cancel();
    throw new Error('Studio did not return a remote query stream');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  let done = false;
  try {
    while (!done) {
      const read = await reader.read();
      done = read.done;
      pending += decoder.decode(read.value, { stream: !done });
      let newline;
      while ((newline = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        yield { frame: JSON.parse(line), bytes: Buffer.byteLength(line) + 1 };
      }
      if (pending.length > 1024 * 1024 * 1024)
        throw new Error('Remote query frame exceeds the protocol limit');
    }
    if (pending) throw new Error('Incomplete remote DuckDB response frame');
  } finally {
    if (!done) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
