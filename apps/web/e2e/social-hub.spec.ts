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
    await expect(page.getByRole("textbox", { name: `${platform} caption`, exact: true })).toBeVisible();
  }
  await expect(page.getByRole("textbox", { name: "TikTok caption" })).toHaveCount(0);
  const sent = page.waitForResponse((response) => response.url().endsWith("/social/approve-and-post") && response.request().method() === "POST");
  await page.getByTestId("social-approve-and-post").click();
  const sentResponse = await sent;
  expect(sentResponse.ok(), await sentResponse.text()).toBe(true);
  const posted = await sentResponse.json();
  expect(posted.status).toBe("simulated");
  expect(posted.approval.status).toBe("executed");
  await expect(page.getByTestId("social-receipt-facebook")).toContainText("Simulated — nothing sent");

  await page.getByTestId("social-metricool-handoff").click();
  await expect(page.getByTestId("social-metricool-handoff-text")).toContainText("7600605");
  await expect(page.getByTestId("social-metricool-handoff-text")).toContainText("autoPublish");
  const reread = await (await page.request.get(`${api}/social/posts/${posted.id}`, { headers })).json();
  expect(reread.status).toBe("simulated");
  expect(reread.metricoolPostId ?? null).toBeNull();
});
