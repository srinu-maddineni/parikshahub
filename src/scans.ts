import { z } from "zod";
import { name, readSheet } from "./domain.js";
import { allow, personal, trace, type App } from "./http.js";
import {
  db,
  tx,
  lock,
  check,
  enqueue,
  emit,
  get,
  put,
  digest,
  type Tx,
} from "./store.js";
import type { Event, Job } from "./runtime.js";
export const answers = z.string().regex(/^[ABCD-]{150}$/);
export async function markingEvent(c: Tx, e: Event) {
  if (e.source !== "seating") return;
  if (e.kind === "seats.assigned")
    await c.query(
      `INSERT INTO candidates(exam,id,shift,dob) SELECT $1,r.* FROM jsonb_to_recordset($2) r(id text,shift int,dob date)
    ON CONFLICT(exam,id) DO UPDATE SET shift=excluded.shift,dob=excluded.dob WHERE candidates.attendance IS NULL`,
      [e.exam, JSON.stringify(e.payload.rows)],
    );
  if (e.kind === "seats.closed")
    await c.query(
      "INSERT INTO rosters(exam,expected) VALUES($1,$2) ON CONFLICT(exam) DO UPDATE SET expected=$2",
      [e.exam, e.payload.count],
    );
}
async function mutable(c: Tx, exam: string) {
  await lock(c, exam);
  const row = (
    await c.query("SELECT last_release FROM rosters WHERE exam=$1", [exam])
  ).rows[0];
  check(row, 409, "Await seat manifest");
  check(!row.last_release, 409, "Published cohort is sealed");
  check(
    !(
      await c.query(
        "SELECT 1 FROM jobs WHERE exam=$1 AND lane='publisher' AND state<>'done'",
        [exam],
      )
    ).rowCount,
    409,
    "Release preparation in progress",
  );
}
export async function scheduleSheet(
  c: Tx,
  exam: string,
  id: string,
  traceId: string,
) {
  await c.query(
    `INSERT INTO jobs(lane,exam,job_key,payload,trace)
    SELECT 'scores',$1,s.id||'/'||k.version||'/'||a.attendance_seq,jsonb_build_object('id',s.id,'version',k.version),$3
    FROM sheets s JOIN candidates a USING(exam,id) JOIN keys k USING(exam)
    WHERE s.exam=$1 AND s.id=$2 AND s.state='ready' AND a.attendance='present' ON CONFLICT DO NOTHING`,
    [exam, id, traceId],
  );
}
const manifest = z
  .array(
    z.object({
      id: name,
      hash: z.string().regex(/^[a-f0-9]{64}$/),
      parts: z.number().int().min(1).max(16),
    }),
  )
  .min(1)
  .max(1000)
  .refine((rows) => new Set(rows.map((x) => x.id)).size === rows.length);
