// The store a test uses: SQLite in memory, or, when EVENLANE_TEST_DATABASE_URL is set, a Postgres
// schema of its own (so the same tests prove both backends; CI runs them on both).
import { randomBytes } from "node:crypto";
import { lazyBackend, PgBackend, Store } from "../src/store.ts";

export function testStore(): Store {
  const url = process.env.EVENLANE_TEST_DATABASE_URL?.trim();
  if (!url) return new Store(":memory:");
  const schema = `t_${process.pid}_${randomBytes(4).toString("hex")}`;
  return new Store(lazyBackend("pg", PgBackend.connect(url, { schema, max: 3, exitOnIdle: true })));
}
