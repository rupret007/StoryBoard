import { createRequire } from "node:module";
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
  return { artistId, request, operatorId: me.operator.id };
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
    // Another venue needs a date check when the approval refreshes the list.
    // The phone must retain the receipt even after the last ready row leaves.
    if (width === 390) {
      const room = await request("/booking-prospects", "POST", {
        kind: "venue", status: "qualified", name: "Example Lake Hall", city: "Chicago"
      });
      await request(`/booking-prospects/${room.id}/contact`, "PUT", {
        contact: { fullName: "Example Contact", email: "lake@example.test" }
      });
      const other = await request("/booking-campaigns", "POST", {
        name: "Chicago spring", subjectTemplate: "Booking inquiry", bodyTemplate: "Hi {{contactName}}",
        defaultFollowUpDays: 7, deliveryMode: "draft_only"
      });
      const otherPath = "/booking-campaigns/" + other.id;
      const next = await request(otherPath + "/recipients", "POST", { prospectId: room.id });
      const { approval } = await request(otherPath + "/prepare-approval", "POST", {});
      await request(`/approvals/${approval.id}/approve`, "POST", reviewApproval(approval));
      await request(`/approvals/${approval.id}/execute`, "POST", reviewApproval(approval));
      await request(otherPath, "PATCH", { dateWindowEnd: "2020-03-31T00:00:00Z" });
      await request(`${otherPath}/recipients/${next.id}`, "PATCH", { followUpDueAt: "2020-01-01T12:00:00.000Z" });
    }
    await confirm.click();
    if (width === 390) await expect(queue).toContainText("Example Lake Hall · Paused");
    await expect(queue.getByRole("status")).toContainText("Follow-up approved. Nothing was sent.");
    await expect(open).toHaveCount(0);
    expect(posts).toEqual(["/booking-campaigns/follow-ups/prepare", `/approvals/${id}/approve`]);
    expect(await request(`/approvals/${id}`)).toMatchObject({ status: "approved", executionAttemptedAt: null });
    if (width === 390) {
      await expect(queue).not.toContainText("No individual follow-ups awaiting review");
      await queue.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
      await page.screenshot({ path: "e2e-artifacts/mobile-390/reminder-confirmed.png", scale: "css" });
    }
    await page.reload();
    if (width === 390) {
      await expect(queue).toContainText("Example Lake Hall · Paused");
      await expect(queue.getByRole("status")).toHaveCount(0);
      await expect(queue).not.toContainText("No individual follow-ups awaiting review");
    } else {
      await expect(queue).toContainText("No individual follow-ups awaiting review");
    }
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

