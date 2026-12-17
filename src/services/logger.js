import { appendFile, mkdir, open, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import pino from 'pino';

const filename = /^studio-\d{4}-\d{2}-\d{2}\.log$/;

export async function createLogger(config) {
  if (config.LOG_LEVEL === 'silent') return { logger: pino({ level: 'silent' }), close: async () => {} };
  await mkdir(config.LOG_DIRECTORY, { recursive: true, mode: 0o700 });
  let date;
  const sink = new Writable({
    write(chunk, _encoding, callback) {
      const today = new Date().toISOString().slice(0, 10);
      const write = async () => {
        if (date !== today) {
          date = today;
          await pruneLogs(config);
        }
        await appendFile(join(config.LOG_DIRECTORY, `studio-${today}.log`), chunk, { mode: 0o600 });
      };
      void write().then(
        () => callback(),
        (error) => {
          process.stderr.write(`File logging failed: ${error.code ?? error.name}\n`);
          callback();
        },
      );
    },
  });
  const destination = {
    write(line) {
      process.stdout.write(line);
      // Keep the file sink bounded if the filesystem cannot keep up with traffic.
      if (sink.writableLength < 1048576) sink.write(line);
    },
  };
  const logger = pino(
    { level: config.LOG_LEVEL, redact: ['password', 'cookie', 'authorization', 'csrf', 'token', 'secret'] },
    destination,
  );
  const close = () => new Promise((resolve) => sink.end(resolve));
  return { logger, close };
}

export async function logs(config) {
  try {
    return (await readdir(config.LOG_DIRECTORY))
      .filter((file) => filename.test(file))
      .sort()
      .reverse();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export function logPath(config, name) {
  if (!filename.test(name)) return null;
  return join(config.LOG_DIRECTORY, name);
}

export async function logTail(path) {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const bytes = Math.min(size, 256 * 1024);
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await file.read(buffer, 0, bytes, size - bytes);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    return size > bytes ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    await file.close();
  }
}

async function pruneLogs(config) {
  const cutoff = new Date(Date.now() - config.LOG_RETENTION_DAYS * 86400000).toISOString().slice(0, 10);
  for (const name of await logs(config)) {
    if (name.slice(7, 17) < cutoff) await rm(join(config.LOG_DIRECTORY, name), { force: true });
  }
}
