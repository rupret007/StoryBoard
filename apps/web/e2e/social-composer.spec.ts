import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test("phone Social starts a new drop, keeps approval reachable through caption review, and prevents reapproval", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const sourceArtistId = me.memberships.find((membership: { role: string }) => membership.role === "owner").artistId;
  const createdBand = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId, name: `Test Band Social E2E ${Date.now()}` }
  });
  expect(createdBand.ok(), await createdBand.text()).toBe(true);
  const { artistId } = await createdBand.json();
  const selected = await page.request.post(`${api}/auth/session/artist`, {
    headers: { origin: web }, data: { artistId }
  });
  expect(selected.ok()).toBe(true);
  const headers = { origin: web, "x-artist-id": artistId };
  const demo = await page.request.post(`${api}/social/demo-accounts`, { headers });
  expect(demo.ok(), await demo.text()).toBe(true);
  const oldDrop = await page.request.post(`${api}/social/drops`, {
    headers, data: { note: "Previous rehearsal", platforms: ["facebook"] }
  });
  expect(oldDrop.ok(), await oldDrop.text()).toBe(true);
  const oldPost = await oldDrop.json();
  const oldSend = await page.request.post(`${api}/social/approve-and-post`, {
    headers,
    data: { postId: oldPost.id, reviewFingerprint: oldPost.reviewFingerprint }
  });
  expect(oldSend.ok(), await oldSend.text()).toBe(true);
  expect((await oldSend.json()).approval.status).toBe("executed");

  const requests: Array<{ path: string; method: string }> = [];
  page.on("request", (request) => {
    if (request.url().startsWith(`${api}/social`)) {
      requests.push({ path: new URL(request.url()).pathname, method: request.method() });
    }
  });
  await page.goto("/social");
  await expect(page.getByText("Neutral voice", { exact: true })).toBeVisible();
  const approve = page.getByTestId("social-approve-and-post");
  await expect(page.getByRole("button", { name: "Previous rehearsal", exact: true })).toBeVisible();
  await expect(page.getByText("No drop in review", { exact: true })).toBeVisible();
  await expect(approve).toHaveCount(0);
  await expect(page.getByLabel("Note", { exact: true })).toHaveValue("");

  await page.getByLabel("Note", { exact: true }).fill("Today's rehearsal clip");
  const drafted = page.waitForResponse((response) => response.url() === `${api}/social/drops` && response.request().method() === "POST");
  await page.getByRole("button", { name: "Draft captions", exact: true }).click();
  const draftResponse = await drafted;
  expect(draftResponse.ok(), await draftResponse.text()).toBe(true);
  const newPost = await draftResponse.json();
  expect(newPost.id).not.toBe(oldPost.id);
  await expect(approve).toBeEnabled();
  await expect(page.getByRole("button", { name: "Today's rehearsal clip", exact: true })).toHaveCount(1);

  // A sticky action inside the short preview header scrolls away from these
  // captions. Assert its actual viewport position, not just its CSS class.
  for (const platform of ["Facebook", "Instagram", "YouTube"]) {
    await page.getByRole("textbox", { name: `${platform} caption`, exact: true }).evaluate((element) => {
      element.scrollIntoView({ block: "center" });
    });
    await expect(approve).toBeInViewport({ ratio: 1 });
  }
  const sent = page.waitForResponse((response) => response.url() === `${api}/social/approve-and-post` && response.request().method() === "POST");
  await approve.click();
  const sentResponse = await sent;
  expect(sentResponse.ok(), await sentResponse.text()).toBe(true);
  const sentPost = await sentResponse.json();
  expect(sentPost.id).toBe(newPost.id);
  expect(sentPost.approval.status).toBe("executed");
  await expect(approve).toBeDisabled();
  await expect(page.getByTestId("social-already-posted")).toBeVisible();
  expect(requests.filter((request) => request.path === "/social" && request.method === "GET")).toHaveLength(0);
  expect(requests.filter((request) => request.path === "/social/approve-and-post" && request.method === "POST")).toHaveLength(1);

  await page.getByRole("button", { name: "Previous rehearsal", exact: true }).click();
  await expect(approve).toBeDisabled();
  await page.reload();
  await expect(page.getByText("No drop in review", { exact: true })).toBeVisible();
  await expect(approve).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Today's rehearsal clip", exact: true })).toHaveCount(1);
});

