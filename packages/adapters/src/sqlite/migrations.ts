import type { Kysely } from 'kysely';

export interface DatabaseSchema {
  setting: {
    key: string;
    value: string;
    updated_at: string;
  };
}

export interface SqliteMigration {
  readonly name: string;
  up(db: Kysely<DatabaseSchema>): Promise<void>;
}

export const defaultSqliteMigrations: readonly SqliteMigration[] = [
  {
    name: '001_initial',
    up: async (db) => {
      await db.schema
        .createTable('setting')
        .addColumn('key', 'text', (col) => col.primaryKey().notNull())
        .addColumn('value', 'text', (col) => col.notNull())
        .addColumn('updated_at', 'text', (col) => col.notNull())
        .execute();
    },
  },
];

const migrationNamePattern = /^\d{3}_[a-z0-9_]+$/;

export function validateMigrations(
  migrations: readonly SqliteMigration[],
): readonly SqliteMigration[] {
  const names = new Set<string>();
  const numbers = new Set<number>();
  for (const migration of migrations) {
    if (!migrationNamePattern.test(migration.name)) {
      throw new Error(
        `Invalid SQLite migration name "${migration.name}": expected forward-numbered name like "001_initial"`,
      );
    }
    if (names.has(migration.name)) {
      throw new Error(`Duplicate SQLite migration name "${migration.name}"`);
    }
    const number = Number.parseInt(migration.name.slice(0, 3), 10);
    if (numbers.has(number)) {
      throw new Error(`Duplicate SQLite migration number "${migration.name.slice(0, 3)}"`);
    }
    names.add(migration.name);
    numbers.add(number);
  }
  return [...migrations].sort((left, right) => left.name.localeCompare(right.name));
}
