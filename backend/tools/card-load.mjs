import { fixture } from "./fixture.mjs";
import { until } from "./client.mjs";
const size = Number(process.env.CARD_COUNT || 200);
const f = await fixture({ size });
const t = performance.now();
await f.allocate();
const seated = performance.now();
await until("bulk PDF completion", async () =>
  (await f.call("seating", "/jobs")).data.some(
    (j) => j.lane === "cards" && j.state === "done" && j.count === size,
  ),
);
const end = performance.now();
console.log(
  JSON.stringify({
    candidates: size,
    allocationSeconds: (seated - t) / 1000,
    totalSeconds: (end - t) / 1000,
    cardsPerSecond: (size * 1000) / (end - t),
  }),
);
