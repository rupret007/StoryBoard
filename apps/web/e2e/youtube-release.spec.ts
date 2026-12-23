import { expect, test, type Page } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const LOCAL = "2040-12-23T17:00";
const PUBLISH_AT = "2040-12-23T23:00:00.000Z";
const MANAGE_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";

async function setup(page: Page, name: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const sourceArtistId = me.memberships.find((row: { role: string }) => row.role === "owner").artistId;
  const created = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web }, data: { sourceArtistId, name: `${name} ${Date.now()}` }
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { artistId } = await created.json();
  expect((await page.request.post(`${api}/auth/session/artist`, { headers: { origin: web }, data: { artistId } })).ok()).toBe(true);
  const headers = { origin: web, "x-artist-id": artistId as string };
  expect((await page.request.post(`${api}/social/demo-accounts`, { headers })).ok()).toBe(true);
  await page.goto("/social");
  return headers;
}

async function isolateYouTube(page: Page) {
  const submit = page.getByTestId("social-approve-and-post");
  await expect(page.getByTestId("youtube-release-problem")).toContainText("separately");
  await expect(submit).toBeDisabled();
  const other = ["Facebook", "Instagram"].map((platform) => page.getByRole("checkbox", { name: `Include ${platform}` }));
  for (const toggle of other) await expect(toggle).toBeChecked();
  await page.getByRole("button", { name: "Use YouTube only" }).click();
  for (const toggle of other) {
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toBeDisabled();
  }
  await expect(page.getByTestId("youtube-release-problem")).toHaveCount(0);
  await expect(submit).toBeEnabled();
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test("phone upload shows the full schedule before approval and keeps it when reopened", async ({ page }) => {
  const headers = await setup(page, "YouTube schedule");
  await expect(page.getByTestId("social-file-input")).toBeEnabled();
  // Synthetic bytes. The disposable API runs with simulated posting, so nothing can reach YouTube.
  await page.getByTestId("social-file-input").setInputFiles({ name: "clip.mp4", mimeType: "video/mp4", buffer: Buffer.from("synthetic clip") });
  await expect(page.getByTestId("social-upload-progress")).toContainText("Stored clip.mp4");
  await page.getByLabel("Note", { exact: true }).fill("Rehearsal clip");
  await page.getByRole("button", { name: "Draft captions", exact: true }).click();

  const summary = page.getByTestId("youtube-release-summary");
  const approve = page.getByTestId("social-approve-and-post");
  await expect(summary).toContainText("Keep private");
  await expect(page.getByTestId("youtube-decision")).toHaveCount(0);
  await expect(approve).toBeEnabled();

  await page.getByRole("radio", { name: /Schedule a public release/ }).check();
  await expect(page.getByTestId("youtube-release-problem")).toContainText("complete date");
  await expect(approve).toBeDisabled();
  const when = page.getByLabel("Release date and time");
  await when.fill("2020-01-01T10:00");
  await expect(page.getByTestId("youtube-release-problem")).toContainText("future");
  await when.fill("2040-11-04T01:30");
  await expect(page.getByTestId("youtube-release-problem")).toContainText("occurs twice");
  await when.fill(LOCAL);
  await isolateYouTube(page);
  await page.getByRole("radio", { name: /Keep private/ }).check();
  for (const platform of ["Facebook", "Instagram"]) {
    const sibling = page.getByRole("checkbox", { name: `Include ${platform}` });
    await expect(sibling).toBeEnabled();
    await expect(sibling).not.toBeChecked();
  }
  await page.getByRole("radio", { name: /Schedule a public release/ }).check();
  await when.fill(LOCAL);
  await expect(approve).toHaveText("Simulate YouTube schedule");
  for (const fact of ["youtube", "New upload: clip.mp4", "Not made for kids", "Schedule a public release", "Dec 23, 2040", "5:00 PM CST", "America/Chicago"]) {
    await expect(summary).toContainText(fact);
  }
  const decision = page.getByTestId("youtube-decision");
  await expect(decision).toContainText("5:00 PM CST (America/Chicago)");
  await expect(decision).toBeInViewport();
  await expect(approve).toBeInViewport({ ratio: 1 });
  const box = await approve.boundingBox();
  const nav = await page.getByTestId("band-tab-bar").boundingBox();
  expect(box!.y + box!.height).toBeLessThanOrEqual(nav!.y);
  for (const label of ["Keep private", "Keep unlisted", "Publish publicly now", "Schedule a public release"]) {
    const box = await page.locator("label").filter({ hasText: label }).boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  await fits(page);
  await summary.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/youtube-schedule-review.png" });

  const saving = page.waitForResponse(response => response.url() === api + "/social/save-draft" && response.request().method() === "POST");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  const saved = await saving;
  expect(saved.ok(), await saved.text()).toBe(true);
  expect((await saved.json()).sendLogs).toEqual([]);
  await expect(page.getByText(/Draft saved\. An owner/)).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Rehearsal clip", exact: true }).click();
  await expect(summary).toContainText("5:00 PM CST (America/Chicago)");
  await expect(approve).toHaveText("Simulate YouTube schedule");
  const sent = page.waitForResponse((response) => response.url() === `${api}/social/approve-and-post` && response.request().method() === "POST");
  await approve.click();
  const response = await sent;
  expect(response.ok(), await response.text()).toBe(true);
  const posted = await response.json();
  expect(posted.status).toBe("simulated");
  expect(posted.sendLogs.map((row: { platform: string }) => row.platform)).toEqual(["youtube"]);
  await expect(page.getByTestId("social-receipt-youtube")).toContainText("Simulated - nothing sent");
  await expect(page.getByTestId("youtube-check")).toHaveCount(0);
  await expect(page.getByTestId("social-metricool-handoff")).toHaveCount(0);

  await page.reload();
  await page.getByRole("button", { name: "Rehearsal clip", exact: true }).click();
  await expect(summary).toContainText("5:00 PM CST (America/Chicago)");
  await expect(page.getByTestId("youtube-release").getByRole("radio")).toHaveCount(0);

  const check = await page.request.post(`${api}/social/posts/${posted.id}/youtube-check`, { headers, data: { targetId: posted.targets.find((row: { platform: string }) => row.platform === "youtube").id } });
  expect(check.status(), "a shared dev login cannot reach a provider").toBe(403);
  await fits(page);
});

test("phone reuses an existing private upload, then reads back the confirmed schedule", async ({ page }) => {
  const headers = await setup(page, "YouTube reuse");
  const drafted = page.waitForResponse((response) => response.url() === `${api}/social/drops` && response.request().method() === "POST");
  await page.getByLabel("Note", { exact: true }).fill("Release the rehearsal");
  await page.getByRole("button", { name: "Draft captions", exact: true }).click();
  const draft = await (await drafted).json();
  const workspace = await (await page.request.get(`${api}/social`, { headers })).json();
  const target = draft.targets.find((row: { platform: string }) => row.platform === "youtube");

  const liveDraft = { ...draft, targets: draft.targets.map((row: { id: string }) =>
    row.id === target.id ? { ...row, accountAdapterMode: "real" } : row) };

  // Controlled provider responses. The server is simulated, and every live-looking answer is supplied here.
  const upload = { targetId: "prior-target", postId: "prior-post", needsCheck: false, channel: target.accountLabel, channelId: target.accountExternalId, title: "Rehearsal take",
    caption: "Words already on YouTube", tags: ["live"], madeForKids: true, metadataHash: "a".repeat(64),
    uploadedAt: "2030-01-01T00:00:00.000Z", restrictions: [] };
  let checks = 0;
  let approvals = 0;
  let state = "scheduled";
  const submissions: Array<{ targets: Array<Record<string, unknown>> }> = [];
  const released = () => ({ ...draft, status: state === "scheduled" ? "youtube_scheduled" : "posted",
    approval: { ...draft.approval, status: "executed" },
    sendLogs: [{ id: "log", platform: "youtube", outcome: "private_upload", externalPostId: "vid_private1", errorMessage: null,
      attemptedAt: "2040-12-01T18:00:00.000Z", adapterMode: "real" }],
    targets: liveDraft.targets.map((row: { id: string }) => row.id !== target.id ? { ...row, enabled: false, status: "skipped" } : {
      ...row, caption: upload.caption, title: upload.title, tags: upload.tags, externalPostId: state === "public" ? "vid_private1" : null,
      status: state === "scheduled" ? "youtube_scheduled" : "posted",
      youtubeRelease: { visibility: "schedule", local: LOCAL, timeZone: "America/Chicago", sourceTargetId: upload.targetId },
      youtube: { state, checkedAt: state === "public" ? "2040-12-23T23:02:00.000Z" : "2040-12-01T18:00:00.000Z", publishAt: state === "scheduled" ? PUBLISH_AT : null,
        publishedAt: state === "public" ? PUBLISH_AT : null, processing: false, madeForKids: true, title: upload.title,
        restrictions: state === "public" ? ["Playback blocked in 2 countries or regions"] : [], watchPage: state === "public" ? "reachable" : "not_checked" }
    }) });
  let scopes = ["https://www.googleapis.com/auth/youtube.upload"];
  await page.route((url) => url.href === `${api}/social`, (route) => route.fulfill({ json: { ...workspace, adapterMode: "real",
    posts: [liveDraft], connect: { ...workspace.connect, youtube_publish: true },
    connections: [{ provider: "youtube_publish", status: "active", accountLabel: target.accountLabel, scopes }] } }));
  await page.route(`${api}/social/youtube/uploads`, (route) => route.fulfill({ json: { uploads: [upload] } }));
  await page.route(`${api}/social/posts/*/youtube-check`, (route) => {
    checks += 1;
    return route.fulfill({ json: approvals ? released() : draft });
  });
  await page.route(`${api}/social/approve-and-post`, (route) => {
    approvals += 1;
    submissions.push(route.request().postDataJSON());
    return route.fulfill({ json: released() });
  });

  await page.getByRole("button", { name: "Refresh status", exact: true }).click();
  const useExisting = page.getByRole("radio", { name: "Use a private upload already on this channel" });
  await expect(useExisting).toBeDisabled();
  await expect(page.getByTestId("youtube-release-problem")).toContainText("Reconnect");
  await expect(page.getByTestId("social-approve-and-post")).toBeDisabled();
  await page.getByRole("radio", { name: /Keep unlisted/ }).check();
  await expect(page.getByTestId("youtube-release-problem")).toContainText("Reconnect");
  await expect(page.getByTestId("social-approve-and-post")).toBeDisabled();
  // Reconnecting cannot discard a pending visibility edit without the owner's decision.
  scopes = [MANAGE_SCOPE];
  const refresh = page.getByRole("button", { name: "Refresh status", exact: true });
  let warning = "";
  page.once("dialog", async (dialog) => {
    warning = dialog.message();
    await dialog.dismiss();
  });
  await refresh.click();
  expect(warning).toContain("visibility or release time");
  await expect(page.getByRole("radio", { name: /Keep unlisted/ })).toBeChecked();
  await expect(useExisting).toBeDisabled();
  expect([checks, approvals]).toEqual([0, 0]);
  page.once("dialog", (dialog) => dialog.accept());
  await refresh.click();
  await expect(useExisting).toBeEnabled();
  await expect(page.getByRole("radio", { name: /Keep private/ })).toBeChecked();
  await useExisting.check();
  await expect(page.getByTestId("social-approve-and-post")).toBeDisabled();
  await page.getByRole("combobox", { name: /Private upload/ }).selectOption("prior-target");
  const summary = page.getByTestId("youtube-release-summary");
  await expect(summary).toContainText("Existing upload: Rehearsal take");
  await expect(summary).toContainText("Made for kids");
  expect(checks).toBe(1);
  await expect(page.getByRole("textbox", { name: "YouTube caption" })).toBeDisabled();
  await expect(page.getByRole("textbox", { name: "YouTube caption" })).toHaveValue("Words already on YouTube");
  await page.getByRole("radio", { name: /Schedule a public release/ }).check();
  await page.getByLabel("Release date and time").fill(LOCAL);
  await isolateYouTube(page);
  await expect(page.getByTestId("social-approve-and-post")).toHaveText("Approve & schedule YouTube");
  await expect(page.getByTestId("youtube-decision")).toContainText("5:00 PM CST (America/Chicago)");
  await expect(page.getByText("Nothing is uploaded again.", { exact: false })).toBeVisible();
  await fits(page);
  await summary.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/youtube-reuse-review.png" });

  await page.getByTestId("social-approve-and-post").dblclick();
  const receipt = page.getByTestId("youtube-release-receipt");
  await expect(page.getByTestId("social-metricool-handoff")).toHaveCount(0);
  const watch = receipt.getByRole("link", { name: "Watch on YouTube" });
  await expect(watch).toHaveCount(0);
  await expect(receipt).toContainText("YouTube has the release set for");
  await expect(receipt).toContainText("5:00 PM CST (America/Chicago)");
  await expect(page.getByTestId("social-receipt-youtube")).toContainText("Scheduled on YouTube - confirmed, not public yet");
  await expect(page.getByTestId("youtube-recent-status")).toContainText("5:00 PM CST");
  expect(approvals).toBe(1);
  expect(submissions[0]!.targets.filter((row) => row.enabled)).toHaveLength(1);
  const sentTarget = submissions[0]!.targets.find((row) => row.id === target.id)!;
  expect(sentTarget).toMatchObject({ youtubeMetadataHash: upload.metadataHash,
    youtubeRelease: { visibility: "schedule", local: LOCAL, timeZone: "America/Chicago", sourceTargetId: "prior-target" } });
  expect(JSON.stringify(submissions)).not.toContain("vid_private1");

  // After the release time, the same read-only button records the public state and its limits.
  await page.clock.setFixedTime(new Date("2040-12-23T23:02:00.000Z"));
  state = "public";
  const check = page.getByTestId("youtube-check");
  expect((await check.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await check.click();
  await expect(page.getByTestId("social-receipt-youtube")).toContainText("Public post confirmed");
  await expect(watch).toHaveAttribute("href", "https://www.youtube.com/watch?v=vid_private1");
  expect((await watch.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await expect(receipt).toContainText("5:02 PM CST");
  await expect(receipt).toContainText("Playback blocked in 2 countries or regions");
  expect(approvals).toBe(1);
  await fits(page);
  await receipt.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/youtube-public-readback.png" });

  // The server never saw that decision, so its real draft still waits as an ordinary private upload.
  await page.goto("/approvals");
  await expect(page.getByTestId("approval-youtube-release")).toContainText("Keep private");
  await fits(page);
});
