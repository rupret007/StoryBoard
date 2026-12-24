import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test("reviewed replies stay read-only and an uncertain delivery asks for a conversation check", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const sourceArtistId = me.memberships.find((membership: { role: string }) => membership.role === "owner").artistId;
  const createdBand = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId, name: `Reply History ${Date.now()}` }
  });
  expect(createdBand.ok(), await createdBand.text()).toBe(true);
  const { artistId } = await createdBand.json();
  expect((await page.request.post(`${api}/auth/session/artist`, { headers: { origin: web }, data: { artistId } })).ok()).toBe(true);
  const headers = { origin: web, "x-artist-id": artistId };
  const inbox = api + "/manager/social-inbox";
  const recorded = await page.request.post(inbox, {
    headers,
    data: { platform: "instagram", kind: "comment", authorLabel: "Guest", body: "Great show, thank you!" }
  });
  expect(recorded.ok(), await recorded.text()).toBe(true);
  const itemId = (await recorded.json()).recordedId;
  const drafted = await page.request.post(inbox + "/" + itemId + "/draft-reply", { headers, data: {} });
  expect(drafted.ok(), await drafted.text()).toBe(true);
  const { draftId } = await drafted.json();
  await page.goto("/social?tab=inbox");
  await page.getByTestId("select-social-reply-" + draftId).check();
  await page.getByTestId("approve-social-replies").click();
  const item = page.getByTestId("social-inbox-item").filter({ hasText: "Great show, thank you!" });
  await expect(item).toContainText("Approved in BandDuder. Nothing was sent.");
  await expect(item.getByRole("checkbox")).toHaveCount(0);
  await expect(item.getByRole("button")).toHaveCount(0);
  await item.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/reply-reviewed.png" });

  // The local sender cannot produce a live failure. Change only the browser's read response.
  await page.route(inbox, async route => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    const row = json.items.find((entry: { id: string }) => entry.id === itemId);
    row.draft = { ...row.draft, status: "failed", statusLabel: "Failed", approvalRequestId: null };
    await route.fulfill({ response, json });
  });
  await page.reload();
  await expect(item).toContainText("Check the original conversation");
  await expect(item.getByRole("checkbox")).toHaveCount(0);
  await expect(item.getByRole("button")).toHaveCount(0);
  await expect(page.getByTestId("approve-social-replies")).toBeDisabled();
  await item.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/reply-uncertain.png" });
});
