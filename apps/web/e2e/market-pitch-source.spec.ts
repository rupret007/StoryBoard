import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

test("a market suggestion opens the specific lead with the shared inbox and saved reference", async ({ page }) => {
  const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
  const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.memberships.find((row: { role: string }) => row.role === "owner").artistId;
  const added = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: "Evening Parade " + Date.now() }
  });
  expect(added.ok(), await added.text()).toBeTruthy();
  const { artistId } = await added.json();
  const headers = { origin, "x-artist-id": artistId };
  async function save(url: string, data: object, method = "POST") {
    const response = await page.request.fetch(api + url, { method, headers, data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response;
  }
  await save("/auth/session/artist", { artistId });
  await save("/manager/members", { name: "Linked Performer", linkedOperatorId: me.operator.id });
  const city = "Oklahoma City";
  await save("/booking-profile", { homeCity: city, genres: ["soul"], showSwapMarket: city }, "PUT");
  const websiteUrl = "https://musicbrainz.org/artist";
  const name = "West Lantern Room";
  async function lead(title: string, link?: string) {
    const response = await save("/booking-prospects", { name: title, kind: "venue", city, status: "qualified", websiteUrl: link });
    const { id } = await response.json();
    await save("/booking-prospects/" + id + "/contact",
      { contact: { fullName: "Sample Buyer", email: "lantern@example.test", role: "Talent buyer" } }, "PUT");
    return id as string;
  }
  const id = await lead(name, websiteUrl);
  const alias = await lead("A duplicate", websiteUrl + "?token=fixture");
  const unexpected: string[] = [];
  await page.route("https://musicbrainz.org/**", route => {
    unexpected.push("requested external reference");
    return route.abort();
  });
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method()) && /booking-|campaign|approval|contact|prospect|pitch/.test(path)) {
      unexpected.push(path);
    }
  });
  await page.goto("/manager");
  const desk = page.getByTestId("market-pitch-desk");
  const open = desk.getByRole("link", { name, exact: true });
  await expect(open).toBeVisible();
  await expect(desk.getByRole("listitem")).toHaveCount(1);
  await expect(desk).not.toContainText("A duplicate");
  await expect(open).toHaveAttribute("href", new RegExp("#prospect-" + id + "$"));
  await desk.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  const shot = async (suffix: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/market-" + suffix + ".png", scale: "css" });
  };
  await shot("source");
  await open.press("Enter");
  const chosen = page.locator("#prospect-" + id);
  await expect(chosen).toContainText("lantern@example.test");
  await expect(chosen).toBeFocused();
  await expect(page.locator("#prospect-" + alias).getByRole("link", { name: /Research/ })).toHaveCount(0);
  await expect(chosen.getByText(/Buyer: Sample Buyer/)).toBeInViewport({ ratio: 1 });
  await shot("destination");
  const research = chosen.getByRole("link", { name: /Research West Lantern Room/ });
  await expect(research).toHaveAttribute("href", websiteUrl);
  await expect(research).toHaveAttribute("rel", "noopener noreferrer");
  await expect(research).toBeInViewport({ ratio: 1 });
  expect((await research.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect((await research.boundingBox())!.y).toBeGreaterThanOrEqual(60);
  expect(unexpected).toEqual([]);
});
