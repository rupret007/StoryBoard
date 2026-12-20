import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test("a band can save and edit a market sprint's dates and targets", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web }, data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: "Sprint planning test" }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const selected = await page.request.post(`${api}/auth/session/artist`, {
    headers: { origin: web }, data: { artistId }
  });
  expect(selected.ok()).toBe(true);
  await page.goto("/market-sprints");
  const sprints = page.getByRole("region", { name: "Market sprints" });
  await sprints.getByLabel("Sprint name", { exact: true }).fill("OKC spring");
  await sprints.getByLabel("City", { exact: true }).fill("Oklahoma City");
  await sprints.getByLabel("Region / state").fill("OK");
  await sprints.getByLabel("Start date").fill("2027-01-01");
  await sprints.getByLabel("End date").fill("2027-03-31");
  await sprints.getByLabel("Qualified leads").fill("8");
  await sprints.getByLabel("Outreach", { exact: true }).fill("5");
  await sprints.getByLabel("Bookings", { exact: true }).fill("2");
  const [created] = await Promise.all([
    page.waitForResponse((response) => response.url() === `${api}/market-sprints` && response.request().method() === "POST"),
    page.getByRole("button", { name: "Create sprint" }).click()
  ]);
  expect(created.ok(), await created.text()).toBe(true);
  const sprint = await created.json();
  expect(sprint).toMatchObject({ targetDateWindowStart: "2027-01-01T00:00:00.000Z",
    targetDateWindowEnd: "2027-03-31T00:00:00.000Z", targetQualifiedCount: 8, targetOutreachCount: 5, targetBookedCount: 2 });
  await page.getByRole("button", { name: "Edit plan" }).click();
  const edit = page.locator("form").filter({ has: page.getByRole("button", { name: "Save plan" }) });
  await expect(edit.getByLabel("Start date")).toHaveValue("2027-01-01");
  await edit.getByLabel("Bookings", { exact: true }).fill("");
  await edit.getByLabel("Outreach", { exact: true }).fill("6");
  const [updated] = await Promise.all([
    page.waitForResponse((response) => response.url() === `${api}/market-sprints/${sprint.id}` && response.request().method() === "PATCH"),
    edit.getByRole("button", { name: "Save plan" }).click()
  ]);
  expect(updated.ok(), await updated.text()).toBe(true);
  expect(updated.request().postDataJSON()).toEqual({ targetOutreachCount: 6, targetBookedCount: null });
  expect(await updated.json()).toMatchObject({ targetOutreachCount: 6, targetBookedCount: null });
  await expect(page.getByText(/Targets: 8 qualified/)).toBeVisible();
  await page.getByRole("button", { name: "View progress" }).click();
  await expect(page.getByText("Qualified: 0 / 8")).toBeVisible();
  await expect(page.getByText("Prospects with recorded outreach: 0 / 6")).toBeVisible();
  await expect(page.getByText("Confirmed bookings: 0 / no target")).toBeVisible();
  await page.screenshot({ path: "e2e-artifacts/mobile-390/10-sprint-progress.png", fullPage: true });
  await Promise.all([
    page.waitForResponse((response) => response.url() === `${api}/market-sprints/${sprint.id}/progress` && response.ok()),
    page.getByRole("button", { name: "Refresh progress" }).click()
  ]);
  await expect(page.getByText("Drafts alone do not count.", { exact: false })).toBeVisible();
});
