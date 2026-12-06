import { base, errors } from "./http.js";
import { owner } from "./store.js";
import {
  relay,
  consume,
  work,
  loop,
  ops,
  type Consume,
  type Work,
} from "./runtime.js";
import { registry, financeJob } from "./registry.js";
import { seating, seatingEvent, allocateJob, cardJob } from "./seating.js";
import { scans, markingEvent, scanJob } from "./scans.js";
import { scoring, scoreJob, publishJob } from "./scoring.js";
import { results, resultEvent, deliveryJob, connectCache } from "./results.js";
import { simulator } from "./sim.js";
const lane = process.env.WORKER;
if (lane) {
  const handlers: Record<string, Work> = {
    finance: financeJob,
    allocator: allocateJob,
    cards: cardJob,
    scans: scanJob,
    scores: scoreJob,
    publisher: publishJob,
    delivery: deliveryJob,
  };
  if (!handlers[lane]) throw Error("Unknown worker " + lane);
  console.log("Worker started", lane);
  const concurrency = Number(
    process.env.WORKER_CONCURRENCY ??
      (["delivery", "cards", "scores", "scans"].includes(lane) ? 3 : 1),
  );
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 6)
    throw Error("WORKER_CONCURRENCY must be 1 through 6");
  await Promise.all(
    Array.from({ length: concurrency }, () =>
      loop(() => work(lane, handlers[lane])),
    ),
  );
} else {
  const app = base();
  ops(app);
  const handlers: Record<string, () => void> = {
    registry: () => registry(app),
    seating: () => seating(app),
    marking: () => {
      scans(app);
      scoring(app);
    },
    results: () => {
      results(app);
      connectCache();
    },
    sim: () => simulator(app),
  };
  handlers[owner]();
  errors(app);
  app.listen(Number(process.env.PORT || 4100), "0.0.0.0", () =>
    console.log(owner + " listening"),
  );
  const consumers: Record<string, Consume> = {
    seating: seatingEvent,
    marking: markingEvent,
    results: resultEvent,
  };
  void loop(relay);
  if (consumers[owner]) void loop(() => consume(consumers[owner]));
}
