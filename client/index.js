import { CompiledQuery, PostgresQueryCompiler } from 'kysely';
import { createDuckDBIntrospector, DuckDBAdapter } from './dialect-core.js';
import { decodeResult, encodeParameter } from './protocol.js';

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
    return new DuckDBAdapter();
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
