import initialSchemaSql from './001_initial_schema.sql?raw';
import cloudSessionSql from './002_cloud_session.sql?raw';
import printQueueSql from './003_print_queue.sql?raw';

export interface SqliteMigration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

export const SQLITE_MIGRATIONS: readonly SqliteMigration[] = [
  {
    version: 1,
    name: '001_initial_schema',
    sql: initialSchemaSql,
  },
  {
    version: 2,
    name: '002_cloud_session',
    sql: cloudSessionSql,
  },
  {
    version: 3,
    name: '003_print_queue',
    sql: printQueueSql,
  },
];
