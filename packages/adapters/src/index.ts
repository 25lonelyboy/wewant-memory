export const PACKAGE_NAME = '@wewant-memory/adapters' as const;

export { createGitCliAdapter } from './git/git-cli';
export { createRuntimeSecurity } from './runtime/runtime-security';
export { createSqliteStorage } from './sqlite/sqlite-storage';
export type { ConnectionInfo, SqliteStorage, SqliteStorageOptions } from './sqlite/sqlite-storage';
export {
  defaultSqliteMigrations,
  validateMigrations,
  type DatabaseSchema,
  type SqliteMigration,
} from './sqlite/migrations';
