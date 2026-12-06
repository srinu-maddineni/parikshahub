import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";

const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXECUTABLE,
  headless: true,
});
const base = process.env.PORTAL_URL ?? "http://127.0.0.1:5173";
const exam = "web-" + randomUUID().slice(0, 10),
  id = "candidate-01";
const b = (p, n) => p.getByRole("button", { name: n, exact: true });
const f = (p, n) => p.getByLabel(n, { exact: true });
async function wait(check) {
  const until = Date.now() + 45000;
  do {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 300));
  } while (Date.now() < until);
  throw Error("Expected exam state did not arrive");
}
async function role(name) {
  const page = await browser.newPage();
  await page.goto(base);
  await page.getByRole("button", { name: new RegExp("^" + name) }).click();
  await b(page, "Enter demo workspace").click();
  await f(page, "Working exam").fill(exam);
  await b(page, "Switch exam").click();
  return page;
}
async function api(page, service, path, method = "GET", body) {
  const token = await page.evaluate(
    () => JSON.parse(sessionStorage.getItem("pariksha-session")).token,
  );
  const res = await page.request.fetch(base + "/api/" + service + path, {
    method,
    headers: { Authorization: "Bearer " + token },
    data: body,
  });
  assert.ok(res.ok(), method + " " + path + " " + res.status());
  return res.status() === 204 ? null : res.json();
}
try {
  const admin = await role("Administration");
  await b(admin, "Open registration").click();
  await admin.getByText("Exam ready for applications.").waitFor();
  const path = "/exams/" + exam;
  await api(admin, "registry", path + "/applicants", "POST", {
    applicants: [
      {
        id,
        dob: "1997-01-02",
        preferences: ["north", "east", "west"],
        need: "standard",
        waived: true,
      },
    ],
  });
  await b(admin, "Seats").click();
  await f(admin, "Centre ID").fill("hall");
  await f(admin, "District").fill("north");
  await f(admin, "Seats").fill("200");
  await f(admin, "Ground floor").fill("10");
  await f(admin, "Scribe seats").fill("4");
  await b(admin, "Save centre").click();
  await admin.getByText("Centre saved.").waitFor();
  await b(admin, "Exam setup").click();
  await f(admin, "Confirm exam ID").fill(exam);
  await b(admin, "Close registration").click();
  await admin.getByText("Registration closed.").waitFor();
  await b(admin, "Seats").click();
  await wait(async () => {
    await b(admin, "Queue allocation").click();
    return admin
      .getByText("Allocation queued.")
      .waitFor({ timeout: 1500 })
      .then(
        () => true,
        () => false,
      );
  });
  await wait(
    async () => (await api(admin, "seating", path + "/seats")).length === 1,
  );
  await b(admin, "Refresh").click();
  await admin.getByRole("cell", { name: id }).waitFor();
  const hub = await role("Scanning hub");
  await f(hub, "Candidate ID").fill(id);
  await b(hub, "Save attendance").click();
  await hub.getByText("Attendance recorded.").waitFor();
  const png = await api(hub, "sim", "/hub/generate", "POST", {
    answers: "A".repeat(150),
  });
  await b(hub, "Upload sheets").click();
  await f(hub, "Candidate ID").fill(id);
  await f(hub, "Batch ID").fill("batch-one");
  await f(hub, "Sheet image (PNG)").setInputFiles({
    name: "sheet.png",
    mimeType: "image/png",
    buffer: Buffer.from(png.data, "base64"),
  });
  await b(hub, "Upload sheet").click();
  await hub.getByText(/parts received/).waitFor();
  const reviewer = await role("Review desk");
  await b(reviewer, "Scoring").click();
  await f(reviewer, "Version").fill("1");
  await f(reviewer, "Stage").selectOption("final");
  for (let shift = 1; shift <= 3; shift++)
    await f(reviewer, "Shift " + shift + " answers").fill(
      Array(150).fill("A").join(","),
    );
  await f(reviewer, "Reason for version").fill("Approved final key");
  await b(reviewer, "Save key version").click();
  await reviewer.getByText("Key saved. Scoring is queued.").waitFor();
  await wait(async () =>
    (await api(reviewer, "marking", path + "/progress")).some(
      (r) => r.scored === 1,
    ),
  );
  await b(admin, "Publication").click();
  await f(admin, "Revision").fill("1");
  await f(admin, "Final key version").fill("1");
  await f(admin, "Opening time (your local time)").fill("2020-01-01T09:30");
  await f(admin, "Reason").fill("Final merit list");
  await f(admin, "Department ID, seats (one per line)").fill("education,1");
  await b(admin, "Schedule publication").click();
  await admin.getByText("Publication queued.").waitFor();
  await wait(
    async () =>
      (await api(admin, "results", path + "/departments/education")).length ===
      1,
  );
  await b(admin, "Departments").click();
  await f(admin, "Department ID").fill("education");
  await b(admin, "Issue token").click();
  const credential = await f(admin, "Issued credential").inputValue();
  const dept = await browser.newPage();
  await dept.goto(base);
  await dept.getByRole("button", { name: /^Departments/ }).click();
  await b(dept, "My account").click();
  const access = dept
    .locator("form")
    .filter({
      has: dept.getByRole("heading", { name: "Department credential" }),
    });
  await f(access, "Exam ID").fill(exam);
  await f(access, "Department ID").fill("education");
  await f(access, "Issued token").fill(credential);
  await b(access, "Open selection list").click();
  await dept.getByRole("cell", { name: id, exact: true }).waitFor();
  const selection = await dept.locator("tbody tr td").last().textContent();
  await b(dept, "Verify credential").click();
  await f(dept, "Credential").selectOption("selection");
  await f(dept, "Exam ID").fill(exam);
  await f(dept, "Token or verification link").fill(selection);
  await b(dept, "Check validity").click();
  await dept
    .getByText("Verified. This credential is currently valid.")
    .waitFor();
  console.log(
    "PASS exam setup, seat allocation, attendance, PNG upload, final key, scoring, publication, department access and public selection verification",
  );
} finally {
  await browser.close();
}
