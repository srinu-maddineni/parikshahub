import { z } from "zod";
import { name, need } from "./domain.js";
import { photo } from "./photo.js";
import {
  allow,
  personal,
  token,
  trace,
  internal,
  equal,
  type App,
} from "./http.js";
import { db, tx, lock, check, emit, enqueue, type Tx } from "./store.js";
import type { Job } from "./runtime.js";
const application = z.object({
  id: name,
  dob: z.iso.date(),
  preferences: z
    .array(name)
    .length(3)
    .refine((x) => new Set(x).size === 3),
  need,
  waived: z.boolean().default(false),
});
const sim = process.env.SIM_URL;
export function registry(app: App) {
  app.post("/login", (r, s) => {
    const { role, password } = r.body;
    if (
      ["admin", "hub", "reviewer", "department"].includes(role) &&
      equal(String(password), "demo-" + role)
    )
      return s.json({ token: token(role) });
    if (role === "candidate" && password === "demo-candidate")
      return s.json({ token: token("candidate", "demo", "demo-001") });
    s.sendStatus(401);
  });
  app.post("/exams/:exam/applicants", async (r, s) => {
    allow(r, "admin");
    const people = z
      .array(application)
      .min(1)
      .max(1000)
      .parse(r.body.applicants);
    const key = await photo(r.body.photo);
    const exam = r.params.exam;
    await tx(async (c) => {
      await lock(c, exam);
      await c.query("INSERT INTO exams VALUES($1) ON CONFLICT DO NOTHING", [
        exam,
      ]);
      check(
        !(await c.query("SELECT closed FROM exams WHERE exam=$1", [exam]))
          .rows[0].closed,
        409,
        "Roster is closed",
      );
      await c.query(
        `INSERT INTO applicants(exam,id,dob,preferences,need,applied,photo,fee)
        SELECT $1,a.id,a.dob,a.preferences,a.need,$3::bigint+a.ord,$4,CASE WHEN a.waived THEN 'waived' ELSE 'pending' END
        FROM jsonb_to_recordset($2) a(id text,dob date,preferences text[],need text,waived boolean,ord int)`,
        [
          exam,
          JSON.stringify(people.map((v, ord) => ({ ...v, ord }))),
          Date.now() * 1000,
          key,
        ],
      );
    });
    s.status(201).json({
      created: people.length,
      token:
        people.length === 1
          ? token("candidate", exam, people[0].id)
          : undefined,
    });
  });
  app.post("/exams/:exam/candidates/:id/token", (r, s) => {
    allow(r, "admin");
    s.json({ token: token("candidate", r.params.exam, r.params.id) });
  });
  app.get("/exams/:exam/candidates/:id/fee", async (r, s) => {
    personal(r);
    const a = await db.query(
      "SELECT fee FROM applicants WHERE exam=$1 AND id=$2",
      [r.params.exam, r.params.id],
    );
    check(a.rowCount, 404, "Unknown candidate");
    s.json(a.rows[0]);
  });
  app.post("/exams/:exam/candidates/:id/pay", async (r, s) => {
    personal(r);
    const { exam, id } = r.params;
    const ref = [exam, id, "fee"].join(".");
    await tx(async (c) => {
      await lock(c, exam);
      const a = await c.query(
        "SELECT fee,closed FROM applicants JOIN exams USING(exam) WHERE exam=$1 AND id=$2",
        [exam, id],
      );
      check(a.rowCount, 404, "Unknown applicant");
      check(
        a.rows[0].fee !== "waived" && !a.rows[0].closed,
        409,
        "Fee waived or registration closed",
      );
      await c.query(
        "INSERT INTO orders(ref,exam,id,amount) VALUES($1,$2,$3,50000) ON CONFLICT DO NOTHING",
        [ref, exam, id],
      );
    });
    await internal(
      sim + "/gateway/" + ref,
      "PUT",
      { amount: 50000, exam },
      trace(r),
    );
    s.json({ ref });
  });
  app.post("/gateway/callback", async (r, s) => {
    allow(r, "internal");
    await settleOrder(r.body.ref, r.body.amount, r.body.status, trace(r));
    s.sendStatus(204);
  });
  app.post("/exams/:exam/candidates/:id/reconcile", async (r, s) => {
    personal(r);
    const ref = [r.params.exam, r.params.id, "fee"].join(".");
    const status = await internal(
      sim + "/gateway/" + ref,
      "GET",
      undefined,
      trace(r),
    );
    await settleOrder(ref, status.amount, status.status, trace(r));
    s.json(status);
  });
  app.post("/exams/:exam/close", async (r, s) => {
    allow(r, "admin");
    await tx(async (c) => {
      const exam = r.params.exam;
      await lock(c, exam);
      const updated = await c.query(
        "UPDATE exams SET closed=true WHERE exam=$1 AND NOT closed RETURNING exam",
        [exam],
      );
      if (!updated.rowCount) {
        check(
          (await c.query("SELECT 1 FROM exams WHERE exam=$1", [exam])).rowCount,
          404,
          "Unknown exam",
        );
        return;
      }
      const openOrders = await c.query(
        "SELECT 1 FROM orders WHERE exam=$1 AND NOT paid AND ref LIKE '%.fee' LIMIT 1",
        [exam],
      );
      check(
        !openOrders.rowCount,
        409,
        "Reconcile pending gateway orders before closing",
      );
      const wire = z
        .union([z.literal(1), z.literal(2)])
        .default(1)
        .parse(r.body?.eventVersion);
      let last = "",
        count = 0;
      for (;;) {
        const rows = (
          await c.query(
            "SELECT id,to_char(dob,'YYYY-MM-DD') AS dob,preferences,need,applied,photo FROM applicants WHERE exam=$1 AND fee IN ('paid','waived') AND id>$2 ORDER BY id LIMIT 1000",
            [exam, last],
          )
        ).rows;
        if (!rows.length) break;
        const batch =
          wire === 2
            ? { schemaVersion: 2, rows, applicants: rows, count: rows.length }
            : { rows };
        await emit(c, exam, "roster.batch", batch, trace(r));
        count += rows.length;
        last = rows.at(-1)!.id;
      }
      await emit(c, exam, "roster.closed", { count }, trace(r));
    });
    s.sendStatus(204);
  });
  app.post("/exams/:exam/candidates/:id/objections", async (r, s) => {
    personal(r);
    const { exam, id } = r.params;
    const { shift, question, reason } = z
      .object({
        shift: z.number().int().min(1).max(3),
        question: z.number().int().min(1).max(150),
        reason: z.string().trim().min(1).max(500),
      })
      .parse(r.body);
    const ref = [exam, id, "q", shift, question].join(".");
    await tx(async (c) => {
      check(
        (
          await c.query(
            "SELECT 1 FROM applicants WHERE exam=$1 AND id=$2 AND fee IN ('paid','waived')",
            [exam, id],
          )
        ).rowCount,
        409,
        "Eligible applicant required",
      );
      await c.query(
        "INSERT INTO orders(ref,exam,id,amount) VALUES($1,$2,$3,10000) ON CONFLICT DO NOTHING",
        [ref, exam, id],
      );
      await c.query(
        "INSERT INTO objections(exam,id,shift,question,reason,ref) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
        [exam, id, shift, question, reason, ref],
      );
    });
    await internal(
      sim + "/gateway/" + ref,
      "PUT",
      { exam, amount: 10000 },
      trace(r),
    );
    s.json({ ref });
  });
  app.post("/exams/:exam/objections/:ref/decide", async (r, s) => {
    allow(r, "reviewer", "admin");
    const upheld = z.boolean().parse(r.body.upheld);
    const ref = r.params.ref;
    const decision = upheld ? "upheld" : "rejected";
    await tx(async (c) => {
      await lock(c, ref);
      const row = (
        await c.query(
          "SELECT decision,paid FROM objections JOIN orders USING(ref) WHERE objections.exam=$1 AND ref=$2",
          [r.params.exam, ref],
        )
      ).rows[0];
      check(row?.paid, 409, "Confirmed payment required");
      check(
        !row.decision || row.decision === decision,
        409,
        "Decision already recorded",
      );
      if (upheld)
        await enqueue(
          c,
          "finance",
          r.params.exam,
          "refund/" + ref,
          { ref },
          trace(r),
        );
      await c.query("UPDATE objections SET decision=$2 WHERE ref=$1", [
        ref,
        decision,
      ]);
    });
    s.json({ decision });
  });
}
export async function financeJob(c: Tx, j: Job) {
  const ref = j.payload.ref;
  await internal(sim + "/gateway/" + ref + "/refund", "PUT", {}, j.trace);
  await c.query("UPDATE orders SET refunded=true WHERE ref=$1", [ref]);
  await emit(c, j.exam, "objection.refunded", { ref }, j.trace);
}
async function settleOrder(
  ref: string,
  amount: number,
  status: string,
  traceId: string,
) {
  if (status !== "success") return;
  await tx(async (c: Tx) => {
    const exam = ref.split(".")[0];
    await lock(c, exam);
    const order = (
      await c.query("SELECT * FROM orders WHERE ref=$1 FOR UPDATE", [ref])
    ).rows[0];
    check(
      order && order.amount === amount,
      409,
      "Unknown order or amount mismatch",
    );
    if (order.paid) return;
    await c.query("UPDATE orders SET paid=true WHERE ref=$1", [ref]);
    if (ref.endsWith(".fee"))
      await c.query(
        "UPDATE applicants SET fee='paid' WHERE exam=$1 AND id=$2",
        [exam, order.id],
      );
    await emit(c, exam, "payment.settled", { ref, amount }, traceId);
  });
}
