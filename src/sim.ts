import { z } from "zod";
import { name, sheetImage } from "./domain.js";
import { answers } from "./scans.js";
import { allow, internal, trace, equal, token, type App } from "./http.js";
import { db, tx, check, digest } from "./store.js";
import { departmentMac } from "./results.js";
const settings = z
  .object({
    timeout: z.boolean(),
    callbackCopies: z.number().int().min(0).max(5),
    queryPending: z.boolean(),
    smsDropPercent: z.number().min(0).max(100),
    waDelaySeconds: z.number().min(0).max(120),
    departmentDown: z.boolean(),
  })
  .partial()
  .strict();
const options = async (exam: string) =>
  (await db.query("SELECT options FROM settings WHERE exam=$1", [exam])).rows[0]
    ?.options || {};
export function simulator(app: App) {
  app.get("/exams/:exam/outages", async (r, s) => {
    allow(r, "admin");
    s.json(
      (
        await db.query(
          "SELECT department,revision,attempts FROM outage_observations WHERE exam=$1",
          [r.params.exam],
        )
      ).rows,
    );
  });
  app.put("/exams/:exam/options", async (r, s) => {
    allow(r, "admin");
    const value = settings.parse(r.body);
    await db.query(
      "INSERT INTO settings VALUES($1,$2) ON CONFLICT(exam) DO UPDATE SET options=settings.options||excluded.options",
      [r.params.exam, JSON.stringify(value)],
    );
    s.sendStatus(204);
  });
  app.put("/gateway/:ref", async (r, s) => {
    allow(r, "internal");
    const ref = r.params.ref,
      exam = ref.split(".")[0],
      amount = z.number().int().positive().parse(r.body.amount);
    const o = await options(exam);
    await tx(async (c) => {
      const row = await c.query(
        "INSERT INTO payments(ref,amount) VALUES($1,$2) ON CONFLICT(ref) DO UPDATE SET amount=excluded.amount WHERE payments.amount=excluded.amount RETURNING ref",
        [ref, amount],
      );
      check(row.rowCount, 409, "Payment amount conflict");
      await c.query(
        "INSERT INTO movements(ref,kind,amount) VALUES($1,'charge',$2) ON CONFLICT DO NOTHING",
        [ref, amount],
      );
    });
    if (o.timeout)
      return s.status(504).json({ error: "Gateway timed out after debit" });
    for (let i = 0; i < (o.callbackCopies ?? 1); i++)
      await callback(ref, amount, trace(r));
    s.json({ ref, status: "success" });
  });
  app.get("/gateway/:ref", async (r, s) => {
    allow(r, "admin", "internal");
    const row = (
      await db.query("SELECT * FROM payments WHERE ref=$1", [r.params.ref])
    ).rows[0];
    check(row, 404, "Unknown payment");
    const ledger = (
      await db.query(
        "SELECT kind,amount FROM movements WHERE ref=$1 ORDER BY kind",
        [r.params.ref],
      )
    ).rows;
    s.json({
      ...row,
      ledger,
      status: (await options(r.params.ref.split(".")[0])).queryPending
        ? "pending"
        : "success",
    });
  });
  app.post("/gateway/:ref/replay", async (r, s) => {
    allow(r, "admin");
    const row = (
      await db.query("SELECT * FROM payments WHERE ref=$1", [r.params.ref])
    ).rows[0];
    check(row, 404, "Unknown payment");
    await callback(row.ref, row.amount, trace(r));
    s.sendStatus(204);
  });
  app.put("/gateway/:ref/refund", async (r, s) => {
    allow(r, "internal");
    await tx(async (c) => {
      const credited = await c.query(
        "UPDATE payments SET refunded=true WHERE ref=$1 RETURNING amount",
        [r.params.ref],
      );
      check(credited.rowCount, 404, "Unknown payment");
      await c.query(
        "INSERT INTO movements(ref,kind,amount) VALUES($1,'refund',$2) ON CONFLICT DO NOTHING",
        [r.params.ref, credited.rows[0].amount],
      );
    });
    s.json({ refunded: true });
  });
  app.post("/hub/generate", (r, s) => {
    allow(r, "admin", "hub");
    const data = sheetImage(answers.parse(r.body.answers));
    s.json({ data: data.toString("base64"), hash: digest(data) });
  });
  app.post("/exams/:exam/hub/upload", async (r, s) => {
    allow(r, "admin", "hub");
    const req = z
      .object({
        id: name,
        batch: name,
        answers,
        breakAfterFirst: z.boolean().default(false),
      })
      .parse(r.body);
    const bytes = sheetImage(req.answers),
      hash = digest(bytes),
      base =
        (process.env.MARKING_URL || "http://marking:4100") +
        "/exams/" +
        r.params.exam;
    const headers = {
      Authorization: "Bearer " + token("hub"),
      "Content-Type": "application/json",
      "X-Trace-Id": trace(r),
    };
    async function send(path: string, method: string, data?: unknown) {
      const response = await fetch(base + path, {
        method,
        headers,
        body: data ? JSON.stringify(data) : undefined,
        signal: AbortSignal.timeout(10000),
      });
      check(
        response.ok,
        response.status,
        "Scanning hub request failed for " + path,
      );
      return response;
    }
    await send("/batches/" + req.batch, "PUT", {
      sheets: [{ id: req.id, parts: 2, hash }],
    });
    const status = (await (await send("/uploads/" + req.id, "GET")).json()) as {
      received: number[];
    };
    const half = Math.ceil(bytes.length / 2),
      parts = [bytes.subarray(0, half), bytes.subarray(half)];
    for (const [part, b] of parts.entries()) {
      if (!status.received.includes(part))
        await send("/uploads/" + req.id + "/parts/" + part, "PUT", {
          data: b.toString("base64"),
        });
      if (part === 0 && req.breakAfterFirst)
        return s.status(202).json({ state: "interrupted", hash });
    }
    s.json({ state: "uploaded", hash });
  });
  app.put("/vendors/:channel", async (r, s) => {
    allow(r, "internal");
    const channel = z.enum(["sms", "whatsapp"]).parse(r.params.channel);
    const { exam, key } = z
      .object({ exam: name, key: z.string().max(256) })
      .parse(r.body);
    const o = await options(exam),
      k = channel + "/" + key;
    const result = await tx(async (c) => {
      const old = await c.query("SELECT 1 FROM messages WHERE k=$1", [k]);
      if (old.rowCount) return { accepted: true };
      if (channel === "sms") {
        const q = await c.query(
          "INSERT INTO throttles VALUES(floor(extract(epoch from clock_timestamp()))::bigint,1) ON CONFLICT(second) DO UPDATE SET used=throttles.used+1 WHERE throttles.used<100 RETURNING used",
        );
        if (!q.rowCount) return { limited: true };
      }
      const delivered =
        channel === "whatsapp" ||
        parseInt(digest(key).slice(0, 8), 16) % 100 >= (o.smsDropPercent ?? 2);
      const delay = channel === "whatsapp" ? (o.waDelaySeconds ?? 0) : 0;
      await c.query(
        "INSERT INTO messages(k,channel,delivered,receipt_at) VALUES($1,$2,$3,now()+make_interval(secs=>$4)) ON CONFLICT DO NOTHING",
        [k, channel, delivered, delay],
      );
      return { accepted: true };
    });
    s.json(result);
  });
  app.put("/vendors/:channel/batch", async (r, s) => {
    allow(r, "internal");
    const channel = z.enum(["sms", "whatsapp"]).parse(r.params.channel);
    const { exam, keys } = z
      .object({
        exam: name,
        keys: z
          .array(z.string().min(1).max(256))
          .min(1)
          .max(channel === "sms" ? 100 : 250),
      })
      .parse(r.body);
    const unique = [...new Set(keys)].sort();
    const optionsForExam = await options(exam);
    const records = unique.map((key) => ({
      k: channel + "/" + key,
      delivered:
        channel === "whatsapp" ||
        parseInt(digest(key).slice(0, 8), 16) % 100 >=
          (optionsForExam.smsDropPercent ?? 2),
    }));
    const delay =
      channel === "whatsapp" ? (optionsForExam.waDelaySeconds ?? 0) : 0;
    const result = await tx(async (c) => {
      const ids = records.map((rec) => rec.k);
      const known = await c.query("SELECT k FROM messages WHERE k=ANY($1)", [
        ids,
      ]);
      const fresh = ids.length - known.rows.length;
      if (channel === "sms" && fresh) {
        const quota = await c.query(
          "INSERT INTO throttles VALUES(floor(extract(epoch FROM clock_timestamp()))::bigint,$1) ON CONFLICT(second) DO UPDATE SET used=throttles.used+excluded.used WHERE throttles.used+excluded.used<=100 RETURNING used",
          [fresh],
        );
        if (!quota.rowCount) return { limited: true };
      }
      await c.query(
        "INSERT INTO messages SELECT k,$2,delivered,now()+make_interval(secs=>$3) FROM jsonb_to_recordset($1) AS v(k text,delivered boolean) ON CONFLICT DO NOTHING",
        [JSON.stringify(records), channel, delay],
      );
      const receipts = await c.query(
        "SELECT k,delivered AND receipt_at<=now() AS confirmed FROM messages WHERE k=ANY($1)",
        [ids],
      );
      return {
        confirmed: receipts.rows
          .filter((row) => row.confirmed)
          .map((row) => row.k.slice(channel.length + 1)),
      };
    });
    s.json(result);
  });
  app.get("/receipts/:channel", async (r, s) => {
    allow(r, "internal");
    const q = await db.query(
      "SELECT delivered AND receipt_at<=now() AS delivered FROM messages WHERE k=$1",
      [r.params.channel + "/" + r.query.key],
    );
    s.json({ delivered: q.rows[0]?.delivered ?? false });
  });
  app.post("/departments/:dept", async (r, s) => {
    const body = JSON.stringify(r.body),
      dept = name.parse(r.params.dept);
    check(
      equal(r.get("X-Signature") || "", departmentMac(dept, body)) &&
        r.body.department === dept,
      401,
      "Invalid department signature",
    );
    if ((await options(r.body.exam)).departmentDown) {
      await db.query(
        "INSERT INTO outage_observations VALUES($1,$2,$3,1) ON CONFLICT(exam,department,revision) DO UPDATE SET attempts=outage_observations.attempts+1",
        [r.body.exam, dept, r.body.revision],
      );
      return s.sendStatus(503);
    }
    await db.query(
      "INSERT INTO messages(k,channel,delivered) VALUES($1,'department',true) ON CONFLICT DO NOTHING",
      [[dept, r.body.exam, r.body.revision].join("/")],
    );
    s.sendStatus(204);
  });
}
async function callback(ref: string, amount: number, traceId: string) {
  await internal(
    process.env.REGISTRY_URL + "/gateway/callback",
    "POST",
    { ref, amount, status: "success" },
    traceId,
  );
}
