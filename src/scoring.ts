import { z } from "zod";
import { grade, papers, name } from "./domain.js";
import { allow, trace, sign, internal, type App } from "./http.js";
import { tx, db, lock, check, emit, enqueue, type Tx } from "./store.js";
import type { Job } from "./runtime.js";
// An override is a complete, documented substitution for a particular shift statistic.
const overrides = z.record(
  z.string().regex(/^[123]$/),
  z.object({
    mean: z.number().min(-37.5).max(150),
    sd: z.number().min(0).max(187.5),
  }),
);
const release = z
  .object({
    version: z.number().int().positive(),
    revision: z.number().int().positive(),
    opens: z.iso.datetime({ offset: true }),
    reason: z.string().trim().min(1).max(500),
    shifts: overrides.default({}),
    posts: z
      .array(z.object({ department: name, seats: z.number().int().positive() }))
      .max(40)
      .default([]),
  })
  .refine(
    (x) => new Set(x.posts.map((p) => p.department)).size === x.posts.length,
  );
export function scoring(app: App) {
  app.put("/exams/:exam/keys/:version", async (r, s) => {
    allow(r, "admin", "reviewer");
    const version = z.coerce.number().int().positive().parse(r.params.version);
    const key = z
      .object({
        papers,
        final: z.boolean(),
        reason: z.string().trim().min(1).max(500),
      })
      .parse(r.body);
    await tx(async (c) => {
      const exam = r.params.exam;
      await lock(c, exam);
      const old = (
        await c.query(
          "SELECT final=$3 AND papers=$4::jsonb AND reason=$5 AS same FROM keys WHERE exam=$1 AND version=$2",
          [exam, version, key.final, JSON.stringify(key.papers), key.reason],
        )
      ).rows[0];
      if (old) {
        check(old.same, 409, "Immutable key version");
        return;
      }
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
      const latest = (
        await c.query("SELECT last_release FROM rosters WHERE exam=$1", [exam])
      ).rows[0]?.last_release;
      if (latest) {
        const visible = await internal(
          process.env.RESULTS_URL + "/exams/" + exam + "/active-revision",
          "GET",
          undefined,
          trace(r),
        );
        check(
          visible.revision >= latest,
          409,
          "An announced release is awaiting publication",
        );
      }
      const lastKey = (
        await c.query(
          "SELECT coalesce(max(version),0) AS v FROM keys WHERE exam=$1",
          [exam],
        )
      ).rows[0].v;
      check(version === lastKey + 1, 409, "Key versions must be sequential");
      await c.query("INSERT INTO keys VALUES($1,$2,$3,$4,$5)", [
        exam,
        version,
        key.final,
        JSON.stringify(key.papers),
        key.reason,
      ]);
      await c.query(
        `INSERT INTO jobs(lane,exam,job_key,payload,trace)
        SELECT 'scores',$1,s.id||'/'||$2::int||'/'||a.attendance_seq,jsonb_build_object('id',s.id,'version',$2::int),$3
        FROM sheets s JOIN candidates a USING(exam,id) WHERE s.exam=$1 AND state='ready' AND attendance='present' ON CONFLICT DO NOTHING`,
        [exam, version, trace(r)],
      );
      await emit(
        c,
        exam,
        "key.versioned",
        { version, final: key.final, reason: key.reason },
        trace(r),
      );
    });
    s.sendStatus(204);
  });
  app.get("/exams/:exam/progress", async (r, s) => {
    allow(r, "admin", "reviewer");
    const data = (
      await db.query(
        "SELECT version,count(*)::int AS scored FROM scores WHERE exam=$1 GROUP BY version ORDER BY version",
        [r.params.exam],
      )
    ).rows;
    s.json(data);
  });
  app.post("/exams/:exam/releases", async (r, s) => {
    allow(r, "admin");
    const req = release.parse(r.body);
    await tx(async (c) => {
      await lock(c, r.params.exam);
      const exists = (
        await c.query(
          "SELECT payload=$3::jsonb AS same FROM jobs WHERE exam=$1 AND lane='publisher' AND job_key=$2",
          [r.params.exam, String(req.revision), JSON.stringify(req)],
        )
      ).rows[0];
      if (exists) {
        check(
          exists.same,
          409,
          "Revision already requested with different data",
        );
        return;
      }
      await ready(c, r.params.exam, req);
      await enqueue(
        c,
        "publisher",
        r.params.exam,
        String(req.revision),
        req,
        trace(r),
      );
    });
    s.sendStatus(202);
  });
}
async function ready(c: Tx, exam: string, req: z.infer<typeof release>) {
  const roster = (await c.query("SELECT * FROM rosters WHERE exam=$1", [exam]))
    .rows[0];
  check(
    roster && req.revision === roster.last_release + 1,
    409,
    "Roster missing or revision out of order",
  );
  const latest = (
    await c.query(
      "SELECT * FROM keys WHERE exam=$1 ORDER BY version DESC LIMIT 1",
      [exam],
    )
  ).rows[0];
  check(
    latest?.final && latest.version === req.version,
    409,
    "Latest final three-shift key required",
  );
  const last = (
    await c.query(
      "SELECT opens FROM releases WHERE exam=$1 ORDER BY revision DESC LIMIT 1",
      [exam],
    )
  ).rows[0];
  check(
    !last || new Date(req.opens) > last.opens,
    409,
    "Correction must follow previous release",
  );
  const counts = (
    await c.query(
      `SELECT count(*)::int AS n,count(*) FILTER(WHERE attendance='present')::int AS present,
    count(*) FILTER(WHERE attendance IS NULL OR (attendance='absent' AND s.id IS NOT NULL) OR
    (attendance='present' AND (s.state IS DISTINCT FROM 'ready' OR m.id IS NULL)))::int AS unresolved
    FROM candidates a LEFT JOIN sheets s USING(exam,id) LEFT JOIN scores m ON m.exam=a.exam AND m.id=a.id AND m.version=$2 WHERE a.exam=$1`,
      [exam, req.version],
    )
  ).rows[0];
  check(
    counts.n === roster.expected && counts.present > 0 && !counts.unresolved,
    409,
    "Unresolved attendance, reviews, scans or final scores",
  );
  // Candidate explanations include provisional versions, even when scoring jobs finished out of order.
  const incomplete = (
    await c.query(
      `SELECT 1 FROM keys k WHERE k.exam=$1 AND (SELECT count(*) FROM scores s WHERE s.exam=k.exam AND s.version=k.version)<>$2 LIMIT 1`,
      [exam, counts.present],
    )
  ).rowCount;
  check(!incomplete, 409, "Prior key history is still scoring");
  return counts.present as number;
}
export async function scoreJob(c: Tx, j: Job) {
  const { id, version } = j.payload;
  const row = (
    await c.query(
      `SELECT s.hash,s.answers,k.papers,a.shift FROM candidates a JOIN sheets s USING(exam,id) JOIN keys k USING(exam)
    WHERE a.exam=$1 AND a.id=$2 AND k.version=$3 AND s.state='ready' AND a.attendance='present' FOR SHARE OF a,s`,
      [j.exam, id, version],
    )
  ).rows[0];
  if (!row) return;
  const g = grade(row.answers, row.papers[row.shift]);
  await c.query(
    "INSERT INTO scores VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING",
    [
      j.exam,
      id,
      version,
      row.hash,
      g.quarters,
      g.wrong,
      JSON.stringify(g.points),
    ],
  );
}
export async function publishJob(c: Tx, j: Job) {
  const req = release.parse(j.payload);
  await lock(c, j.exam);
  const count = await ready(c, j.exam, req);
  const parameters = {
    algorithm: "population-z-v1",
    decimals: 2,
    zeroVariance: "overall mean",
    overrides: req.shifts,
    posts: req.posts,
  };
  await c.query(
    `CREATE TEMP TABLE snapshot ON COMMIT DROP AS
   WITH raw AS (SELECT s.*,a.shift,a.dob,s.quarters::numeric/4 AS raw FROM scores s JOIN candidates a USING(exam,id) WHERE s.exam=$1 AND s.version=$2),
   stats AS (SELECT *,avg(raw) OVER(PARTITION BY shift) AS sm,stddev_pop(raw) OVER(PARTITION BY shift) AS ss,avg(raw) OVER() AS om,stddev_pop(raw) OVER() AS os FROM raw),
   adjusted AS (SELECT *,coalesce(($3::jsonb->(shift::text)->>'mean')::numeric,sm) AS used_mean,coalesce(($3::jsonb->(shift::text)->>'sd')::numeric,ss) AS used_sd FROM stats),
   norm AS (SELECT *,round(CASE WHEN used_sd=0 THEN om ELSE (raw-used_mean)/used_sd*os+om END,2) AS normalised FROM adjusted)
   SELECT *,row_number() OVER(ORDER BY normalised DESC,wrong,dob,id COLLATE "C")::int AS rank FROM norm`,
    [j.exam, req.version, JSON.stringify(req.shifts)],
  );
  await c.query("CREATE UNIQUE INDEX ON snapshot(id)");
  const stats = (
    await c.query(
      "SELECT DISTINCT shift,used_mean::float8 AS mean,used_sd::float8 AS sd,om::float8 AS overall_mean,os::float8 AS overall_sd FROM snapshot ORDER BY shift",
    )
  ).rows;
  const stored = { ...parameters, stats };
  await c.query("INSERT INTO releases VALUES($1,$2,$3,$4,$5,$6)", [
    j.exam,
    req.revision,
    req.version,
    req.opens,
    req.reason,
    JSON.stringify(stored),
  ]);
  let last = "";
  for (;;) {
    const rows = (
      await c.query(
        `SELECT m.*,s.answers,k.papers->(m.shift::text) AS key,k.reason AS key_reason,
    prior.version AS prior_version,prior.quarters AS prior_quarters,prior.points AS prior_points,pk.papers->(m.shift::text) AS prior_key
    FROM snapshot m JOIN sheets s USING(exam,id) JOIN keys k ON k.exam=m.exam AND k.version=m.version
    LEFT JOIN scores prior ON prior.exam=m.exam AND prior.id=m.id AND prior.version=m.version-1
    LEFT JOIN keys pk ON pk.exam=prior.exam AND pk.version=prior.version WHERE m.id>$1 ORDER BY m.id LIMIT 500`,
        [last],
      )
    ).rows;
    if (!rows.length) break;
    const batch = rows.map((row) => {
      let cutoff = 0;
      const department =
        req.posts.find((p) => (cutoff += p.seats) >= row.rank)?.department ||
        null;
      const changes = row.prior_key
        ? row.key.flatMap((k: string, i: number) =>
            row.prior_key[i] === k
              ? []
              : [
                  {
                    question: i + 1,
                    answer: row.answers[i],
                    before: row.prior_key[i],
                    after: k,
                    delta: (row.points[i] - row.prior_points[i]) / 4,
                  },
                ],
          )
        : [];
      return {
        id: row.id,
        shift: row.shift,
        rank: row.rank,
        raw: Number(row.raw),
        normalised: Number(row.normalised),
        wrong: row.wrong,
        sheetHash: row.hash,
        keyVersion: req.version,
        normalisationVersion: req.revision,
        keyReason: row.key_reason,
        previousRaw: row.prior_version ? row.prior_quarters / 4 : null,
        changes,
        department,
        selectionToken: department
          ? sign([j.exam, req.revision, row.id, department].join("/"))
          : null,
      };
    });
    await emit(
      c,
      j.exam,
      "result.batch",
      { revision: req.revision, rows: batch },
      j.trace,
    );
    last = rows.at(-1)!.id;
  }
  await emit(
    c,
    j.exam,
    "result.sealed",
    {
      revision: req.revision,
      opens: req.opens,
      count,
      reason: req.reason,
      params: stored,
    },
    j.trace,
  );
  await c.query("UPDATE rosters SET last_release=$2 WHERE exam=$1", [
    j.exam,
    req.revision,
  ]);
}
