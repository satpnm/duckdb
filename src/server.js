import 'dotenv/config';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createApp } from './app.js';
import { AuthSessions } from './auth/sessions.js';
import { readConfig } from './config/env.js';
import { DatabaseManager } from './database/database-manager.js';
import { QuerySessions } from './database/query-sessions.js';
import { EventStreams } from './http/events.js';
import { QueryLibrary } from './services/query-library.js';
import { Transfers } from './services/transfers.js';
import { Backups } from './services/backups.js';
import { createLogger } from './services/logger.js';

export async function startServer(config = readConfig(), suppliedLogger) {
  const logging = suppliedLogger
    ? { logger: suppliedLogger, close: async () => {} }
    : await createLogger(config);
  const { logger } = logging;
  const events = new EventStreams();
  // Validate credential format before the database is opened or created.
  const auth = await AuthSessions.create(config, async (owner) => {
    events.close(owner);
    await Promise.all([sessions.closeOwner(owner), transfers.clear(owner)]);
  });
  const database = await DatabaseManager.open(config, (error) => {
    logger.warn({ errorType: error.name }, 'DuckDB checkpoint failed');
  });
  database.checkpoints.onState = (event, detail) => events.broadcast(event, detail);
  const sessions = new QuerySessions(
    database,
    (owner, event, detail) => events.publish(owner, event, detail),
    (owner) => auth.isLive(owner),
  );
  const transfers = new Transfers(database, events);
  const backups = new Backups(database, events);
  let library;
  let server;
  try {
    library = await QueryLibrary.open(config);
    await backups.initialize();
    server = createServer(
      createApp({ database, auth, sessions, events, logger, library, transfers, backups }),
    );
    server.listen(config.PORT, config.HOST);
    await once(server, 'listening');
  } catch (error) {
    backups.stop();
    await library?.close();
    await database.close(false);
    await logging.close();
    throw error;
  }
  const maintenance = setInterval(() => {
    const cutoff = Date.now() - config.QUERY_RESULT_RETENTION_MINUTES * 60000;
    void Promise.all([auth.sweep(), sessions.expireIdle(cutoff), transfers.cleanup()]).catch((error) => {
      logger.warn({ errorType: error.name }, 'Session maintenance failed');
    });
  }, 15000);
  maintenance.unref();
  logger.info({ address: server.address() }, 'DuckDB Studio listening');

  let stopTask;
  const stop = () => {
    stopTask ??= (async () => {
      clearInterval(maintenance);
      sessions.stop();
      transfers.stop();
      backups.stop();
      events.closeAll();
      const stopped = new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      const deadline = setTimeout(() => server.closeAllConnections(), config.SHUTDOWN_TIMEOUT_SECONDS * 1000);
      deadline.unref();
      try {
        await Promise.all([database.close(), stopped, transfers.settled(), backups.settled()]);
      } finally {
        clearTimeout(deadline);
        server.closeAllConnections();
        await library.close();
        await logging.close();
      }
    })();
    return stopTask;
  };
  return { server, database, sessions, auth, stop };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const runtime = await startServer();
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.once(signal, () => {
        runtime.stop().catch((error) => {
          process.stderr.write(`Shutdown failed: ${error.message}\n`);
          process.exitCode = 1;
        });
      });
    }
  } catch (error) {
    process.stderr.write(`Startup failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
