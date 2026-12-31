import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");

test.use({ viewport: { width: 375, height: 812 } });

test("campaign previews flag captions only above the selected platform's limit", async ({ page }, testInfo) => {
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const artistId = me.currentArtistId ?? me.memberships[0].artistId;
  const show = { id: "club", title: "Friday Club", date: "Jan 8, 2027" };
  const caption = "Friday Club on January 8";
  const previews = ["facebook", "instagram"].map((platform, index) => ({
    ...show, eventId: show.id, accountId: platform, platform, account: "River Lights", mode: "Draft",
    weekStart: "2027-01-04", cta: "Save the date.", caption, limit: caption.length + index, history: []
  }));
  await page.route("**/manager/social-weekly-plans/campaign", route => {
    const { action } = route.request().postDataJSON();
    return route.fulfill({ json: action === "options"
      ? { artistId, accountCount: previews.length, shows: [show], assets: [] }
      : { artistId, previews } });
  });

  await page.goto("/social?tab=week");
  const guide = page.getByRole("region", { name: "Show campaign" });
  await guide.getByLabel("Upcoming show").selectOption(show.id);
  await guide.getByRole("button", { name: "Preview drafts" }).click();
  const field = guide.getByRole("textbox", { name: "Facebook caption" });
  const save = guide.getByRole("button", { name: "Save draft" });
  const warning = guide.getByText(/over the limit/i);
  await expect(field).toHaveValue(caption);
  await expect(warning).toBeHidden();
  await expect(save).toBeEnabled();
  await field.fill(caption + "!");
  await expect(warning).toContainText("1 character over the limit");
  await expect(field).toHaveAccessibleDescription(/1 character over the limit/);
  await expect(save).toBeDisabled();
  await guide.getByRole("tab", { name: "Instagram" }).click();
  await guide.getByRole("textbox", { name: "Instagram caption" }).fill(caption + "!");
  await expect(warning).toBeHidden();
  await expect(save).toBeEnabled();
  await guide.getByRole("tab", { name: "Facebook" }).click();
  await expect(warning).toBeVisible();
  await field.fill(caption);
  await expect(warning).toBeHidden();
  await expect(save).toBeEnabled();

  await field.fill(caption + " ");
  await expect(save).toBeEnabled();
  await expect(field).toHaveAccessibleDescription(`${caption.length} of ${caption.length}`);
  await expect(field).toHaveAttribute("aria-invalid", "false");
  await expect(warning).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  const panel = guide.getByRole("tabpanel");
  await expect(panel.locator("p").first()).toHaveText(`${show.title} · ${show.date}`);
  const reminder = panel.getByText(/Confirm the venue allows/);
  const copy = panel.getByRole("button", { name: "Copy caption" });
  async function capture(state: string) {
    await panel.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
    await expect(field).toBeInViewport({ ratio: 1 });
    await expect(save).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const path = `e2e-artifacts/mobile-390/social-campaign-caption-${state}.png`;
    const png = await page.screenshot({ path, scale: "css" });
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([390, 844]);
    await testInfo.attach(state, { path, contentType: "image/png" });
  }
  await field.fill(caption);
  await expect(warning).toBeHidden();
  await expect(save).toBeEnabled();
  await expect(reminder).toBeVisible();
  const reminderY = (await reminder.boundingBox())!.y;
  expect(reminderY).toBeGreaterThan((await field.boundingBox())!.y);
  expect(reminderY).toBeLessThan((await copy.boundingBox())!.y);
  await capture("at-limit");
  await field.fill(caption + "!");
  await expect(warning).toContainText("1 character over the limit");
  await expect(save).toBeDisabled();
  await capture("over-limit");
});
