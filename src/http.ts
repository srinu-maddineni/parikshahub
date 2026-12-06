import express from "express";
import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { name } from "./domain.js";
import { check, Problem, db, owner } from "./store.js";
let signingKey: string | undefined;
const secret = () =>
  (signingKey ??=
    process.env.SIGNING_SECRET || readFileSync("/app/keys/signing", "utf8"));
export function sign(value: string) {
  return createHmac("sha256", secret()).update(value).digest("base64url");
}
export function equal(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export function token(role: string, exam = "", id = "") {
  const data = Buffer.from(JSON.stringify({ role, exam, id })).toString(
    "base64url",
  );
  return data + "." + sign(data);
}
export function identity(r: express.Request) {
  const [data = "", mac = ""] = (r.get("Authorization") || "")
    .replace(/^Bearer /, "")
    .split(".");
  check(equal(sign(data), mac), 401, "Valid bearer token required");
  return JSON.parse(Buffer.from(data, "base64url").toString()) as {
    role: string;
    exam: string;
    id: string;
  };
}
export type Request = express.Request;
export type App = express.Express;
export function allow(r: Request, ...roles: string[]) {
  const who = identity(r);
  check(roles.includes(who.role), 403, "Role denied");
  return who;
}
export function personal(r: Request) {
  const who = allow(r, "admin", "candidate");
  check(
    who.role === "admin" ||
      (who.exam === r.params.exam && who.id === r.params.id),
    403,
    "Candidate access denied",
  );
}
export const trace = (r: Request) => String(r.res!.locals.trace);
export function base() {
  const app = express();
  app.disable("x-powered-by");
  app.use((r, s, n) => {
    s.locals.trace = r.get("X-Trace-Id")?.slice(0, 128) || randomUUID();
    s.set({ "X-Trace-Id": s.locals.trace, "Cache-Control": "no-store" });
    n();
  });
  app.use(express.json({ limit: "3mb" }));
  app.param("exam", (r, _s, n, v) => {
    name.parse(v);
    n();
  });
  app.param("id", (r, _s, n, v) => {
    name.parse(v);
    n();
  });
  app.get("/health", async (_r, s) => {
    await db.query("SELECT 1");
    s.json({ service: owner, status: "ok" });
  });
  app.get("/exams/:exam/jobs", async (r, s) => {
    allow(r, "admin");
    const rows = await db.query(
      "SELECT lane,state,count(*)::int AS count,min(error) AS error FROM jobs WHERE exam=$1 GROUP BY lane,state",
      [r.params.exam],
    );
    s.json(rows.rows);
  });
  return app;
}
export function errors(app: App) {
  app.use(
    (e: any, _r: Request, s: express.Response, _n: express.NextFunction) => {
      const bad = e instanceof z.ZodError;
      const status = bad
        ? 400
        : e instanceof Problem
          ? e.status
          : e.code === "23505"
            ? 409
            : e.type === "entity.too.large"
              ? 413
              : e.type === "entity.parse.failed"
                ? 400
                : 500;
      if (status === 500) console.error(s.locals.trace, e);
      s.status(status).json({
        error: bad
          ? e.issues.map((i) => i.path.join(".") + " " + i.message).join(", ")
          : status === 500
            ? "Internal error"
            : e.message,
        trace: s.locals.trace,
      });
    },
  );
}
export async function internal(
  url: string,
  method: string,
  payload: unknown,
  traceId: string,
) {
  const r = await fetch(url, {
    method,
    headers: {
      Authorization: "Bearer " + token("internal"),
      "Content-Type": "application/json",
      "X-Trace-Id": traceId,
    },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Problem(502, "Simulator returned " + r.status);
  return r.status === 204 ? null : (r.json() as Promise<any>);
}
