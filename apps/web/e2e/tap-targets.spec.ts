import { expect, test, type Locator } from "@playwright/test";
import { TAP_TARGET_SELECTOR, collectTapFacts, findSmallTapTargets } from "../../../scripts/smoke/smoke-lib.mjs";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");

async function expectTapTarget(locator: Locator, name: string) {
  await expect(locator).toBeVisible();
  expect((await locator.boundingBox())?.height ?? 0, `${name} tap target height`).toBeGreaterThanOrEqual(44);
}

test("older pages have 44px tap targets and fit on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const headers = { origin: web };
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers,
    data: {
      sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId,
      name: `Test Band Tap Targets ${Date.now()}`
    }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const selected = await page.request.post(`${api}/auth/session/artist`, { headers, data: { artistId } });
  expect(selected.ok(), await selected.text()).toBe(true);
  expect((await (await page.request.get(`${api}/auth/me`)).json()).currentArtistId).toBe(artistId);

  const main = page.getByRole("main");
  const routes = [
    {
      path: "/band/epk",
      links: [
        "Add a short booking pitch", "Add at least one genre", "Add your home city",
        "Set your target venue capacity range", "Add a press kit or live video link",
        "Add an active band member"
      ]
    },
    {
      path: "/booking-agent",
      links: [
        "Set up your booking profile", "Add a venue or lead", "Review your pitch template",
        "See all Get started steps", "Run history", "Read the booking agent design and safety rules"
      ]
    },
    {
      path: "/notifications",
      checkboxes: [
        ...["Invites", "Approvals", "Overdue tasks", "Stale follow-ups", "Integration changes"].flatMap((category) => [
          `In-app notifications for ${category}`, `Email draft notifications for ${category}`
        ]),
        "Daily summary (overdue, stale, pending approvals, recent activity)",
        "Weekly summary (same sections; ISO week dedupe)",
        "Enable Telegram urgent alerts for this artist", "Approvals (aging + failed execution)",
        "Severe overdue task clusters", "Stale follow-up clusters"
      ]
    },
    {
      path: "/fans",
      checkboxes: ["This fan asked to hear from the band", "Everyone on this list asked to hear from the band"]
    },
    { path: "/activity", format: "Format", dates: ["From date (UTC)", "To date (UTC)"] },
    { path: "/venues", links: ["import a list from CSV", "Download sample CSV"] },
    { path: "/team", textbox: "Email" }
  ];

  for (const { path, links, checkboxes, format, dates, textbox } of routes) {
    await test.step(path, async () => {
      await page.goto(path);
      for (const name of links ?? []) {
        await expectTapTarget(main.getByRole("link", { name, exact: true }), name);
      }
      for (const name of checkboxes ?? []) {
        const checkbox = main.getByRole("checkbox", { name, exact: true });
        await expectTapTarget(checkbox.locator("xpath=ancestor::label[1]"), name);
      }
      if (format) {
        await expectTapTarget(main.getByRole("combobox", { name: format, exact: true }), format);
      }
      // Native date inputs have no implicit ARIA role.
      for (const name of dates ?? []) {
        await expectTapTarget(main.getByLabel(name, { exact: true }), name);
      }
      if (textbox) {
        await expectTapTarget(main.getByRole("textbox", { name: textbox, exact: true }), textbox);
      }
      const { scrollWidth, clientWidth } = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth
      }));
      expect(scrollWidth, `${path} page width`).toBeLessThanOrEqual(clientWidth);
    });
  }
});

test("Manager answers and their feedback buttons have 44px tap targets on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const headers = { origin: web };
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers,
    data: {
      sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId,
      name: `Test Band Manager Taps ${Date.now()}`
    }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const selected = await page.request.post(`${api}/auth/session/artist`, { headers, data: { artistId } });
  expect(selected.ok(), await selected.text()).toBe(true);
  const answer = await page.request.post(`${api}/manager/chat`, {
    headers: { ...headers, "x-artist-id": artistId },
    data: { message: "What should we do this week?" }
  });
  expect(answer.ok(), await answer.text()).toBe(true);

  await page.goto("/manager");
  const main = page.getByRole("main");
  await expectTapTarget(main.getByRole("button", { name: "Helpful", exact: true }).first(), "Helpful");
  await expectTapTarget(main.getByRole("button", { name: "Needs work", exact: true }).first(), "Needs work");
  // The same audit the post-deploy smoke runs as G5.
  const facts = await page.evaluate(collectTapFacts, TAP_TARGET_SELECTOR);
  expect(findSmallTapTargets(facts.candidates, facts.vw)).toEqual([]);
  expect(facts.overflow).toBeLessThanOrEqual(0);
});
