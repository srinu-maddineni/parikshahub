// Local Compose benchmark. Stage synthetic merit events through the normal marking outbox.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { api, login, pause, until } from "./client.mjs";

const count = Number(process.argv[2] ?? 900000);
assert.ok(Number.isInteger(count) && count >= 1 && count <= 900000);
const exam = "fanout-" + randomUUID().slice(0, 12);
const token = await login("admin");
const marking = new pg.Client({
  connectionString: "postgres://marking:local_marking@postgres/marking",
});
const results = new pg.Client({
  connectionString: "postgres://results:local_results@postgres/results",
});
const sim = new pg.Client({
  connectionString: "postgres://sim:local_sim@postgres/sim",
});
await Promise.all([marking.connect(), results.connect(), sim.connect()]);
try {
  const opens = "2099-01-01T00:00:00Z";
  const emit = (kind, payload) =>
    marking.query(
      "INSERT INTO outbox(id,exam,kind,payload,trace) VALUES($1,$2,$3,$4,$2)",
      [randomUUID(), exam, kind, JSON.stringify(payload)],
    );
  await marking.query("BEGIN");
  for (let i = 0; i < count; i += 1000) {
    const rows = Array.from({ length: Math.min(1000, count - i) }, (_, j) => ({
      id: "c" + (i + j),
      rank: i + j + 1,
      department: null,
    }));
    await emit("result.batch", { revision: 1, rows });
  }
  await emit("result.sealed", {
    revision: 1,
    count,
    opens,
    reason: "Delivery benchmark",
    params: {},
  });
  await marking.query("COMMIT");
  await until(
    "notification queue staged",
    async () =>
      (await results.query("SELECT 1 FROM releases WHERE exam=$1", [exam]))
        .rowCount,
    900000,
  );
  const start = performance.now();
  await api(
    "results",
    "/exams/" + exam + "/clock",
    "PUT",
    { now: opens },
    token,
    204,
  );
  for (;;) {
    const {
      rows: [status],
    } = await results.query(
      "SELECT count(DISTINCT id)::int AS reached,count(*)::int AS receipts FROM delivery WHERE exam=$1 AND state='delivered'",
      [exam],
    );
    const seconds = (performance.now() - start) / 1000;
    console.log(JSON.stringify({ exam, count, ...status, seconds }));
    if (status.reached === count) {
      assert.equal(status.receipts, count);
      const vendor = await sim.query(
        "SELECT count(*)::int AS reached FROM messages WHERE k LIKE $1 AND delivered AND receipt_at<=now()",
        ["%/" + exam + "/%"],
      );
      assert.equal(vendor.rows[0].reached, count);
      break;
    }
    assert.ok(seconds < 1800, "30-minute notification deadline exceeded");
    await pause(1000 * (count > 10000 ? 10 : 1));
  }
} finally {
  await Promise.all([marking.end(), results.end(), sim.end()]);
}
