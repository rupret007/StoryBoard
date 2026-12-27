import { reviewApproval } from "./approval-review";
import { expect, test, type Page } from "@playwright/test";
import { bandInstantDay } from "@storyboard/shared";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createHmac, randomUUID } from "node:crypto";

const api = process.env.E2E_API_URL ?? "http://127.0.0.1:4000";
const web = process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000";

async function createBand(page: Page) {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const result = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { name: `Social review ${randomUUID()}`, sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId }
  });
  expect(result.ok(), await result.text()).toBe(true);
  const fresh = await (await page.request.get(`${api}/auth/me`)).json();
  const artistId = fresh.currentArtistId;
  expect(artistId).toBeTruthy();
  return artistId as string;
}

async function setup(page: Page) {
  const artistId = await createBand(page);
  const demo = await page.request.post(`${api}/social/demo-accounts`, {
    headers: { origin: web, "x-artist-id": artistId }
  });
  expect(demo.ok(), await demo.text()).toBe(true);
  await page.goto("/social");
  return artistId;
}

test("a non-HTTPS media link can be corrected without losing the draft note", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await createBand(page);
  await page.goto("/social");
  const note = page.getByLabel("Note", { exact: true });
  const url = page.getByLabel("Optional public https URL");
  const draft = page.getByRole("button", { name: "Draft captions", exact: true });
  await note.fill("Doors at seven");
  await url.fill("http://example.invalid/poster.png");
  await draft.click();
  const alert = page.getByRole("alert").filter({ hasText: "public HTTPS link" });
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(note).toHaveValue("Doors at seven");
  await url.clear();
  await draft.click();
  await expect(page.getByRole("textbox", { name: "Facebook caption", exact: true })).toBeVisible();
  await expect(alert).toHaveCount(0);
});

for (const surface of ["Social", "Approvals"]) {
  test(`${surface} keeps approved captions in Download CSV with no connected account`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const artistId = await createBand(page);
    await page.goto("/social");
    await page.getByLabel("Note", { exact: true }).fill("Friday at the room");
    const created = page.waitForResponse(response => response.url() === api + "/social/drops" && response.request().method() === "POST");
    await page.getByRole("button", { name: "Draft captions", exact: true }).click();
    const draft = await (await created).json();
    const facebook = page.getByRole("textbox", { name: "Facebook caption", exact: true });
    await expect(facebook).toBeVisible();
    if (surface === "Social") await facebook.fill("See you at the show on Friday.");
    const captions = await Promise.all(["Facebook", "Instagram", "YouTube"].map(async platform => ({
      platform: platform.toLowerCase(),
      caption: await page.getByRole("textbox", { name: platform + " caption", exact: true }).inputValue()
    })));

    if (surface === "Social") {
      const postButton = page.getByRole("button", { name: "Approve & post", exact: true });
      await postButton.click();
      await expect(page.getByTestId("social-approve-and-post")).toHaveCount(0);
    } else {
      await page.goto("/approvals");
      await page.getByRole("button", { name: "Approve", exact: true }).click();
      const carryOut = page.getByRole("button", { name: "Carry out", exact: true });
      await carryOut.click();
      await expect(carryOut).toHaveCount(0);
    }
    const notice = page.getByText("Captions approved. No social account is connected for this post. Nothing was posted.", { exact: true });
    await expect(notice).toBeInViewport({ ratio: 1 });
    await expect(page.getByText(/Approval failed|Outcome unknown|Do not run this request again/i)).toHaveCount(0);
    await page.screenshot({ path: `e2e-artifacts/mobile-390/no-account-${surface}.png` });

    const post = await (await page.request.get(api + "/social/posts/" + draft.id, { headers: { "x-artist-id": artistId } })).json();
    expect(post.status).toBe("approved");
    expect(post.approvedWithoutAccount).toBe(true);
    expect(post.sendLogs).toEqual([]);
    const day = bandInstantDay(post.approval.approvedAt, null)!;
    await page.goto("/social");
    await page.getByLabel("Approval month").fill(day.slice(0, 7));
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download CSV" }).click();
    const csv = await readFile(await (await download).path(), "utf8");
    for (const { platform, caption } of captions) {
      expect(csv).toContain(`"${day}","${platform}","${caption.replaceAll('"', '""')}",""`);
    }
  });
}

