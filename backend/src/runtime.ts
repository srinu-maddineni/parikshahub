import {
  db,
  broker,
  tx,
  transaction,
  lock,
  sleep,
  owner,
  type Tx,
} from "./store.js";
import { allow, type App } from "./http.js";
export interface Event {
  position: string;
  id: string;
  source: string;
  exam: string;
  kind: string;
  version: number;
  payload: any;
  trace: string;
}
export interface Job {
  id: string;
  lane: string;
  exam: string;
  payload: any;
  trace: string;
  attempts: number;
  job_key: string;
}
export type Consume = (c: Tx, event: Event) => Promise<void>;
export type Work = (c: Tx, job: Job) => Promise<void>;
export async function relay() {
  return tx(async (c) => {
    const locked = await c.query(
      "SELECT pg_try_advisory_xact_lock(-4201) AS ok",
    );
    if (!locked.rows[0].ok) return false;
    const batch = await c.query(
      "SELECT * FROM outbox WHERE NOT sent ORDER BY seq LIMIT 100",
    );
    if (!batch.rowCount) return false;
    await transaction(broker, async (b) => {
      await lock(b, "append-history");
      for (const e of batch.rows)
        await b.query(
          "INSERT INTO history(id,source,exam,kind,version,payload,trace) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING",
          [
            e.id,
            owner,
            e.exam,
            e.kind,
            e.payload.schemaVersion ?? 1,
            JSON.stringify(e.payload),
            e.trace,
          ],
        );
    });
    await c.query("UPDATE outbox SET sent=true WHERE seq=ANY($1::bigint[])", [
      batch.rows.map((e) => e.seq),
    ]);
    return true;
  });
}
export async function consume(fn: Consume) {
  return tx(async (c) => {
    const pos = await c.query(
      "SELECT position FROM cursor_state FOR UPDATE SKIP LOCKED",
    );
    if (!pos.rowCount) return false;
    const batch = await broker.query(
      "SELECT * FROM history WHERE position>$1 ORDER BY position LIMIT 100",
      [pos.rows[0].position],
    );
    for (const e of batch.rows) {
      await fn(c, e);
    }
    if (batch.rowCount)
      await c.query("UPDATE cursor_state SET position=$1", [
        batch.rows.at(-1).position,
      ]);
    return !!batch.rowCount;
  });
}
export async function work(lane: string, handler: Work) {
  return tx(async (c) => {
    const picked = await c.query(
      "SELECT * FROM jobs WHERE lane=$1 AND state='pending' AND due<=now() ORDER BY priority DESC," +
        (lane === "delivery" ? "due,id" : "id") +
        " FOR UPDATE SKIP LOCKED LIMIT 1",
      [lane],
    );
    if (!picked.rowCount) return false;
    const j: Job = picked.rows[0];
    await c.query("SAVEPOINT attempt");
    try {
      await handler(c, j);
      if (process.env.DEMO_CONTROLS === "1") {
        const fault = await db.query(
          "UPDATE faults SET countdown=countdown-1,fired=fired+CASE WHEN countdown=1 THEN 1 ELSE 0 END WHERE lane=$1 AND countdown>0 RETURNING countdown",
          [lane + "/" + j.exam],
        );
        if (fault.rows[0]?.countdown === 0) {
          console.error("Injected SIGKILL before commit", lane, j.trace);
          process.kill(process.pid, "SIGKILL");
        }
      }
      await c.query("UPDATE jobs SET state='done',error=null WHERE id=$1", [
        j.id,
      ]);
    } catch (e) {
      await c.query("ROLLBACK TO SAVEPOINT attempt");
      if (e instanceof Error && "seconds" in e) {
        await c.query(
          "UPDATE jobs SET due=now()+make_interval(secs=>$2) WHERE id=$1",
          [j.id, e.seconds],
        );
        return true;
      }
      const msg = String(e).slice(0, 1000);
      await c.query(
        "UPDATE jobs SET attempts=attempts+1,error=$2,state=CASE WHEN attempts>=7 THEN 'dead' ELSE 'pending' END,due=now()+make_interval(secs=>least(60,power(2,attempts)::int)) WHERE id=$1",
        [j.id, msg],
      );
      console.error(
        JSON.stringify({ lane, trace: j.trace, job: j.id, error: msg }),
      );
    }
    return true;
  });
}
export async function loop(task: () => Promise<boolean>) {
  for (;;) {
    try {
      if (!(await task())) await sleep(150);
    } catch (e) {
      console.error(e);
      await sleep(1000);
    }
  }
}
export function ops(app: App) {
  app.get("/exams/:exam/events", async (r, s) => {
    allow(r, "admin");
    const q = await broker.query(
      "SELECT position,source,kind,version,trace FROM history WHERE exam=$1 AND ($2::text IS NULL OR trace=$2) ORDER BY position LIMIT 1000",
      [r.params.exam, r.query.trace || null],
    );
    s.json(q.rows);
  });
  app.post("/exams/:exam/faults/:lane", async (r, s) => {
    allow(r, "admin");
    if (process.env.DEMO_CONTROLS !== "1") return s.sendStatus(404);
    const n = r.body.after;
    if (!Number.isInteger(n) || n < 1) return s.sendStatus(400);
    await db.query(
      "INSERT INTO faults(lane,countdown) VALUES($1,$2) ON CONFLICT(lane) DO UPDATE SET countdown=$2,fired=0",
      [r.params.lane + "/" + r.params.exam, n],
    );
    s.sendStatus(204);
  });
  app.get("/exams/:exam/faults/:lane", async (r, s) => {
    allow(r, "admin");
    s.json(
      (
        await db.query("SELECT countdown,fired FROM faults WHERE lane=$1", [
          r.params.lane + "/" + r.params.exam,
        ])
      ).rows[0] || {},
    );
  });
  app.post("/exams/:exam/retry", async (r, s) => {
    allow(r, "admin");
    s.json({
      retried: (
        await db.query(
          "UPDATE jobs SET state='pending',attempts=0,due=now() WHERE exam=$1 AND state='dead'",
          [r.params.exam],
        )
      ).rowCount,
    });
  });
}
