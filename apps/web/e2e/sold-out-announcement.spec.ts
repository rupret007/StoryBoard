import { createRequire } from "node:module";
import { reviewApproval } from "./approval-review";
import { expect, test, type Locator } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ viewport: { width: 390, height: 844 } });

test("announcement and Social previews keep available tickets and omit sold-out sales links", async ({ page }) => {
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.memberships.find((m: { role: string }) => m.role === "owner").artistId;
  const band = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: "Lake Street Echoes" }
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
  // Enable the campaign guide only for this disposable band.
  const fixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = fixture("../../../scripts/test-database.mjs");
  const { Client } = fixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  try {
    const result = await db.query(`UPDATE "ArtistPlan" SET plan = 'pilot' WHERE "artistId" = $1 AND plan = 'free'`, [artistId]);
    expect(result.rowCount).toBe(1);
  } finally {
    await db.end();
  }
  await post("/social/demo-accounts", {});

  async function capture(anchor: Locator, draft: Locator, name: string) {
    // Frame the heading or platform tabs just below the fixed phone header.
    await anchor.evaluate(node => window.scrollBy({ top: node.getBoundingClientRect().top - 76, behavior: "instant" }));
    await expect(anchor).toBeInViewport({ ratio: 1 });
    await expect(draft).toBeInViewport({ ratio: 1 });
    const png = await page.screenshot({ path: test.info().outputPath(name + ".png"), scale: "css" });
    await test.info().attach(name, { body: png, contentType: "image/png" });
  }

  const salesPrompt = /https?:|\b(?:buy|get|grab|order)\b.*tickets|tickets:/i;
  const ticketUrl = "https://tickets.invalid/cedar";
  for (const [ticketType, days] of [["Tickets", 30], ["Sold Out", 37]] as const) {
    const state = ticketType === "Sold Out" ? "sold-out" : "available";
    const start = new Date(Date.now() + days * 86400000);
    start.setUTCHours(2, 0, 0, 0);
    const { id } = await post("/events", {
      title: "Lake Street Echoes live", locationName: "Cedar Hall", type: "gig", status: "confirmed",
      startsAt: start.toISOString(), doorsAt: new Date(start.getTime() - 3600000).toISOString(), timezone: "America/Chicago"
    });
    const path = "/events/" + id + "/promotion";
    const workspace = await (await page.request.get(api + path, { headers })).json();
    const { approval } = await post(path + "/prepare", { expectedRevision: workspace.revision, details: { ticketUrl, ticketType } });
    await page.goto("/operations" + path + "?step=announce");
    const announcement = page.locator("#announce");
    await expect(announcement).toContainText("Announce the show");
    for (const channel of ["Facebook", "Instagram", "X", "Fan newsletter"]) {
      await page.getByLabel("Draft channel").selectOption({ label: channel });
      const draft = announcement.getByRole("heading", { name: channel + " draft" }).locator("+ p");
      await expect(draft).toContainText("Cedar Hall");
      await expect(draft).toContainText(/Doors at .*Music at /s);
      if (ticketType === "Sold Out") {
        await expect(draft).not.toContainText(salesPrompt);
        await expect(draft).toContainText(/sold out/i);
      } else if (channel !== "Instagram") {
        await expect(draft).toContainText(ticketUrl);
      }
      if (channel === "Facebook") {
        await capture(page.getByRole("heading", { name: "Promote this show" }), draft, "announcement-" + state);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }

    // Social uses ticket details only after the promotion has been approved.
    const approvalPath = "/approvals/" + approval.id;
    const review = await (await page.request.get(api + approvalPath, { headers })).json();
    await post(approvalPath + "/approve", reviewApproval(review));
    await page.goto("/social?tab=week&show=" + id + "&goal=tickets");
    const guide = page.getByRole("region", { name: "Show campaign" });
    await expect(guide.getByLabel("Goal")).toHaveValue("tickets");
    await guide.getByRole("button", { name: "Preview drafts" }).click();
    await guide.getByRole("tab", { name: "Facebook" }).click();
    const panel = guide.getByRole("tabpanel");
    const caption = panel.getByLabel("Facebook caption");
    await expect(caption).toHaveValue(/Cedar Hall/);
    const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/Chicago" }).format(start);
    const lines = (await panel.innerText()).split("\n").filter(Boolean);
    expect(lines[0]).toContain(`Cedar Hall · ${date}`);
    await expect(panel).toHaveText(/Facebook caption.*Confirm the venue allows a public announcement before sharing\..*Copy caption/s,
      { useInnerText: true });
    if (ticketType === "Sold Out") {
      expect(lines[1]).toBe("Sold out");
      await expect(caption).toHaveValue(/sold out/i);
      await expect(caption).not.toHaveValue(salesPrompt);
      await expect(panel.getByText("Sold out", { exact: true })).toBeVisible();
      await expect(panel).not.toContainText(/Verified ticket link|Call to action|https?:/i);
    } else {
      expect(await caption.inputValue()).toContain(ticketUrl);
      await panel.getByText("Verified ticket link", { exact: true }).click();
      await expect(panel.getByText(ticketUrl, { exact: true })).toBeVisible();
    }
    await capture(guide.getByRole("tablist"), caption, "social-" + state);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});
