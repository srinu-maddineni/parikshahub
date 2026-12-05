import { randomUUID, createHash } from "node:crypto";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
import { api, login, until, pause, rng } from "./client.mjs";
export async function fixture({
  exam = "test-" + randomUUID().slice(0, 12),
  seed = 42,
  size = 6,
  demo = false,
} = {}) {
  const admin = await login("admin"),
    hub = await login("hub"),
    rnd = rng(seed);
  const path = "/exams/" + exam;
  const call = (svc, route, method = "GET", body, expected, token = admin) =>
    api(svc, path + route, method, body, token, expected);
  const districts = size > 10000 ? 30 : 3;
  const people = Array.from({ length: size }, (_, i) => ({
    id: demo && i === 0 ? "demo-001" : "c" + String(i).padStart(7, "0"),
    dob:
      "199" +
      (i % 10) +
      "-01-" +
      String(1 + Math.floor(rnd() * 28)).padStart(2, "0"),
    preferences: [0, 1, 2].map((offset) => "d" + ((i + offset) % districts)),
    need: i % 13 === 0 ? "scribe" : i % 7 === 0 ? "ground" : "standard",
    waived: true,
  }));
  async function register(rows = people) {
    for (let i = 0; i < rows.length; i += 1000)
      await call("registry", "/applicants", "POST", {
        applicants: rows.slice(i, i + 1000),
      });
  }
  function centreList() {
    if (districts === 30)
      return Array.from({ length: 1350 }, (_, i) => ({
        id: "centre-" + Math.floor(i / 3),
        district: "d" + (Math.floor(i / 3) % 30),
        shift: 1 + (i % 3),
        capacity: Math.max(200, Math.ceil(size / 1350) + 2),
        ground: 280,
        scribe: 130,
      })).map((c) => ({
        ...c,
        ground: Math.min(c.capacity, c.ground),
        scribe: Math.min(c.capacity, c.scribe),
      }));
    const perDistrict = Math.ceil(size / 3),
      blocks = Math.ceil(perDistrict / 1200),
      items = [];
    for (let d = 0; d < 3; d++)
      for (let b = 0; b < blocks; b++) {
        const capacity = Math.min(1200, perDistrict - b * 1200);
        // Reserves exist at separate centres so a cancellation can always be rehearsed.
        for (const suffix of ["a", "z"])
          items.push({
            id: suffix + d + "-" + String(b).padStart(3, "0"),
            district: "d" + d,
            shift: d + 1,
            capacity,
            ground: Math.min(capacity, Math.ceil(capacity * 0.4) + 1),
            scribe: Math.min(capacity, Math.ceil(capacity * 0.2) + 1),
          });
      }
    return items;
  }
  async function allocate({
    crash,
    eventVersion = 1,
    alreadyRegistered = false,
    centres = centreList(),
  } = {}) {
    if (!alreadyRegistered) await register();
    await call("seating", "/centres", "PUT", { centres });
    if (crash) await call("seating", "/faults/cards", "POST", { after: crash });
    await call("registry", "/close", "POST", { eventVersion });
    await until(
      "roster delivery",
      async () =>
        (await call("seating", "/allocate", "POST", {}, [202, 409])).status ===
        202,
    );
    const seats = await allSeats();
    return seats;
  }
  async function allSeats() {
    return until("allocated seats", async () => {
      let after = "";
      const result = [];
      for (;;) {
        const rows = (await call("seating", "/seats?after=" + after)).data;
        result.push(...rows);
        if (rows.length < 1000) break;
        after = rows.at(-1).id;
      }
      return result.length === size && result;
    });
  }
  async function card(id) {
    return until("card " + id, async () => {
      const r = await call("seating", "/candidates/" + id + "/card");
      return r.status === 200 && r.data;
    });
  }
  async function attend(id, status = "present", seq = 1) {
    await until(
      "attendance manifest",
      async () =>
        (
          await call(
            "marking",
            "/attendance/" + id,
            "PUT",
            { status, seq },
            [204, 409],
            hub,
          )
        ).status === 204,
    );
  }
  function answerFor(i) {
    return Array.from({ length: 150 }, (_, q) =>
      q < 4
        ? ["A", "B", "C", "-"][(q + i) % 4]
        : q < 30 + ((i * 13) % 115)
          ? "A"
          : q % 3
            ? "B"
            : "-",
    ).join("");
  }
  async function image(answers) {
    const r = await api("sim", "/hub/generate", "POST", { answers }, hub);
    return Buffer.from(r.data.data, "base64");
  }
  async function upload(
    id,
    data,
    { interrupt = false, batch = "b-" + id, duplicates = false } = {},
  ) {
    const hash = createHash("sha256").update(data).digest("hex"),
      sheets = [{ id, hash, parts: 2 }];
    const half = Math.ceil(data.length / 2),
      parts = [data.subarray(0, half), data.subarray(half)];
    await call("marking", "/batches/" + batch, "PUT", { sheets }, 204, hub);
    const send = (i) =>
      call(
        "marking",
        "/uploads/" + id + "/parts/" + i,
        "PUT",
        { data: parts[i].toString("base64") },
        204,
        hub,
      );
    await send(0);
    if (interrupt) {
      assert.deepEqual(
        (await call("marking", "/uploads/" + id)).data.received,
        [0],
      );
      await pause(100);
    }
    if (duplicates) {
      await call(
        "marking",
        "/batches/retry-" + batch,
        "PUT",
        { sheets },
        204,
        hub,
      );
      await call("marking", "/batches/" + batch, "PUT", { sheets }, 204, hub);
      await Promise.all([send(0), send(0)]);
    }
    await send(1);
    if (duplicates) await send(1);
    return until("sheet ingestion", async () => {
      const x = (await call("marking", "/uploads/" + id)).data;
      return x.state !== "uploading" && x;
    });
  }
  function makePapers(final) {
    return Object.fromEntries(
      [1, 2, 3].map((shift) => [
        shift,
        Array.from({ length: 150 }, (_, q) =>
          final && q < 4 ? ["AC", "B", "D", "DROP"][q] : "A",
        ),
      ]),
    );
  }
  async function key(version = 1, final = false) {
    await call("marking", "/keys/" + version, "PUT", {
      papers: makePapers(final),
      final,
      reason: final
        ? "Expert panel changed three answers and dropped Q4"
        : "Provisional panel key",
    });
  }
  async function scored(version, count = size) {
    await until("scoring version " + version, async () =>
      (await call("marking", "/progress")).data.some(
        (x) => x.version === version && x.scored === count,
      ),
    );
  }
  async function fill() {
    for (const [i, p] of people.entries()) {
      await attend(p.id);
      await upload(p.id, await image(answerFor(i)));
    }
  }
  const before = "2035-01-01T09:59:00Z",
    opens = "2035-01-01T10:00:00Z";
  const setTime = (now) => call("results", "/clock", "PUT", { now });
  const request = (more = {}) => ({
    revision: 1,
    version: 2,
    opens: demo ? "2000-01-01T00:00:00Z" : opens,
    reason: "Final answer key",
    posts: [
      { department: "demo-dept", seats: Math.max(1, Math.floor(size / 2)) },
    ],
    ...more,
  });
  async function publish(more = {}) {
    await call("marking", "/releases", "POST", request(more), 202);
  }
  const lookup = (id = people[0].id, expected) =>
    call(
      "results",
      "/candidates/" + id + "/result",
      "GET",
      undefined,
      expected,
    );
  async function visible(rev = 1) {
    return until("published revision " + rev, async () => {
      const r = await lookup(people[0].id, [200, 404]);
      return r.data.revision === rev && r.data;
    });
  }
  async function lifecycle({ scoreCrash = false, prepareOnly = false } = {}) {
    const seats = await allocate();
    if (!demo) await setTime(before);
    await key();
    await fill();
    await scored(1);
    if (scoreCrash)
      await call("marking", "/faults/scores", "POST", {
        after: Math.max(1, Math.floor(size / 2)),
      });
    await key(2, true);
    await scored(2);
    await publish();
    if (!prepareOnly) {
      if (!demo) await setTime(opens);
      await visible();
    }
    return seats;
  }
  return {
    exam,
    people,
    admin,
    hub,
    rnd,
    call,
    register,
    centreList,
    allocate,
    allSeats,
    card,
    attend,
    image,
    upload,
    answerFor,
    makePapers,
    key,
    scored,
    fill,
    before,
    opens,
    setTime,
    request,
    publish,
    lookup,
    visible,
    lifecycle,
  };
}
export function ambiguous(bytes) {
  const p = PNG.sync.read(bytes);
  p.data.fill(0, 0, 3);
  p.data.fill(0, 4, 7);
  return PNG.sync.write(p);
}
