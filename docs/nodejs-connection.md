# Connect a Node.js application to DuckDB Studio

DuckDB Studio serves Kysely clients through the same configured HTTP(S) address as the web UI. Start Studio with `npm start` on the server. Use Node.js 24 and the standalone `duckdb-studio-client` package in your application.

## 1. Install the client

From the Studio repository, build the npm package if you need a fresh copy.

```sh
npm pack ./client
```

From your other Node.js application's directory, install Kysely and the generated `.tgz` file. Replace the example path with the location of the package. The `npm pack` command above writes the tarball to the Studio checkout's root. On the development machine, a ready-made copy is also available in the Studio project's `dist` folder.

```sh
npm install kysely@0.29.10 "C:/path/to/duckdb/duckdb-studio-client-0.1.0.tgz"
```

## 2. Configure the connection

Add these variables to the **client application's** `.env` file. Use the username and password from the running Studio application's configuration.

```dotenv
DB_URL=http://127.0.0.1:9000
DB_USERNAME=root
DB_PASSWORD=your-studio-password
```

| Deployment | `DB_URL` |
| --- | --- |
| Same server | `http://127.0.0.1:9000` |
| Trusted private network | `http://192.168.1.10:9000` |
| Remote HTTPS endpoint | `https://duckdb.example.com` |

For direct private-network access, configure Studio with `HOST=0.0.0.0`, restart it, and allow its configured port from trusted client addresses. For internet access, use an HTTPS reverse proxy, keep the upstream private and restrict access to trusted clients. The connection has administrator SQL privileges. See the [deployment guide](deployment.md).

## 3. Create the Kysely connection

Set `"type": "module"` in the client application's `package.json`. Create `db.js`.

```js
import { Kysely } from 'kysely';
import { DuckDBRemoteDialect } from 'duckdb-studio-client';

export const db = new Kysely({
  dialect: new DuckDBRemoteDialect({
    url: process.env.DB_URL,
    username: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
  }),
});
```

Create `example.js` to verify the connection and read an existing table called `tests` in the `main` schema.

```js
import { sql } from 'kysely';
import { db } from './db.js';

try {
  console.log((await sql`SELECT 1 AS connected`.execute(db)).rows);
  console.log(await db.withSchema('main').selectFrom('tests').selectAll().limit(10).execute());
} finally {
  await db.destroy();
}
```

```sh
node --env-file=.env example.js
```

In a long-running application, reuse the exported `db` and call `db.destroy()` during shutdown. Use Kysely's ordinary query builder, `db.transaction()` for atomic operations, and `.stream()` for large queries. The Studio service owns the database file and manages all connections.

For more details on supported data types, transactions, streaming and errors, see the [client reference](../client/README.md).