test("after posting an uploaded drop the composer clears media so the next drop can change kind or URL", async ({ page }) => {
  const tinyPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const sourceArtistId = me.memberships.find((membership: { role: string }) => membership.role === "owner").artistId;
  const createdBand = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId, name: `Social media reset E2E ${Date.now()}` }
  });
  expect(createdBand.ok(), await createdBand.text()).toBe(true);
  const { artistId } = await createdBand.json();
  const selected = await page.request.post(`${api}/auth/session/artist`, {
    headers: { origin: web },
    data: { artistId }
  });
  expect(selected.ok()).toBe(true);

  await page.goto("/social");
  const fileInput = page.getByTestId("social-file-input");
  await expect(fileInput).toBeEnabled();
  await fileInput.setInputFiles({
    name: "first-drop.png",
    mimeType: "image/png",
    buffer: tinyPng
  });
  await expect(page.getByTestId("social-upload-progress")).toContainText("Stored first-drop.png");
  await page.getByLabel("Note", { exact: true }).fill("First uploaded drop");
  const firstDraft = page.waitForResponse(
    (response) => response.url() === `${api}/social/drops` && response.request().method() === "POST"
  );
  await page.getByRole("button", { name: "Draft captions", exact: true }).click();
  const firstDraftResponse = await firstDraft;
  expect(firstDraftResponse.ok(), await firstDraftResponse.text()).toBe(true);
  const firstPost = await firstDraftResponse.json();

  const firstSend = page.waitForResponse(
    (response) => response.url() === `${api}/social/approve-and-post` && response.request().method() === "POST"
  );
  await page.getByTestId("social-approve-and-post").click();
  expect((await firstSend).ok()).toBe(true);

  await expect(page.getByLabel("Note", { exact: true })).toHaveValue("");
  const mediaKind = page.locator('label:has-text("Media kind") select');
  await expect(mediaKind).toBeEnabled();
  await mediaKind.selectOption("video");
  await page.getByPlaceholder("Only if the file already lives on the web").fill("https://example.com/clip.mp4");
  await page.getByLabel("Note", { exact: true }).fill("Second drop via URL");
  const secondDraft = page.waitForResponse(
    (response) => response.url() === `${api}/social/drops` && response.request().method() === "POST"
  );
  await page.getByRole("button", { name: "Draft captions", exact: true }).click();
  const secondDraftResponse = await secondDraft;
  expect(secondDraftResponse.ok(), await secondDraftResponse.text()).toBe(true);
  const secondPost = await secondDraftResponse.json();
  expect(secondPost.id).not.toBe(firstPost.id);
  expect(secondPost.media?.kind).toBe("video");
});

test("phone review keeps the edited caption and disabled networks after reopening without approving", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const sourceArtistId = me.memberships.find((membership: { role: string }) => membership.role === "owner").artistId;
  const createdBand = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId, name: `Test Band Social E2E ${Date.now()}` }
  });
  expect(createdBand.ok(), await createdBand.text()).toBe(true);
  const { artistId } = await createdBand.json();
  const selected = await page.request.post(`${api}/auth/session/artist`, {
    headers: { origin: web }, data: { artistId }
  });
  expect(selected.ok()).toBe(true);
  const headers = { origin: web, "x-artist-id": artistId };
  const demo = await page.request.post(`${api}/social/demo-accounts`, { headers });
  expect(demo.ok(), await demo.text()).toBe(true);

  const unexpected: string[] = [];
  page.on("request", request => {
    const { hostname, pathname } = new URL(request.url());
    if (hostname.endsWith("metricool.com") || (request.method() !== "GET" &&
        /approve|publish|schedule|send/.test(pathname))) unexpected.push(pathname);
  });
  const note = "A cover for the holiday break";
  const edited = "Happy holidays. Listen to our cover here\nhttps://example.invalid/cover";
  const caption = page.getByRole("textbox", { name: "Facebook caption", exact: true });
  const toggle = (name: string) => page.getByRole("article")
    .filter({ has: page.getByRole("heading", { name, exact: true }) }).getByRole("checkbox");
  await page.goto("/social");
  await page.getByLabel("Note", { exact: true }).fill(note);
  await page.getByRole("button", { name: "Draft captions", exact: true }).click();
  await toggle("Instagram").uncheck();
  await toggle("YouTube").uncheck();
  await caption.fill(edited);
  const capture = async (name: string) => {
    await caption.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
    await expect(page.getByRole("button", { name: "Save draft", exact: true })).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("social-approve-and-post")).toBeInViewport({ ratio: 1 });
    for (const control of [page.getByRole("button", { name: "Save draft", exact: true }), page.getByTestId("social-approve-and-post")]) {
      expect(await control.evaluate(node => {
        const r = node.getBoundingClientRect();
        return r.width >= 44 && r.height >= 44 && [r.top + 2, r.bottom - 2].every(y =>
          node.contains(document.elementFromPoint(r.left + r.width / 2, y)));
      }), "Bottom navigation must not intercept a draft action").toBe(true);
    }
    await page.screenshot({ path: "e2e-artifacts/mobile-390/social-review-" + name + ".png", scale: "css" });
  };
  await capture("edited");
  for (const name of ["Refresh status", note, "Inbox"]) {
    let prompted = false;
    page.once("dialog", async dialog => {
      prompted = dialog.message().includes("Discard");
      await dialog.dismiss();
    });
    await page.getByRole(name === "Inbox" ? "tab" : "button", { name, exact: true }).click();
    expect(prompted).toBe(true);
    await expect(caption).toHaveValue(edited);
    await expect(toggle("Instagram")).not.toBeChecked();
  }
  await page.getByRole("button", { name: "Save draft", exact: true }).click({ timeout: 5000 });
  await expect(page.getByRole("status").filter({ hasText: /draft saved/i })).toBeVisible();
  await page.getByRole("tab", { name: "Inbox", exact: true }).click();
  await page.getByRole("tab", { name: "Compose", exact: true }).click();
  await page.getByRole("button", { name: note, exact: true }).click({ timeout: 5000 });
  await expect(caption).toHaveValue(edited);
  await expect(toggle("Instagram")).not.toBeChecked();
  await expect(toggle("YouTube")).not.toBeChecked();
  await capture("tab-return");
  await page.reload();
  await page.getByRole("button", { name: note, exact: true }).click();
  await expect(caption).toHaveValue(edited);
  await capture("reopened");
  await expect(toggle("Facebook")).toBeChecked();
  await expect(toggle("Instagram")).not.toBeChecked();
  await expect(toggle("YouTube")).not.toBeChecked();
  await expect(page.getByText(/Approval pending/)).toBeVisible();
  expect(unexpected).toEqual([]);
});

