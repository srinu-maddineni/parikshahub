import { performance } from "node:perf_hooks";
import { api, login } from "./client.mjs";
const token = await login("candidate"),
  n = Number(process.env.REQUESTS || 1000);
for (const concurrency of (process.env.CONCURRENCY || "1,8,32,64")
  .split(",")
  .map(Number)) {
  const latency = [];
  let sent = 0,
    errors = 0;
  const begin = performance.now();
  async function client() {
    while (sent++ < n) {
      const t = performance.now();
      try {
        await api(
          "results",
          "/exams/demo/candidates/demo-001/result",
          "GET",
          undefined,
          token,
          200,
        );
      } catch {
        errors++;
      }
      latency.push(performance.now() - t);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, client));
  latency.sort((a, b) => a - b);
  const at = (p) =>
    Math.round(
      latency[Math.min(latency.length - 1, Math.floor(latency.length * p))] *
        100,
    ) / 100;
  console.log(
    JSON.stringify({
      requests: n,
      concurrency,
      errors,
      rps: Math.round((n * 1000) / (performance.now() - begin)),
      p50ms: at(0.5),
      p95ms: at(0.95),
      p99ms: at(0.99),
    }),
  );
  if (errors) process.exitCode = 1;
}
