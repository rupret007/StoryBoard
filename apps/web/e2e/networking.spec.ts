import { reviewApproval } from "./approval-review";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const artifactDir = path.resolve(process.cwd(), "e2e-artifacts/networking");

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, timezoneId: "UTC" });

async function networkWorkspace(page: Page, name: string) {
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.currentArtistId ?? me.memberships[0].artistId;
  const ws = await page.request.post(api + "/onboarding/additional-artist", { headers: { origin: web }, data: { sourceArtistId, name } });
  expect(ws.ok(), await ws.text()).toBe(true);
  const { artistId } = await ws.json();
  const headers = { origin: web, "x-artist-id": artistId };
  expect((await page.request.post(api + "/auth/session/artist", { headers, data: { artistId } })).ok()).toBe(true);
  const post = async (p: string, data: unknown) => {
    const r = await page.request.post(api + p, { headers, data });
    expect(r.ok(), p + " " + await r.text()).toBe(true);
    return r.json();
  };
  return { headers, post };
}

test("network page and Command center card: draft goes to Approvals, nothing sends", async ({ page }) => {
  test.setTimeout(150_000);
  const problems: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") problems.push("console: " + m.text() + " (" + m.location().url + ")"); });
  page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
  await mkdir(artifactDir, { recursive: true });

  const { headers, post } = await networkWorkspace(page, "Networking QA Band");
  const venue = await post("/venues", { name: "Example QA Hall", city: "Example City" });
  await post("/events", {
    type: "gig", status: "confirmed", title: "Networking fixture", venueId: venue.id,
    startsAt: new Date(Date.now() + 30 * 86400000).toISOString(), timezone: "UTC"
  });
  const sam = await post("/networking/connections", { kind: "band", name: "Sample Band One", contact: { fullName: "Sam Sample", email: "sam@example.test" }, genres: ["pop punk"], homeCity: "Example City", venues: [{ venueId: venue.id, relation: "played" }] });
  await post("/networking/connections", { kind: "scene", sceneRole: "podcast", name: "Sample Scene Pod", contact: { fullName: "Pat Pod", email: "pat@example.test" }, introducedById: sam.id });
  await post("/networking/connections", { kind: "promoter", name: "Sample Promoter", contact: { fullName: "Pro Moter", email: "promo@example.test" } });

  // Home keeps start-a-conversation under More numbers & tools.
  await page.goto("/dashboard");
  await page.getByRole("button", { name: "More numbers & tools" }).click();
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
  expect(text).toMatch(/Networking QA Band\s*$/);
  expect(text).not.toMatch(/Jeff|DFW|Rad Dad|Stalemate/);
  await expect(card.getByText(/Check the From address/)).toBeVisible();
  expect(text).not.toMatch(/unsubscribe/i);
  expect(text).not.toMatch(/hope this finds you|reaching out|touch base/i);
  const subject = card.getByLabel("Subject", { exact: true });
  const originalSubject = await subject.inputValue();
  const submit = card.getByRole("button", { name: "Add to Approvals" });
  const wrongRoom = "A show at Club Dada";
  await subject.fill(wrongRoom);
  await expect(submit).toBeDisabled();
  await expect(card.getByRole("status")).toContainText("Example QA Hall");
  await expect(card.getByText("sam@example.test", { exact: true })).toBeVisible();
  const other = page.locator("li").filter({ has: page.getByRole("heading", { name: "Sample Scene Pod" }) }).first();
  await other.getByRole("button", { name: "Draft hello" }).click();
  await expect(other.getByLabel("Note")).not.toHaveValue(text);
  await card.getByRole("button", { name: "Resume draft" }).click();
  await expect(subject).toHaveValue(wrongRoom);
  await expect(card.getByLabel("Ask", { exact: true })).toBeDisabled();
  await subject.fill(originalSubject);
  await note.fill(text.replace(/Networking QA Band$/, "We've got a show at Club Dada.\n\nNetworking QA Band"));
  await expect(submit).toBeDisabled();
  await card.getByRole("button", { name: "Reset draft" }).click();
  await card.getByRole("button", { name: "Keep editing" }).click();
  await expect(note).toHaveValue(/Club Dada/);
  await card.getByRole("button", { name: "Reset draft" }).click();
  await card.getByRole("button", { name: "Discard edits" }).click();
  await expect(note).toHaveValue(text);
  await expect(submit).toBeEnabled();
  const tabs = page.getByRole("tablist", { name: "Network" });
  expect(await tabs.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await note.scrollIntoViewIfNeeded();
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
  const search = page.getByRole("searchbox", { name: "Search connections" });
  await search.fill("sample promoter");
  await search.press("Enter");
  await expect(page.getByRole("heading", { name: "Sample Band One" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Sample Promoter" })).toBeVisible();
  await search.fill("No matching group");
  await search.press("Enter");
  await expect(page.getByText("No matching connections.")).toBeVisible();
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(page.getByRole("heading", { name: "Sample Band One" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Resume draft" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/network");
  await expect(page.getByText("Sample Band One").first()).toBeVisible();
  await page.screenshot({ path: path.join(artifactDir, "06-network-1280.png"), fullPage: true, animations: "disabled" });
  const wide = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
  expect(wide.s).toBeLessThanOrEqual(wide.c);
  expect(problems).toEqual([]);
});

test("a changed recipient requires review without losing edits or preparing twice", async ({ page }) => {
  const { headers, post } = await networkWorkspace(page, "Recipient QA Band");
  const connection = await post("/networking/connections", {
    kind: "band", name: "Recipient Band", contact: { fullName: "Terry Sample", email: "old@example.test" }
  });
  const path = api + "/networking/connections/" + connection.id;
  await page.goto("/network");
  const card = page.locator("li").filter({ has: page.getByRole("heading", { name: "Recipient Band", exact: true }) }).first();
  await card.getByRole("button", { name: "Draft hello" }).click();
  const subject = card.getByLabel("Subject", { exact: true });
  const note = card.getByLabel("Note", { exact: true });
  const copy = await note.inputValue();
  await subject.fill("A local show together");
  const changed = await page.request.patch(path, {
    headers, data: { contact: { fullName: "Terry Sample", email: "new@example.test" } }
  });
  expect(changed.ok()).toBe(true);
  const submit = card.getByRole("button", { name: "Add to Approvals" });
  const refused = page.waitForResponse(r => r.url() === path + "/prepare" && r.request().method() === "POST");
  await submit.click();
  expect((await refused).status()).toBe(409);
  await expect(submit).toBeDisabled();
  await expect(card.getByRole("status")).toContainText("old@example.test");
  await expect(card.getByRole("status")).toContainText("new@example.test");
  await expect(subject).toHaveValue("A local show together");
  await expect(note).toHaveValue(copy);
  const detail = async () => (await page.request.get(path, { headers })).json();
  expect((await detail()).touches).toHaveLength(0);
  await card.getByRole("button", { name: "Use new@example.test" }).click();
  await expect(submit).toBeEnabled();
  await expect(subject).toHaveValue("A local show together");
  expect((await detail()).touches).toHaveLength(0);
  await submit.click();
  await expect(page.getByText("Waiting in Approvals. Nothing is sent.")).toBeVisible();
  const { touches } = await detail();
  expect(touches).toHaveLength(1);
  expect(touches[0].sentAt).toBeFalsy();
});

test("a new reply signer requires a fresh preview and keeps the unsaved note until reset", async ({ page }) => {
  const { headers, post } = await networkWorkspace(page, "Northside Trio");
  const row = await post("/networking/connections", {
    kind: "band", name: "Road Crew", contact: { fullName: "Sam", email: "sam@example.test" }
  });
  await page.goto("/network?view=all");
  await page.getByRole("button", { name: "Draft hello" }).click();
  const note = page.getByLabel("Note", { exact: true });
  const edited = (await note.inputValue()).replace("Hey", "Hello");
  await note.fill(edited);
  const voice = await (await page.request.get(api + "/reply-voice", { headers })).json();
  const member = voice.members.find((m: { name: string | null }) => m.name);
  const signerName = member.name.split(" ")[0];
  const changed = await page.request.put(api + "/reply-voice", {
    headers, data: { signerOperatorId: member.operatorId, signerName }
  });
  expect(changed.ok(), await changed.text()).toBe(true);
  const submit = page.getByRole("button", { name: "Add to Approvals" });
  await submit.click();
  await expect(page.getByText(/The band or signer changed/)).toBeVisible();
  await expect(note).toHaveValue(edited);
  await expect(submit).toBeDisabled();
  await mkdir(artifactDir, { recursive: true });
  await note.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(artifactDir, "08-signer-changed.png"), animations: "disabled" });
  const current = await (await page.request.get(api + "/networking/connections/" + row.id, { headers })).json();
  expect(current.touches).toHaveLength(0);
  await page.getByRole("button", { name: "Reset draft" }).click();
  await page.getByRole("button", { name: "Discard edits" }).click();
  const fresh = await note.inputValue();
  expect(fresh).toContain("I'm " + signerName + " with Northside Trio.");
  expect(fresh.split("\n").at(-1)).toBe(signerName);
  await note.fill(fresh + "\nSomeone else");
  await expect(submit).toBeDisabled();
  await note.fill(fresh);
  await page.screenshot({ path: path.join(artifactDir, "09-signer-reviewed.png"), animations: "disabled" });
  await submit.click();
  await expect(page.getByText(/Waiting in Approvals. Nothing is sent/)).toBeVisible();
});

for (const width of [390, 1280]) {
  test(`Mark sent at ${width}px reviews the approved mailbox, cancels and recovers from a stale review`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { headers, post } = await networkWorkspace(page, "Manual QA Band " + width);
    const connection = await post("/networking/connections", {
      kind: "band", name: "Manual Band", homeCity: "Oklahoma City", contact: { fullName: "Sam Sample", email: "approved@example.test" }
    });
    const connectionPath = "/networking/connections/" + connection.id;
    const longSubject = "Could we share a bill this spring? " + "x".repeat(160);
    const { approval, preview } = await post(connectionPath + "/prepare", width === 390 ? {
      subject: longSubject, expectedIdentityKey: connection.draftFacts.identityKey,
      body: "Hey Sam, I'm with Manual QA Band 390. We're looking to play in OKC. Would you be interested in playing a show together in OKC this spring?\n\nManual QA Band 390"
    } : {});
    const draft = await (await page.request.get(api + "/approvals/" + approval.id, { headers })).json();
    await post("/approvals/" + approval.id + "/approve", reviewApproval(draft));
    await post("/approvals/" + approval.id + "/execute", reviewApproval(draft));
    await page.goto("/network?view=all");
    const trigger = page.getByRole("button", { name: "Mark sent", exact: true });
    await expect(trigger).toBeVisible();
    const changed = await page.request.patch(api + connectionPath, {
      headers, data: { contact: { fullName: "Sam Sample", email: "changed@example.test" } }
    });
    expect(changed.ok()).toBe(true);
    const writes: string[] = [];
    page.on("request", r => { if (r.method() === "POST" && r.url().endsWith("/mark-sent")) writes.push(r.url()); });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Confirm manual send" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("approved@example.test");
    await expect(dialog).toContainText("changed@example.test");
    await expect(dialog).toContainText(preview.subject);
    await expect(dialog).toContainText("Manual QA Band");
    if (width === 390) {
      const subject = dialog.getByText(longSubject, { exact: true });
      await expect(subject).toBeVisible();
      expect(await subject.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await page.getByRole("button", { name: "Details", exact: true }).click();
    const history = page.getByRole("listitem").filter({ hasText: preview.subject }).last();
    await history.getByRole("button", { name: "Mark sent" }).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(history.getByRole("button", { name: "Mark sent" })).toBeFocused();
    expect(writes).toHaveLength(0);
    const touch = async () => (await (await page.request.get(api + connectionPath, { headers })).json()).touches[0];
    expect((await touch()).sentAt).toBeNull();
    await history.getByRole("button", { name: "Mark sent" }).click();
    const confirm = dialog.getByRole("button", { name: "I verified it was sent" });
    await expect(confirm).toBeVisible();
    expect((await confirm.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await mkdir(artifactDir, { recursive: true });
    await page.screenshot({ path: path.join(artifactDir, "07-confirm-manual-" + width + ".png"), animations: "disabled" });
    const edit = await page.request.patch(api + connectionPath, {
      headers, data: { contact: { fullName: "Sam Sample", email: "newer@example.test" } }
    });
    expect(edit.ok()).toBe(true);
    await confirm.click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(confirm).toHaveCount(0);
    expect((await touch()).sentAt).toBeNull();
    await dialog.getByRole("button", { name: "Review again" }).click();
    await expect(dialog).toContainText("newer@example.test");
    await expect(dialog).toContainText("approved@example.test");
    await expect(dialog).toContainText(preview.subject);
    expect((await touch()).sentAt).toBeNull();
    expect(writes).toHaveLength(1);
    if (width === 1280) {
      // A committed POST whose response never reached the operator.
      await page.route("**/mark-sent", async (route) => {
        const result = await route.fetch();
        expect(result.ok()).toBe(true);
        await route.abort("failed");
      }, { times: 1 });
    }
    await confirm.click();
    if (width === 1280) {
      await expect(dialog.getByRole("alert")).toContainText("Could not verify");
      await dialog.getByRole("button", { name: "Review again" }).click();
      await expect(page.getByText(/original time is unchanged/)).toBeVisible();
    }
    await expect(dialog).toBeHidden();
    await expect(trigger).toHaveCount(0);
    expect(writes).toHaveLength(2);
    const sentAt = (await touch()).sentAt;
    expect(sentAt).toBeTruthy();
    await page.reload();
    await expect(page.getByRole("button", { name: "Details", exact: true })).toBeVisible();
    await expect(trigger).toHaveCount(0);
    expect((await touch()).sentAt).toBe(sentAt);
  });
}
