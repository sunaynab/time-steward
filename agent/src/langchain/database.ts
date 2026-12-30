// LangGraph's SQLite memory expects better-sqlite3, a compiled add-on that doesn't install on
// every computer. This gives it the same few methods on top of the SQLite built into Node.
import { DatabaseSync } from "node:sqlite";

export class BuiltInDatabase extends DatabaseSync {
  /** better-sqlite3 stores undefined as NULL. Node's version rejects it, so convert it first. */
  override prepare(sql: string) {
    const statement = super.prepare(sql) as any;
    for (const method of ["run", "get", "all"]) {
      const original = statement[method].bind(statement);
      statement[method] = (...args: unknown[]) => original(...args.map((a) => (a === undefined ? null : a)));
    }
    return statement as ReturnType<DatabaseSync["prepare"]>;
  }

  pragma(statement: string) {
    return this.prepare(`PRAGMA ${statement}`).all();
  }

  /** Runs all of `fn`'s writes, or none of them if it throws. */
  transaction<Args extends unknown[], Result>(fn: (...args: Args) => Result) {
    return (...args: Args): Result => {
      this.exec("BEGIN");
      try {
        const result = fn(...args);
        this.exec("COMMIT");
        return result;
      } catch (error) {
        this.exec("ROLLBACK");
        throw error;
      }
    };
  }
}
