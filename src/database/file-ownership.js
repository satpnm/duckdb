import { realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';

const ownedPaths = new Set();

export async function acquireFileOwnership(databasePath) {
  let canonical;
  try {
    canonical = await realpath(databasePath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    canonical = join(await realpath(dirname(databasePath)), basename(databasePath));
  }
  const key = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
  if (ownedPaths.has(key))
    throw new Error('Another DuckDB Studio instance holds the database ownership lock');
  ownedPaths.add(key);
  let instance;
  let connection;
  try {
    // A separate, empty DuckDB file keeps a native write lock without creating a WAL.
    // The ownership lock remains held while Studio checkpoints or temporarily closes the managed file.
    instance = await DuckDBInstance.create(`${canonical}.studio-lock.duckdb`, {
      access_mode: 'READ_WRITE',
      threads: '1',
    });
    connection = await instance.connect();
    (await connection.run('SELECT 1')).closeSync();
  } catch (error) {
    try {
      connection?.closeSync();
      instance?.closeSync();
    } finally {
      ownedPaths.delete(key);
    }
    throw new Error('Could not acquire the database ownership lock', { cause: error });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    try {
      connection.closeSync();
    } finally {
      try {
        instance.closeSync();
      } finally {
        ownedPaths.delete(key);
      }
    }
  };
}
