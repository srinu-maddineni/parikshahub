import { randomUUID } from "node:crypto";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import QRCode from "qrcode";
import { z } from "zod";
import {
  allocate,
  name,
  type Seat,
  type Centre,
  type Candidate,
} from "./domain.js";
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
  type Tx,
} from "./store.js";
import { photo } from "./photo.js";
import type { Event, Job } from "./runtime.js";

export async function seatingEvent(c: Tx, e: Event) {
  if (e.source !== "registry") return;
  if (e.kind === "roster.batch") {
    const rows = e.payload.applicants ?? e.payload.rows;
    await c.query(
      `INSERT INTO candidates SELECT $1,r.* FROM jsonb_to_recordset($2) AS r(id text,dob text,preferences text[],need text,applied bigint,photo text) ON CONFLICT DO NOTHING`,
      [e.exam, JSON.stringify(rows)],
    );
  }
  if (e.kind === "roster.closed")
    await c.query(
      "INSERT INTO rosters(exam,expected) VALUES($1,$2) ON CONFLICT(exam) DO UPDATE SET expected=$2",
      [e.exam, e.payload.count],
    );
}
export function seating(app: App) {
  app.post("/exams/:exam/rebuild-cards", async (r, s) => {
    allow(r, "admin");
    await tx(async (c) => {
      await c.query("LOCK TABLE card_view IN SHARE ROW EXCLUSIVE MODE");
      await c.query("DELETE FROM card_view WHERE exam=$1", [r.params.exam]);
      await c.query(
        "INSERT INTO card_view SELECT DISTINCT ON(id) exam,id,centre,shift,seat,version,token,object_key FROM card_history WHERE exam=$1 ORDER BY id,position DESC",
        [r.params.exam],
      );
    });
    s.sendStatus(204);
  });
  app.put("/exams/:exam/centres", async (r, s) => {
    allow(r, "admin");
    const centre = z
      .object({
        id: name,
        district: name,
        shift: z.number().int().min(1).max(3),
        capacity: z.number().int().min(1).max(1200),
        ground: z.number().int().min(0),
        scribe: z.number().int().min(0),
      })
      .refine((x) => x.scribe <= x.ground && x.ground <= x.capacity);
    const items = z.array(centre).min(1).max(1350).parse(r.body.centres);
    await tx(async (c) => {
      await lock(c, r.params.exam);
      check(
        !(
          await c.query("SELECT allocated FROM rosters WHERE exam=$1", [
            r.params.exam,
          ])
        ).rows[0]?.allocated,
        409,
        "Seats already allocated",
      );
      await c.query(
        `INSERT INTO centres(exam,id,district,shift,capacity,ground,scribe) SELECT $1,a.* FROM jsonb_to_recordset($2) a(id text,district text,shift int,capacity int,ground int,scribe int)
       ON CONFLICT(exam,id,shift) DO UPDATE SET district=excluded.district,capacity=excluded.capacity,ground=excluded.ground,scribe=excluded.scribe`,
        [r.params.exam, JSON.stringify(items)],
      );
    });
    s.sendStatus(204);
  });
  app.post("/exams/:exam/allocate", async (r, s) => {
    allow(r, "admin");
    await tx(async (c) => {
      check(
        (
          await c.query("SELECT expected FROM rosters WHERE exam=$1", [
            r.params.exam,
          ])
        ).rows[0]?.expected > 0,
        409,
        "Await eligible roster",
      );
      await enqueue(c, "allocator", r.params.exam, "initial", {}, trace(r));
    });
    s.sendStatus(202);
  });
  app.post("/exams/:exam/centres/:id/cancel", async (r, s) => {
    allow(r, "admin");
    await tx(async (c) => {
      check(
        (
          await c.query("SELECT allocated FROM rosters WHERE exam=$1", [
            r.params.exam,
          ])
        ).rows[0]?.allocated,
        409,
        "Allocation required",
      );
      check(
        (
          await c.query("SELECT 1 FROM centres WHERE exam=$1 AND id=$2", [
            r.params.exam,
            r.params.id,
          ])
        ).rowCount,
        404,
        "Unknown centre",
      );
      await enqueue(
        c,
        "allocator",
        r.params.exam,
        "cancel/" + r.params.id,
        { cancel: r.params.id },
        trace(r),
        10,
      );
    });
    s.sendStatus(202);
  });
  app.get("/exams/:exam/seats", async (r, s) => {
    allow(r, "admin");
    const after = typeof r.query.after === "string" ? r.query.after : "";
    s.json(
      (
        await db.query(
          "SELECT id,centre,shift,seat,version FROM seats WHERE exam=$1 AND id>$2 ORDER BY id LIMIT 1000",
          [r.params.exam, after],
        )
      ).rows,
    );
  });
  app.put("/exams/:exam/candidates/:id/photo", async (r, s) => {
    personal(r);
    const key = await photo(z.string().min(1).parse(r.body.photo));
    await tx(async (c) => {
      const { exam, id } = r.params;
      const row = (
        await c.query(
          "SELECT * FROM seats WHERE exam=$1 AND id=$2 FOR UPDATE",
          [exam, id],
        )
      ).rows[0];
      check(row, 409, "Seat required");
      const changed = await c.query(
        "UPDATE candidates SET photo=$3 WHERE exam=$1 AND id=$2 AND photo<>$3",
        [exam, id, key],
      );
      if (!changed.rowCount) return;
      const version = row.version + 1;
      await c.query(
        "UPDATE seats SET version=$3,token=$4,object_key=null WHERE exam=$1 AND id=$2",
        [exam, id, version, randomUUID()],
      );
      await enqueue(
        c,
        "cards",
        exam,
        id + "/" + version,
        { id, version },
        trace(r),
        20,
      );
    });
    s.sendStatus(202);
  });
  app.get("/exams/:exam/candidates/:id/card", async (r, s) => {
    personal(r);
    const row = (
      await db.query(
        "SELECT centre,shift,seat,version,token,object_key FROM card_view WHERE exam=$1 AND id=$2",
        [r.params.exam, r.params.id],
      )
    ).rows[0];
    if (!row) return s.status(202).json({ state: "awaiting_allocation" });
    const { object_key, token, ...seat } = row;
    s.status(object_key ? 200 : 202).json({
      ...seat,
      state: object_key ? "ready" : "generating",
      qr: object_key ? "/qr/" + token : null,
    });
  });
  app.get("/exams/:exam/candidates/:id/card.pdf", async (r, s) => {
    personal(r);
    const key = (
      await db.query(
        "SELECT object_key FROM card_view WHERE exam=$1 AND id=$2",
        [r.params.exam, r.params.id],
      )
    ).rows[0]?.object_key;
    check(key, 409, "Card pending");
    const bytes = await get(key);
    const current = (
      await db.query(
        "SELECT object_key FROM card_view WHERE exam=$1 AND id=$2",
        [r.params.exam, r.params.id],
      )
    ).rows[0];
    check(current?.object_key === key, 409, "Card superseded");
    s.type("application/pdf").send(bytes);
  });
  app.get("/qr/:token", async (r, s) => {
    const row = await db.query(
      "SELECT 1 FROM card_view WHERE token=$1 AND object_key IS NOT NULL",
      [r.params.token],
    );
    s.json({ valid: !!row.rowCount });
  });
}
export async function allocateJob(c: Tx, j: Job) {
  await lock(c, j.exam);
  const roster = (
    await c.query("SELECT * FROM rosters WHERE exam=$1", [j.exam])
  ).rows[0];
  if (roster.allocated && !j.payload.cancel) return;
  if (j.payload.cancel)
    await c.query("UPDATE centres SET cancelled=true WHERE exam=$1 AND id=$2", [
      j.exam,
      j.payload.cancel,
    ]);
  const centres = (
    await c.query<Centre>(
      "SELECT * FROM centres WHERE exam=$1 AND NOT cancelled",
      [j.exam],
    )
  ).rows;
  const all = (
    await c.query<Candidate & { dob: string }>(
      "SELECT id,dob,preferences,applied,need FROM candidates WHERE exam=$1",
      [j.exam],
    )
  ).rows;
  check(all.length === roster.expected, 409, "Roster incomplete");
  const existing = (
    await c.query<Seat & { version: number }>(
      "SELECT id,centre,shift,seat,version FROM seats WHERE exam=$1",
      [j.exam],
    )
  ).rows;
  const fixed = existing.filter((x) => x.centre !== j.payload.cancel);
  const retained = new Set(fixed.map((x) => x.id));
  const old = new Map(existing.map((x) => [x.id, x]));
  const people = new Map(all.map((x) => [x.id, x]));
  const displaced = all.filter((x) => !retained.has(x.id));
  const plan = j.payload.cancel
    ? [1, 2, 3].flatMap((shift) =>
        allocate(
          displaced.filter((p) => old.get(p.id)?.shift === shift),
          centres.filter((s) => s.shift === shift),
          fixed,
        ),
      )
    : allocate(displaced, centres, fixed);
  for (let i = 0; i < plan.length; i += 1000) {
    const rows = plan
      .slice(i, i + 1000)
      .map((s) => ({
        ...s,
        dob: people.get(s.id)!.dob,
        version: (old.get(s.id)?.version || 0) + 1,
        token: randomUUID(),
      }));
    const data = JSON.stringify(rows);
    await c.query(
      `INSERT INTO seats(exam,id,centre,shift,seat,version,token) SELECT $1,r.* FROM jsonb_to_recordset($2) r(id text,centre text,shift int,seat int,version int,token text)
      ON CONFLICT(exam,id) DO UPDATE SET centre=excluded.centre,shift=excluded.shift,seat=excluded.seat,version=excluded.version,token=excluded.token,object_key=null`,
      [j.exam, data],
    );
    await c.query(
      `INSERT INTO jobs(lane,exam,job_key,payload,trace,priority) SELECT 'cards',$1,id||'/'||version,jsonb_build_object('id',id,'version',version),$3,$4 FROM jsonb_to_recordset($2) r(id text,version int) ON CONFLICT DO NOTHING`,
      [j.exam, data, j.trace, j.payload.cancel ? 10 : 0],
    );
    await emit(
      c,
      j.exam,
      "seats.assigned",
      { rows: rows.map(({ id, shift, dob }) => ({ id, shift, dob })) },
      j.trace,
    );
  }
  await c.query("UPDATE rosters SET allocated=true WHERE exam=$1", [j.exam]);
  await emit(c, j.exam, "seats.closed", { count: roster.expected }, j.trace);
}
// Photos are addressed by content hash. Bulk imports frequently share a placeholder.
let lastPhoto: {key:string; bytes:Buffer} | undefined;
async function cardPhoto(key:string){
  if(lastPhoto?.key===key) return lastPhoto.bytes;
  const bytes=await get(key);
  lastPhoto={key,bytes};
  return bytes;
}
export async function cardJob(c: Tx, j: Job) {
  const { id, version } = j.payload;
  const row = (
    await c.query(
      "SELECT s.*,a.photo FROM seats s JOIN candidates a USING(exam,id) WHERE exam=$1 AND id=$2 FOR UPDATE OF s",
      [j.exam, id],
    )
  ).rows[0];
  if (!row || row.version !== version || row.object_key) return;
  const doc = await PDFDocument.create();
  const page = doc.addPage([500, 330]),
    font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("ParikshaHub | Admit card", {
    x: 30,
    y: 285,
    size: 24,
    font,
    color: rgb(0.12, 0.22, 0.3),
  });
  const lines = [
    "Exam " + j.exam,
    "Candidate " + id,
    "Centre " + row.centre,
    "Shift " + row.shift + "     Seat " + row.seat,
    "Card revision " + version,
  ];
  lines.forEach((line, i) =>
    page.drawText(line, { x: 30, y: 238 - i * 32, size: 13, font }),
  );
  const pic = await doc.embedPng(await cardPhoto(row.photo));
  page.drawImage(pic, { x: 360, y: 177, ...pic.scaleToFit(90, 90) });
  const qr = await doc.embedPng(
    await QRCode.toBuffer(
      (process.env.PUBLIC_SEATING_URL || "http://localhost:4102") +
        "/qr/" +
        row.token,
      {scale:2},
    ),
  );
  page.drawImage(qr, { x: 345, y: 30, width: 110, height: 110 });
  const key = ["cards", j.exam, id, version + ".pdf"].join("/");
  await put(key, Buffer.from(await doc.save()), "application/pdf");
  await c.query("UPDATE seats SET object_key=$3 WHERE exam=$1 AND id=$2", [
    j.exam,
    id,
    key,
  ]);
  if (version > 1)
    await emit(c, j.exam, "card.reissued", { id, version }, j.trace);
}
