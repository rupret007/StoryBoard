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
  await expect(page.getByRole("heading", { name: "No drafts to review", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Refresh status", exact: true })).toHaveCount(0);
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

  // Checking the plan must not make a newly saved draft disappear.
  await page.getByRole("tab", { name: "This week" }).click();
  await page.getByRole("tab", { name: "Compose" }).click();
  const saved = page.getByRole("button", { name: "Today's rehearsal clip", exact: true });
  await expect(saved).toBeInViewport({ ratio: 1 });
  await saved.press("Enter");
  await expect(page.getByRole("heading", { name: "Today's rehearsal clip" })).toBeFocused();
  await expect(page.getByLabel("Facebook caption", { exact: true })).toBeInViewport({ ratio: 1 });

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
  await expect(page.getByRole("heading", { name: "No drafts to review", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Refresh status", exact: true })).toHaveCount(0);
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
  const preset = page.getByLabel("Caption preset", { exact: true });
  await preset.selectOption("recap");
  await fileInput.setInputFiles({
    name: "first-drop.png",
    mimeType: "image/png",
    buffer: tinyPng
  });
  await expect(page.getByTestId("social-upload-progress")).toContainText("Stored first-drop.png");
  await expect(page.getByRole("status").filter({ hasText: "Stored first-drop.png" })).toBeVisible();
  await expect(page.getByText(/Upload complete. Add a note/)).toHaveCount(0);
  await preset.selectOption("note");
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

test("post-show recap thanks the crowd at the selected past venue on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const sourceArtistId = me.memberships.find((membership: { role: string }) => membership.role === "owner").artistId;
  const band = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web }, data: { sourceArtistId, name: `Recap Band ${Date.now()}` }
  });
  expect(band.ok(), await band.text()).toBe(true);
  const { artistId } = await band.json();
  const headers = { origin: web, "x-artist-id": artistId };
  expect((await page.request.post(`${api}/auth/session/artist`, { headers, data: { artistId } })).ok()).toBe(true);
  for (const [days, locationName] of [[2, "River Room"], [9, "Cedar Hall"]] as const) {
    const show = await page.request.post(`${api}/events`, {
      headers, data: {
        title: "Winter residency", type: "gig", status: "completed", locationName,
        startsAt: new Date(Date.now() - days * 86400000).toISOString(), timezone: "America/Chicago"
      }
    });
    expect(show.ok(), await show.text()).toBe(true);
  }

  await page.goto("/social");
  await page.getByLabel("Caption preset", { exact: true }).selectOption({ label: "Post-show recap" });
  const shows = page.getByRole("combobox", { name: "Past show", exact: true });
  for (const venue of ["River Room", "Cedar Hall"]) {
    const option = shows.getByRole("option", { name: `${venue} · ` });
    await shows.selectOption({ label: await option.innerText() });
  }
  await page.getByRole("button", { name: "Draft captions", exact: true }).click();
  for (const platform of ["Facebook", "Instagram", "YouTube"]) {
    const caption = page.getByLabel(`${platform} caption`, { exact: true });
    await expect(caption).toHaveValue(/Thank you .*Cedar Hall/);
    await expect(caption).not.toHaveValue(/River Room/);
    const size = await caption.evaluate(field => ({ content: field.scrollHeight, visible: field.clientHeight }));
    expect(size.content, `${platform} thank-you fits without scrolling inside the field`).toBeLessThanOrEqual(size.visible);
  }
  await expect(page.getByLabel("YouTube title")).toHaveValue("Winter residency");
  const edited = page.getByLabel("Facebook caption", { exact: true });
  await edited.fill("Thanks, Cedar Hall!\nIt was a great night.\nSee you soon.\n#LiveMusic\n#WinterResidency");
  expect(await edited.evaluate(field => field.scrollHeight <= field.clientHeight)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("Release Drop preview fits the full song title and listening link on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  await page.goto("/social");
  const composer = page.locator("#social-composer");
  const release = composer.getByRole("checkbox", { name: "Release Drop" });
  await expect(release).toBeVisible();
  await release.check();
  const title = "Halfway Home (Live at Lake Echo Amphitheater, Summer Sessions)";
  const link = "https://listen.example.test/tracks/ny7QpL2Bw9QjR8tCz4MhNx6Vb3DwEk5SuA7Fk0JvGm1?source=release&mix=live#song";
  await composer.getByLabel("Song title").fill(title);
  const listeningLink = composer.getByLabel("Listening link");
  await listeningLink.fill(link);
  await listeningLink.blur();

  const preview = composer.getByRole("status", { name: "Release Drop preview" });
  await expect(preview).toBeVisible();
  await expect(preview).toContainText(title);
  await expect(preview).toContainText(link);
  await listeningLink.evaluate(element => element.scrollIntoView({ block: "center" }));
  await expect(preview).toBeInViewport({ ratio: 1 });
  expect(await preview.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/release-drop.png" });
});
