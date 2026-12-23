import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { mkdir } from "node:fs/promises";

const root = createRequire(path.resolve(process.cwd(), "../../package.json"));
const api = process.env.E2E_API_URL ?? "http://127.0.0.1:4000";
const origin = process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000";
const screenshots = "/tmp/pr24-mobile-screenshots";
const original = root("./packages/shared/test/fixtures/outreach/pet-shop-2026-12-19.json");
const fixed = root("./packages/shared/test/fixtures/outreach/pet-shop-fixed.json");

for (const width of [390, 1280]) test(`inline Pet Shop review at ${width}px`, async ({ page, context }) => {
  test.setTimeout(120000);
  await mkdir(screenshots, { recursive: true });
  await page.setViewportSize({ width, height: 844 });
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.currentArtistId ?? me.memberships[0].artistId;
  const created = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: "Pet Shop Review " + width }
  });
  expect(created.ok()).toBe(true);
  const { artistId } = await created.json();
  async function select(id: string) {
    const result = await page.request.post(api + "/auth/session/artist", {
      headers: { origin, "x-artist-id": id }, data: { artistId: id }
    });
    expect(result.ok()).toBe(true);
  }
  await select(artistId);
  const connectionString = process.env.STORYBOARD_TEST_DATABASE_URL;
  if (!connectionString || !new URL(connectionString).pathname.includes("test")) throw new Error("Dedicated test database required");
  const db = new (root("pg").Client)({ connectionString });
  const venue = randomUUID(), opportunity = randomUUID(), approval = randomUUID();
  await db.connect();
  try {
    await db.query('INSERT INTO "Venue" (id,"artistId",name,city,"updatedAt") VALUES ($1,$2,$3,$4,NOW())',
      [venue, artistId, "The Pet Shop", "Oklahoma City"]);
    await db.query('INSERT INTO "BookingOpportunity" (id,"artistId","venueId",title,"updatedAt") VALUES ($1,$2,$3,$4,NOW())',
      [opportunity, artistId, venue, "The Pet Shop"]);
    for (const [id, title, source] of [[approval, "Pet Shop follow-up", opportunity], [randomUUID(), "Second pitch", null]]) {
      await db.query(`INSERT INTO "ApprovalRequest" (id,"artistId","opportunityId",title,status,"actionType",payload,"updatedAt")
        VALUES ($1,$2,$3,$4,'pending','outbound_email_batch',$5,NOW())`,
      [id, artistId, source, title, JSON.stringify({ intent: original.intent, drafts: [{ venueId: venue,
        message: { to: "buyer@example.test", subject: original.subject, body: original.body } }] })]);
    }
  } finally { await db.end(); }

  async function ask(tab: Page, question: string, route: string) {
    await tab.goto(route);
    await tab.locator("#storyboard-question").fill(question);
    await tab.getByRole("button", { name: "Ask", exact: true }).click();
    const review = tab.getByRole("region", { name: "Review email" });
    await expect(review.getByText(/^Revision 1/)).toBeVisible({ timeout: 15000 });
    return review;
  }
  const card = await ask(page, "Draft a follow-up for The Pet Shop", "/dashboard");
  const capture = async (name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (width === 390) await page.screenshot({ path: screenshots + "/" + name + ".png" });
  };
  await expect(card.getByRole("button", { name: "Approve only" })).toBeDisabled();
  await card.getByLabel("Email checks").evaluate(el => el.scrollIntoView({ block: "center" }));
  await capture("guardrail-blocked");
  const other = await context.newPage();
  await other.setViewportSize({ width, height: 844 });
  await other.goto("/approvals");
  const queued = other.locator("#approval-" + approval);
  await expect(queued.getByText(/^Blocked ·/)).toBeVisible();
  await expect(queued.getByRole("button", { name: "Approve only" })).toBeDisabled();
  const concurrent = await ask(other, "Draft a follow-up for The Pet Shop", "/duder");
  await page.bringToFront();
  await card.getByText("Edit draft").click();
  await expect(card.getByLabel("Recipient")).toBeFocused();
  await card.getByLabel("Recipient").fill("booking@example.test");
  await card.getByLabel("Subject").fill("Opening in OKC");
  await card.getByLabel("Body").fill(fixed.body);
  await card.getByLabel("Body").press("Control+Home");
  await card.getByLabel("Subject").evaluate(el => el.scrollIntoView({ block: "center" }));
  for (const control of await card.locator("input, textarea, button, a").all()) {
    const bounds = await control.boundingBox();
    expect(bounds?.height).toBeGreaterThanOrEqual(44);
    expect(bounds?.width).toBeGreaterThanOrEqual(44);
  }
  await capture("inline-card-edit");
  await other.bringToFront();
  // Select Subject as soon as the form opens, before the next paint.
  // Delayed initial focus must never redirect typing to the recipient.
  await concurrent.evaluate(region => {
    const observer = new MutationObserver(() => {
      const subject = Array.from(region.querySelectorAll("label"))
        .find(label => label.textContent?.trim() === "Subject")?.control;
      if (!subject) return;
      observer.disconnect();
      subject.focus();
    });
    observer.observe(region, { childList: true, subtree: true });
  });
  await concurrent.getByText("Edit draft").click();
  await other.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const subject = concurrent.getByLabel("Subject");
  await expect(subject).toBeFocused();
  await subject.fill("Another tab");
  await expect(subject).toHaveValue("Another tab");
  await expect(concurrent.getByLabel("Recipient")).toHaveValue("buyer@example.test");
  const cardUrl = api + "/approvals/" + approval + "/card";
  let saves = 0;
  other.on("request", request => {
    if (request.method() === "PATCH" && request.url() === cardUrl) saves++;
  });
  const [saved] = await Promise.all([
    other.waitForResponse(r => r.request().method() === "PATCH" && r.url() === cardUrl),
    concurrent.getByRole("button", { name: "Save revision" }).click()
  ]);
  expect(saved.status()).toBe(200);
  expect(await saved.json()).toMatchObject({
    artistId, approvalId: approval, revision: 2, message: { to: "buyer@example.test", subject: "Another tab" }
  });
  await expect(concurrent.getByText(/^Revision 2/)).toBeVisible();
  expect(saves).toBe(1);
  await other.close();
  await page.bringToFront();
  await card.getByText("Save revision").click();
  await expect(card.getByText(/Updated to revision 2.*review before approving/)).toBeVisible();
  await expect(card.getByLabel("Body")).toHaveValue(fixed.body);
  await expect(card.getByText("Another tab")).toBeVisible();
  await expect(card.getByText("Approve only")).toHaveCount(0);
  await expect(card.getByText("Save revision")).toBeDisabled();
  const acknowledge = card.getByRole("button", { name: "I've reviewed this" });
  expect((await acknowledge.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  if (width === 390) {
    await acknowledge.scrollIntoViewIfNeeded();
    await capture("conflict");
  }
  await acknowledge.click();
  await card.getByText("Save revision").click();
  await expect(card.getByText(/^Revision 3/)).toBeVisible();
  await expect(card.getByText("Guardrails pass")).toBeVisible();
  await card.getByText("Approve only").click();
  await expect(card.getByText(/Revision 3 · approved/)).toBeVisible();
  await card.evaluate(el => el.scrollIntoView({ block: "start" }));
  await capture("revision-approved");
  await card.getByText("Decision history").click();
  await expect(card.getByText(/approve · applied/)).toBeVisible();
  const second = await ask(page, 'Show approvals "Second pitch"', "/duder");
  await second.getByText("Edit draft").click();
  await second.getByLabel("Body").fill("Private unsaved band edit");
  // A failed edit and failed reload hide the form. On recovery the revision
  // must retain focus even though the form remounts with the unsaved text.
  const failedCard = "**/approvals/*/card";
  await page.route(failedCard, route => route.fulfill({ status: 503, json: { message: "Offline" } }));
  await second.getByRole("button", { name: "Save revision" }).click();
  await expect(second.getByText(/Could not verify the latest revision/)).toBeVisible();
  await expect(second.getByLabel("Body")).toHaveCount(0);
  await page.unroute(failedCard);
  await second.getByRole("button", { name: "Refresh" }).click();
  await expect(second.getByLabel("Body")).toHaveValue("Private unsaved band edit");
  await expect(second.getByRole("heading", { name: /^Revision 1/ })).toBeFocused();
  await expect(second.getByRole("button", { name: "Save revision" })).toBeDisabled();
  await expect(second.getByRole("button", { name: "I've reviewed this" })).toBeVisible();
  if (width === 390) await page.screenshot({ path: screenshots + "/revision-recovered.png" });
  const switcher = page.getByRole("combobox", { name: "Band", exact: true });
  await switcher.selectOption(sourceArtistId);
  await expect(switcher).toHaveValue(sourceArtistId);
  await expect(second).toHaveCount(0);
  await expect(page.locator("#storyboard-question")).toHaveValue("");
  await switcher.selectOption(artistId);
  await expect(switcher).toHaveValue(artistId);
  await expect(page.locator("#storyboard-question")).toHaveValue("");
  await expect(page.getByLabel("Body", { exact: true })).toHaveCount(0);
  await ask(page, 'Show approvals "Second pitch"', "/duder");
  await second.getByRole("button", { name: "Reject" }).click();
  await expect(second.getByText(/· rejected/)).toBeVisible();
  await select(sourceArtistId);
  await page.reload();
  await expect(page.locator("#storyboard-question")).toHaveValue("");
  await expect(card).toHaveCount(0);
  await expect(page.getByText("Opening in OKC")).toHaveCount(0);
});
