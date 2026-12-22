/** A fake DurableObjectState backed by node:sqlite, enough for `ctx.storage.sql.exec` and blockConcurrencyWhile. */
import { DatabaseSync } from "node:sqlite";

export function fakeDurableObjectState(): DurableObjectState & { db: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  const sql = {
    exec(query: string, ...bindings: unknown[]) {
      const rows = db.prepare(query).all(...(bindings as never[])).map((r) => ({ ...(r as object) }));
      let i = 0;
      return {
        toArray: () => rows,
        one: () => {
          if (rows.length !== 1) throw new Error(`Expected exactly one row, got ${rows.length}`);
          return rows[0];
        },
        next: () => (i < rows.length ? { done: false, value: rows[i++] } : { done: true, value: undefined }),
        [Symbol.iterator]() {
          return rows[Symbol.iterator]();
        },
        rowsRead: rows.length,
        rowsWritten: 0,
      };
    },
    get databaseSize() {
      return 0;
    },
  };
  return {
    db,
    storage: { sql },
    blockConcurrencyWhile: async <T>(fn: () => Promise<T> | T) => fn(),
    waitUntil: () => {},
  } as unknown as DurableObjectState & { db: DatabaseSync };
}
