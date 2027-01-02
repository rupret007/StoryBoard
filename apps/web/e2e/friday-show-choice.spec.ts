import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo" });

for (const [capture, question, ...replies] of [
  ["friday-show-choice", "Draft a social campaign for Friday’s show"],
  ["friday-please", "Create a campaign for Friday’s show, please."],
  ["friday-create", "Create a campaign for Friday’s show", "River Room", "The one at River Room, please."],
  ["friday-id-like", "I’d like a campaign for Friday’s show"],
  ["friday-can-we", "Can we make a campaign for Friday’s show?"],
  ["friday-lets", "Let’s start a campaign for Friday’s show."]
] as const) test(`Duder asks which Friday show to promote before opening any campaign drafts — ${question}`, async ({ page }) => {
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.memberships.find((row: { role: string }) => row.role === "owner").artistId;
  const created = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: "Juniper Road " + Date.now() }
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { artistId } = await created.json();
  const headers = { origin, "x-artist-id": artistId };
  expect((await page.request.post(api + "/auth/session/artist", { headers, data: { artistId } })).ok()).toBeTruthy();

  // Both Friday evening sets are already Saturday in UTC and on the phone.
  const saturday = new Date();
  saturday.setUTCDate(saturday.getUTCDate() + 13 - saturday.getUTCDay());
  async function show(title: string, locationName: string, hour: number) {
    const startsAt = new Date(saturday);
    startsAt.setUTCHours(hour, 0, 0, 0);
    const response = await page.request.post(api + "/events", { headers, data: {
      title, locationName, type: "gig", status: "confirmed", timezone: "America/Chicago",
      startsAt: startsAt.toISOString(), acknowledgeConflicts: true
    } });
    expect(response.ok(), await response.text()).toBeTruthy();
    return (await response.json()).id as string;
  }
  const early = await show("Acoustic set", "Cedar Hall", 1);
  const late = await show("Late set", "River Room", 4);
  await show("Matinee", "Maple Theatre", 20);

  await page.goto("/duder");
  const panel = page.locator('section[aria-labelledby="ask-storyboard-heading"]');
  const input = panel.locator("#storyboard-question");
  const requests: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== "OPTIONS" && /\/promotion|\/campaign|\/draft|\/manager\/ask|\/social\/|\/approvals\//.test(path)) requests.push(path);
  });
  await input.fill(question);
  await input.press("Enter");
  await expect(panel.getByRole("status")).toContainText(/which Friday show .*promote/i);
  const choices = panel.locator('a[href$="/promotion"]');
  await expect(choices).toHaveCount(2);
  await expect(choices.first()).toHaveText(/Acoustic set.*Cedar Hall.*Fri/);
  await expect(choices.first()).toHaveAttribute("href", "/operations/events/" + early + "/promotion");
  await expect(choices.last()).toHaveText(/Late set.*River Room.*Fri/);
  await expect(panel).not.toContainText("Maple Theatre");
  await expect(page.getByRole("region", { name: "Show promotion plan" })).toHaveCount(0);
  expect(requests).toEqual(["/manager/ask"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const path = `e2e-artifacts/mobile-390/${capture}.png`;
  await page.screenshot({ path });
  await test.info().attach("Friday shows before selection (390×844)", { path, contentType: "image/png" });

  for (const reply of replies) {
    await input.fill(reply);
    await panel.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(input).toHaveValue("");
    await expect(panel.getByRole("status")).toContainText(/tap .*show/i);
    await expect(choices).toHaveCount(2);
    await expect(choices.last()).toHaveAttribute("href", "/operations/events/" + late + "/promotion");
    expect(requests).toEqual(["/manager/ask"]);
  }
  if (replies.length) {
    await test.info().attach("Venue reply before selection", { body: await page.screenshot(), contentType: "image/png" });
  }

  await choices.last().click();
  await expect(page).toHaveURL(origin + "/operations/events/" + late + "/promotion");
  const draft = page.getByRole("region", { name: "Show promotion plan" }).locator("details[open]");
  await expect(draft).toContainText("Instagram draft");
  await expect(draft).toContainText("River Room");
  await expect(draft).not.toContainText("Cedar Hall");
});
