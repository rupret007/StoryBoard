import { bandInstantDay } from "@storyboard/shared";
import { reviewApproval } from "./approval-review";
import { expect, test, type Page } from "@playwright/test";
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

test("both approval routes show an unobstructed no-account receipt and keep captions in CSV", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const artistId = await createBand(page);
  const headers = { origin: web, "x-artist-id": artistId };
  const receipt = page.getByText(/Captions approved.*No social account is connected.*Nothing was posted.*Download CSV/);
  async function checkReceipt() {
    await expect(receipt).toBeInViewport({ ratio: 1 });
    await expect.poll(() => receipt.evaluate(node => {
      const box = node.getBoundingClientRect();
      return [box.top + 2, box.bottom - 2].every(y => node.contains(document.elementFromPoint(box.x + box.width / 2, y)));
    })).toBe(true);
  }

  await page.goto("/social");
  await page.getByLabel("Note", { exact: true }).fill("Friday rehearsal");
  await page.getByRole("button", { name: "Draft captions", exact: true }).click();
  await page.getByLabel("Facebook caption", { exact: true }).fill("Friday rehearsal at seven");
  await page.getByRole("button", { name: "Approve for export", exact: true }).click();
  await checkReceipt();
  await expect(page.getByTestId("social-approve-and-post")).toHaveCount(0);

  // Leave other items in the queue so the phone header could cover a sticky receipt.
  for (const note of ["First rehearsal", "Second rehearsal", "Third rehearsal", "Saturday soundcheck"]) {
    const draft = await page.request.post(api + "/social/drops", { headers, data: { note } });
    expect(draft.ok(), await draft.text()).toBe(true);
  }
  await page.goto("/approvals");
  const card = page.getByRole("article", { name: "Social post: Saturday soundcheck" });
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await card.getByRole("button", { name: "Carry out", exact: true }).click();
  await expect(card).toHaveCount(0);
  await checkReceipt();

  const workspace = await (await page.request.get(api + "/social", { headers })).json();
  expect(workspace.accounts).toHaveLength(0);
  const approved = workspace.posts.filter((post: { status: string }) => post.status === "approved");
  expect(approved).toHaveLength(2);
  await page.goto("/social");
  await page.getByLabel("Approval month").fill(bandInstantDay(approved[0].approval.approvedAt, null)!.slice(0, 7));
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download CSV" }).click();
  const file = await download;
  const text = await readFile(await file.path(), "utf8");
  expect(text).toContain("Friday rehearsal at seven");
  for (const post of approved) {
    expect(post.sendLogs).toHaveLength(0);
    expect(post.approval.status).toBe("executed");
    for (const target of post.targets) {
      expect(text).toContain(`"${target.platform}","${target.caption.replaceAll('"', '""')}"`);
    }
  }
});

test("owner approval with a lost response remains a single simulated send after refresh and replay", async ({ page }) => {
  const artistId = await setup(page);
  await page.getByLabel("Note", { exact: true }).fill("Rehearsal clip");
  await page.getByRole("button", { name: "Draft captions", exact: true }).click();
  await expect(page.getByTestId("social-approve-and-post")).toBeEnabled();
  await expect(page.getByRole("button", { name: "Approve & post", exact: true })).toBeEnabled();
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

    const changed = await page.request.patch(api + "/memberships", {
      headers: { origin: web, "x-artist-id": artistId },
      data: { artistId, operatorId: memberId, expectedRole: "member", role: "viewer" }
    });
    expect(changed.ok(), await changed.text()).toBe(true);
    await member.setViewportSize({ width: 390, height: 844 });
    for (const path of ["approvals", "approvals/quick"]) {
      await member.goto(web + "/" + path);
      const note = member.getByTestId("approvals-viewer-note");
      await expect(note).toContainText("Only an Admin can approve social posts");
      await expect(member.getByText(approval.title, { exact: true })).toBeVisible();
      await member.screenshot({ path: "e2e-artifacts/mobile-390/bandmate-" + path.replace("/", "-") + ".png" });
    }
  } finally { await context.close(); }
});
