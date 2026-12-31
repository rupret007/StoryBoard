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

  const draft = composer.getByRole("button", { name: "Draft captions" });
  const song = "Midnight on Lake Street";
  await composer.getByLabel("Song title").fill(song);
  await listeningLink.fill("missing-protocol");
  await expect(draft).toBeDisabled();
  await listeningLink.clear();
  await listeningLink.blur();
  await expect(composer.getByLabel("Listening link (optional)")).toHaveValue("");
  await expect(preview).toHaveText(song);
  await expect(preview.locator("a")).toHaveCount(0);
  await expect(draft).toBeEnabled();
  await composer.getByText("Song title", { exact: true }).evaluate(element => element.scrollIntoView({ block: "start" }));
  await expect(preview).toBeInViewport({ ratio: 1 });
  await expect(draft).toBeInViewport({ ratio: 1 });
  const tabsTop = await page.getByTestId("band-tab-bar").evaluate(element => element.getBoundingClientRect().top);
  expect(await draft.evaluate(element => element.getBoundingClientRect().bottom)).toBeLessThanOrEqual(tabsTop);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/release-drop-no-link.png", scale: "css" });
});

test("Release Drop without a listening link previews and drafts just the song on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`${api}/auth/dev/login`);
  await page.goto("/social");
  const composer = page.locator("#social-composer");
  const note = composer.getByRole("textbox", { name: "Note", exact: true });
  await expect(note).toHaveAttribute("placeholder", "Live at Example Hall on Friday");
  const upload = composer.getByTestId("social-file-dropzone");
  await expect(upload).toBeVisible();
  const uploadBottom = await upload.evaluate(element => element.getBoundingClientRect().bottom);
  expect(uploadBottom).toBeLessThanOrEqual(await note.evaluate(element => element.getBoundingClientRect().top));
  await composer.getByRole("checkbox", { name: "Release Drop" }).check();
  await expect(composer.getByLabel("Note (optional)")).not.toHaveAttribute("placeholder", /.+/);
  const title = "Midnight on Lake Street";
  await composer.getByLabel("Song title").fill(title);

  const preview = composer.getByRole("status", { name: "Release Drop preview" });
  await expect(preview).toBeVisible();
  await expect(preview).toHaveText(title);
  await expect(preview.locator("a")).toHaveCount(0);
  const draft = composer.getByRole("button", { name: "Draft captions" });
  await expect(draft).toBeEnabled();
  await draft.click();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  const captions = page.getByRole("textbox", { name: /^(Facebook|Instagram|YouTube) caption$/ });
  await expect(captions.first()).toBeVisible();
  for (const caption of await captions.all()) {
    await expect(caption).toHaveValue(/Midnight on Lake Street/);
    await expect(caption).not.toHaveValue(/listen|stream|link in bio|https?:\/\//i);
  }
});

test("Release Drop keeps a link-free release note out of the YouTube title", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`${api}/auth/dev/login`);
  await page.goto("/social");
  const composer = page.locator("#social-composer");
  await composer.getByRole("checkbox", { name: "Release Drop" }).check();
  await composer.getByLabel("Song title").fill("Tin Finch");
  await composer.getByLabel("Note (optional)").fill("Live acoustic cut.");
  await composer.getByRole("button", { name: "Draft captions" }).click();
  await expect(page.getByLabel("YouTube caption", { exact: true })).toHaveValue("Tin Finch\nLive acoustic cut.");
  await expect(page.getByLabel("YouTube title", { exact: true })).toHaveValue("Tin Finch");
});
