import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

const taskTitle = "Test follow-up with a table row and a long unbroken reference TASKREF-2027-spring-showcase-venue-hold-confirmation-000123456789";
const researchLink = "https://venue.example.test/live-music-requests/submit-your-band-for-consideration-2027.html";
const buyerEmail = "booking.requests.and.new.artist.submissions@venue-with-a-long-name.example.test";

async function pageOverflow(page: import("@playwright/test").Page) {
  return page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
}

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

    // Link the signed-in dev account to a performer. A linked account opens Tasks on the
    // "My tasks" view, which hides the wide table, so the test must switch to "All band tasks"
    // or the Tasks overflow check would pass without the table ever rendering.
    const member = await page.request.post(api + "/manager/members", { headers, data: { name: "Test Linked Performer", linkedOperatorId: me.operator.id } });
    expect(member.ok(), await member.text()).toBe(true);

    const task = await page.request.post(api + "/tasks", { headers, data: { title: taskTitle, dueAt: "2042-06-05T19:30:00Z" } });
    expect(task.ok(), await task.text()).toBe(true);
    const prospect = await page.request.post(api + "/booking-prospects", {
      headers,
      data: {
        kind: "venue",
        status: "qualified",
        name: "Test Venue With Research Links",
        city: "Chicago",
        notes: "Booking form: " + researchLink
      }
    });
    expect(prospect.ok(), await prospect.text()).toBe(true);
    const { id } = await prospect.json();
    const contact = await page.request.put(api + "/booking-prospects/" + id + "/contact", {
      headers,
      data: { contact: { fullName: "Long Address Buyer", email: buyerEmail, role: "Talent buyer" } }
    });
    expect(contact.ok(), await contact.text()).toBe(true);

    await page.goto("/tasks");
    await expect(page.getByRole("main")).toBeVisible();
    const view = page.getByRole("combobox", { name: "Task view" });
    await expect(view, "the linked account should get the Task view switch").toBeVisible();
    await expect(view).toHaveValue("mine");
    // Precondition: on "My tasks" the wide table is hidden, which is the vacuous case.
    await expect(page.getByRole("region", { name: "Open tasks table" })).toBeHidden();
    await view.selectOption("all");
    await expect(view).toHaveValue("all");
    const table = page.getByRole("table", { name: "Open tasks" });
    await expect(table, "the wide Tasks table must render before checking overflow").toBeVisible();
    await expect(table.getByRole("rowheader", { name: taskTitle }), "the seeded task row must render in the table").toBeVisible();
    const tasksSize = await pageOverflow(page);
    expect(tasksSize.scroll, "/tasks should not scroll sideways at " + width + "px").toBeLessThanOrEqual(tasksSize.client);

    await page.goto("/prospects");
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.getByText("Test Venue With Research Links", { exact: true })).toBeVisible();
    await expect(page.getByText(researchLink), "the seeded long research link must render").toBeVisible();
    await expect(page.getByText(buyerEmail), "the seeded long buyer email must render").toBeVisible();
    const prospectsSize = await pageOverflow(page);
    expect(prospectsSize.scroll, "/prospects should not scroll sideways at " + width + "px").toBeLessThanOrEqual(prospectsSize.client);
  });
}
