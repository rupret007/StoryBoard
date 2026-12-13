import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const artifactDir = path.resolve(process.cwd(), "e2e-artifacts/mobile-390");

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, timezoneId: "UTC" });

async function expectTapTarget(locator: Locator, label: string) {
  const box = await locator.boundingBox();
  expect(box, `${label} box`).not.toBeNull();
  expect(box!.height, `${label} height`).toBeGreaterThanOrEqual(44);
}

test("Best dates fit a phone, explain each row, and one tap only stages a hold request for approval", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: "Best Dates Band" }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const headers = { origin: web, "x-artist-id": artistId };
  expect((await page.request.post(`${api}/auth/session/artist`, { headers, data: { artistId } })).ok()).toBe(true);
  const send = async (method: "post" | "patch", pathname: string, data: Record<string, unknown>) => {
    const result = await page.request[method](`${api}${pathname}`, { headers, data });
    expect(result.ok(), `${pathname}: ${await result.text()}`).toBe(true);
    return result.json();
  };

  const rules = await send("patch", "/band-rules", { maxDriveMinutes: 90 });
  await send("post", "/band-rules/approve", { updatedAt: rules.updatedAt });
  await send("post", "/venues", { name: "Example Best Hall", city: "Example City", fitScore: 80, driveMinutesFromBase: 30 });
  await send("post", "/venues", { name: "Example Far Barn", city: "Example Town", fitScore: 95, driveMinutesFromBase: 200 });
  const approvals = async () => {
    const body = await (await page.request.get(`${api}/approvals`, { headers })).json();
    return (Array.isArray(body) ? body : body.items ?? body.approvals) as { actionType: string; status: string; title: string }[];
  };
  const before = (await approvals()).length;

  await page.goto("/booking-campaigns");
  const card = page.getByTestId("best-dates");
  await expect(card).toBeVisible();
  const rows = card.getByTestId("best-date");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Example Best Hall");
  await expect(rows.first()).toContainText("Your rating 80/100, 30 min drive");
  await expect(card).not.toContainText("Example Far Barn · ");
  const leftOut = card.getByText(/^Left out \(\d+\)$/);
  await expectTapTarget(leftOut, "Left out toggle");
  await leftOut.click();
  await expect(card).toContainText("Example Far Barn: 200 min drive; your limit is 90");

  const ask = rows.first().getByRole("button", { name: /^Ask for a hold: .+ at Example Best Hall$/ });
  await expectTapTarget(ask, "Ask for a hold");
  const size = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(size.scroll, "no horizontal overflow at 390px").toBeLessThanOrEqual(size.client);
  await mkdir(artifactDir, { recursive: true });
  await page.evaluate(async () => { await document.fonts.ready; });
  await card.evaluate((node) => node.scrollIntoView({ block: "center" }));
  await card.screenshot({ path: path.join(artifactDir, "08-best-dates.png"), animations: "disabled", caret: "hide" });

  await ask.click();
  await expect(rows.first().getByRole("status")).toContainText("Hold request waiting in Approvals. Nothing was held or sent.");
  await expectTapTarget(rows.first().getByRole("link", { name: "Open Approvals" }), "Open Approvals");
  const after = await approvals();
  expect(after.length, "one tap stages exactly one request").toBe(before + 1);
  const staged = after.find((row) => row.actionType === "booking_hold_request");
  expect(staged?.status).toBe("pending");
  expect(staged?.title).toMatch(/^Hold request · .+ · Example Best Hall$/);
  expect(errors).toEqual([]);
});
