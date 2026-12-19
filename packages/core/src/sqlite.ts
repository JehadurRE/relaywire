import { SqlStorage } from "./sql-storage.js";
import type { SqlDriver } from "./storage.js";

export type SqliteLike = {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...params: unknown[]): { changes: number | bigint };
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  };
};

export function createSqliteDriver(db: SqliteLike): SqlDriver {
  return {
    async exec(sql: string) {
      db.exec(sql);
    },
    async run(sql: string, params: unknown[] = []) {
      const result = db.prepare(sql).run(...params);
      return { changes: Number(result.changes) };
    },
    async get<T>(sql: string, params: unknown[] = []) {
      return db.prepare(sql).get(...params) as T | undefined;
    },
    async all<T>(sql: string, params: unknown[] = []) {
      return db.prepare(sql).all(...params) as T[];
    },
  };
}

export function createSqliteStorage(db: SqliteLike): SqlStorage {
  return new SqlStorage(createSqliteDriver(db));
}
