import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const artifactDir = path.resolve(process.cwd(), "e2e-artifacts/networking");

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, timezoneId: "UTC" });

test("network page and Command center card: draft goes to Approvals, nothing sends", async ({ page }) => {
  test.setTimeout(150_000);
  const problems: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") problems.push("console: " + m.text() + " (" + m.location().url + ")"); });
  page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
  await mkdir(artifactDir, { recursive: true });

  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.currentArtistId ?? me.memberships[0].artistId;
  const ws = await page.request.post(api + "/onboarding/additional-artist", { headers: { origin: web }, data: { sourceArtistId, name: "Networking QA Band" } });
  expect(ws.ok(), await ws.text()).toBe(true);
  const { artistId } = await ws.json();
  const headers = { origin: web, "x-artist-id": artistId };
  expect((await page.request.post(api + "/auth/session/artist", { headers, data: { artistId } })).ok()).toBe(true);
  const post = async (p: string, data: unknown) => {
    const r = await page.request.post(api + p, { headers, data });
    expect(r.ok(), p + " " + await r.text()).toBe(true);
    return r.json();
  };

  const venue = await post("/venues", { name: "Example QA Hall", city: "Example City" });
  const sam = await post("/networking/connections", { kind: "band", name: "Sample Band One", contact: { fullName: "Sam Sample", email: "sam@example.test" }, genres: ["pop punk"], homeCity: "Example City", venues: [{ venueId: venue.id, relation: "played" }] });
  await post("/networking/connections", { kind: "scene", sceneRole: "podcast", name: "Sample Scene Pod", contact: { fullName: "Pat Pod", email: "pat@example.test" }, introducedById: sam.id });
  await post("/networking/connections", { kind: "promoter", name: "Sample Promoter", contact: { fullName: "Pro Moter", email: "promo@example.test" } });

  // Command center card
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Start a conversation", exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(artifactDir, "01-command-center-card.png"), fullPage: true, animations: "disabled" });
  const cardLink = page.locator("#networking-leads-heading").locator("xpath=ancestor::section").getByRole("link", { name: /Draft (hello|nudge)/ }).first();
  await expect(cardLink).toBeVisible();
  expect((await cardLink.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
  await cardLink.click();
  await expect(page).toHaveURL(/\/network#/);

  // Network page
  await expect(page.getByRole("heading", { name: "Network", exact: true })).toBeVisible();
  await expect(page.getByText("Sample Band One").first()).toBeVisible();
  await page.screenshot({ path: path.join(artifactDir, "02-network-leads.png"), fullPage: true, animations: "disabled" });
  const size = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
  expect(size.s).toBeLessThanOrEqual(size.c);

  // Draft a hello and send it to Approvals (a draft, never a send)
  const card = page.locator("li").filter({ has: page.getByRole("heading", { name: "Sample Band One", exact: true }) }).first();
  await card.getByRole("button", { name: /Draft (hello|nudge)/ }).click();
  const note = card.getByLabel("Note");
  await expect(note).toBeVisible();
  const text = await note.inputValue();
  expect(text).toMatch(/Jeff\s*$/);
  expect(text).not.toMatch(/unsubscribe/i);
  expect(text).not.toMatch(/hope this finds you|reaching out|touch base/i);
  await page.screenshot({ path: path.join(artifactDir, "03-network-draft-preview.png"), fullPage: true, animations: "disabled" });
  for (const b of await card.getByRole("button").all()) {
    if (!(await b.isVisible())) continue;
    const box = await b.boundingBox();
    expect(box!.height, await b.innerText()).toBeGreaterThanOrEqual(43.5);
  }
  await card.getByRole("button", { name: "Add to Approvals" }).click();
  await expect(page.getByText("Waiting in Approvals. Nothing is sent.")).toBeVisible();
  await page.screenshot({ path: path.join(artifactDir, "04-network-waiting-in-approvals.png"), fullPage: true, animations: "disabled" });

  // It is a pending approval and nothing was sent
  const approvalsBody: unknown = await (await page.request.get(api + "/approvals", { headers })).json();
  const found: { title?: string; status?: string }[] = [];
  const collect = (value: unknown) => {
    if (Array.isArray(value)) { value.forEach(collect); return; }
    if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      if (typeof record.title === "string" && typeof record.status === "string") found.push(record as { title: string; status: string });
      else Object.values(record).forEach(collect);
    }
  };
  collect(approvalsBody);
  const mine = found.filter((a) => /Sample Band One/.test(a.title ?? ""));
  expect(mine.length, JSON.stringify(approvalsBody).slice(0, 400)).toBe(1);
  expect(["proposed", "pending"]).toContain(mine[0]?.status ?? "missing");

  // Other views and desktop width
  await page.getByRole("tab", { name: "Everyone" }).click();
  await expect(page.getByText("Sample Promoter").first()).toBeVisible();
  await page.screenshot({ path: path.join(artifactDir, "05-network-everyone.png"), fullPage: true, animations: "disabled" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/network");
  await expect(page.getByText("Sample Band One").first()).toBeVisible();
  await page.screenshot({ path: path.join(artifactDir, "06-network-1280.png"), fullPage: true, animations: "disabled" });
  const wide = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
  expect(wide.s).toBeLessThanOrEqual(wide.c);
  expect(problems).toEqual([]);
});
