import { reviewApproval } from "./approval-review";
import { createRequire } from "node:module";
import { expect, test, type Locator } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const path = "/manager/social-weekly-plans/campaign";

test.use({ viewport: { width: 390, height: 844 } });

test("Week saves only sourced per-account drafts and rejects stale campaign edits", async ({ page }) => {
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.memberships.find((m: { role: string }) => m.role === "owner").artistId;
  async function band(name: string) {
    const response = await page.request.post(api + "/onboarding/additional-artist", {
      headers: { origin }, data: { sourceArtistId, name: name + Date.now() }
    });
    expect(response.ok()).toBeTruthy();
    return (await response.json()).artistId as string;
  }
  const sibling = await band("Campaign sibling ");
  const artistId = await band("Campaign guide ");
  const headers = { origin, "x-artist-id": artistId };
  const post = (url: string, data: object, id = artistId) =>
    page.request.post(api + url, { headers: { ...headers, "x-artist-id": id }, data });
  expect((await post("/auth/session/artist", { artistId })).ok()).toBeTruthy();
  const baseTime = Date.now();
  async function show(id: string, days: number, locationName = "Friday Club", overlap = false) {
    // Same title and start is one show now. An overlap fixture needs its own title.
    const payload = { title: overlap ? `${locationName} same night` : "Friday Club", locationName, type: "gig", status: "confirmed",
      startsAt: new Date(baseTime + days * 86400000).toISOString(), timezone: "America/Chicago" };
    let response = await post("/events", payload, id);
    if (overlap) {
      expect(response.status()).toBe(409);
      expect((await response.json()).message).toContain("Conflicts on that date");
      response = await post("/events", { ...payload, acknowledgeConflicts: true }, id);
    }
    expect(response.ok(), await response.text()).toBeTruthy();
    return (await response.json()).id as string;
  }
  const eventId = await show(artistId, 7);
  const past = await show(artistId, -7);
  const foreign = await show(sibling, 7);
  const forbidden: string[] = [];
  await page.route(/^https?:\/\/(?:app\.metricool\.com|media\.invalid|tickets\.invalid)\//, route => route.abort());
  page.on("request", request => {
    if (/app\.metricool\.com|media\.invalid|tickets\.invalid/.test(request.url()) ||
        (/publish|schedule|approve-and-post|\/approve$/.test(request.url()) && request.method() !== "GET")) forbidden.push(request.url());
  });
  const guide = page.getByRole("region", { name: "Show campaign" });
  async function capture(state: string, anchor: Locator = guide) {
    await anchor.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
    await expect(anchor).toBeInViewport({ ratio: 0.95 });
    for (const control of await guide.locator("button:visible, select:visible, textarea:visible, a:visible, summary:visible").all()) {
      const box = await control.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box?.width).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const png = await page.screenshot({ path: "e2e-artifacts/mobile-390/social-campaign-" + state + ".png", fullPage: false, scale: "css" });
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([390, 844]);
  }
  await page.goto("/dashboard");
  await page.getByRole("link", { name: "Start Social Campaign" }).click();
  await expect(guide).toContainText("requires Pro");
  await expect(guide.getByRole("link", { name: "View plan and usage" })).toHaveAttribute("href", "/settings#plan-title");
  expect((await post(path, { action: "preview", eventId, goal: "attendance" })).status()).toBe(402);
  await expect(guide.getByRole("link", { name: "Open Shows" })).toHaveAttribute("href", "/operations?tab=events#upcoming-shows");
  await capture("denied");

  // Only these two disposable workspaces in the guarded Playwright database.
  const fixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = fixture("../../../scripts/test-database.mjs");
  const { Client } = fixture("pg");

  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  try {
    const result = await db.query(`UPDATE "ArtistPlan" SET plan = 'pilot'
      WHERE "artistId" IN ($1,$2) AND plan = 'free'`, [artistId, sibling]);
    expect(result.rowCount).toBe(2);
    const ready = await db.query(`SELECT count(*)::int AS n FROM "ApprovalRequest"
      WHERE "artistId" = $1 AND "eventId" = $2 AND "actionType" = 'show_promotion_review'`, [artistId, eventId]);
    const skipped = await db.query(`SELECT count(*)::int AS n FROM "ApprovalRequest"
      WHERE "artistId" = $1 AND "eventId" = $2 AND "actionType" = 'show_promotion_review'`, [artistId, past]);
    expect(ready.rows[0].n).toBe(1);
    expect(skipped.rows[0].n).toBe(0);
  } finally {
    await db.end();
  }
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const upload = await post("/social/media", { filename: "club-poster.png", mimeType: "image/png", byteSize: png.length });
  expect(upload.ok()).toBeTruthy();
  const { id: assetId } = await upload.json();
  const media = "/social/media/" + assetId;
  expect((await page.request.put(api + media + "/chunks", { data: png, headers: { ...headers,
    "content-type": "application/octet-stream", "content-range": `bytes 0-${png.length - 1}/${png.length}` } })).ok()).toBeTruthy();
  expect((await post(media + "/complete", {})).ok()).toBeTruthy();
  const loads: string[] = [];
  page.on("request", request => {
    if (request.url().includes(media + "/")) loads.push(request.url());
  });
  await page.reload();
  await expect(guide).toContainText("No active accounts");
  await expect(guide.getByRole("link", { name: "Check Connections" })).toHaveAttribute("href", "/social?tab=connections");
  const starter = guide.getByRole("link", { name: "Promote this show" });
  await expect(starter).toHaveAttribute("href", "/operations/events/" + eventId + "/promotion");
  await capture("empty");
  await page.route("**" + path, route => route.fulfill({ status: 503, json: { message: "Unavailable" } }));
  await page.reload();
  await expect(guide).toContainText("Try again");
  await capture("error");
  await page.unroute("**" + path);
  for (const id of [artistId, sibling]) expect((await post("/social/demo-accounts", {}, id)).ok()).toBeTruthy();
  const blogId = String(baseTime);
  const linked = await page.request.put(api + "/social/metricool", { headers, data: { blogId } });
  expect(linked.ok(), await linked.text()).toBeTruthy();
  const duplicate = await page.request.put(api + "/social/metricool", {
    headers: { ...headers, "x-artist-id": sibling }, data: { blogId }
  });
  expect(duplicate.status()).toBe(409);
  await guide.getByRole("button", { name: "Retry" }).press("Enter");
  await expect(guide.getByLabel("Upcoming show")).toBeVisible();
  const preview = { action: "preview", eventId, goal: "share", assetId };
  expect((await post(path, { ...preview, eventId: past })).status()).toBe(409);
  expect((await post(path, { ...preview, eventId: foreign })).status()).toBe(409);
  expect((await post(path, { ...preview, eventId: foreign }, sibling)).status()).toBe(409);
  const other = await (await post(path, { action: "preview", goal: "share", eventId: foreign }, sibling)).json();
  const current = await (await post(path, preview)).json();
  const save = { ...preview, action: "save", accountId: current.previews[0].accountId,
    binding: current.previews[0].binding, caption: "See you there!" };
  expect((await post(path, { ...save, accountId: other.previews[0].accountId })).status()).toBe(409);
  await checkWrites(0, 0);
  await guide.getByLabel("Upcoming show").selectOption(eventId);
  await guide.getByLabel("Goal").selectOption("share");
  await guide.getByLabel("Asset", { exact: true }).selectOption(assetId);
  const generate = guide.getByRole("button", { name: "Preview drafts" });
  await page.route("**" + path, route => route.fulfill({ status: 503, json: { message: "Unavailable" } }), { times: 1 });
  await generate.press("Enter");
  await expect(guide.getByRole("alert")).toContainText("Try again");
  await expect(guide.getByLabel("Upcoming show")).toHaveValue(eventId);
  await generate.press("Enter");
  const first = guide.getByRole("tab").first();
  await expect(guide).toContainText(`Metricool brand ${blogId}`);
  await expect(guide).toContainText("club-poster.png · Rights unverified");
  await expect(guide).toContainText("Share the show details.");
  await expect(guide).toContainText("America/Chicago");
  await expect(guide.getByRole("tab")).toHaveCount(3);
  for (const name of ["Facebook", "Instagram", "YouTube"]) await expect(guide.getByRole("tab", { name })).toBeVisible();
  await expect(guide.getByRole("tab", { selected: true })).toHaveClass(/sb-btn-primary/);
  await capture("evidence", guide.getByRole("link", { name: "Show source" }));
  expect(loads).toEqual([]);
  const fileUrl = api + media + "/file?artistId=" + encodeURIComponent(artistId);
  expect((await post("/auth/session/artist", { artistId: sibling })).ok()).toBeTruthy();
  expect((await page.request.get(api + media + "/file")).status()).toBe(404);
  expect((await page.request.get(fileUrl, { headers: { "x-artist-id": sibling } })).status()).toBe(400);
  expect((await page.request.get(fileUrl + "&artistId=" + sibling)).status()).toBe(400);
  expect((await page.request.get(api + media + "/file?artistId=nonmember")).status()).toBe(403);
  await page.route(fileUrl, route => route.fulfill({ status: 404 }), { times: 1 });
  await guide.getByText("Preview saved media").press("Enter");
  await expect(guide.getByRole("alert")).toContainText("Media unavailable");
  await guide.getByRole("button", { name: "Retry media" }).press("Enter");
  await expect.poll(() => guide.getByRole("img").evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(1);
  expect(loads).toEqual([fileUrl, fileUrl]);
  expect((await post("/auth/session/artist", { artistId }, sibling)).ok()).toBeTruthy();
  await guide.getByText("Preview saved media").press("Enter");
  await first.press("End");
  await expect(guide.getByRole("tab", { name: "YouTube" })).toBeFocused();
  await page.keyboard.press("Home");
  await expect(first).toBeFocused();
  await first.press("ArrowRight");
  await expect(guide.getByRole("tabpanel")).toContainText("club-poster.png");
  await expect(guide.getByRole("tabpanel")).toContainText(/instagram/i);
  await expect(guide.getByRole("textbox", { name: "Instagram caption" })).toBeVisible();
  await expect(guide.getByRole("tab").nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(guide.getByRole("link", { name: "Show source" })).toHaveAttribute("href", "/operations/events/" + eventId);
  await guide.getByRole("textbox").fill("Instagram only");
  await guide.getByRole("tab").nth(1).press("ArrowLeft");
  await expect(guide.getByRole("textbox")).not.toHaveValue("Instagram only");
  await guide.getByRole("button", { name: "More energy" }).press("Enter");
  await expect(guide).toContainText("Before");
  const saveButton = guide.getByRole("button", { name: "Save draft" });
  await capture("compare", guide.getByRole("textbox"));
  await expect(saveButton).toBeInViewport({ ratio: 1 });
  const edited = await guide.getByRole("textbox").inputValue();
  await page.route("**" + path, route => route.fulfill({ status: 503, json: { message: "Unavailable" } }), { times: 1 });
  await saveButton.press("Enter");
  await expect(guide.getByRole("alert")).toContainText("Try again");
  await expect(guide.getByRole("textbox")).toHaveValue(edited);
  await capture("save-error", saveButton);
  await guide.getByRole("button", { name: "Save draft" }).press("Enter");
  await expect(guide).toContainText("Draft saved");
  expect((await post(path, save)).status()).toBe(409);
  await guide.getByRole("textbox").fill("Bring your friends!");
  await guide.getByRole("button", { name: "Save draft" }).click();
  await expect(guide).toContainText("Revision 2");
  await guide.getByText("Revision history (2)").press("Enter");
  await expect(guide.getByText(/Revision 1 · Confirmed show/)).toBeVisible();
  await capture("success", saveButton);
  await first.press("ArrowRight");
  await expect(guide.getByRole("textbox")).toHaveValue("Instagram only");
  const saved = await (await post(path, preview)).json();
  expect(saved.previews[0].history).toHaveLength(2);
  expect(saved.previews[1].history).toHaveLength(0);
  for (const [venue, blocked] of [["Friday Club", true], ["Saturday Theatre", false]] as const) {
    const sameTime = await show(artistId, 7, venue, true);
    const response = await post(path, { ...preview, eventId: sameTime });
    expect(response.ok()).toBeTruthy();
    const [facebook, instagram] = (await response.json()).previews;
    expect(facebook.blocked).toBe(blocked);
    expect(instagram.blocked).toBe(false);
  }
  const social = await (await page.request.get(api + "/social", { headers })).json();
  expect(social.posts).toHaveLength(1);
  expect(social.posts[0]).toMatchObject({ approvalRequestId: null, metricoolPostId: null, sendLogs: [],
    targets: [{ enabled: false, isDraftOnly: true }] });
  async function checkWrites(posts: number, approvals: number) {
    const checks = new Client({ connectionString: requireTestDatabaseUrl() });
    await checks.connect();
    try {
      const result = await checks.query(`SELECT
        (SELECT count(*)::int FROM "SocialPost" WHERE "artistId" = $1) AS posts,
        (SELECT count(*)::int FROM "ApprovalRequest" WHERE "artistId" = $1 AND "actionType" <> 'show_promotion_review') AS approvals,
        (SELECT count(*)::int FROM "SocialSendLog" WHERE "artistId" = $1) AS sends`, [artistId]);
      expect(result.rows[0]).toEqual({ posts, approvals, sends: 0 });
    } finally {
      await checks.end();
    }
  }
  await checkWrites(1, 0);

  // Set up a review-only promotion outside the guide, using the ordinary decision path.
  const promotion = "/events/" + eventId + "/promotion";
  const workspace = await (await page.request.get(api + promotion, { headers })).json();
  const ticketUrl = "https://tickets.invalid/".padEnd(500, "a");
  const prepared = await post(promotion + "/prepare", { expectedRevision: workspace.revision,
    details: { ticketType: "Tickets", ticketUrl } });
  expect(prepared.ok()).toBeTruthy();
  const approvalPath = "/approvals/" + (await prepared.json()).approval.id;
  const review = await (await page.request.get(api + approvalPath, { headers })).json();
  expect((await post(approvalPath + "/approve", reviewApproval(review))).ok()).toBeTruthy();
  await guide.getByLabel("Goal").selectOption("tickets");
  await guide.getByRole("button", { name: "Preview drafts" }).press("Enter");
  await guide.getByRole("tab", { name: "Instagram" }).click();
  const evidence = guide.getByText(ticketUrl, { exact: true });
  await expect(evidence).toBeHidden();
  await guide.getByText("Verified ticket link", { exact: true }).press("Enter");
  await expect(evidence).toBeVisible();
  await capture("long-ticket", evidence);
  const short = await guide.getByRole("textbox").inputValue();
  expect(short.length).toBeLessThanOrEqual(300);
  expect(short).not.toContain("https");
  await saveButton.press("Enter");
  await expect(guide).toContainText("Draft saved");
  const afterTickets = await (await post(path, { ...preview, goal: "tickets" })).json();
  expect(afterTickets.previews[0].history).toEqual(saved.previews[0].history);
  expect(afterTickets.previews[1].history).toEqual([short]);
  await checkWrites(2, 0);
  const approvedPromo = new Client({ connectionString: requireTestDatabaseUrl() });
  await approvedPromo.connect();
  try {
    const result = await approvedPromo.query(`SELECT status FROM "ApprovalRequest"
      WHERE "artistId" = $1 AND "eventId" = $2 AND "actionType" = 'show_promotion_review'
      ORDER BY "createdAt" DESC, id DESC LIMIT 1`, [artistId, eventId]);
    expect(result.rows[0]?.status).toBe("approved");
  } finally {
    await approvedPromo.end();
  }
  expect(forbidden).toEqual([]);
});
