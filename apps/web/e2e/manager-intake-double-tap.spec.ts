import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ hasTouch: true });

test("a second setup submission shows the saved-plan instruction in the phone viewport", async ({ page, context }) => {
  await page.request.get(`${api}/auth/dev/login`, { maxRedirects: 0 });
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const created = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: "Harbor Lights" }
  });
  expect(created.ok(), await created.text()).toBe(true);
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 390, height: 844 });
  for (const tab of [page, phone]) {
    await tab.goto("/duder");
    await tab.getByLabel("Home market").fill("Duluth, MN");
    await tab.getByLabel("Band member names").fill("Lila Dune\nOren Moss");
    await tab.getByLabel("What would a great next 12 months look like?").fill(
      tab === page ? "Play six outdoor festivals" : "Record a live EP"
    );
  }
  const name = "Build my 90-day operating plan";
  const build = phone.getByRole("button", { name });
  await build.evaluate((button) => button.scrollIntoView({ block: "center" }));
  const alert = phone.getByRole("alert").filter({ hasText: /setup is already saved.*refresh/i });
  for (const tab of [page, phone, phone]) {
    const saved = tab.waitForResponse((res) =>
      res.url() === `${api}/manager/intake/complete` && res.request().method() === "POST");
    if (tab === phone) await build.tap();
    else await tab.getByRole("button", { name }).click();
    expect((await saved).status()).toBe(tab === page ? 201 : 409);
    if (tab === phone) {
      await expect(alert).toBeInViewport({ ratio: 1 });
      await expect(build).toBeInViewport({ ratio: 1 });
      // Fixed phone navigation can cover an element even when it is fully in the viewport.
      for (const target of [alert, build]) {
        await expect.poll(() => target.evaluate((element) => {
          const { left, width, top, bottom } = element.getBoundingClientRect();
          return [top + 1, bottom - 1].every((y) =>
            element.contains(document.elementFromPoint(left + width / 2, y)));
        })).toBe(true);
      }
    }
  }
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const path = "e2e-artifacts/mobile-390/intake-already-saved.png";
  await phone.screenshot({ path });
  await test.info().attach("Saved plan after a second tap (390×844)", { path, contentType: "image/png" });
});
