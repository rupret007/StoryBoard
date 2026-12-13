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

test("counter options fit a phone, stay at or above the approved floor, and draft nothing on their own", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: "Counter Drafter Band" }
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

  await send("post", "/manager/members", { name: "Example Singer", defaultSplitBasisPoints: 6000 });
  await send("post", "/manager/members", { name: "Example Drummer", defaultSplitBasisPoints: 4000 });
  const rules = await send("patch", "/band-rules", { currency: "USD", feeFloorMinor: 50000 });
  await send("post", "/band-rules/approve", { updatedAt: rules.updatedAt });
  const venue = await send("post", "/venues", { name: "Example Counter Hall", city: "Example City" });
  const booking = await send("post", "/booking-opportunities", { title: "Example Counter Hall show", venueId: venue.id, stage: "offer", targetDate: "2030-07-12" });
  const { deal } = await send("post", "/deal-flow/start", { opportunityId: booking.id });

  const checks = await (await page.request.get(`${api}/offer-check`, { headers })).json();
  const check = checks.find((row: { id: string }) => row.id === deal.id);
  expect(check.counters.status).toBe("ready");
  expect(check.counters.options.map((row: { amountMinor: number }) => row.amountMinor)).toEqual([50000, 57500, 67500]);
  expect(check.forecast).toBeDefined();
  const approvalCount = async () => {
    const body = await (await page.request.get(`${api}/approvals`, { headers })).json();
    return (Array.isArray(body) ? body : body.items ?? body.approvals).length as number;
  };
  const approvalsBefore = await approvalCount();

  await page.goto("/booking-inbox");
  const drafter = page.getByTestId("counter-drafter");
  await expect(drafter).toBeVisible();
  const toggle = drafter.getByText("Counter options", { exact: true });
  await expectTapTarget(toggle, "Counter options toggle");
  await toggle.click();

  const target = drafter.getByTestId("counter-option-target");
  await expect(drafter.getByRole("radio", { name: /Target/ })).toBeChecked();
  await expect(target).toContainText("Recommended");
  await expect(target).toContainText("$575");
  for (const tier of ["safe", "target", "stretch"]) await expectTapTarget(drafter.getByTestId(`counter-option-${tier}`), tier);

  await drafter.getByTestId("counter-option-stretch").click();
  await expect(drafter.getByRole("radio", { name: /Stretch/ })).toBeChecked();
  await expect(drafter).toContainText("Take-home per member at $675.00");
  const members = drafter.getByRole("list", { name: "Take-home per member" });
  await expect(members).toContainText("Example Singer");
  await expect(members).toContainText("$405.00");
  await expect(members).toContainText("$270.00");
  await expect(drafter).toContainText("Travel isn’t known, so take-home leaves it out.");
  await expect(drafter).toContainText("nothing is sent");
  // No venue email on this deal, so there is nothing to prepare and the card says why.
  await expect(drafter.getByRole("button")).toHaveCount(0);
  await expect(page.getByText("Add the venue’s contact email before preparing a draft.")).toBeVisible();

  const size = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(size.scroll, "no horizontal overflow at 390px").toBeLessThanOrEqual(size.client);
  await mkdir(artifactDir, { recursive: true });
  await page.evaluate(async () => { await document.fonts.ready; });
  await drafter.screenshot({ path: path.join(artifactDir, "07-counter-drafter.png"), animations: "disabled", caret: "hide" });

  expect(await approvalCount(), "choosing a counter prepares nothing").toBe(approvalsBefore);
  expect(errors).toEqual([]);
});
