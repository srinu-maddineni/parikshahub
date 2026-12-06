import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { api, until } from "./client.mjs";
import { fixture } from "./fixture.mjs";

const f = await fixture({
  exam: "recovery-" + randomUUID().slice(0, 12),
  size: 3,
});
await api("registry", "/exams/" + f.exam, "PUT", {}, f.admin, 204);
const { waived, ...info } = f.people[0];
const password = randomUUID();
const register = (body) =>
  api(
    "registry",
    "/exams/" + f.exam + "/register",
    "POST",
    body,
    undefined,
    [201, 400, 409],
  );
assert.equal((await register({ ...info, password, waived: true })).status, 400);
const attempts = await Promise.all([
  register({ ...info, password }),
  register({ ...info, password }),
]);
assert.deepEqual(attempts.map((r) => r.status).sort(), [201, 409]);
const login = { role: "candidate", exam: f.exam, id: info.id, password };
await api(
  "registry",
  "/login",
  "POST",
  { ...login, password: randomUUID() },
  undefined,
  401,
);
const candidate = (await api("registry", "/login", "POST", login)).data.token;
const personal = "/candidates/" + info.id;
assert.equal(
  (
    await f.call(
      "registry",
      personal + "/fee",
      "GET",
      undefined,
      200,
      candidate,
    )
  ).data.fee,
  "pending",
);
await f.call(
  "registry",
  "/candidates/" + f.people[1].id + "/fee",
  "GET",
  undefined,
  403,
  candidate,
);
await f.call("registry", personal + "/waiver", "PUT", {}, 204);
await f.register(f.people.slice(1));
await f.allocate({ alreadyRegistered: true });
await f.call("sim", "/options", "PUT", { callbackCopies: 0 });
const { ref } = (
  await f.call(
    "registry",
    personal + "/objections",
    "POST",
    { shift: 1, question: 3, reason: "Review" },
    200,
    candidate,
  )
).data;
await f.call(
  "registry",
  personal + "/reconcile",
  "POST",
  { ref },
  200,
  candidate,
);
await f.call("registry", "/objections/" + ref + "/decide", "POST", {
  upheld: true,
});
await until("exactly one refund", async () => {
  const ledger = (
    await api("sim", "/gateway/" + ref, "GET", undefined, f.admin)
  ).data.ledger;
  return ledger.length === 2 && ledger[1].kind === "refund";
});
await f.setTime(f.before);
await f.key(1, true);
await f.attend(info.id);
const bad = await f.upload(info.id, Buffer.from("damaged original"));
assert.equal(bad.state, "corrupt");
const data = (await f.image(f.answerFor(0))).toString("base64");
const replacement = { previousHash: bad.hash, data };
for (let i = 0; i < 2; i++)
  await f.call(
    "marking",
    "/review/" + info.id + "/rescan",
    "PUT",
    replacement,
    204,
  );
await f.scored(1, 1);
for (const p of f.people.slice(1)) await f.attend(p.id, "absent");
await f.publish({ version: 1, posts: [{ department: "education", seats: 1 }] });
await until("staged revision", async () =>
  (await f.call("results", "/jobs")).data.some((j) => j.lane === "delivery"),
);
const nextKey = {
  papers: f.makePapers(false),
  reason: "Second review",
  final: true,
};
await f.call("marking", "/keys/2", "PUT", nextKey, 409);
await f.setTime(f.opens);
await f.visible();
await f.call("marking", "/keys/2", "PUT", nextKey, 204);
const dept = (
  await f.call("registry", "/departments/education/token", "POST", {})
).data.token;
assert.equal(
  (
    await f.call(
      "results",
      "/departments/education",
      "GET",
      undefined,
      200,
      dept,
    )
  ).data.length,
  1,
);
await f.call("results", "/departments/demo-dept", "GET", undefined, 403, dept);
console.log(
  "PASS individual signup and login, scoped access, waiver, lost payment callback, rescan and publication",
);
