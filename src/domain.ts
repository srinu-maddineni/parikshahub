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
    return completeAllocation(orderedPeople, ordered, taken, assigned);
  return [...assigned.values()];
}

// Follow alternating paths between seat pools. Candidates with identical needs
// and preferences can move as a group; the search graph stays small on a large roster.
function completeAllocation(
  people: Candidate[],
  centres: Centre[],
  occupied: Set<string>,
  assigned: Map<string, Seat>,
): Seat[] {
  type Slot = Omit<Seat, "id">;
  type Group = {
    options: string[];
    members: Candidate[];
    placements: Map<string, Candidate[]>;
  };
  const groups = new Map<string, Group>();
  const residents = new Map<string, Set<Group>>();
  const available = new Map<string, Slot[]>();
  const byCentre = new Map(centres.map((c) => [c.id + "/" + c.shift, c]));
  const occupiedByPlan = new Set(occupied);
  const pool = (c: Centre, seat: number) =>
    c.district + "/" + (seat <= c.scribe ? 2 : seat <= c.ground ? 1 : 0);
  for (const p of people) {
    const key = [p.need, ...p.preferences].join("/");
    let group = groups.get(key);
    if (!group) {
      const min = p.need === "scribe" ? 2 : p.need === "ground" ? 1 : 0;
      const options = p.preferences.flatMap((d) =>
        [0, 1, 2].filter((t) => t >= min).map((t) => d + "/" + t),
      );
      group = { options, members: [], placements: new Map() };
      groups.set(key, group);
    }
    const s = assigned.get(p.id);
    if (!s) {
      group.members.push(p);
      continue;
    }
    const bucket = pool(byCentre.get(s.centre + "/" + s.shift)!, s.seat);
    if (!group.placements.has(bucket)) group.placements.set(bucket, []);
    group.placements.get(bucket)!.push(p);
    if (!residents.has(bucket)) residents.set(bucket, new Set());
    residents.get(bucket)!.add(group);
    occupiedByPlan.add([s.centre, s.shift, s.seat].join("/"));
  }
  for (const c of centres)
    for (let seat = 1; seat <= c.capacity; seat++) {
      if (occupiedByPlan.has([c.id, c.shift, seat].join("/"))) continue;
      const bucket = pool(c, seat);
      if (!available.has(bucket)) available.set(bucket, []);
      available.get(bucket)!.push({ centre: c.id, shift: c.shift, seat });
    }
  for (const slots of available.values()) slots.reverse();
  for (const first of groups.values())
    while (first.members.length) {
      const queue = [first],
        seen = new Set(queue);
      const parents = new Map<Group, string>();
      const via = new Map<string, Group>();
      let terminal: string | undefined;
      for (let i = 0; i < queue.length && !terminal; i++) {
        const g = queue[i];
        for (const b of g.options) {
          if (via.has(b)) continue;
          via.set(b, g);
          if (available.get(b)?.length) {
            terminal = b;
            break;
          }
          for (const resident of residents.get(b) ?? []) {
            if (seen.has(resident) || !resident.placements.get(b)?.length)
              continue;
            seen.add(resident);
            parents.set(resident, b);
            queue.push(resident);
          }
        }
      }
      if (!terminal)
        throw Error(
          "Insufficient compatible seats for " +
            (people.length - assigned.size) +
            " candidates",
        );
      let count = Math.min(
        available.get(terminal)!.length,
        first.members.length,
      );
      let g = via.get(terminal)!;
      while (g !== first) {
        const b = parents.get(g)!;
        count = Math.min(count, g.placements.get(b)!.length);
        g = via.get(b)!;
      }
      for (let i = 0; i < count; i++) {
        let b = terminal,
          slot = available.get(b)!.pop()!;
        for (;;) {
          const mover = via.get(b)!;
          const from = parents.get(mover);
          const p = from
            ? mover.placements.get(from)!.pop()!
            : first.members.pop()!;
          const old = assigned.get(p.id);
          assigned.set(p.id, { ...slot, id: p.id });
          if (!mover.placements.has(b)) mover.placements.set(b, []);
          mover.placements.get(b)!.push(p);
          if (!residents.has(b)) residents.set(b, new Set());
          residents.get(b)!.add(mover);
          if (!from) break;
          b = from;
          slot = old!;
        }
      }
    }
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