test("owner approval with a lost response remains a single simulated send after refresh and replay", async ({ page }) => {
  const artistId = await setup(page);
  await page.getByLabel("Note", { exact: true }).fill("Rehearsal clip");
  await page.getByRole("button", { name: "Draft captions", exact: true }).click();
  await expect(page.getByTestId("social-approve-and-post")).toBeEnabled();
  const before = await (await page.request.get(`${api}/social`, { headers: { "x-artist-id": artistId } })).json();
  expect(before.posts).toHaveLength(1);
  const draft = before.posts[0];
  expect(draft.sendLogs).toHaveLength(0);
  let submitted: unknown;
  await page.route("**/social/approve-and-post", async (route) => {
    submitted = route.request().postDataJSON();
    const response = await route.fetch();
    expect(response.ok(), await response.text()).toBe(true);
    await route.abort("failed");
  });
  await page.getByTestId("social-approve-and-post").click();
  await expect(page.locator("p[role='alert']")).toContainText("A send may have started");
  await expect(page.getByTestId("social-approve-and-post")).toBeDisabled();
  await page.getByRole("button", { name: "Refresh status", exact: true }).click();
  for (const platform of ["facebook", "instagram", "youtube"]) {
    await expect(page.getByTestId(`social-receipt-${platform}`)).toContainText("Simulated - nothing sent");
  }
  await expect(page.getByTestId("social-approve-and-post")).toBeDisabled();
  await expect(page.getByRole("textbox", { name: "Facebook caption" })).toBeDisabled();
  const replay = await page.request.post(`${api}/social/approve-and-post`, {
    headers: { origin: web, "x-artist-id": artistId }, data: submitted
  });
  expect(replay.ok(), await replay.text()).toBe(true);
  const posted = await replay.json();
  expect(posted.status).toBe("simulated");
  expect(posted.sendLogs).toHaveLength(3);
  expect(posted.sendLogs.every((log: { outcome: string }) => log.outcome === "simulated")).toBe(true);
  await page.reload();
  await page.getByRole("button", { name: "Rehearsal clip", exact: true }).click();
  await expect(page.getByTestId("social-receipt-facebook")).toContainText("Simulated - nothing sent");
});

test("members can review drafts but cannot approve, reject, or execute social work", async ({ page, browser }) => {
  const artistId = await setup(page);
  const created = await page.request.post(`${api}/social/drops`, {
    headers: { origin: web, "x-artist-id": artistId }, data: { note: "Band rehearsal", platforms: ["facebook"] }
  });
  expect(created.ok(), await created.text()).toBe(true);
  const draft = await created.json();
  const requireFixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = requireFixture("../../../scripts/test-database.mjs");
  const { Client } = requireFixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  const memberId = `social-member-${randomUUID()}`;
  await db.connect();
  try {
    await db.query('INSERT INTO "Operator" (id,email,"updatedAt") VALUES ($1,$2,NOW())', [memberId, `${memberId}@example.test`]);
    await db.query('INSERT INTO "ArtistMembership" (id,"artistId","operatorId",role) VALUES ($1,$2,$3,\'member\')', [randomUUID(), artistId, memberId]);
  } finally { await db.end(); }
  const secret = process.env.SESSION_SECRET;
  expect(secret).toBeTruthy();
  const payload = Buffer.from(JSON.stringify({ v: 1, operatorId: memberId, currentArtistId: artistId, iat: Date.now(), exp: Date.now() + 3600000 })).toString("base64url");
  const signature = createHmac("sha256", secret!).update(payload).digest("base64url");
  const context = await browser.newContext();
  try {
    await context.addCookies([{ name: "sb_session", value: `${payload}.${signature}`, url: web, httpOnly: true, sameSite: "Lax" }]);
    const member = await context.newPage();
    await member.goto(`${web}/social`);
    await member.getByRole("button", { name: "Band rehearsal", exact: true }).click();
    await expect(member.getByText("Only an owner can approve and post.")).toBeVisible();
    await expect(member.getByTestId("social-approve-and-post")).toBeDisabled();
    const approval = await (await member.request.get(`${api}/approvals/${draft.approvalRequestId}`, { headers: { "x-artist-id": artistId } })).json();
    for (const path of [
      "/social/approve-and-post",
      `/approvals/${draft.approvalRequestId}/approve`,
      `/approvals/${draft.approvalRequestId}/reject`,
      `/approvals/${draft.approvalRequestId}/execute`
    ]) {
      const denied = await member.request.post(`${api}${path}`, {
        headers: { origin: web, "x-artist-id": artistId },
        data: path.startsWith("/approvals/") ? reviewApproval(approval) : { postId: draft.id, reviewFingerprint: draft.reviewFingerprint }
      });
      expect(denied.status()).toBe(403);
    }
    const unchanged = await (await member.request.get(`${api}/social/posts/${draft.id}`, { headers: { "x-artist-id": artistId } })).json();
    expect(unchanged.approval.status).toBe("pending");
    expect(unchanged.sendLogs).toHaveLength(0);
  } finally { await context.close(); }
});
