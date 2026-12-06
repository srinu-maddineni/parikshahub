import { z } from "zod";
import { randomBytes, scrypt } from "node:crypto";
import { promisify } from "node:util";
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
const derive = promisify(scrypt);
const passwordSchema = z.string().min(12).max(128);
async function passwordHash(password: string, salt: string) {
  return ((await derive(password, salt, 64)) as Buffer).toString("hex");
}
export function registry(app: App) {
  app.post("/login", async (r, s) => {
    const { role, password } = z
      .object({ role: z.string(), password: z.string().max(128) })
      .parse(r.body);
    if (
      role === "candidate" &&
      (r.body.exam !== undefined || r.body.id !== undefined)
    ) {
      const { exam, id } = z
        .object({ exam: name, id: name, password: passwordSchema })
        .parse(r.body);
      const account = (
        await db.query(
          "SELECT salt,hash FROM candidate_accounts WHERE exam=$1 AND id=$2",
          [exam, id],
        )
      ).rows[0];
      const hash = await passwordHash(
        password,
        account?.salt ?? "unregistered-candidate",
      );
      check(account && equal(hash, account.hash), 401, "Invalid credentials");
      return s.json({ token: token("candidate", exam, id) });
    }
    const demo = process.env.DEMO_CONTROLS === "1";
    if (["admin", "hub", "reviewer", "department"].includes(role)) {
      const expected =
        process.env[role.toUpperCase() + "_PASSWORD"] ||
        (demo ? "demo-" + role : undefined);
      if (expected && equal(password, expected))
        return s.json({ token: token(role) });
    }
    if (demo && role === "candidate" && password === "demo-candidate")
      return s.json({ token: token("candidate", "demo", "demo-001") });
    s.sendStatus(401);
  });
  app.put("/exams/:exam", async (r, s) => {
    allow(r, "admin");
    await db.query(
      "INSERT INTO exams(exam) VALUES($1) ON CONFLICT DO NOTHING",
      [r.params.exam],
    );
    s.sendStatus(204);
  });
  app.post("/exams/:exam/register", async (r, s) => {
    const exam = r.params.exam;
    const input = application
      .omit({ waived: true })
      .extend({ password: passwordSchema })
      .strict()
      .parse(r.body);
    check(
      exam !== "demo" || input.id !== "demo-001",
      409,
      "Reserved demo identity",
    );
    const salt = randomBytes(16).toString("hex");
    const hash = await passwordHash(input.password, salt);
    const image = await photo();
    await tx(async (c) => {
      const row = (
        await c.query("SELECT closed FROM exams WHERE exam=$1 FOR SHARE", [
          exam,
        ])
      ).rows[0];
      check(row, 404, "Unknown exam");
      check(!row.closed, 409, "Roster is closed");
      await c.query(
        "INSERT INTO applicants(exam,id,dob,preferences,need,applied,photo,fee) VALUES($1,$2,$3,$4,$5,$6,$7,'pending')",
        [
          exam,
          input.id,
          input.dob,
          input.preferences,
          input.need,
          Date.now() * 1000,
          image,
        ],
      );
      await c.query(
        "INSERT INTO candidate_accounts(exam,id,salt,hash) VALUES($1,$2,$3,$4)",
        [exam, input.id, salt, hash],
      );
    });
    s.status(201).json({ token: token("candidate", exam, input.id) });
  });
  app.post("/exams/:exam/departments/:dept/token", (r, s) => {
    allow(r, "admin");
    s.json({
      token: token("department", r.params.exam, name.parse(r.params.dept)),
    });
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
  app.put("/exams/:exam/candidates/:id/waiver", async (r, s) => {
    allow(r, "admin");
    const { exam, id } = r.params;
    await tx(async (c) => {
      await lock(c, exam);
      const row = await c.query(
        "UPDATE applicants a SET fee='waived' FROM exams e WHERE a.exam=e.exam AND a.exam=$1 AND a.id=$2 AND NOT e.closed AND a.fee IN ('pending','waived') AND NOT EXISTS (SELECT 1 FROM orders WHERE ref=$3) RETURNING a.id",
        [exam, id, [exam, id, "fee"].join(".")],
      );
      check(
        row.rowCount,
        409,
        "An open, unpaid application without a fee order is required",
      );
    });
    s.sendStatus(204);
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
    const ref = z
      .string()
      .max(180)
      .default([r.params.exam, r.params.id, "fee"].join("."))
      .parse(r.body?.ref);
    const order = await db.query(
      "SELECT 1 FROM orders WHERE exam=$1 AND id=$2 AND ref=$3",
      [r.params.exam, r.params.id, ref],
    );
    check(order.rowCount, 404, "Unknown order");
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
  app.get(
    ["/exams/:exam/objections", "/exams/:exam/candidates/:id/objections"],
    async (r, s) => {
      if (r.params.id) personal(r);
      else allow(r, "admin", "reviewer");
      const after = z.string().max(180).default("").parse(r.query.after);
      const rows = await db.query(
        "SELECT o.ref,o.id,o.shift,o.question,o.reason,o.decision,p.paid,p.refunded FROM objections o JOIN orders p USING(ref) WHERE o.exam=$1 AND ($2::text IS NULL OR o.id=$2) AND o.ref>$3 ORDER BY o.ref LIMIT 100",
        [r.params.exam, r.params.id ?? null, after],
      );
      s.json(rows.rows);
    },
  );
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
