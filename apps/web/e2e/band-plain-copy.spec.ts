import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

async function openEmptyBand(page: import("@playwright/test").Page, name: string) {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  expect((await page.request.post(`${api}/auth/session/artist`, { headers: { origin: web }, data: { artistId } })).ok()).toBe(true);
  return artistId as string;
}

test("empty Home and Show Day name the next step, and Ask Manager uses plain booking stages", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const artistId = await openEmptyBand(page, `Plain copy ${Date.now()}`);
  const headers = { origin: web, "x-artist-id": artistId };

  await page.goto("/");
  const nextShow = page.getByTestId("next-show-empty");
  await expect(nextShow.getByRole("link", { name: "Add a show" })).toHaveAttribute("href", "/operations?tab=events#ops-add-event");
  await expect(nextShow.getByRole("link", { name: "Open Shows" })).toHaveAttribute("href", "/operations");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  await page.goto("/show-day");
  const empty = page.getByTestId("show-day-empty");
  await expect(empty.getByText("No show is recorded yet.")).toBeVisible();
  await expect(empty.getByRole("link", { name: "Add a show" })).toHaveAttribute("href", "/operations?tab=events#ops-add-event");
  await expect(empty.getByRole("link", { name: "Open Booking" })).toHaveAttribute("href", "/booking");
  await expect(empty.getByRole("alert")).toHaveCount(0);
  await expect(page.getByText("Show day could not be loaded")).toHaveCount(0);

  const created = await page.request.post(`${api}/booking-opportunities`, {
    headers,
    data: { title: "Example Room", stage: "outreach" }
  });
  expect(created.ok(), await created.text()).toBe(true);

  await page.goto("/");
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByTestId("command-palette-trigger").filter({ visible: true }).click();
  const question = "How is the booking pipeline looking?";
  const messages: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/manager/assistant")) messages.push(request.postData()!);
  });
  const input = page.getByRole("combobox", { name: "Jump to" });
  await input.fill(question);
  await expect(page.getByTestId("ask-duder-fallback")).toContainText(question);
  await input.press("Enter");
  const drawer = page.getByRole("dialog", { name: "Ask Duder" });
  await expect(drawer.getByRole("textbox")).toHaveValue(question);
  expect(messages).toEqual([]);
  await expect(drawer.getByTestId("ask-manager-starters").getByRole("button", { name: "What's in the booking pipeline?" })).toBeVisible();
  await drawer.getByRole("button", { name: "What's in the booking pipeline?" }).click();
  await expect(drawer.getByText(/Pitched/)).toBeVisible();
  await expect(drawer.getByText(/\boutreach\b/)).toHaveCount(0);
  await expect(drawer.getByTestId("ask-manager-starters")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});
