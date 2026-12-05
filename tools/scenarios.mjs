import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { fixture, ambiguous } from "./fixture.mjs";
import { api, until } from "./client.mjs";
const scenarios = {};
const digits = (s) => s.map((p) => p.id);
const exampleSize = Number(process.env.SCENARIO_SIZE || 6);
const seed = Number(process.env.SEED || 42);
const pdf = async (f, id) =>
  api(
    "seating",
    "/exams/" + f.exam + "/candidates/" + id + "/card.pdf",
    "GET",
    undefined,
    f.admin,
    200,
  );
const qr = async (path) => (await api("seating", path)).data.valid;
const deliveries = async (f) => (await f.call("results", "/deliveries")).data;
scenarios[1] = async (f) => {
  const p = { ...f.people[0], waived: false };
  await f.register([p]);
  const ref = [f.exam, p.id, "fee"].join(".");
  await f.call("sim", "/options", "PUT", { timeout: true, queryPending: true });
  const pay = () =>
    f.call("registry", "/candidates/" + p.id + "/pay", "POST", {}, 502);
  await Promise.all([pay(), pay()]);
  await f.call("registry", "/close", "POST", {}, 409);
  const reconcile = () =>
    f.call("registry", "/candidates/" + p.id + "/reconcile", "POST", {});
  assert.equal((await reconcile()).data.status, "pending");
  const replay = () =>
    api("sim", "/gateway/" + ref + "/replay", "POST", {}, f.admin);
  await replay();
  await Promise.all([replay(), reconcile(), replay()]);
  assert.equal(
    (await f.call("registry", "/candidates/" + p.id + "/fee")).data.fee,
    "paid",
  );
  assert.deepEqual(
    (await api("sim", "/gateway/" + ref, "GET", undefined, f.admin)).data
      .ledger,
    [{ kind: "charge", amount: 50000 }],
  );
  await until(
    "one settlement",
    async () =>
      (await f.call("registry", "/events")).data.filter(
        (e) => e.kind === "payment.settled",
      ).length === 1,
  );
};
function seatChecks(f, seats) {
  assert.equal(seats.length, f.people.length);
  assert.equal(new Set(digits(seats)).size, seats.length);
  assert.equal(
    new Set(seats.map((s) => [s.centre, s.shift, s.seat].join("/"))).size,
    seats.length,
  );
  const centres = new Map(f.centreList().map((c) => [c.id + "/" + c.shift, c]));
  const people = new Map(f.people.map((p) => [p.id, p]));
  for (const s of seats) {
    const c = centres.get(s.centre + "/" + s.shift),
      p = people.get(s.id);
    assert.ok(s.seat >= 1 && s.seat <= c.capacity);
    assert.ok(p.preferences.includes(c.district));
    if (p.need === "ground") assert.ok(s.seat <= c.ground);
    if (p.need === "scribe") assert.ok(s.seat <= c.scribe);
  }
}
scenarios[2] = async (f) => {
  const first = await f.allocate();
  seatChecks(f, first);
  await f.call("seating", "/allocate", "POST", {});
  assert.deepEqual(await f.allSeats(), first);
  // Recompute on a separate exam with the same application order, capacity and preferences.
  const twin = await fixture({ seed, size: f.people.length });
  assert.deepEqual(await twin.allocate(), first);
};
scenarios[3] = async (f) => {
  const first = await f.allocate();
  const bad = first[0].centre;
  const old = new Map();
  for (const s of first) old.set(s.id, await f.card(s.id));
  await f.call("seating", "/centres/" + bad + "/cancel", "POST", {});
  await until(
    "cancelled centre vacated",
    async () => !(await f.allSeats()).some((s) => s.centre === bad),
  );
  for (const s of first) {
    const prev = old.get(s.id),
      next = await f.card(s.id);
    assert.equal(await qr(prev.qr), s.centre !== bad);
    if (s.centre === bad) {
      assert.notEqual(next.centre, bad);
      assert.equal(next.version, 2);
      assert.equal(await qr(next.qr), true);
    } else assert.deepEqual(next, prev);
  }
  const moved = first.filter((s) => s.centre === bad).length;
  await until(
    "one confirmed notice per moved candidate",
    async () =>
      (await deliveries(f)).filter(
        (d) => d.notice === "card/2" && d.state === "delivered",
      ).length === moved,
  );
};
scenarios[4] = async (f) => {
  const seats = await f.allocate({
    crash: Math.max(1, Math.floor(f.people.length / 2)),
  });
  for (const s of seats) {
    const card = await f.card(s.id);
    assert.equal(card.version, 1);
    assert.ok((await pdf(f, s.id)).data.startsWith("%PDF-"));
    assert.equal(await qr(card.qr), true);
  }
  assert.equal((await f.call("seating", "/faults/cards")).data.fired, 1);
  const jobs = (await f.call("seating", "/jobs")).data;
  assert.equal(
    jobs.find((j) => j.lane === "cards" && j.state === "done").count,
    seats.length,
  );
};
scenarios[5] = async (f) => {
  const seats = await f.allocate();
  const id = seats[0].id,
    prev = await f.card(id),
    other = await f.card(seats[1].id);
  const photo = (await f.image(f.answerFor(0))).toString("base64");
  await f.call("seating", "/candidates/" + id + "/photo", "PUT", { photo });
  assert.equal(await qr(prev.qr), false);
  const current = await f.card(id);
  assert.equal(current.version, 2);
  assert.deepEqual(await f.card(seats[1].id), other);
  await f.call("seating", "/rebuild-cards", "POST", {}, 204);
  assert.deepEqual(await f.card(id), current);
  assert.equal(await qr(prev.qr), false);
};
scenarios[6] = async (f) => {
  const pending = await f.call(
    "seating",
    "/candidates/" + f.people[0].id + "/card",
  );
  assert.equal(pending.status, 202);
  await f.allocate();
  const replies = await Promise.all(
    Array.from({ length: 100 }, (_, i) =>
      f.call(
        "seating",
        "/candidates/" + f.people[i % f.people.length].id + "/card",
      ),
    ),
  );
  assert.ok(replies.every((r) => [200, 202].includes(r.status)));
  for (const p of f.people) await f.card(p.id);
};
scenarios[7] = async (f) => {
  await f.allocate();
  const id = f.people[0].id;
  await f.attend(id);
  const bytes = await f.image(f.answerFor(0));
  const transfer = { id, batch: "hub-a", answers: f.answerFor(0) };
  await f.call(
    "sim",
    "/hub/upload",
    "POST",
    { ...transfer, breakAfterFirst: true },
    202,
    f.hub,
  );
  assert.deepEqual((await f.call("marking", "/uploads/" + id)).data.received, [
    0,
  ]);
  await f.call("sim", "/hub/upload", "POST", transfer, 200, f.hub);
  await Promise.all(
    [1, 2].map(() =>
      f.call(
        "sim",
        "/hub/upload",
        "POST",
        { ...transfer, batch: "hub-b" },
        200,
        f.hub,
      ),
    ),
  );
  const sheet = await f.upload(id, bytes, { duplicates: true });
  assert.equal(sheet.state, "ready");
  assert.deepEqual(sheet.received, [0, 1]);
  assert.equal(sheet.hash, createHash("sha256").update(bytes).digest("hex"));
  await f.call(
    "marking",
    "/uploads/" + id + "/parts/0",
    "PUT",
    { data: "YQ==" },
    409,
  );
  await f.key(1, true);
  await f.scored(1, 1);
};
scenarios[8] = async (f) => {
  await f.allocate();
  await f.key(1, true);
  for (const [i, p] of f.people.entries()) {
    await f.attend(p.id);
    const bytes = await f.image(f.answerFor(i));
    await f.upload(p.id, i === 0 ? ambiguous(bytes) : bytes);
  }
  await f.scored(1, f.people.length - 1);
  const flagged = (await f.call("marking", "/review")).data;
  assert.equal(flagged.length, 1);
  await f.call("marking", "/releases", "POST", f.request({ version: 1 }), 409);
  await f.call("marking", "/review/" + flagged[0].id, "PUT", {
    answers: f.answerFor(0),
  });
  await f.scored(1);
  await f.publish({ version: 1 });
};
scenarios[9] = async (f) => {
  await f.register();
  for (const [i, p] of f.people.entries()) {
    const b = {
      shift: 1,
      question: (i % 150) + 1,
      reason: "Two valid options",
    };
    const file = () =>
      f.call("registry", "/candidates/" + p.id + "/objections", "POST", b);
    const ref = (await file()).data.ref;
    await file();
    const decide = () =>
      f.call("registry", "/objections/" + ref + "/decide", "POST", {
        upheld: true,
      });
    await Promise.all([decide(), decide()]);
    const payment = await until("one objection refund", async () => {
      const row = (
        await api("sim", "/gateway/" + ref, "GET", undefined, f.admin)
      ).data;
      return row.refunded && row;
    });
    assert.deepEqual(payment.ledger, [
      { kind: "charge", amount: 10000 },
      { kind: "refund", amount: 10000 },
    ]);
  }
};
function expected(f, seats) {
  const byId = new Map(seats.map((s) => [s.id, s]));
  const rows = f.people.map((p, i) => {
    const shift = byId.get(p.id).shift,
      ans = f.answerFor(i),
      paper = f.makePapers(true)[shift];
    const pts = [...ans].map((a, i) =>
      paper[i] === "DROP"
        ? 1
        : a === "-"
          ? 0
          : paper[i].includes(a)
            ? 1
            : -0.25,
    );
    return {
      id: p.id,
      dob: p.dob,
      shift,
      raw: pts.reduce((a, b) => a + b, 0),
      wrong: pts.filter((v) => v < 0).length,
    };
  });
  const stats = (rr) => {
    const mean = rr.reduce((n, r) => n + r.raw, 0) / rr.length;
    return [
      mean,
      Math.sqrt(rr.reduce((n, r) => n + (r.raw - mean) ** 2, 0) / rr.length),
    ];
  };
  const [mean, sd] = stats(rows);
  for (const r of rows) {
    const [sm, ss] = stats(rows.filter((a) => a.shift === r.shift));
    r.normalised = Number(
      (ss ? ((r.raw - sm) / ss) * sd + mean : mean).toFixed(2),
    );
  }
  return rows.sort(
    (a, b) =>
      b.normalised - a.normalised ||
      a.wrong - b.wrong ||
      a.dob.localeCompare(b.dob) ||
      a.id.localeCompare(b.id),
  );
}
scenarios[10] = async (f) => {
  const seats = await f.lifecycle();
  const ranked = expected(f, seats);
  for (const [i, r] of ranked.entries()) {
    const result = (await f.lookup(r.id)).data;
    for (const k of ["raw", "wrong", "normalised"])
      assert.equal(result[k], r[k]);
    assert.equal(result.rank, i + 1);
    assert.equal(result.keyVersion, 2);
    assert.equal(result.changes.length, 4);
    assert.equal(
      result.raw - result.previousRaw,
      result.changes.reduce((a, c) => a + c.delta, 0),
    );
    assert.match(result.sheetHash, /^[a-f0-9]{64}$/);
  }
  const token = (
    await f.call(
      "registry",
      "/candidates/" + f.people[0].id + "/token",
      "POST",
      {},
    )
  ).data.token;
  for (const [service, suffix] of [
    ["results", "result"],
    ["results", "history"],
    ["seating", "card.pdf"],
    ["marking", "sheet.png"],
  ])
    await f.call(
      service,
      "/candidates/" + f.people[1].id + "/" + suffix,
      "GET",
      undefined,
      403,
      token,
    );
};
scenarios[11] = async (f) => {
  await f.lifecycle({ scoreCrash: true });
  assert.equal((await f.call("marking", "/faults/scores")).data.fired, 1);
  await f.scored(2);
};
scenarios[12] = async (f) => {
  await f.lifecycle({ prepareOnly: true });
  await until("sealed read model", async () =>
    (await f.call("results", "/jobs")).data.some((j) => j.lane === "delivery"),
  );
  for (const p of f.people) await f.lookup(p.id, 404);
  await f.setTime(f.opens);
  for (const p of f.people) await f.lookup(p.id, 200);
};
scenarios[13] = async (f) => {
  await f.call("sim", "/options", "PUT", {
    smsDropPercent: 100,
    waDelaySeconds: 1,
  });
  await f.lifecycle();
  const list = await until("fallback receipts", async () => {
    const list = await deliveries(f);
    return (
      list.filter((x) => x.channel === "whatsapp" && x.state === "delivered")
        .length === f.people.length && list
    );
  });
  assert.equal(
    list.filter((x) => x.channel === "sms" && x.state === "unconfirmed").length,
    f.people.length,
  );
  assert.equal(
    new Set(list.map((x) => [x.notice, x.id, x.channel].join("/"))).size,
    list.length,
  );
};
scenarios[14] = async (f) => {
  await f.lifecycle();
  const prev = (await f.call("results", "/departments/demo-dept")).data;
  assert.ok(prev.length);
  await until("first department notice", async () =>
    (await deliveries(f)).some(
      (d) => d.channel === "department" && d.notice === "result/1",
    ),
  );
  await f.call("sim", "/options", "PUT", { departmentDown: true });
  const opens = "2035-01-02T10:00:00Z";
  await f.publish({
    revision: 2,
    opens,
    shifts: { 1: { mean: -37.5, sd: 1 } },
    reason: "Correct shift one reference statistics",
  });
  await f.setTime(opens);
  await f.visible(2);
  assert.equal(
    (await f.call("results", "/selections/" + prev[0].token)).data.valid,
    false,
  );
  const hist = (
    await f.call("results", "/candidates/" + f.people[0].id + "/history")
  ).data;
  assert.equal(hist.length, 2);
  assert.notEqual(hist[0].data.normalised, hist[1].data.normalised);
  await until("department rejected revision two", async () =>
    (await f.call("sim", "/outages")).data.some(
      (r) => r.revision === 2 && r.attempts > 0,
    ),
  );
  await f.call("sim", "/options", "PUT", { departmentDown: false });
  await until("retried department notification", async () =>
    (await deliveries(f)).some(
      (d) => d.channel === "department" && d.notice === "result/2",
    ),
  );
};
scenarios[15] = async (f) => {
  await f.allocate();
  await f.key(1, true);
  const id = f.people[0].id;
  await f.attend(id, "absent", 8);
  await f.attend(id, "present", 3);
  const sheet = await f.upload(id, await f.image(f.answerFor(0)));
  assert.equal(sheet.flag, "absent_sheet");
  assert.equal((await f.call("marking", "/progress")).data.length, 0);
  await f.call("marking", "/releases", "POST", f.request({ version: 1 }), 409);
  await f.attend(id, "present", 9);
  await f.scored(1, 1);
};
scenarios[16] = async (f) => {
  await f.allocate();
  await f.key(1, true);
  for (const [i, p] of f.people.slice(0, 2).entries()) {
    await f.attend(p.id);
    await f.upload(
      p.id,
      i === 0 ? Buffer.from("broken image") : await f.image(f.answerFor(i)),
    );
  }
  await f.scored(1, 1);
  assert.equal((await f.call("marking", "/review")).data[0].state, "corrupt");
  await until("operator alert event", async () =>
    (await f.call("marking", "/events")).data.some(
      (e) => e.kind === "sheet.flagged",
    ),
  );
};
scenarios[17] = async (f) => {
  const peer = await fixture({ size: f.people.length, seed });
  const [a, b] = await Promise.all([
    f.allocate({ eventVersion: 1 }),
    peer.allocate({ eventVersion: 2 }),
  ]);
  assert.deepEqual(a, b);
  for (const [i, ctx] of [f, peer].entries())
    assert.ok(
      (await ctx.call("seating", "/events")).data.some(
        (e) => e.kind === "roster.batch" && e.version === i + 1,
      ),
    );
};
scenarios[18] = async (f) => {
  await f.lifecycle();
  const history = () =>
    Promise.all(
      f.people.map((p) =>
        f
          .call("results", "/candidates/" + p.id + "/history")
          .then((r) => r.data),
      ),
    );
  const before = await history();
  await f.call("results", "/rebuild", "POST", {});
  assert.deepEqual(await history(), before);
};

const select = process.argv[2] || "all";
const ids =
  select === "all"
    ? Object.keys(scenarios)
    : select === "baseline"
      ? ["1", "2", "4", "7", "10"]
      : select.split(",");
for (const id of ids) {
  assert.ok(scenarios[id], "Unknown scenario " + id);
  const f = await fixture({
    exam: "s" + id + "-" + randomUUID().slice(0, 12),
    seed,
    size: exampleSize,
  });
  const start = performance.now();
  console.log("RUN", id, f.exam, "seed", seed);
  await scenarios[id](f);
  console.log(
    "PASS",
    id,
    ((performance.now() - start) / 1000).toFixed(2) + "s",
  );
}
