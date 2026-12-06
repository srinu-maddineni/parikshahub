import pg from "pg";
import { randomUUID, createHash } from "node:crypto";
import {
  S3Client,
  CreateBucketCommand,
  HeadBucketCommand,
  PutObjectCommand,
  GetObjectCommand,
} from "@aws-sdk/client-s3";
export type Tx = pg.PoolClient;
export const owner = process.env.OWNER || "registry";
export const db = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 12,
});
export const broker = new pg.Pool({
  connectionString: process.env.BROKER_URL,
  max: 3,
});
export async function transaction<T>(pool: pg.Pool, fn: (c: Tx) => Promise<T>) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const result = await fn(c);
    await c.query("COMMIT");
    return result;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
export const tx = <T>(fn: (c: Tx) => Promise<T>) => transaction(db, fn);
export async function lock(c: Tx, exam: string) {
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [exam]);
}
export const digest = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");
export const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));
export class Problem extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export function check(
  value: unknown,
  status: number,
  message: string,
): asserts value {
  if (!value) throw new Problem(status, message);
}
export async function emit(
  c: Tx,
  exam: string,
  kind: string,
  payload: unknown,
  trace: string,
) {
  await c.query(
    "INSERT INTO outbox(id,exam,kind,payload,trace) VALUES($1,$2,$3,$4,$5)",
    [randomUUID(), exam, kind, JSON.stringify(payload), trace],
  );
}
export async function enqueue(
  c: Tx,
  lane: string,
  exam: string,
  key: string,
  payload: unknown,
  trace: string,
  priority = 0,
) {
  await c.query(
    "INSERT INTO jobs(lane,exam,job_key,payload,trace,priority) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
    [lane, exam, key, JSON.stringify(payload), trace, priority],
  );
}
export const s3 = new S3Client({
  endpoint: process.env.S3_ENDPOINT,
  region: "us-east-1",
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY || "S3RVER",
    secretAccessKey: process.env.S3_SECRET_KEY || "S3RVER",
  },
  requestChecksumCalculation: "WHEN_REQUIRED",
  responseChecksumValidation: "WHEN_REQUIRED",
});
const Bucket = "exam-files";
export async function initBucket() {
  try {
    await s3.send(new HeadBucketCommand({ Bucket }));
  } catch {
    await s3.send(new CreateBucketCommand({ Bucket }));
  }
}
export async function put(Key: string, Body: Buffer, ContentType: string) {
  await s3.send(new PutObjectCommand({ Bucket, Key, Body, ContentType }));
}
export async function get(Key: string) {
  const r = await s3.send(new GetObjectCommand({ Bucket, Key }));
  return Buffer.from(await r.Body!.transformToByteArray());
}
