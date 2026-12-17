import { realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// SQLite holds an operating-system file lock and releases it when the process
// exits, even after a forced stop. Keep its sidecar separate from the DuckDB WAL.
export async function acquireFileOwnership(databasePath) {
  let canonical;
  try {
    canonical = await realpath(databasePath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    canonical = join(await realpath(dirname(databasePath)), basename(databasePath));
  }
  const lock = new DatabaseSync(`${canonical}.studio-lock.sqlite`, { timeout: 0 });
  try {
    lock.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    lock.close();
    if (error.errcode === 5 || /database is locked/i.test(error.message)) {
      throw new Error('Another DuckDB Studio process holds the database ownership lock', { cause: error });
    }
    throw error;
  }
  return () => lock.close();
}
