import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

export type SqlParam = SQLInputValue;

export interface SqliteStatement {
  run(...params: SqlParam[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get<T = Record<string, unknown>>(...params: SqlParam[]): T | undefined;
  all<T = Record<string, unknown>>(...params: SqlParam[]): T[];
}

export interface SqliteConnection {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

export function openSqliteConnection(dbPath: string): SqliteConnection {
  const db = new DatabaseSync(dbPath);
  return {
    exec(sql: string) {
      db.exec(sql);
    },
    prepare(sql: string): SqliteStatement {
      const stmt = db.prepare(sql);
      return {
        run(...params: SqlParam[]) {
          return stmt.run(...params);
        },
        get<T = Record<string, unknown>>(...params: SqlParam[]) {
          return stmt.get(...params) as T | undefined;
        },
        all<T = Record<string, unknown>>(...params: SqlParam[]) {
          return stmt.all(...params) as T[];
        },
      };
    },
    close() {
      db.close();
    },
  };
}
