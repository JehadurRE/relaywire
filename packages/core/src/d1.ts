import { SqlStorage } from "./sql-storage.js";
import type { SqlDriver } from "./storage.js";

export type D1Like = {
  prepare(query: string): D1StatementLike;
  exec(query: string): Promise<unknown>;
};

export type D1StatementLike = {
  bind(...values: unknown[]): D1StatementLike;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta?: { changes?: number } }>;
};

export function createD1Driver(db: D1Like): SqlDriver {
  return {
    async exec(sql: string) {
      await db.exec(sql);
    },
    async run(sql: string, params: unknown[] = []) {
      const result = await db.prepare(sql).bind(...params).run();
      return { changes: result.meta?.changes ?? 0 };
    },
    async get<T>(sql: string, params: unknown[] = []) {
      const row = await db.prepare(sql).bind(...params).first<T>();
      return row ?? undefined;
    },
    async all<T>(sql: string, params: unknown[] = []) {
      const result = await db.prepare(sql).bind(...params).all<T>();
      return result.results ?? [];
    },
  };
}

export function createD1Storage(db: D1Like): SqlStorage {
  return new SqlStorage(createD1Driver(db));
}
