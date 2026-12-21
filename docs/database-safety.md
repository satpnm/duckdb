# DuckDB safety and recovery

## Ownership

Use local storage and give one Studio process exclusive control of the writable DuckDB file. Reuse that process or a supported remote connection for other writers. Avoid PM2 cluster mode, shared writable Docker replicas, network filesystems with uncertain locking, and managing the same file through a second embedded DuckDB tool.

Studio holds a native DuckDB write lock on a sibling, empty `.studio-lock.duckdb` file for the writable file's canonical path. Keep the guard file in place while Studio is running. The operating system releases its lock when the process exits. The deployed database must also be protected from external writers. The Windows forced-termination test reproduced a native lock conflict failure when the managed file had an uncheckpointed WAL, so Studio holds the independent, unwritten guard across the entire lifecycle.

Arbitrary SQL in the authenticated editor is an administrator capability. By default (`DUCKDB_EXTERNAL_ACCESS=false`) SQL can reach only the database, the import and export directories, and the folders in `DUCKDB_ALLOWED_DIRECTORIES`; web URLs and loading further extensions are blocked. The Excel extension is loaded at startup, which downloads it on first use. With `DUCKDB_EXTERNAL_ACCESS=true`, DuckDB's native defaults apply and SQL can access resources available to the operating-system account running Studio. Run the process with appropriate filesystem permissions and use separate staging directories that contain only transfer files.

## WAL, transactions, and checkpoints

DuckDB runs native WAL recovery during startup. After a reboot or forced stop, keep the database and its WAL together and restart the same supported driver version. Preserve both files if startup fails. An orphaned WAL blocks a new database from being initialized at that path.

Automatic application checkpoints coalesce committed writes, defer around active work and transactions, and use standard `CHECKPOINT`. Graceful shutdown stops admitting work, drains the scheduler, attempts targeted interruption if necessary, disconnects tab sessions, and checkpoints before closing the instance. Disconnecting a session rolls back its unfinished transaction.

Checkpoints reduce pending WAL work. Durability also depends on hardware, operating system and filesystem behavior, free disk space, and DuckDB's implementation. A power failure or forced kill can interrupt the application before its shutdown checkpoint. Test recovery and restore with copies or disposable databases.

## Physical backups

Studio takes a standard checkpoint while the scheduler is idle, closes the database, copies its database file, and reopens the original under the same ownership lock. Close SQL tabs before a backup so that Studio can preserve the expected lifecycle of any temporary tables and open transactions. Scheduled attempts defer to active sessions.

Backup verification opens the copy independently in read-only mode, reads sample rows from up to 20 tables, and records its SHA-256 digest. Preserve important backups on separate storage and regularly test a restore. The backup and its verified restore copy can be opened with the same driver version. See the [controlled restore procedure](deployment.md#restore-from-a-backup).
