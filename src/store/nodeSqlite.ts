import { DatabaseSync } from "node:sqlite";
import { Db, type Row, type SqlDriver } from "./db";

/** node:sqlite, for the Node server, the playground, tests and evals. */
export class NodeSqlite implements SqlDriver {
  private sql: DatabaseSync;

  constructor(path: string) {
    this.sql = new DatabaseSync(path);
    this.sql.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  }

  script(sql: string): void {
    this.sql.exec(sql);
  }

  run(query: string, params: unknown[]) {
    return { changes: Number(this.sql.prepare(query).run(...(params as never[])).changes) };
  }

  get(query: string, params: unknown[]) {
    return this.sql.prepare(query).get(...(params as never[])) as Row | undefined;
  }

  all(query: string, params: unknown[]) {
    return this.sql.prepare(query).all(...(params as never[])) as Row[];
  }

  transaction<T>(fn: () => T): T {
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.sql.exec("COMMIT");
      return out;
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    this.sql.close();
  }
}

/** Opens a harness database at a path, or ":memory:". */
export const openDb = (path: string) => new Db(new NodeSqlite(path));
