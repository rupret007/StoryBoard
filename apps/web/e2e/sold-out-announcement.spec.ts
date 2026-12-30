import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ viewport: { width: 390, height: 844 } });

test("announcement previews keep available tickets and omit sold-out sales links", async ({ page }) => {
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.memberships.find((m: { role: string }) => m.role === "owner").artistId;
  const band = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: "Lake Street " + Date.now() }
  });
  expect(band.ok()).toBeTruthy();
  const { artistId } = await band.json();
  const headers = { origin, "x-artist-id": artistId };
  const post = async (path: string, data: object) => {
    const response = await page.request.post(api + path, { headers, data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  await post("/auth/session/artist", { artistId });
  const ticketUrl = "https://tickets.invalid/cedar";
  for (const [ticketType, days] of [["Tickets", 30], ["Sold Out", 37]] as const) {
    const { id } = await post("/events", {
      title: "Cedar Hall", locationName: "Cedar Hall", type: "gig", status: "confirmed",
      startsAt: new Date(Date.now() + days * 86400000).toISOString(), timezone: "America/Chicago"
    });
    const path = "/events/" + id + "/promotion";
    const workspace = await (await page.request.get(api + path, { headers })).json();
    await post(path + "/prepare", { expectedRevision: workspace.revision, details: { ticketUrl, ticketType } });
    await page.goto("/operations" + path + "?step=announce");
    const announcement = page.locator("#announce");
    await expect(announcement).toContainText("Announce the show");
    for (const channel of ["Facebook", "Instagram", "X", "Fan newsletter"]) {
      await page.getByLabel("Draft channel").selectOption({ label: channel });
      const draft = announcement.getByRole("heading", { name: channel + " draft" }).locator("+ p");
      await expect(draft).toContainText("Cedar Hall");
      if (ticketType === "Sold Out") {
        await expect(draft).not.toContainText(/https?:|\b(?:buy|get|grab|order)\b.*tickets|tickets:/i);
        await expect(draft).toContainText(/sold out/i);
      } else if (channel !== "Instagram") {
        await expect(draft).toContainText(ticketUrl);
      }
      if (channel === "Facebook") {
        await draft.scrollIntoViewIfNeeded();
        await page.screenshot({ path: test.info().outputPath("announcement-" + days + ".png") });
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  }
});
