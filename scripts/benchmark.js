import { mkdtemp, rm } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { sql } from 'kysely';
import { readConfig } from '../src/config/env.js';
import { startServer } from '../src/server.js';

const directory = await mkdtemp(join(tmpdir(), 'duckdb-studio-benchmark-'));
const config = readConfig({
  AUTH_PASSWORD: 'disposable benchmark password',
  SESSION_SECRET: 'disposable benchmark session secret',
  SESSION_SECURE_COOKIE: 'false',
  DUCKDB_CREATE_IF_MISSING: 'true',
  AUTO_CHECKPOINT_ENABLED: 'false',
  DUCKDB_PATH: join(directory, 'bench.duckdb'),
  DUCKDB_TEMP_DIRECTORY: join(directory, 'tmp'),
  IMPORT_DIRECTORY: join(directory, 'imports'),
  EXPORT_DIRECTORY: join(directory, 'exports'),
  BACKUP_DIRECTORY: join(directory, 'backups'),
  APP_METADATA_DIRECTORY: join(directory, 'storage'),
  LOG_LEVEL: 'silent',
});

let runtime;
let memoryPoll;
try {
  runtime = await startServer({ ...config, PORT: 0 });
  const origin = `http://127.0.0.1:${runtime.server.address().port}/api/v1`;
  const login = await fetch(`${origin}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: config.AUTH_USERNAME, password: config.AUTH_PASSWORD }),
  });
  if (!login.ok) throw new Error(`Failed to authenticate benchmark: ${login.status}`);
  const cookie = login.headers.getSetCookie().at(-1).split(';')[0];
  const csrf = (await login.json()).data.csrf;
  const timings = [];
  let peak = process.memoryUsage.rss();
  memoryPoll = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage.rss());
  }, 30);
  for (const count of [100000, 1000000, 2000000]) {
    const source = join(config.EXPORT_DIRECTORY, 'benchmark.csv');
    await rm(source, { force: true });
    const sourcePath = sql.raw("'" + source.replaceAll("'", "''") + "'");
    await sql`COPY (
      SELECT range AS id, range % 100 AS category, 'row-' || range AS label FROM range(${count})
    ) TO ${sourcePath} (FORMAT CSV, HEADER true)`.execute(runtime.database.kysely);

    const transferStart = performance.now();
    const uploadResponse = await fetch(`${origin}/import/upload?filename=benchmark.csv`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/octet-stream' },
      body: Readable.toWeb(createReadStream(source)),
      duplex: 'half',
    });
    const upload = await data(uploadResponse);
    await request(`/import/${upload.id}/execute`, {
      schema: 'main',
      table: 'samples',
      mode: 'create',
      header: true,
    });
    const imported = await done('import', upload.id);
    if (Number(imported.summary.rows) !== count) throw new Error('Unexpected import row count');
    const importMs = performance.now() - transferStart;

    const route = '/schemas/main/tables/samples/';
    const sample = async (body) => {
      const measurements = [];
      for (let iteration = 0; iteration < 6; iteration++) {
        const started = performance.now();
        const page = await request(route + 'data', { limit: 100, ...body });
        if (page.rows.length !== 100) throw new Error('Unexpected page size');
        if (iteration) measurements.push(performance.now() - started);
      }
      return measurements.sort((a, b) => a - b)[2];
    };
    const firstPageMs = await sample({ order: 'id ASC' });
    const filteredPageMs = await sample({ where: 'category = 42', order: 'id DESC', offset: 100 });
    const session = await request('/query-sessions', {});
    const queryStarted = performance.now();
    const result = await request('/query/execute', {
      sessionId: session.id,
      sql: 'SELECT category, count(*) FROM samples GROUP BY category',
    });
    if (result.results[0].rows.length !== 100) throw new Error('Unexpected aggregate row count');
    const aggregateMs = performance.now() - queryStarted;
    await request(`/query-sessions/${session.id}`, undefined, 'DELETE');

    const exportStarted = performance.now();
    const exported = await request('/export', { schema: 'main', table: 'samples', format: 'csv' });
    const completed = await done('export', exported.id);
    const exportMs = performance.now() - exportStarted;
    const checkpointStarted = performance.now();
    const checkpoint = await request('/checkpoint', {});
    if (checkpoint.outcome !== 'completed')
      throw new Error(`Unexpected checkpoint result: ${checkpoint.outcome}`);
    const checkpointMs = performance.now() - checkpointStarted;
    const mb = (bytes) => bytes / 1048576;
    timings.push({
      rows: count,
      firstPageMs: firstPageMs.toFixed(1),
      filteredPageMs: filteredPageMs.toFixed(1),
      aggregateMs: aggregateMs.toFixed(1),
      importMs: importMs.toFixed(1),
      exportMs: exportMs.toFixed(1),
      importRowsPerSec: Math.round((count * 1000) / importMs),
      exportRowsPerSec: Math.round((count * 1000) / exportMs),
      checkpointMs: checkpointMs.toFixed(1),
      exportMiB: mb(completed.bytes).toFixed(2),
      peakRssMiB: mb(peak).toFixed(1),
    });
    await request(`/import/${upload.id}`, undefined, 'DELETE');
    await request(`/export/${exported.id}`, undefined, 'DELETE');
    await sql`DROP TABLE samples`.execute(runtime.database.kysely);
  }
  console.log(
    JSON.stringify({ node: process.version, platform: process.platform, results: timings }, null, 2),
  );

  async function request(path, body, method = body === undefined ? 'GET' : 'POST') {
    return data(
      await fetch(origin + path, {
        method,
        headers: { Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  }

  async function done(kind, id) {
    const started = performance.now();
    while (performance.now() - started < 120000) {
      const job = await request(`/${kind}/${id}/status`);
      if (job.status === 'completed') return job;
      if (job.status === 'failed' || job.status === 'cancelled') throw new Error(job.error);
      await delay(25);
    }
    throw new Error(`Benchmark ${kind} timed out`);
  }
} finally {
  clearInterval(memoryPoll);
  await runtime?.stop();
  await rm(directory, { recursive: true, force: true });
}

async function data(response) {
  const value = await response.json();
  if (!response.ok || !value.success) throw new Error(value.error?.message ?? `HTTP ${response.status}`);
  return value.data;
}