export function scans(app: App) {
  app.put("/exams/:exam/attendance/:id", async (r, s) => {
    allow(r, "admin", "hub");
    const { status, seq } = z
      .object({
        status: z.enum(["absent", "present"]),
        seq: z.number().int().nonnegative(),
      })
      .parse(r.body);
    const { exam, id } = r.params;
    await tx(async (c) => {
      await mutable(c, exam);
      const a = (
        await c.query(
          "SELECT * FROM candidates WHERE exam=$1 AND id=$2 FOR UPDATE",
          [exam, id],
        )
      ).rows[0];
      check(a, 409, "Await candidate manifest");
      if (seq === a.attendance_seq)
        check(
          status === a.attendance,
          409,
          "Sequence already has another value",
        );
      if (seq <= a.attendance_seq) return;
      await c.query(
        "UPDATE candidates SET attendance=$3,attendance_seq=$4 WHERE exam=$1 AND id=$2",
        [exam, id, status, seq],
      );
      if (status === "absent")
        await c.query("DELETE FROM scores WHERE exam=$1 AND id=$2", [exam, id]);
      else await scheduleSheet(c, exam, id, trace(r));
    });
    s.sendStatus(204);
  });
  app.put("/exams/:exam/batches/:batch", async (r, s) => {
    allow(r, "hub", "admin");
    const batch = name.parse(r.params.batch),
      exam = r.params.exam,
      rows = manifest
        .parse(r.body.sheets)
        .sort((a, b) => a.id.localeCompare(b.id));
    await tx(async (c) => {
      await mutable(c, exam);
      const same = await c.query(
        "INSERT INTO batches VALUES($1,$2,$3) ON CONFLICT(exam,id) DO UPDATE SET manifest=excluded.manifest WHERE batches.manifest=excluded.manifest RETURNING id",
        [exam, batch, JSON.stringify(rows)],
      );
      check(same.rowCount, 409, "Batch manifest conflict");
      const valid = (
        await c.query(
          "SELECT count(*)::int AS n FROM candidates WHERE exam=$1 AND id=ANY($2::text[])",
          [exam, rows.map((r) => r.id)],
        )
      ).rows[0].n;
      check(valid === rows.length, 409, "Unallocated candidate in batch");
      const added = await c.query(
        `INSERT INTO sheets(exam,id,hash,parts) SELECT $1,r.* FROM jsonb_to_recordset($2) r(id text,hash text,parts int)
        ON CONFLICT(exam,id) DO UPDATE SET hash=excluded.hash WHERE sheets.hash=excluded.hash AND sheets.parts=excluded.parts RETURNING id`,
        [exam, JSON.stringify(rows)],
      );
      check(added.rowCount === rows.length, 409, "Conflicting candidate sheet");
    });
    s.sendStatus(204);
  });
  app.get("/exams/:exam/uploads/:id", async (r, s) => {
    allow(r, "hub", "admin", "reviewer");
    const { exam, id } = r.params;
    const sheet = (
      await db.query(
        "SELECT hash,parts,state,reason,attendance FROM sheets JOIN candidates USING(exam,id) WHERE exam=$1 AND id=$2",
        [exam, id],
      )
    ).rows[0];
    check(sheet, 404, "Unknown sheet");
    const parts = (
      await db.query(
        "SELECT part FROM parts WHERE exam=$1 AND id=$2 ORDER BY part",
        [exam, id],
      )
    ).rows.map((x) => x.part);
    s.json({
      ...sheet,
      flag: sheet.attendance === "absent" ? "absent_sheet" : null,
      received: parts,
    });
  });
  app.put("/exams/:exam/uploads/:id/parts/:part", async (r, s) => {
    allow(r, "hub", "admin");
    const { exam, id } = r.params;
    const part = z.coerce.number().int().min(0).max(15).parse(r.params.part),
      data = Buffer.from(z.base64().max(90000).parse(r.body.data), "base64");
    check(
      data.length > 0 && data.length <= 65536,
      400,
      "Part must contain 1 to 65536 bytes",
    );
    const hash = digest(data);
    await tx(async (c) => {
      const sheet = (
        await c.query(
          "SELECT * FROM sheets WHERE exam=$1 AND id=$2 FOR UPDATE",
          [exam, id],
        )
      ).rows[0];
      check(sheet && part < sheet.parts, 404, "Unknown sheet or part");
      const old = (
        await c.query(
          "SELECT hash FROM parts WHERE exam=$1 AND id=$2 AND part=$3",
          [exam, id, part],
        )
      ).rows[0];
      if (old) {
        check(old.hash === hash, 409, "Part content conflict");
        return;
      }
      await put("parts/" + hash, data, "application/octet-stream");
      await c.query("INSERT INTO parts VALUES($1,$2,$3,$4)", [
        exam,
        id,
        part,
        hash,
      ]);
      const count = (
        await c.query(
          "SELECT count(*)::int AS n FROM parts WHERE exam=$1 AND id=$2",
          [exam, id],
        )
      ).rows[0].n;
      if (count === sheet.parts)
        await enqueue(c, "scans", exam, id, { id }, trace(r));
    });
    s.sendStatus(204);
  });
  app.get("/exams/:exam/review", async (r, s) => {
    allow(r, "reviewer", "admin");
    const after = r.query.after === undefined ? "" : name.parse(r.query.after);
    s.json(
      (
        await db.query(
          `SELECT s.id,state,reason,attendance FROM sheets s JOIN candidates USING(exam,id) WHERE exam=$1 AND s.id>$2 AND (state IN ('review','corrupt') OR attendance='absent') ORDER BY id LIMIT 1000`,
          [r.params.exam, after],
        )
      ).rows,
    );
  });
  app.put("/exams/:exam/review/:id", async (r, s) => {
    allow(r, "reviewer", "admin");
    const { exam, id } = r.params;
    const value = answers.parse(r.body.answers);
    await tx(async (c) => {
      await mutable(c, exam);
      const row = await c.query(
        "UPDATE sheets SET state='ready',answers=$3 WHERE exam=$1 AND id=$2 AND state='review'",
        [exam, id, value],
      );
      check(
        row.rowCount,
        409,
        "Readable image awaiting human transcription required",
      );
      await scheduleSheet(c, exam, id, trace(r));
    });
    s.sendStatus(204);
  });
  app.put("/exams/:exam/review/:id/rescan", async (r, s) => {
    allow(r, "hub", "reviewer", "admin");
    const { exam, id } = r.params;
    const { data, previousHash } = z
      .object({
        data: z.base64().max(1398104),
        previousHash: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .parse(r.body);
    const bytes = Buffer.from(data, "base64"),
      hash = digest(bytes);
    await tx(async (c) => {
      await mutable(c, exam);
      const old = (
        await c.query(
          "SELECT state,hash FROM sheets WHERE exam=$1 AND id=$2 FOR UPDATE",
          [exam, id],
        )
      ).rows[0];
      check(old, 404, "Unknown sheet");
      if (old.hash === hash && old.state !== "corrupt") return;
      check(
        old.state === "corrupt" && old.hash === previousHash,
        409,
        "Current corrupt scan required",
      );
      let value: string | null = null,
        reason: string | null = null;
      try {
        value = readSheet(bytes);
      } catch (e) {
        reason = (e as Error).message;
        check(
          reason.startsWith("Multiple bubbles"),
          400,
          "Replacement scan is corrupt",
        );
      }
      const key = "sheets/" + hash + ".png";
      await put(key, bytes, "image/png");
      await c.query(
        "UPDATE sheets SET hash=$3,object_key=$4,state=$5,answers=$6,reason=$7 WHERE exam=$1 AND id=$2",
        [exam, id, hash, key, value ? "ready" : "review", value, reason],
      );
      await emit(
        c,
        exam,
        "sheet.replaced",
        { id, previousHash, hash },
        trace(r),
      );
      if (value) await scheduleSheet(c, exam, id, trace(r));
    });
    s.sendStatus(204);
  });
  app.get("/exams/:exam/candidates/:id/sheet.png", async (r, s) => {
    const who = allow(r, "reviewer", "candidate", "admin");
    if (who.role === "candidate") personal(r);
    const row = (
      await db.query("SELECT object_key FROM sheets WHERE exam=$1 AND id=$2", [
        r.params.exam,
        r.params.id,
      ])
    ).rows[0];
    check(row?.object_key, 404, "Sheet missing");
    s.type("image/png").send(await get(row.object_key));
  });
}
export async function scanJob(c: Tx, j: Job) {
  await c.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))", [
    j.exam,
  ]);
  const id = j.payload.id;
  const sheet = (
    await c.query("SELECT * FROM sheets WHERE exam=$1 AND id=$2 FOR UPDATE", [
      j.exam,
      id,
    ])
  ).rows[0];
  const parts = (
    await c.query(
      "SELECT hash FROM parts WHERE exam=$1 AND id=$2 ORDER BY part",
      [j.exam, id],
    )
  ).rows;
  const data = Buffer.concat(
    await Promise.all(parts.map((p) => get("parts/" + p.hash))),
  );
  const hash = digest(data),
    key = "sheets/" + hash + ".png";
  await put(key, data, "image/png");
  let state = "ready",
    reason: string | null = null,
    value: string | null = null;
  try {
    if (hash !== sheet.hash) throw Error("Full image checksum mismatch");
    value = readSheet(data);
  } catch (e) {
    reason = (e as Error).message;
    state = reason.startsWith("Multiple bubbles") ? "review" : "corrupt";
  }
  await c.query(
    "UPDATE sheets SET object_key=$3,answers=$4,state=$5,reason=$6 WHERE exam=$1 AND id=$2",
    [j.exam, id, key, value, state, reason],
  );
  if (state === "ready") await scheduleSheet(c, j.exam, id, j.trace);
  else await emit(c, j.exam, "sheet.flagged", { id, reason, state }, j.trace);
}