test("a phone explains stopped reminder dates and links to the right contact or saved approval", async ({ page }) => {
  test.setTimeout(100000);
  await page.setViewportSize({ width: 390, height: 844 });
  const { request, artistId, operatorId } = await setup(page);
  await request("/auth/session/artist", "POST", { artistId });
  await request("/booking-profile", "PUT", {
    homeCity: "Tulsa", homeRegion: "OK", homeCountry: "US", genres: ["rock"], preferredShowDays: [5, 6],
    targetCapacityMin: 100, targetCapacityMax: 500, bookingPitch: "A live rock set."
  });
  const prospect = await request("/booking-prospects", "POST", {
    kind: "venue", status: "qualified", name: "Example Bluebird Hall", city: "Oklahoma City"
  });
  await request(`/booking-prospects/${prospect.id}/contact`, "PUT", {
    contact: { fullName: "Example Buyer", email: "buyer@example.test" }
  });
  const campaign = await request("/booking-campaigns", "POST", {
    name: "Opening slots in Oklahoma City", subjectTemplate: "Opening in OKC",
    bodyTemplate: "We're looking to play in Oklahoma City. Could we open a show you already have booked at Example Bluebird Hall?", deliveryMode: "draft_only"
  });
  const path = "/booking-campaigns/" + campaign.id;
  const recipient = await request(path + "/recipients", "POST", { prospectId: prospect.id });
  const { approval } = await request(path + "/prepare-approval", "POST", {});
  await request(`/approvals/${approval.id}/approve`, "POST", reviewApproval(approval));
  await request(`/approvals/${approval.id}/execute`, "POST", reviewApproval(approval));
  await request(`${path}/recipients/${recipient.id}`, "PATCH", { followUpDueAt: "2020-01-01T12:00:00.000Z" });
  const expired = { dateWindowStart: "2020-03-01T00:00:00Z", dateWindowEnd: "2020-03-31T00:00:00Z" };
  await request(path, "PATCH", expired);
  const writes: string[] = [];
  page.on("request", req => {
    if (req.url().startsWith(api) && !["GET", "OPTIONS"].includes(req.method())) writes.push(new URL(req.url()).pathname);
  });
  await page.goto("/booking");
  const paused = page.getByRole("list", { name: "Reminders paused for dates" });
  const shot = async (name: string) => {
    await paused.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await page.screenshot({ path: "e2e-artifacts/mobile-390/reminder-" + name + ".png", scale: "css" });
    await fits(page);
  };
  await expect(paused).toContainText("This campaign has no future nights.");
  await expect(paused).toContainText("Example Bluebird Hall");
  const actions = page.getByRole("region", { name: "Next booking actions" });
  await expect(actions.getByRole("link", { name: "Add targets" })).toBeVisible();
  await expect(actions).not.toContainText("caught up");
  await expect(page.getByRole("region", { name: "Follow up today" }).getByRole("button", { name: "Approve" })).toHaveCount(0);
  expect(await request("/booking-campaigns/follow-ups/today")).toHaveLength(0);
  const contact = paused.getByRole("link", { name: "View campaign contact" });
  await contact.focus();
  await shot("expired");
  expect((await contact.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await contact.press("Enter");
  await expect(page.locator("#campaign-recipient-" + recipient.id)).toBeInViewport();
  await expect(page.getByRole("region", { name: "Follow up today" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Holds", exact: true })).toHaveCount(0);
  await expect(paused).toHaveCount(1);
  await expect(paused).toContainText("Mar 31, 2020");
  await shot("campaign");
  const followUpTemplate = page.locator("#first-pitch-template summary").filter({ hasText: "Follow-up pitch" });
  await followUpTemplate.click();
  const dates = page.getByText(/Dates to discuss: Fri, Mar 12, 2027; Sat, Mar 13, 2027\./);
  await expect(dates).toBeVisible();
  await expect(page.getByRole("heading", { name: "Draft preview · Sample details" })).toBeVisible();
  await dates.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/reminder-template.png", scale: "css" });
  await fits(page);
  await followUpTemplate.click();
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await shot("large");
  await expect(page.getByTestId("campaign-followup-" + recipient.id)).toContainText("Jan 1, 2020");
  const dueDate = page.getByLabel("Follow-up date for Example Bluebird Hall");
  await dueDate.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/reminder-contact.png", scale: "css" });
  await page.evaluate(() => { document.documentElement.style.fontSize = ""; });

  // Give the reminder a current window, then change it after preparation.
  const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString();
  await request(path, "PATCH", { dateWindowStart: day(1), dateWindowEnd: day(32) });
  const prepared = await request("/booking-campaigns/follow-ups/prepare", "POST", { recipientIds: [recipient.id] });
  const id = prepared.approvals[0].approval.id;
  await request(path, "PATCH", expired);
  await page.goto("/booking");
  await expect(paused).toContainText("The saved reminder needs a fresh date check.");
  await shot("saved");
  await paused.getByRole("link", { name: "Review saved reminder" }).click();
  await expect(page.locator("#approval-" + id)).toBeInViewport();
  await page.goto("/approvals?reviewBand=unknown#approval-" + id);
  await expect(page.getByText(/Choose the original band/)).toBeVisible();
  await expect(page.locator("#approval-" + id)).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(await request("/approvals/" + id)).toMatchObject({ status: "pending", executionAttemptedAt: null });

  const fixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = fixture("../../../scripts/test-database.mjs");
  const { Client } = fixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  const role = (from: string, to: string) => db.query(
    'UPDATE "ArtistMembership" SET role=$1 WHERE "artistId"=$2 AND "operatorId"=$3 AND role=$4',
    [to, artistId, operatorId, from]);
  try {
    expect((await role("owner", "viewer")).rowCount).toBe(1);
    await page.goto("/booking");
    await expect(paused).toContainText("Ask a band member or owner");
    await expect(paused.getByRole("link")).toHaveCount(0);
    await shot("viewer");
    await page.goto("/booking?tab=campaigns");
    await expect(paused).toContainText("Ask a band member or owner");
    await expect(paused.getByRole("link")).toHaveCount(0);
    await shot("viewer-campaign");
    expect(writes).toEqual([]);
  } finally {
    await role("viewer", "owner");
    await db.end();
  }
});
