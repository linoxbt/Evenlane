// Copy an Evenlane SQLite database into an empty Postgres database and check the copy.
//   DATABASE_URL=postgres://... npx tsx scripts/migrate-to-postgres.ts ./data/evenlane.sqlite
// Stop the hub (or pause payments) first, so nothing writes to the SQLite file during the copy.
// On Railway the hub does this itself at boot with EVENLANE_MIGRATE_FROM_SQLITE=1.
import { Store } from "../apps/hub/src/store.ts";

const file = process.argv[2];
const url = process.env.DATABASE_URL?.trim();
if (!file || !url) {
  console.error("usage: DATABASE_URL=postgres://... npx tsx scripts/migrate-to-postgres.ts <sqlite file>");
  process.exit(2);
}
const source = new Store(file);
const target = await Store.open({ databaseUrl: url });
try {
  const r = await target.copyFrom(source);
  if (r.skipped === "target_not_empty") {
    console.error(`Postgres already holds ${await target.eventCount()} events; nothing copied.`);
    process.exitCode = 1;
  } else if (r.skipped === "source_empty") {
    console.log("The SQLite file has no events; nothing to copy.");
  } else {
    console.log(`Copied ${r.copied} events and checked that Postgres rebuilds the same tabs, shares and payments.`);
  }
} finally {
  await source.close();
  await target.close();
}
