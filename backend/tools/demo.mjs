import { fixture } from "./fixture.mjs";
import { api, until, pause } from "./client.mjs";
await until("API readiness", async () => {
  try {
    for (const svc of ["registry", "seating", "marking", "results", "sim"])
      await api(svc, "/health");
    return true;
  } catch {
    await pause(500);
    return false;
  }
});
const f = await fixture({ exam: "demo", size: 6, demo: true });
await api("registry","/exams/recruitment","PUT",{},f.admin,204);
if ((await f.lookup("demo-001", [200, 404])).status !== 200) {
  const progress = (await f.call("marking", "/progress")).data;
  if (
    !progress.some((row) => row.version === 2 && row.scored === f.people.length)
  ) {
    if (
      (
        await f.call(
          "registry",
          "/candidates/demo-001/fee",
          "GET",
          undefined,
          [200, 404],
        )
      ).status === 404
    )
      await f.register();
    // A prior bootstrap may already have allocated the cohort or ingested some sheets.
    if (!(await f.call("seating", "/seats")).data.length)
      await f.allocate({ alreadyRegistered: true });
    await f.key();
    await f.fill();
    await f.scored(1);
    await f.key(2, true);
    await f.scored(2);
  }
  await f.publish();
  await f.visible();
}
console.log("Demo exam ready. Candidate demo-001 has a published result.");
