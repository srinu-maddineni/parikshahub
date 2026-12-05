import { PNG } from "pngjs";
import { z } from "zod";

export const name = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const need = z.enum(["standard", "ground", "scribe"]);
export const paper = z
  .array(z.string().regex(/^(?:DROP|[ABCD]{1,4})$/))
  .length(150);
export const papers = z.object({ "1": paper, "2": paper, "3": paper }).strict();
export type Papers = z.infer<typeof papers>;
export interface Candidate {
  id: string;
  preferences: string[];
  need: z.infer<typeof need>;
  applied: number | string;
}
export interface Centre {
  id: string;
  district: string;
  shift: number;
  capacity: number;
  ground: number;
  scribe: number;
}
export interface Seat {
  id: string;
  centre: string;
  shift: number;
  seat: number;
}
export function allocate(
  candidates: Candidate[],
  centres: Centre[],
  occupied: Seat[] = [],
): Seat[] {
  const key = (id: string, shift: number) => id + "/" + shift;
  const taken = new Set(
    occupied.map((s) => key(s.centre, s.shift) + "/" + s.seat),
  );
  type Pool = { centre: string; shift: number; next: number; end: number };
  const districts = new Map<string, Pool[][]>();
  const ordered = [...centres].sort(
    (a, b) => compare(a.id, b.id) || a.shift - b.shift,
  );
  for (const c of ordered) {
    const buckets = districts.get(c.district) ?? [[], [], []];
    districts.set(c.district, buckets);
    const ranges = [
      [c.ground + 1, c.capacity],
      [c.scribe + 1, c.ground],
      [1, c.scribe],
    ];
    ranges.forEach(([next, end], i) => {
      if (next <= end)
        buckets[i].push({ centre: c.id, shift: c.shift, next, end });
    });
  }
  // Each cursor only moves forward. Large rosters never scan a list of occupied seats.
  for (const pools of districts.values())
    for (const list of pools) list.reverse();
  const tier = { standard: 0, ground: 1, scribe: 2 };
  const orderedPeople = [...candidates].sort(
    (a, b) => Number(a.applied) - Number(b.applied) || compare(a.id, b.id),
  );
  const assigned = new Map<string, Seat>();
  for (const level of [2, 1, 0])
    for (let pref = 0; pref < 3; pref++)
      for (const person of orderedPeople) {
        if (tier[person.need] !== level || assigned.has(person.id)) continue;
        const pools = districts.get(person.preferences[pref]);
        if (!pools) continue;
        for (let type = level; type <= 2; type++) {
          const list = pools[type];
          while (list.length) {
            const pool = list[list.length - 1];
            while (
              pool.next <= pool.end &&
              taken.has(key(pool.centre, pool.shift) + "/" + pool.next)
            )
              pool.next++;
            if (pool.next > pool.end) {
              list.pop();
              continue;
            }
            assigned.set(person.id, {
              id: person.id,
              centre: pool.centre,
              shift: pool.shift,
              seat: pool.next++,
            });
            break;
          }
          if (assigned.has(person.id)) break;
        }
      }
  if (assigned.size !== candidates.length)
    throw new Error(
      "Insufficient compatible seats for " +
        (candidates.length - assigned.size) +
        " candidates",
    );
  return [...assigned.values()];
}
function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}
export function grade(answers: string, key: string[]) {
  if (!/^[ABCD-]{150}$/.test(answers) || key.length !== 150)
    throw Error("Invalid paper length or answers");
  const points = key.map((k, i) =>
    k === "DROP" ? 4 : answers[i] === "-" ? 0 : k.includes(answers[i]) ? 4 : -1,
  );
  return {
    quarters: points.reduce<number>((a, b) => a + b, 0),
    wrong: points.filter((p) => p < 0).length,
    points,
  };
}
// Synthetic OMR format: one row per question, four bubbles per row, opaque RGBA pixels.
export function sheetImage(answers: string) {
  if (!/^[ABCD-]{150}$/.test(answers)) throw Error("Invalid answers");
  const png = new PNG({ width: 4, height: 150 });
  png.data.fill(255);
  [...answers].forEach((a, i) => {
    const j = "ABCD".indexOf(a);
    if (j >= 0) png.data.fill(0, (4 * i + j) * 4, (4 * i + j) * 4 + 3);
  });
  return PNG.sync.write(png);
}
export function readSheet(bytes: Buffer) {
  if (
    bytes.length < 24 ||
    bytes.readUInt32BE(16) !== 4 ||
    bytes.readUInt32BE(20) !== 150
  )
    throw Error("Unsupported sheet dimensions");
  const png = PNG.sync.read(bytes);
  let answers = "";
  for (let y = 0; y < 150; y++) {
    let row = "";
    for (let x = 0; x < 4; x++)
      if (png.data[(y * 4 + x) * 4] < 128) row += "ABCD"[x];
    if (row.length > 1) throw Error("Multiple bubbles in question " + (y + 1));
    answers += row || "-";
  }
  return answers;
}
