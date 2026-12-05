import assert from "node:assert/strict";
export const url = Object.fromEntries(
  ["registry", "seating", "marking", "results", "sim"].map((v, i) => [
    v,
    process.env[v.toUpperCase() + "_URL"] || "http://localhost:" + (4101 + i),
  ]),
);
export const pause = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(
  label,
  fn,
  timeout = Number(process.env.WAIT_MS || 90000),
) {
  const end = Date.now() + timeout;
  let last;
  do {
    last = await fn();
    if (last) return last;
    await pause(120);
  } while (Date.now() < end);
  throw Error("Timed out waiting for " + label + " after " + timeout + "ms");
}
export async function api(service, path, method = "GET", body, token, expect) {
  const res = await fetch(url[service] + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(45000),
  });
  const json = res.headers.get("content-type")?.includes("application/json");
  const data = json ? await res.json() : await res.text();
  if (expect !== undefined)
    assert.ok(
      [expect].flat().includes(res.status),
      service +
        " " +
        path +
        " expected " +
        expect +
        ", got " +
        res.status +
        " " +
        JSON.stringify(data).slice(0, 500),
    );
  else
    assert.ok(
      res.ok,
      service +
        " " +
        path +
        " returned " +
        res.status +
        " " +
        JSON.stringify(data).slice(0, 500),
    );
  return { status: res.status, data };
}
export async function login(role) {
  return (
    await api("registry", "/login", "POST", { role, password: "demo-" + role })
  ).data.token;
}
export function rng(seed) {
  let state = seed >>> 0;
  return () =>
    (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296;
}
