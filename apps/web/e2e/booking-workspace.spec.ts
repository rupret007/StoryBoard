import { reviewApproval } from "./approval-review";
import { expect, test, type Page } from "@playwright/test";

const api = process.env.E2E_API_URL ?? "http://127.0.0.1:4000";
const origin = process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000";

async function setup(page: Page) {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Booking band ${Date.now()}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const request = async (path: string, method = "GET", data?: object) => {
    const response = await page.request.fetch(`${api}${path}`, { method, headers: { origin, "x-artist-id": artistId }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  return { artistId, request };
}

async function fits(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(0);
}

for (const width of [390, 1440]) {
  test(`booking workspace bookmarks and tabs at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await setup(page);
    const tabs = page.getByRole("navigation", { name: "Booking", exact: true });
    for (const [old, tab, label] of [
      ["booking-inbox", "replies", "Replies"], ["prospects", "venues", "Find venues"],
      ["market-sprints", "venues", "Find venues"], ["booking-campaigns", "campaigns", "Campaigns"],
      ["booking-loop", "weekly-loop", "Weekly loop"]
    ] as const) {
      await page.goto(`/${old}`);
      await expect(page).toHaveURL(new RegExp(`/booking[?]tab=${tab}(#market-sprints)?$`));
      await expect(tabs.getByRole("link", { name: label })).toHaveAttribute("aria-current", "page");
      if (old === "market-sprints") await expect(page.getByRole("heading", { name: "Start a market sprint" })).toBeVisible();
      await fits(page);
    }
    await tabs.getByRole("link", { name: "Pipeline" }).click();
    await expect(page.getByRole("heading", { name: "Follow up today" })).toBeVisible();
    await expect(tabs.getByRole("link")).toHaveCount(5);
    await fits(page);
    await page.goto("/booking-campaigns?from=first-run");
    await expect(page.getByRole("heading", { name: "First pitch draft" })).toBeVisible();
  });

  test(`booking follow-up takes two taps and records approval only at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    const { request, artistId } = await setup(page);
    await request("/booking-profile", "PUT", {
      homeCity: "Chicago", homeRegion: "IL", homeCountry: "US", genres: ["rock"],
      targetCapacityMin: 100, targetCapacityMax: 500, bookingPitch: "A live rock set."
    });
    const prospect = await request("/booking-prospects", "POST", {
      kind: "venue", status: "qualified", name: "Meridian Hall", city: "Chicago"
    });
    const email = "buyer-with-a-long-local-part-for-mobile-layout@example.test";
    await request(`/booking-prospects/${prospect.id}/contact`, "PUT", { contact: { fullName: "Example Buyer", email } });
    const campaign = await request("/booking-campaigns", "POST", {
      name: "Chicago shows", subjectTemplate: "Booking inquiry", bodyTemplate: "Hi {{contactName}}",
      defaultFollowUpDays: 7, deliveryMode: "draft_only"
    });
    const path = `/booking-campaigns/${campaign.id}`;
    const recipient = await request(`${path}/recipients`, "POST", { prospectId: prospect.id });
    const pitch = await request(`${path}/prepare-approval`, "POST", {});
    await request(`/approvals/${pitch.approval.id}/approve`, "POST", reviewApproval(pitch.approval));
    // The harness uses mock Gmail. Only the initial pitch gets a mock draft receipt.
    await request(`/approvals/${pitch.approval.id}/execute`, "POST", reviewApproval(pitch.approval));
    await request(`${path}/recipients/${recipient.id}`, "PATCH", { followUpDueAt: "2020-01-01T12:00:00.000Z" });
    const posts: string[] = [];
    page.on("request", (req) => {
      if (req.method() === "POST" && req.url().startsWith(api)) {
        expect(req.headers()["x-artist-id"]).toBe(artistId);
        posts.push(new URL(req.url()).pathname);
      }
    });
    await page.goto("/booking");
    const queue = page.getByRole("region", { name: "Follow up today" });
    await expect(queue).toContainText("Meridian Hall");
    await expect(queue).toContainText("Duder’s draft");
    await fits(page);
    await page.screenshot({ path: testInfo.outputPath("queue.png") });
    const open = queue.getByRole("button", { name: "Approve", exact: true });
    expect((await open.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await open.click();
    const sheet = page.getByTestId("approval-preview-sheet");
    await expect(sheet).toContainText(email);
    const [draft] = await request("/booking-campaigns/follow-ups/today");
    const id = draft.preview.approvalId;
    expect(id).toBeTruthy();
    await expect(sheet).toContainText(draft.preview.body);
    await fits(page);
    const confirm = sheet.getByRole("button", { name: "Confirm approval" });
    // The phone drawer can still be moving when the draft text appears.
    // Check the actionable control without rounding down the size requirement.
    await expect(confirm).toBeEnabled();
    await expect.poll(async () => (await confirm.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: testInfo.outputPath("approval.png") });
    await confirm.click();
    await expect(queue.getByRole("status")).toContainText("Follow-up approved. Nothing was sent.");
    await expect(open).toHaveCount(0);
    expect(posts).toEqual(["/booking-campaigns/follow-ups/prepare", `/approvals/${id}/approve`]);
    expect(await request(`/approvals/${id}`)).toMatchObject({ status: "approved", executionAttemptedAt: null });
    await page.reload();
    await expect(queue).toContainText("No individual follow-ups awaiting review");
    await fits(page);
  });
}

test("a logged cancellation is one clear review task on a phone, with no confirmation shortcut", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { request, artistId } = await setup(page);
  await request("/auth/session/artist", "POST", { artistId });
  await request("/booking-profile", "PUT", {
    homeCity: "Tulsa", homeRegion: "OK", homeCountry: "US", genres: ["rock"],
    targetCapacityMin: 100, targetCapacityMax: 500, bookingPitch: "A live rock set."
  });
  const prospect = await request("/booking-prospects", "POST", {
    kind: "venue", status: "qualified", name: "Example Hall", city: "Oklahoma City"
  });
  const contact = { fullName: "Example Booker", email: "booker@hall.example.test" };
  await request("/booking-prospects/" + prospect.id + "/contact", "PUT", { contact });
  const opportunity = await request("/booking-opportunities", "POST", { title: "Example Hall booking", stage: "outreach" });
  const campaign = await request("/booking-campaigns", "POST", {
    name: "Oklahoma City shows", subjectTemplate: "Booking inquiry", bodyTemplate: "Hi {{contactName}}",
    defaultFollowUpDays: 7, deliveryMode: "draft_only"
  });
  const path = "/booking-campaigns/" + campaign.id;
  const recipient = await request(path + "/recipients", "POST", { prospectId: prospect.id, opportunityId: opportunity.id });
  await request(path + "/prepare-approval", "POST", {});
  const text = "We have to cancel your March 19 show. The $300 is a cancellation fee.";
  const { reply } = await request("/logged-replies", "POST", { recipientId: recipient.id, channel: "phone", text });
  const writes: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && /booking-replies|approvals|place-hold/.test(req.url())) writes.push(req.url());
  });
  await page.goto("/booking-inbox");
  const card = page.locator("#reply-" + reply.id);
  await expect(card).toBeVisible();
  await expect(card.getByText(text, { exact: true })).toHaveCount(1);
  await expect(card.getByTestId("booking-reply-next-" + reply.id)).toContainText("Review the booking and planned promotion");
  await expect(card.getByRole("button", { name: /Apply reviewed terms|Confirm booking|Place hold/, includeHidden: true })).toHaveCount(0);
  await expect(card.getByLabel("Reply body")).toBeHidden();
  await expect(card).toContainText("Needs review");
  await expect(card).toContainText("No original link saved");
  await expect(card.getByTestId("reply-hold-" + reply.id)).toHaveCount(0);
  const rows = await request("/booking-replies");
  expect(rows.find((row: { id: string }) => row.id === reply.id).recipient.opportunity.id).toEqual(opportunity.id);
  await card.evaluate(node => node.scrollIntoView({ block: "start", behavior: "instant" }));
  await page.evaluate(() => window.scrollBy({ top: -78, behavior: "instant" }));
  await fits(page);
  await expect(card.getByTestId("booking-reply-next-" + reply.id)).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: "e2e-artifacts/mobile-390/booking-review-change.png", scale: "css" });
  const options = card.getByText("More options and reply draft");
  expect((await options.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await options.press("Enter");
  await expect(card.getByLabel("Reply body")).toBeVisible();
  await card.getByLabel("Reply body").fill("Check the venue first.");
  await options.press("Space");
  await options.press("Enter");
  await expect(card.getByLabel("Reply body")).toHaveValue("Check the venue first.");
  expect(writes).toEqual([]);
});
