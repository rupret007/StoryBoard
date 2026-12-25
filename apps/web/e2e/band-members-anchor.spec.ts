import { expect, test, type Locator } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ timezoneId: "UTC", viewport: { width: 390, height: 844 } });

/** What the person can read right now. Never scrolls, and fixed phone chrome counts as covering. */
async function readableNow(target: Locator) {
  return target.evaluate((node) => {
    const box = node.getBoundingClientRect();
    if (!box.width || !box.height) return false;
    return [box.top + 2, box.top + box.height / 2, box.bottom - 2].every((y) => {
      const top = document.elementFromPoint(box.left + box.width / 2, y);
      return Boolean(top && (node.contains(top) || top.contains(node)));
    });
  });
}

test("the Shows next step for a band with no members lands on Add member on Band profile", async ({ page }) => {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band Members Anchor ${Date.now().toString(36)}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const saved = await page.request.post(`${api}/events`, {
    headers: { origin: web, "x-artist-id": artistId },
    // A confirmed gig inside the readiness window, so Shows has a next step for it.
    data: { title: "Harbor Night", type: "gig", status: "confirmed", startsAt: new Date(Date.now() + 5 * 86_400_000).toISOString() }
  });
  expect(saved.ok(), await saved.text()).toBe(true);

  await page.goto("/operations?tab=events");
  const show = page.locator("article").filter({ hasText: "Harbor Night" });
  await expect(show.getByText("Next: Open Band profile and add each person who plays.")).toBeVisible();
  const nextStep = show.getByRole("link", { name: "Add people on Band profile" });
  await expect(nextStep).toHaveAttribute("href", "/band#band-members");

  await nextStep.click();
  await expect(page).toHaveURL(/\/band#band-members$/);
  const membersCard = page.locator("#band-members");
  const addMember = membersCard.getByRole("button", { name: "Add member", exact: true });
  await expect(addMember).toBeVisible();
  await expect.poll(() => readableNow(addMember), "Add member is on screen without scrolling or hunting").toBe(true);
  expect(await readableNow(membersCard.getByRole("heading", { name: "Band members" })), "the Band members card is what the page opens on").toBe(true);
  // The booking facts sit above the card; landing on the card means the page really moved.
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await expect(addMember).toBeFocused();
});
