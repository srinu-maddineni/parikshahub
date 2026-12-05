import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { initBucket, sleep } from "./store.js";
try {
  writeFileSync("/app/keys/signing", randomBytes(48).toString("hex"), {
    flag: "wx",
    mode: 0o600,
  });
} catch (e: any) {
  if (e.code !== "EEXIST") throw e;
}
for (const role of [
  "broker",
  "registry",
  "seating",
  "marking",
  "results",
  "sim",
]) {
  const pool = new pg.Pool({
    connectionString:
      "postgres://" +
      role +
      ":local_" +
      role +
      "@" +
      process.env.MIGRATION_HOST +
      ":5432/" +
      role,
  });
  await migrate(drizzle(pool), { migrationsFolder: "db/" + role });
  await pool.end();
}
for (let n = 0; ; n++) {
  try {
    await initBucket();
    break;
  } catch (e) {
    if (n === 60) throw e;
    await sleep(500);
  }
}
console.log("Databases migrated and object storage ready.");
