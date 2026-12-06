import { expect, test, type Page } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");

async function createLedgerBand(page: Page, name: string) {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `${name} ${Date.now()}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const headers = { origin: web, "x-artist-id": artistId };
  async function post(path: string, data: object = {}) {
    const result = await page.request.post(`${api}${path}`, { headers, data });
    expect(result.ok(), await result.text()).toBe(true);
    return result.json();
  }
  const member = await post("/manager/members", { name: "Test Member", defaultSplitBasisPoints: 10000 });
  async function finalizeSettlement(currency: string) {
    const event = await post("/events", { type: "gig", title: `Example Hall ${currency}` });
    const settlement = await post("/settlements", {
      eventId: event.id, grossMinor: 10000, currency, splits: [{ bandMemberId: member.id, basisPoints: 10000 }]
    });
    await post(`/settlements/${settlement.id}/finalize`);
  }
  return { member, post, finalizeSettlement };
}

test("a settlement updates payouts and the ledger through recording and undo", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { post } = await createLedgerBand(page, "Example Settlement Band");
  const event = await post("/events", { type: "gig", title: "Example Hall show", guaranteeMinor: 10000 });
  await page.goto("/operations?tab=deals");

  const sheet = page.getByTestId("settlement-sheet");
  const payouts = page.getByTestId("member-payouts");
  const ledger = page.getByRole("region", { name: "Ledger" });
  const balance = ledger.getByRole("row").filter({ hasText: "Test Member" }).getByRole("cell").last();
  await expect(payouts.getByText("Nobody is owed from finalized shows.")).toBeVisible();
  const show = sheet.getByRole("combobox", { name: "Show", exact: true });
  await expect(show.getByRole("option", { name: "Example Hall show" })).toHaveAttribute("value", event.id);
  await show.selectOption(event.id);
  await sheet.getByRole("button", { name: "Save settlement sheet" }).click();
  await page.getByRole("button", { name: "Finalize PDF" }).click();
  await expect(sheet.getByText(/Finalized net/)).toBeVisible();
  await expect(balance).toContainText("$100.00");

  await ledger.getByRole("button", { name: "Test Member" }).click();
  await payouts.getByRole("button", { name: "Record payout" }).click();
  await payouts.getByLabel("Note (optional)").fill("Example payout note");
  await payouts.getByRole("button", { name: "Save payout record" }).click();
  await expect(payouts.getByText("Example payout note")).toBeVisible();
  await expect(balance).toHaveText("$0.00");
  await expect(ledger.getByText(/Running balance \$0\.00/)).toBeVisible();

  await payouts.getByRole("button", { name: "Undo" }).click();
  await expect(payouts.getByRole("button", { name: "Record payout" })).toBeVisible();
  await expect(balance).toContainText("$100.00");
  await expect(ledger.getByText("Example payout note", { exact: false })).toHaveCount(0);
});

test("records a band member payment and downloads the ledger on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { member, finalizeSettlement } = await createLedgerBand(page, "Test Band Ledger");
  await finalizeSettlement("USD");

  await page.goto("/operations?tab=deals");
  const ledger = page.getByRole("region", { name: "Ledger" });
  const row = ledger.getByRole("row").filter({ hasText: "Test Member" });
  await expect(row.getByRole("cell").last()).toContainText("$100.00");
  const form = ledger.getByRole("form", { name: "Record payment" });
  await form.getByLabel("Member").selectOption(member.id);
  await form.getByLabel("Amount (USD)").fill("25.25");
  await form.getByLabel("Date").fill(new Date().toISOString().slice(0, 10));
  await form.getByRole("button", { name: "Record payment" }).click();
  await expect(row.getByRole("cell").last()).toContainText("$74.75");
  await row.getByRole("button", { name: "Test Member" }).click();
  await expect(ledger.getByText(/Running balance \$74\.75/)).toBeVisible();
  const csv = ledger.getByRole("link", { name: "Download CSV" });
  await expect(csv).toBeVisible();
  const downloaded = page.waitForEvent("download");
  await csv.click();
  expect((await downloaded).suggestedFilename()).toMatch(/^ledger-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

test("keeps CAD payments, balances, activity and export separate from USD on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { member, finalizeSettlement } = await createLedgerBand(page, "Test Band Ledger Currency");
  await finalizeSettlement("USD");
  await finalizeSettlement("CAD");

  await page.goto("/operations?tab=deals");
  const ledger = page.getByRole("region", { name: "Ledger" });
  const currency = ledger.getByLabel("Currency", { exact: true });
  const balance = ledger.getByRole("row").filter({ hasText: "Test Member" }).getByRole("cell").last();
  const csv = ledger.getByRole("link", { name: "Download CSV" });
  await expect(currency).toHaveValue("USD");
  await expect(balance).toContainText(/^\$100\.00/);
  await ledger.getByRole("button", { name: "Test Member" }).click();
  await expect(ledger.getByText("Running balance $100.00", { exact: false })).toBeVisible();

  await currency.selectOption("CAD");
  await expect(balance).toContainText(/^CA\$100\.00/);
  const form = ledger.getByRole("form", { name: "Record payment" });
  await form.getByLabel("Member").selectOption(member.id);
  await form.getByLabel("Amount (CAD)").fill("25.25");
  await form.getByLabel("Date").fill(new Date().toISOString().slice(0, 10));
  await form.getByLabel("Note (optional)").fill("Example CAD payment");
  await form.getByRole("button", { name: "Record payment" }).click();
  await expect(balance).toContainText(/^CA\$74\.75/);
  await expect(ledger.getByText("Example CAD payment")).toBeVisible();
  await expect(csv).toHaveAttribute("href", /[?&]currency=CAD&/);

  await currency.selectOption("USD");
  await expect(balance).toContainText(/^\$100\.00/);
  await expect(ledger.getByText("Running balance $100.00", { exact: false })).toBeVisible();
  await expect(ledger.getByText("Example CAD payment")).toHaveCount(0);
  await expect(csv).toHaveAttribute("href", /[?&]currency=USD&/);

  await currency.selectOption("CAD");
  await expect(balance).toContainText(/^CA\$74\.75/);
  await expect(ledger.getByText("Example CAD payment")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});
