import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

// Tasks has a wide table and Prospects shows long research links, so both used to scroll sideways.
for (const [label, width, height] of [["phone", 390, 844], ["desktop", 1280, 800]] as const) {
  test("Tasks and Prospects do not scroll sideways on a " + label, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(api + "/auth/dev/login");
    const me = await (await page.request.get(api + "/auth/me")).json();
    const workspace = await page.request.post(api + "/onboarding/additional-artist", {
      headers: { origin: web },
      data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: "Test Band Overflow " + Date.now().toString(36) }
    });
    expect(workspace.ok(), await workspace.text()).toBe(true);
    const { artistId } = await workspace.json();
    const headers = { origin: web, "x-artist-id": artistId };

    const task = await page.request.post(api + "/tasks", { headers, data: { title: "Test follow-up with a table row", dueAt: "2042-06-05T19:30:00Z" } });
    expect(task.ok(), await task.text()).toBe(true);
    const prospect = await page.request.post(api + "/booking-prospects", {
      headers,
      data: {
        kind: "venue",
        status: "qualified",
        name: "Test Venue With Research Links",
        city: "Chicago",
        notes: "Booking form: https://venue.example.test/live-music-requests/submit-your-band-for-consideration-2027.html"
      }
    });
    expect(prospect.ok(), await prospect.text()).toBe(true);
    const { id } = await prospect.json();
    const contact = await page.request.put(api + "/booking-prospects/" + id + "/contact", {
      headers,
      data: { contact: { fullName: "Long Address Buyer", email: "booking.requests.and.new.artist.submissions@venue-with-a-long-name.example.test", role: "Talent buyer" } }
    });
    expect(contact.ok(), await contact.text()).toBe(true);

    for (const path of ["/tasks", "/prospects"]) {
      await page.goto(path);
      await expect(page.getByRole("main")).toBeVisible();
      const size = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
      expect(size.scroll, path + " should not scroll sideways at " + width + "px").toBeLessThanOrEqual(size.client);
    }
  });
}
