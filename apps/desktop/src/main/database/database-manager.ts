import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabaseHealthInfo } from '@smart-xerox/shared-types';
import { SQLITE_MIGRATIONS } from './migrations/index.js';
import { openSqliteConnection, type SqliteConnection } from './sqlite-driver.js';

export class DatabaseManager {
  private connection: SqliteConnection | null = null;
  private readonly dbPath: string;
  private journalMode = 'unknown';

  constructor(dbPath: string) {
    this.dbPath = dbPath;
  }

  public initialize(): DatabaseHealthInfo {
    if (this.connection) {
      return this.getHealth();
    }

    if (this.dbPath !== ':memory:') {
      mkdirSync(dirname(this.dbPath), { recursive: true });
    }

    const conn = openSqliteConnection(this.dbPath);
    this.connection = conn;

    conn.exec('PRAGMA foreign_keys = ON;');
    conn.exec('PRAGMA busy_timeout = 5000;');

    const journalRow = conn.prepare('PRAGMA journal_mode = WAL;').get<{ journal_mode: string }>();
    this.journalMode = journalRow?.journal_mode ?? (this.dbPath === ':memory:' ? 'memory' : 'delete');

    this.runMigrations(conn);
    return this.getHealth();
  }

  public getConnection(): SqliteConnection {
    if (!this.connection) {
      throw new Error('DatabaseManager has not been initialized.');
    }
    return this.connection;
  }

  public transaction<T>(operation: () => T): T {
    const conn = this.getConnection();
    conn.exec('BEGIN IMMEDIATE;');
    try {
      const result = operation();
      conn.exec('COMMIT;');
      return result;
    } catch (error) {
      conn.exec('ROLLBACK;');
      throw error;
    }
  }

  public getHealth(): DatabaseHealthInfo {
    if (!this.connection) {
      return {
        initialized: false,
        dbPath: this.dbPath,
        journalMode: 'uninitialized',
        schemaVersion: 0,
        appliedMigrations: [],
        tableCount: 0,
      };
    }

    const migrations = this.connection
      .prepare('SELECT version, name FROM schema_migrations ORDER BY version ASC')
      .all<{ version: number; name: string }>();

    const tableCountRow = this.connection
      .prepare(
        "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
      .get<{ count: number }>();

    const latestVersion =
      migrations.length > 0 ? (migrations[migrations.length - 1]?.version ?? 0) : 0;

    return {
      initialized: true,
      dbPath: this.dbPath,
      journalMode: this.journalMode,
      schemaVersion: latestVersion,
      appliedMigrations: migrations.map((row) => row.name),
      tableCount: Number(tableCountRow?.count ?? 0),
    };
  }

  public close(): void {
    if (this.connection) {
      this.connection.close();
      this.connection = null;
    }
  }

  private runMigrations(conn: SqliteConnection): void {
    conn.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);

    const appliedRows = conn
      .prepare('SELECT version FROM schema_migrations')
      .all<{ version: number }>();
    const appliedVersions = new Set(appliedRows.map((row) => Number(row.version)));

    const insertMigration = conn.prepare(
      'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
    );

    for (const migration of SQLITE_MIGRATIONS) {
      if (appliedVersions.has(migration.version)) {
        continue;
      }

      conn.exec('BEGIN IMMEDIATE;');
      try {
        conn.exec(migration.sql);
        insertMigration.run(migration.version, migration.name, new Date().toISOString());
        conn.exec('COMMIT;');
      } catch (error) {
        conn.exec('ROLLBACK;');
        throw new Error(
          `Failed to apply SQLite migration ${migration.version} (${migration.name}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }
}
