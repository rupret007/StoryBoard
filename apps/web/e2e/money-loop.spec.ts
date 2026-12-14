import { expect, test, type Page } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function createMoneyBand(page: Page) {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const bandName = `Example Money Band ${Date.now()}`;
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: bandName }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const headers = { origin: web, "x-artist-id": artistId };
  async function post(path: string, data: object) {
    const result = await page.request.post(`${api}${path}`, { headers, data });
    expect(result.ok(), await result.text()).toBe(true);
    return result.json();
  }
  await post("/manager/members", { name: "Avery Example" });
  await post("/manager/members", { name: "Blake Example" });
  const event = await post("/events", { type: "gig", status: "confirmed", title: "Money Loop Hall", startsAt: `${day(20)}T20:00:00.000Z` });
  return { event, bandName };
}

/**
 * Open Today narrowed to one band. The dev operator collects bands across the
 * suite, and the merged list only shows the top seven of all of them.
 */
async function openToday(page: Page, bandName: string) {
  await page.goto("/dashboard");
  const today = page.getByTestId("manager-today");
  await expect(today).toBeVisible();
  const pill = today.getByRole("button", { name: bandName, exact: true });
  if (await pill.count()) {
    await expect(async () => {
      await pill.click();
      await expect(pill).toHaveAttribute("aria-pressed", "true", { timeout: 500 });
    }).toPass();
  }
  return today;
}

/** No sideways scroll, and every visible control inside `scope` is at least 44px tall. */
async function expectPhoneSafe(page: Page, scope: string) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const short = await page.locator(scope).locator("button, input, select, summary, a").evaluateAll((elements) => elements
    .map((element) => ({ text: element.textContent || element.getAttribute("name"), height: element.getBoundingClientRect().height }))
    .filter((box) => box.height > 0 && box.height < 43.5));
  expect(short).toEqual([]);
}

test("deal, deposit, expense, profit, shares and an invoice draft on a phone, with nothing sent", async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { event, bandName } = await createMoneyBand(page);

  const allowed = new Set([new URL(web).origin, new URL(api).origin]);
  const outside: string[] = [];
  const writes: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http") && !allowed.has(url.origin)) outside.push(url.origin);
    if (request.method() !== "GET" && request.method() !== "OPTIONS") writes.push(`${request.method()} ${url.pathname}`);
  });

  await page.goto(`/operations/events/${event.id}#money`);
  const money = page.getByTestId("show-money");
  await expect(money.getByText("Choose the deal type to see profit.")).toBeVisible();
  await money.getByLabel("Deal type").selectOption("guarantee_vs_door");
  await money.getByLabel("Guarantee (USD)").fill("500");
  await money.getByLabel("Band's door share (%)").fill("70");
  await money.getByLabel("Expected door take (USD)").fill("900");
  await money.getByLabel("Deposit (USD)").fill("250");
  await money.getByLabel("Deposit due", { exact: true }).fill(day(-1));
  await money.getByRole("button", { name: "Save money details" }).click();
  await expect(money.getByText("Money details saved.")).toBeVisible();
  const deposit = money.getByTestId("show-money-deposit");
  await expect(deposit.getByText("Overdue")).toBeVisible();

  const before = await openToday(page, bandName);
  await expect(before.getByText("Deposit overdue: Money Loop Hall")).toBeVisible();

  await page.goto(`/operations/events/${event.id}#money`);
  await deposit.getByRole("button", { name: "Record deposit received" }).click();
  await expect(money.getByText("Deposit recorded as received.")).toBeVisible();
  await expect(deposit.getByText("Received", { exact: true })).toBeVisible();

  await money.getByLabel("What it was").fill("Example fuel");
  await money.getByLabel("Cost (USD)").fill("40");
  await money.getByRole("button", { name: "Add expense" }).click();
  await expect(money.getByText("Expense recorded.")).toBeVisible();
  await expect(money.getByText("Gas and travel · $40.00")).toBeVisible();
  await expect(money.getByText("$590.00").first()).toBeVisible();
  const payouts = money.getByTestId("show-money-payouts");
  await expect(payouts.getByRole("listitem")).toHaveCount(2);
  await expect(payouts.getByText("$295.00")).toHaveCount(2);
  await expectPhoneSafe(page, "[data-testid=show-money]");

  const after = await openToday(page, bandName);
  await expect(after.getByText("Deposit overdue: Money Loop Hall")).toHaveCount(0);

  await page.goto(`/operations/events/${event.id}#money`);
  await money.getByRole("link", { name: "Open invoice draft" }).click();
  const invoice = page.getByTestId("invoice-draft");
  await expect(invoice.getByText("Door share (estimate)")).toBeVisible();
  await expect(invoice.getByText("Less deposit received")).toBeVisible();
  await expect(page.getByText("Draft only. StoryBoard does not send invoices, charge cards or create payment links.")).toBeVisible();
  await page.getByRole("button", { name: "Copy email text" }).click();
  await expect(page.getByText("Copied. Paste it into your own email.")).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("Balance due: $380.00");
  expect(copied).not.toMatch(/https?:|mailto:/);
  await expectPhoneSafe(page, "[data-testid=invoice-draft]");

  await page.goto(`/money?month=${day(20).slice(0, 7)}`);
  await expect(page.getByRole("link", { name: /Money Loop Hall/ })).toBeVisible();
  await expectPhoneSafe(page, "nav[aria-label=Month]");

  expect(outside).toEqual([]);
  expect(writes.filter((write) => /approval|send|telegram|gmail|stripe|invoices/i.test(write))).toEqual([]);
});
