import { test } from "node:test";
import assert from "node:assert/strict";
import { allocate, grade, readSheet, sheetImage } from "../dist/domain.js";
import { rng } from "../tools/client.mjs";
test("a compatible alternate district keeps scarce seats available", () => {
  const candidates = Array.from({ length: 400 }, (_, i) => ({
    id: "c" + i,
    applied: i,
    need: "standard",
    preferences: i < 200 ? ["A", "B", "C"] : ["A", "C", "D"],
  }));
  const centres = ["A", "B"].map((id) => ({
    id,
    district: id,
    capacity: 200,
    ground: 0,
    scribe: 0,
    shift: 1,
  }));
  const rows = allocate(candidates, centres);
  assert.deepEqual(
    rows,
    allocate([...candidates].reverse(), [...centres].reverse()),
  );
  assert.equal(new Set(rows.map((s) => s.centre + "/" + s.seat)).size, 400);
  for (const s of rows)
    assert.equal(s.centre, Number(s.id.slice(1)) < 200 ? "B" : "A");
});
test("raw marks preserve quarter points, multiple answers, blanks and dropped questions", () => {
  const key = Array(150).fill("A");
  key[0] = "BC";
  key[1] = "DROP";
  const g = grade("C-DB" + "-".repeat(146), key);
  assert.equal(g.quarters, 6);
  assert.equal(g.wrong, 2);
  assert.deepEqual(g.points.slice(0, 4), [4, 4, -1, -1]);
});
test("synthetic OMR sheets round trip without hidden answer metadata", () => {
  const rnd = rng(104);
  for (let i = 0; i < 100; i++) {
    const answers = Array.from(
      { length: 150 },
      () => "ABCD-"[Math.floor(rnd() * 5)],
    ).join("");
    assert.equal(readSheet(sheetImage(answers)), answers);
  }
  assert.throws(() => readSheet(Buffer.from("broken")));
});
test("allocation preserves ground and scribe seats and rejects an impossible roster atomically", () => {
  const list = [
    { id: "x", preferences: ["d", "b", "c"], need: "standard", applied: 1 },
    { id: "y", preferences: ["d", "b", "c"], need: "scribe", applied: 2 },
  ];
  const centre = {
    id: "one",
    district: "d",
    shift: 1,
    capacity: 2,
    ground: 1,
    scribe: 1,
  };
  const seats = allocate(list, [centre]);
  assert.equal(seats.find((s) => s.id === "y").seat, 1);
  assert.throws(
    () => allocate(list, [{ ...centre, scribe: 0 }]),
    /Insufficient/,
  );
});
test("generated allocation, replay and centre-cancellation sequences preserve physical uniqueness and accessibility", () => {
  for (let seed = 1; seed <= 100; seed++) {
    const rnd = rng(seed),
      people = Array.from({ length: 60 }, (_, i) => ({
        id: "p" + i,
        need: ["standard", "ground", "scribe"][Math.floor(rnd() * 3)],
        preferences: ["d", "e", "f"],
        applied: Math.floor(rnd() * 4),
      }));
    const centres = Array.from({ length: 10 }, (_, i) => ({
      id: "s" + i,
      district: "d",
      shift: 1,
      capacity: 30,
      ground: 20,
      scribe: 12,
    }));
    let open = [...centres],
      seats = allocate(people, open);
    for (let action = 0; action < 7; action++) {
      const cancelled = open[Math.floor(rnd() * open.length)];
      open = open.filter((c) => c !== cancelled);
      const fixed = seats.filter((s) => s.centre !== cancelled.id),
        fixedIds = new Set(fixed.map((s) => s.id));
      const displaced = people.filter((p) => !fixedIds.has(p.id));
      const moves = allocate(displaced, open, fixed);
      assert.deepEqual(
        allocate([...displaced].reverse(), [...open].reverse(), fixed),
        moves,
      );
      seats = [...fixed, ...moves];
      assert.equal(
        new Set(seats.map((s) => s.centre + "/" + s.shift + "/" + s.seat)).size,
        people.length,
      );
      assert.equal(new Set(seats.map((s) => s.id)).size, people.length);
      for (const seat of seats) {
        const c = open.find((c) => c.id === seat.centre),
          p = people.find((p) => p.id === seat.id);
        assert.ok(seat.seat <= c.capacity);
        if (p.need === "scribe") assert.ok(seat.seat <= c.scribe);
        if (p.need === "ground") assert.ok(seat.seat <= c.ground);
      }
    }
  }
});