test("saving a social review rejects stale, foreign and partial edits and keeps the next decision human", async ({ page }) => {
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.memberships.find((m: { role: string }) => m.role === "owner").artistId;
  const response = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin: web }, data: { sourceArtistId, name: "Review choices " + Date.now() }
  });
  expect(response.ok()).toBeTruthy();
  const { artistId } = await response.json();
  const headers = { origin: web, "x-artist-id": artistId };
  expect((await page.request.post(api + "/social/demo-accounts", { headers })).ok()).toBeTruthy();
  const drop = await page.request.post(api + "/social/drops", {
    headers, data: { note: "Private single preview", platforms: ["facebook", "instagram"] }
  });
  expect(drop.ok()).toBeTruthy();
  const original = await drop.json();
  const targets = original.targets.map((row: { id: string; platform: string }) => ({
    id: row.id, enabled: row.platform === "facebook", caption: "Private caption for " + row.platform
  }));
  expect(targets).toHaveLength(2);
  const input = { postId: original.id, reviewFingerprint: original.reviewFingerprint,
    expectedRevision: original.approval.revision, targets };
  const save = (data: object, band = artistId) => page.request.post(api + "/social/save-draft", {
    headers: { ...headers, "x-artist-id": band }, data
  });
  const read = async () => (await page.request.get(api + "/social/posts/" + original.id, { headers })).json();
  expect([400, 403, 404]).toContain((await save(input, sourceArtistId)).status());
  expect((await save({ ...input, targets: targets.slice(0, 1) })).status()).toBe(400);
  expect((await save({ ...input, targets: [targets[0], targets[0]] })).status()).toBe(400);
  expect((await save({ ...input, targets: [targets[0], { ...targets[1], id: "other-target" }] })).status()).toBe(400);
  expect((await read()).reviewFingerprint).toBe(original.reviewFingerprint);
  const results = await Promise.all([save(input), save(input)]);
  expect(results.filter(r => r.ok())).toHaveLength(1);
  expect(results.filter(r => r.status() === 409)).toHaveLength(1);
  const saved = await read();
  expect(saved.approval.revision).toBe(original.approval.revision + 1);
  expect(saved.approval.status).toBe("pending");
  expect(saved.reviewFingerprint).not.toBe(original.reviewFingerprint);
  expect(saved.targets).toEqual(expect.arrayContaining(targets.map((row: Record<string, unknown>) => expect.objectContaining(row))));
  expect((await save(input)).status()).toBe(409);
  expect((await read()).sendLogs).toEqual([]);

  // A stale owner must not publish the old version. The next explicit review
  // sends only the chosen mock destination. A later edit cannot reopen it.
  const approve = (reviewFingerprint: string) => page.request.post(api + "/social/approve-and-post", {
    headers, data: { postId: original.id, reviewFingerprint }
  });
  expect((await approve(original.reviewFingerprint)).status()).toBe(409);
  expect((await read()).sendLogs).toEqual([]);
  const decision = await approve(saved.reviewFingerprint);
  expect(decision.ok(), await decision.text()).toBeTruthy();
  const reviewed = await read();
  expect(reviewed.sendLogs).toEqual([expect.objectContaining({ platform: "facebook", outcome: "simulated" })]);
  const late = await save({ ...input, expectedRevision: reviewed.approval.revision,
    reviewFingerprint: reviewed.reviewFingerprint,
    targets: targets.map((row: object) => ({ ...row, enabled: true })) });
  expect(late.status()).toBe(409);
  const finalPost = await read();
  expect(finalPost.targets).toEqual(reviewed.targets);
  expect(finalPost.sendLogs).toEqual(reviewed.sendLogs);
});
