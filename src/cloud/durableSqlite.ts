import type { Row, SqlDriver } from "../store/db";

/**
 * A Durable Object's own SQLite (decision 0025). Each person's object holds their whole harness
 * database, so nobody's memory, tasks or reminders sit beside anyone else's.
 */
export class DurableSqlite implements SqlDriver {
  constructor(private storage: DurableObjectStorage) {}

  script(sql: string): void {
    this.storage.sql.exec(sql);
  }

  run(query: string, params: unknown[]) {
    this.storage.sql.exec(query, ...params).toArray();
    const row = this.storage.sql.exec("SELECT changes() AS n").one();
    return { changes: Number(row.n) };
  }

  get(query: string, params: unknown[]) {
    return this.storage.sql.exec(query, ...params).toArray()[0] as Row | undefined;
  }

  all(query: string, params: unknown[]) {
    return this.storage.sql.exec(query, ...params).toArray() as Row[];
  }

  transaction<T>(fn: () => T): T {
    return this.storage.transactionSync(fn);
  }

  close(): void {}
}
