import { z } from "zod";
import { createHmac } from "node:crypto";
import { createClient } from "redis";
import { allow, personal, sign, internal, trace, type App } from "./http.js";
import { db, broker, tx, lock, check, enqueue, type Tx } from "./store.js";
import type { Event, Job } from "./runtime.js";

const cache = createClient({
  url: process.env.REDIS_URL,
  socket: { reconnectStrategy: () => 5000, connectTimeout: 1000 },
  disableOfflineQueue: true,
});
export function connectCache() {
  cache.on("error", (e) =>
    console.warn("Result cache unavailable:", e.message),
  );
  void cache.connect().catch(console.error);
}
const clockSql = "coalesce((SELECT instant FROM clocks WHERE exam=$1),now())";
const active =
  "SELECT * FROM releases WHERE exam=$1 AND opens<=" +
  clockSql +
  " ORDER BY revision DESC LIMIT 1";
export async function resultEvent(c: Tx, e: Event, replay = false) {
  if (e.source === "seating" && e.kind === "card.reissued" && !replay) {
    await enqueue(
      c,
      "delivery",
      e.exam,
      "card/" + e.payload.version + "/" + e.payload.id,
      { notice: "card/" + e.payload.version, id: e.payload.id },
      e.trace,
    );
    return;
  }
  if (e.source !== "marking") return;
  const p = e.payload;
  if (e.kind === "result.batch") {
    await c.query(
      "INSERT INTO marks SELECT $1,$2,row->>'id',row FROM jsonb_array_elements($3::jsonb) row ON CONFLICT DO NOTHING",
      [e.exam, p.revision, JSON.stringify(p.rows)],
    );
    return;
  }
  if (e.kind !== "result.sealed") return;
  await lock(c, e.exam);
  const count = (
    await c.query(
      "SELECT count(*)::int AS n FROM marks WHERE exam=$1 AND revision=$2",
      [e.exam, p.revision],
    )
  ).rows[0].n;
  check(
    count === p.count,
    409,
    "Publication manifest does not match staged results",
  );
  await c.query(
    "INSERT INTO releases VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
    [e.exam, p.revision, p.opens, p.reason, count, JSON.stringify(p.params)],
  );
  if (replay) return;
  const notice = "result/" + p.revision;
  await c.query(
    `INSERT INTO jobs(lane,exam,job_key,payload,trace,due)
    SELECT 'delivery',$1,$3||'/batch/'||channel||'/'||batch,jsonb_build_object('notice',$3::text,'revision',$2::int,'ids',jsonb_agg(id ORDER BY id),'primary',channel),$4,now()+greatest(interval '0', $5::timestamptz - ${clockSql})
    FROM (SELECT id,channel,(row_number() OVER(PARTITION BY channel ORDER BY id)-1)/(CASE WHEN channel='sms' THEN 100 ELSE 250 END) AS batch
      FROM (SELECT id,CASE WHEN (data->>'rank')::int>150000 THEN 'whatsapp' ELSE 'sms' END AS channel FROM marks WHERE exam=$1 AND revision=$2) recipients) batches
    GROUP BY channel,batch ORDER BY batch,channel ON CONFLICT DO NOTHING`,
    [e.exam, p.revision, notice, e.trace, p.opens],
  );
  // Include departments which lost their final selected candidate.
  const depts = (
    await c.query(
      "SELECT DISTINCT data->>'department' AS dept FROM marks WHERE exam=$1 AND revision IN ($2::int,$2::int-1) AND data->>'department' IS NOT NULL",
      [e.exam, p.revision],
    )
  ).rows;
  for (const { dept } of depts)
    await enqueue(
      c,
      "delivery",
      e.exam,
      "department/" + p.revision + "/" + dept,
      { notice, revision: p.revision, dept },
      e.trace,
      5,
    );
}
export function results(app: App) {
  app.get("/exams/:exam/active-revision", async (r, s) => {
    allow(r, "internal");
    const row = (await db.query(active, [r.params.exam])).rows[0];
    s.json({ revision: row?.revision ?? 0 });
  });
  app.put("/exams/:exam/clock", async (r, s) => {
    allow(r, "admin");
    check(process.env.DEMO_CONTROLS === "1", 404, "Clock disabled");
    const iso = z.iso.datetime({ offset: true }).parse(r.body.now);
    await tx(async (c) => {
      await lock(c, r.params.exam);
      const row = (
        await c.query("SELECT instant FROM clocks WHERE exam=$1", [
          r.params.exam,
        ])
      ).rows[0];
      check(
        row
          ? new Date(iso) >= row.instant
          : !(await c.query(active, [r.params.exam])).rowCount ||
              new Date(iso) >= new Date(),
        409,
        "Clock may only advance after release",
      );
      await c.query(
        "INSERT INTO clocks VALUES($1,$2) ON CONFLICT(exam) DO UPDATE SET instant=$2",
        [r.params.exam, iso],
      );
      await c.query(
        "UPDATE jobs SET due=now() WHERE exam=$1 AND lane='delivery' AND state='pending'",
        [r.params.exam],
      );
    });
    s.sendStatus(204);
  });
  app.get("/exams/:exam/candidates/:id/result", async (r, s) => {
    personal(r);
    const { exam, id } = r.params;
    const rel = (await db.query(active, [exam])).rows[0];
    check(rel, 404, "Result unavailable");
    const key = "mark/" + exam + "/" + rel.revision + "/" + id;
    const cached = cache.isReady
      ? await cache.get(key).catch(() => null)
      : null;
    const data = cached
      ? JSON.parse(cached)
      : (
          await db.query(
            "SELECT data FROM marks WHERE exam=$1 AND revision=$2 AND id=$3",
            [exam, rel.revision, id],
          )
        ).rows[0]?.data;
    check(data, 404, "Result unavailable");
    if (!cached && cache.isReady)
      void cache.set(key, JSON.stringify(data), { EX: 600 }).catch(() => {});
    s.json({
      ...data,
      revision: rel.revision,
      reason: rel.reason,
      normalisation: rel.params,
    });
  });
  app.get("/exams/:exam/candidates/:id/history", async (r, s) => {
    personal(r);
    s.json(
      (
        await db.query(
          "SELECT r.revision,r.reason,r.opens,r.params AS normalisation,m.data FROM releases r JOIN marks m USING(exam,revision) WHERE r.exam=$1 AND m.id=$2 AND opens<=" +
            clockSql +
            " ORDER BY revision",
          [r.params.exam, r.params.id],
        )
      ).rows,
    );
  });
  app.get("/exams/:exam/selections/:token", async (r, s) => {
    const found = await db.query(
      "SELECT 1 FROM marks WHERE exam=$1 AND revision=(SELECT revision FROM (" +
        active +
        ") a) AND data->>'selectionToken'=$2",
      [r.params.exam, r.params.token],
    );
    s.json({ valid: !!found.rowCount });
  });
  app.get("/exams/:exam/departments/:dept", async (r, s) => {
    const who = allow(r, "admin", "department");
    check(
      who.role === "admin" ||
        (who.id
          ? who.id === r.params.dept && who.exam === r.params.exam
          : r.params.dept === "demo-dept"),
      403,
      "Department access denied",
    );
    s.json(
      (
        await db.query(
          "SELECT id,(data->>'rank')::int AS rank,data->>'selectionToken' AS token FROM marks WHERE exam=$1 AND revision=(SELECT revision FROM (" +
            active +
            ") a) AND data->>'department'=$2 ORDER BY rank",
          [r.params.exam, r.params.dept],
        )
      ).rows,
    );
  });
  app.get("/exams/:exam/deliveries", async (r, s) => {
    allow(r, "admin");
    s.json(
      (
        await db.query(
          "SELECT notice,id,channel,state FROM delivery WHERE exam=$1 ORDER BY notice,id,channel LIMIT 1000",
          [r.params.exam],
        )
      ).rows,
    );
  });
  app.post("/exams/:exam/rebuild", async (r, s) => {
    allow(r, "admin");
    await tx(async (c) => {
      const pos = (
        await c.query("SELECT position FROM cursor_state FOR UPDATE")
      ).rows[0].position;
      const exam = r.params.exam;
      await c.query("DELETE FROM releases WHERE exam=$1", [exam]);
      await c.query("DELETE FROM marks WHERE exam=$1", [exam]);
      let after = "0";
      for (;;) {
        const events = (
          await broker.query(
            "SELECT * FROM history WHERE source='marking' AND kind IN ('result.batch','result.sealed') AND exam=$1 AND position>$2 AND position<=$3 ORDER BY position LIMIT 100",
            [exam, after, pos],
          )
        ).rows;
        if (!events.length) break;
        for (const e of events) await resultEvent(c, e, true);
        after = events.at(-1)!.position;
      }
    });
    s.sendStatus(204);
  });
}
export class Defer extends Error {
  constructor(public seconds: number) {
    super("Wait for scheduled delivery");
  }
}
export const departmentMac = (dept: string, body: string) =>
  createHmac("sha256", sign("department/" + dept))
    .update(body)
    .digest("hex");
