import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test("the social hub composes three platforms, shows a connect error, and copies a Metricool handoff", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const sourceArtistId = me.memberships.find((membership: { role: string }) => membership.role === "owner").artistId;
  const createdBand = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId, name: `Social Hub ${Date.now()}` }
  });
  expect(createdBand.ok(), await createdBand.text()).toBe(true);
  const { artistId } = await createdBand.json();
  expect((await page.request.post(`${api}/auth/session/artist`, { headers: { origin: web }, data: { artistId } })).ok()).toBe(true);
  const headers = { origin: web, "x-artist-id": artistId };
  expect((await page.request.post(`${api}/social/demo-accounts`, { headers })).ok()).toBe(true);
  expect((await page.request.put(`${api}/social/metricool`, { headers, data: { blogId: "7600605" } })).ok()).toBe(true);

  await page.goto("/social?connectError=connect_failed");
  await expect(page.getByRole("tab", { name: "Compose" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "This week" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Inbox" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Analytics" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Connections" })).toBeVisible();
  await expect(page.getByTestId("social-connect-error-banner")).toContainText("Nothing was saved");

  await page.getByRole("tab", { name: "Compose" }).click();
  await page.getByLabel("Note", { exact: true }).fill("Friday at the room");
  await page.getByRole("button", { name: "Draft captions", exact: true }).click();
  for (const platform of ["Facebook", "Instagram", "YouTube"]) {
    const field = page.getByRole("textbox", { name: `${platform} caption`, exact: true });
    await expect(field).toBeVisible();
    await field.fill("Friday at the room.");
  }
  await expect(page.getByRole("textbox", { name: "TikTok caption" })).toHaveCount(0);
  const sent = page.waitForResponse((response) => response.url().endsWith("/social/approve-and-post") && response.request().method() === "POST");
  await page.getByTestId("social-approve-and-post").click();
  const sentResponse = await sent;
  expect(sentResponse.ok(), await sentResponse.text()).toBe(true);
  const posted = await sentResponse.json();
  expect(posted.status).toBe("simulated");
  expect(posted.approval.status).toBe("executed");
  await expect(page.getByTestId("social-receipt-facebook")).toContainText("Simulated - nothing sent");

  await expect(page.getByText("Simulation only. Nothing was published.", { exact: true })).toBeVisible();
  await expect(page.getByText("Each live platform returned an ID.", { exact: false })).toHaveCount(0);
  const simulated = page.getByText("Simulation only. Nothing was published on this account.", { exact: true }).first();
  await expect(simulated).toBeVisible();
  await expect(page.getByText("Comment replies are simulated.", { exact: false }).first()).toBeVisible();
  await expect(page.getByText("simulated sends are marked Sample data", { exact: false })).toHaveCount(0);
  await simulated.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/claims-social.png" });

  await page.getByTestId("social-metricool-handoff").click();
  const sharedCopy = page.getByTestId("social-metricool-handoff-text");
  await expect(page.getByTestId("social-approve-and-post")).toBeDisabled();
  await expect(page.getByTestId("social-approve-and-post")).toHaveText("Simulation complete");
  await expect(sharedCopy.getByRole("button")).toHaveCount(1);
  const sharedNames = sharedCopy.getByRole("heading");
  for (const label of ["Facebook", "Instagram", "YouTube"]) await expect(sharedNames).toContainText(label);
  await expect(sharedCopy).toContainText("YouTube title: Friday at the room");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (text: string) => { document.body.dataset.sharedCaption = text; }
    } });
  });
  await sharedCopy.getByRole("button", { name: "Copy shared caption" }).click();
  await expect(sharedCopy).toContainText("Shared caption copied.");
  expect(await page.evaluate(() => document.body.dataset.sharedCaption)).toBe("Friday at the room.");
  await expect(sharedCopy.locator("pre")).toBeHidden();
  await expect(sharedCopy).toContainText("Keep the upload private in YouTube.");
  await sharedCopy.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/caption-shared.png" });
  await sharedCopy.getByText("Metricool details").click();
  await expect(sharedCopy.locator("pre")).toBeVisible();
  const payload = JSON.parse(await sharedCopy.locator("pre").innerText());
  expect(payload.blogId).toBe("7600605");
  expect(JSON.parse(payload.info)).toMatchObject({ autoPublish: false, youtubeData: { privacy: "private" } });

  // Distinct approved captions per network must never collapse into one ambiguous Metricool
  // payload: no single JSON payload is offered, and the manual per-network copy is explained.
  // Supply tags on the synthetic draft before review. Approval, persistence and handoff use the real API.
  let taggedDrafts = 0;
  await page.route(api + "/social/drops", async route => {
    const request = route.request();
    if (request.method() !== "POST" || request.postDataJSON()?.note !== "Saturday matinee") {
      return route.continue();
    }
    taggedDrafts++;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    const json = await response.json();
    for (const target of json.targets) if (target.platform === "youtube") target.tags = ["live", "rock band"];
    await route.fulfill({ response, json });
  });
  await page.getByLabel("Note", { exact: true }).fill("Saturday matinee");
  await page.getByRole("button", { name: "Draft captions", exact: true }).click();
  await expect(page.getByTestId("social-metricool-handoff-text")).toHaveCount(0);
  await page.getByRole("textbox", { name: "Facebook caption", exact: true }).fill("Doors open at noon.");
  await page.getByRole("textbox", { name: "Instagram caption", exact: true }).fill("See you at the matinee.");
  await page.getByRole("textbox", { name: "YouTube caption", exact: true }).fill("Watch the set.");
  await page.getByLabel("YouTube title").fill("Saturday matinee");
  await expect(page.getByText("Tags: live, rock band", { exact: true })).toBeVisible();
  expect(taggedDrafts).toBe(1);
  const sentDistinct = page.waitForResponse((response) => response.url().endsWith("/social/approve-and-post") && response.request().method() === "POST");
  await page.getByTestId("social-approve-and-post").click();
  expect((await sentDistinct).ok()).toBe(true);
  await page.getByTestId("social-metricool-handoff").click();
  const manualCopy = page.getByTestId("social-metricool-handoff-text");
  await expect(manualCopy).toContainText("different approved captions");
  await expect(manualCopy).toContainText("by hand");
  await expect(manualCopy.getByRole("button")).toHaveCount(3);
  await expect(manualCopy.getByRole("button", { name: "Copy shared caption" })).toHaveCount(0);
  await expect(manualCopy).toContainText("Doors open at noon.");
  await expect(manualCopy).toContainText("See you at the matinee.");
  await expect(manualCopy).toContainText("Title: Saturday matinee");
  await expect(manualCopy).toContainText("Watch the set.");
  await expect(manualCopy.locator("pre")).toHaveCount(0);
  await expect(manualCopy.getByText("Tags: live, rock band", { exact: true })).toBeVisible();
  await expect(manualCopy.getByText("Keep the upload private in YouTube.")).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (text: string) => {
        if (text !== "Watch the set.") throw new Error("Unavailable");
        document.body.dataset.copiedCaption = text;
      }
    } });
  });
  const copyYoutube = manualCopy.getByRole("button", { name: "Copy YouTube caption" });
  expect((await copyYoutube.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await copyYoutube.click();
  await expect(manualCopy).toContainText("YouTube caption copied.");
  expect(await page.evaluate(() => document.body.dataset.copiedCaption)).toBe("Watch the set.");
  await manualCopy.getByRole("button", { name: "Copy Instagram caption" }).click();
  await expect(manualCopy).toContainText("Select the caption and copy it manually.");
  await manualCopy.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/caption-handoff.png" });

  // Failure case: an oversize caption is refused with an actionable error, never silently truncated.
  await page.getByLabel("Note", { exact: true }).fill("Oversize caption check");
  await page.getByRole("button", { name: "Draft captions", exact: true }).click();
  await expect(page.getByText("Tags: live, rock band", { exact: true })).toHaveCount(0);
  expect(taggedDrafts).toBe(1);
  await page.getByRole("textbox", { name: "Facebook caption", exact: true }).fill("x".repeat(5001));
  const sentOversize = page.waitForResponse((response) => response.url().endsWith("/social/approve-and-post") && response.request().method() === "POST");
  await page.getByTestId("social-approve-and-post").click();
  expect((await sentOversize).ok()).toBe(true);
  await page.getByTestId("social-metricool-handoff").click();
  const error = page.getByTestId("social-handoff-error");
  await expect(error).toContainText("5000 character limit");
  await error.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/caption-error.png" });
  await expect(page.getByTestId("social-metricool-handoff-text")).toHaveCount(0);

  const reread = await (await page.request.get(`${api}/social/posts/${posted.id}`, { headers })).json();
  expect(reread.status).toBe("simulated");
  expect(reread.metricoolPostId ?? null).toBeNull();

  // Record an ID locally on the simulated post. No external scheduling.
  const synced = await page.request.post(api + "/social/posts/" + posted.id + "/metricool-sync", {
    headers, data: { metricoolPostId: "synthetic-private-reference" }
  });
  expect(synced.ok(), await synced.text()).toBe(true);
  await page.goto("/manager");
  const status = page.getByTestId("social-status");
  await expect(status).toContainText("1 saved reference");
  await expect(status).toContainText("Live calendar unverified");
  await expect(status).not.toContainText("synthetic-private-reference");
  const open = status.getByRole("link", { name: "Open Social" });
  await open.focus();
  expect((await open.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect((await open.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(44);
  const shot = async (name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/schedule-" + name + ".png" });
  };
  await shot("summary");
  await open.press("Enter");
  await expect(page.getByRole("tab", { name: "Analytics" })).toHaveAttribute("aria-selected", "true");
  const refs = page.getByTestId("social-status-saved-references");
  await expect(refs).toContainText("Saved references awaiting verification");
  await expect(status).toContainText("Check the date, platform and caption");
  await expect(status).not.toContainText("synthetic-private-reference");
  await refs.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  const launch = page.getByTestId("prelaunch-analytics");
  await expect(launch).toContainText("No launch profile");
  await expect(launch).not.toContainText(/stalemate|rad[ _]?dad|travis/i);
  await shot("details");
});

test("This week explains Pro and offers no working weekly draft on Free", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const created = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Free week ${Date.now()}` }
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { artistId } = await created.json();
  const plan = await page.request.get(api + "/plan", { headers: { "x-artist-id": artistId } });
  expect(await plan.json()).toMatchObject({ artistId, tier: "FREE" });
  await page.goto("/social");
  await page.getByRole("tab", { name: "This week" }).click();
  const week = page.getByTestId("social-weekly-plan");
  await expect(week).toBeVisible();
  await expect(week.getByText("Checking this week’s draft.")).toHaveCount(0);
  await expect(week.getByRole("button", { name: "Draft this week", disabled: false })).toHaveCount(0);
  await expect(week).toContainText(/Weekly planning (needs|requires) Pro/);
  const planLink = week.getByRole("link", { name: "View plan and usage" });
  await expect(planLink).toBeVisible();
  await expect(planLink).toHaveAttribute("href", "/settings#plan-title");
  await expect(page.getByRole("link", { name: "View plan and usage" })).toHaveCount(1);
  await expect(page.getByRole("tabpanel")).not.toContainText("Nothing here posts or schedules");
  await expect(planLink).toBeInViewport({ ratio: 1 });
  const beforePlan = (await page.locator("main").innerText()).split("Weekly planning requires Pro")[0];
  expect(beforePlan).not.toMatch(/replies are simulated|live publishing|approve first|nothing is posted|nothing here posts/i);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/free-week.png" });
  await planLink.click();
  await expect(page.getByRole("heading", { name: "Plan and usage" })).toBeVisible();
});
