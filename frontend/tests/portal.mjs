import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";

const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXECUTABLE,
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.setDefaultTimeout(15000);
const base = process.env.PORTAL_URL ?? "http://127.0.0.1:5173";
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const button = (name) => page.getByRole("button", { name, exact: true });
const field = (name) => page.getByLabel(name, { exact: true });
const done = async (name) => {
  console.log("PASS " + name);
};
try {
  await page.goto(base);
  await page.getByRole("heading", { name: "Candidate services" }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  if (process.env.PORTAL_SCREENSHOT)
    await page.screenshot({
      path: process.env.PORTAL_SCREENSHOT,
      fullPage: true,
    });
  await button("Candidate workspace").click();
  await button("Enter demo workspace").click();
  await page.getByRole("heading", { name: "My admit card" }).waitFor();
  const pdf = page.waitForEvent("download");
  await button("Download admit card").click();
  assert.match((await pdf).suggestedFilename(), /demo-001\.pdf$/);
  await button("Results & marks").click();
  await page.getByText("Normalised marks", { exact: true }).waitFor();
  await page.getByRole("heading", { name: "Why your marks changed" }).waitFor();
  await page.reload();
  await page.getByText("Normalised marks", { exact: true }).waitFor();
  await button("Sign out").click();
  await done(
    "candidate demo, PDF, published result, mark changes and session refresh",
  );
  await page.getByRole("button", { name: /Apply for an exam/ }).click();
  const id = "ui-" + randomUUID().slice(0, 10),
    password = randomUUID();
  await field("Candidate ID").fill(id);
  await field("Date of birth").fill("1999-04-06");
  for (let i = 1; i <= 3; i++)
    await field("District preference " + i).fill("d" + (i - 1));
  await field("Password (12–128 characters)").fill(password);
  await button("Register and open workspace").click();
  await page.getByText("awaiting allocation", { exact: true }).waitFor();
  await button("Sign out").click();
  await button("Sign in").click();
  await button("My account").click();
  await field("Candidate ID").fill(id);
  await field("Password").fill(password);
  await page
    .locator("form")
    .getByRole("button", { name: "Sign in", exact: true })
    .click();
  await button("Application fee").click();
  await button("Pay ₹500").click();
  await page.getByText("paid", { exact: true }).waitFor();
  await button("Objections").click();
  await field("Question (1–150)").fill("3");
  await field("Reason").fill("Review this answer choice.");
  await button("Submit and pay ₹100").click();
  const ref = "recruitment." + id + ".q.1.3";
  await page.getByRole("cell", { name: ref, exact: true }).waitFor();
  await button("Sign out").click();
  await done("individual registration, login, card queue and fee payment");
  for (const [role, heading] of [
    ["Administration", "Open exam · demo"],
    ["Scanning hub", "Record attendance"],
    ["Review desk", "Flagged sheets"],
    ["Departments", "Selected candidates · demo-dept"],
  ]) {
    await page.getByRole("button", { name: new RegExp("^" + role) }).click();
    await button("Enter demo workspace").click();
    await page.getByRole("heading", { name: heading, exact: true }).waitFor();
    if (role === "Administration") {
      await button("Seats").click();
      await page.getByRole("cell", { name: "demo-001" }).waitFor();
    }
    if (role === "Review desk") {
      await field("Working exam").fill("recruitment");
      await button("Switch exam").click();
      await button("Objections").click();
      await page.getByRole("cell", { name: ref, exact: true }).waitFor();
      await field("Objection reference").fill(ref);
      await button("Record decision").click();
      await page
        .getByRole("row")
        .filter({ hasText: ref })
        .getByRole("cell", { name: "upheld", exact: true })
        .waitFor();
    }
    if (role === "Departments")
      await page.locator("tbody tr").first().waitFor();
    await button("Sign out").click();
    await done(role + " workspace");
  }
  await button("Verify credential").click();
  await field("Token or verification link").fill("unknown");
  await button("Check validity").click();
  await page
    .getByRole("alert")
    .getByText(/invalid or has been replaced/)
    .waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base);
  await page.getByRole("heading", { name: "Candidate services" }).waitFor();
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await done("public verification and mobile layout");
  assert.deepEqual(errors, []);
} catch (error) {
  console.error(
    "Page at failure",
    page.url(),
    await page.getByRole("heading").allTextContents(),
    await page.getByRole("alert").allTextContents(),
  );
  throw error;
} finally {
  await browser.close();
}