export async function deliveryJob(c: Tx, j: Job) {
  const { id, dept, revision, notice } = j.payload;
  const base = process.env.SIM_URL;
  if (revision) {
    const visible = await c.query(
      "SELECT 1 FROM releases WHERE exam=$1 AND revision=$2 AND opens<=" +
        clockSql,
      [j.exam, revision],
    );
    if (!visible.rowCount) throw new Defer(2);
  }
  if (dept) {
    const body = JSON.stringify({
      exam: j.exam,
      department: dept,
      revision,
      event: "selection.revised",
      notice,
    });
    const response = await fetch(base + "/departments/" + dept, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Signature": departmentMac(dept, body),
        "X-Trace-Id": j.trace,
      },
      body,
      signal: AbortSignal.timeout(5000),
    }).catch(() => {
      throw new Defer(30);
    });
    if (
      response.status >= 500 ||
      response.status === 429 ||
      response.status === 408
    )
      throw new Defer(5);
    check(response.ok, 502, "Department failed");
    await record(c, j, dept, "department", "delivered");
    return;
  }
  if (Array.isArray(j.payload.ids)) {
    const ids: string[] = j.payload.ids;
    const send = async (channel: string, recipients: string[]) => {
      const prefix = j.exam + "/" + notice + "/";
      const response = await internal(
        base + "/vendors/" + channel + "/batch",
        "PUT",
        { exam: j.exam, keys: recipients.map((id) => prefix + id) },
        j.trace,
      );
      if (response.limited) throw new Defer(1);
      const confirmed = new Set<string>(response.confirmed);
      const rows = recipients.map((id) => ({
        id,
        state: confirmed.has(prefix + id) ? "delivered" : "unconfirmed",
      }));
      await c.query(
        "INSERT INTO delivery SELECT $1,$2,id,$3,state FROM jsonb_to_recordset($4) r(id text,state text) ON CONFLICT(exam,notice,id,channel) DO UPDATE SET state=excluded.state",
        [j.exam, notice, channel, JSON.stringify(rows)],
      );
      return rows
        .filter((row) => row.state === "unconfirmed")
        .map((row) => row.id);
    };
    const remaining =
      j.payload.primary === "sms" ? await send("sms", ids) : ids;
    if (remaining.length && (await send("whatsapp", remaining)).length)
      throw new Defer(2);
    return;
  }
  const key = [j.exam, notice, id].join("/");
  if (j.payload.primary !== "whatsapp") {
    const sms = await internal(
      base + "/vendors/sms",
      "PUT",
      { exam: j.exam, key },
      j.trace,
    );
    if (sms.limited) throw new Defer(1);
    const receipt = await internal(
      base + "/receipts/sms?key=" + encodeURIComponent(key),
      "GET",
      undefined,
      j.trace,
    );
    await record(
      c,
      j,
      id,
      "sms",
      receipt.delivered ? "delivered" : "unconfirmed",
    );
    if (receipt.delivered) return;
  }
  await internal(
    base + "/vendors/whatsapp",
    "PUT",
    { exam: j.exam, key },
    j.trace,
  );
  const wa = await internal(
    base + "/receipts/whatsapp?key=" + encodeURIComponent(key),
    "GET",
    undefined,
    j.trace,
  );
  if (!wa.delivered) throw new Defer(2);
  await record(c, j, id, "whatsapp", "delivered");
}
async function record(
  c: Tx,
  j: Job,
  id: string,
  channel: string,
  state: string,
) {
  await c.query(
    "INSERT INTO delivery VALUES($1,$2,$3,$4,$5) ON CONFLICT(exam,notice,id,channel) DO UPDATE SET state=excluded.state",
    [j.exam, j.payload.notice, id, channel, state],
  );
}
