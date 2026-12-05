import { allocate } from "../dist/domain.js";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
const n = Number(process.argv[2] || 900000);
const centres = Array.from({ length: 1350 }, (_, i) => ({
  id: "centre-" + Math.floor(i / 3),
  district: "d" + (Math.floor(i / 3) % 30),
  shift: 1 + (i % 3),
  capacity: Math.max(200, Math.ceil(n / 1350)),
  ground: 100,
  scribe: 45,
}));
const people = Array.from({ length: n }, (_, i) => ({
  id: "c" + i,
  preferences: ["d" + (i % 30), "d" + ((i + 1) % 30), "d" + ((i + 2) % 30)],
  need: i % 53 === 0 ? "scribe" : i % 17 === 0 ? "ground" : "standard",
  applied: i,
}));
function run(reversed) {
  const start = performance.now(),
    list = allocate(reversed ? [...people].reverse() : people, centres),
    hash = createHash("sha256"),
    seen = new Map();
  for (const s of list) {
    const k = s.centre + "/" + s.shift,
      slots = seen.get(k) || new Uint8Array(centres[0].capacity + 1);
    assert.ok(s.seat > 0 && s.seat < slots.length && !slots[s.seat]);
    slots[s.seat] = 1;
    seen.set(k, slots);
    const i = Number(s.id.slice(1));
    if (people[i].need === "scribe") assert.ok(s.seat <= 45);
    if (people[i].need === "ground") assert.ok(s.seat <= 100);
    hash.update(s.id + "," + k + "," + s.seat + "\n");
  }
  assert.equal(list.length, n);
  return {
    hash: hash.digest("hex"),
    seconds: (performance.now() - start) / 1000,
  };
}
const a = run(false),
  b = run(true);
assert.equal(a.hash, b.hash);
console.log(
  JSON.stringify({
    candidates: n,
    centres: 450,
    shifts: 3,
    first: a.seconds,
    replay: b.seconds,
    sha256: a.hash,
  }),
);
