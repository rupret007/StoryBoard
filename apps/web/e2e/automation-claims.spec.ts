import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

test("visitors see delivery limits before joining, at each setting and beside Pro", async ({ page }) => {
  const writes: string[] = [];
  page.on("request", request => {
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method()) && /waitlist|booking|social|approval|automation/.test(request.url())) {
      writes.push(new URL(request.url()).pathname);
    }
  });
  await page.goto("/");
  const shot = async (name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/claims-" + name + ".png" });
  };
  const limits = "Booking email and social comment replies are simulated.";
  await expect(page.getByText(limits).first()).toBeInViewport();
  await shot("hero");
  const dial = page.locator("#automation-dial");
  await expect(dial).toContainText("Nothing here sends or publishes");
  for (const choice of ["Draft only", "Approve first", "Auto within rules"]) {
    const button = dial.getByRole("button", { name: choice, exact: true });
    await button.focus();
    await button.press("Enter");
    await expect(button).toHaveAttribute("aria-pressed", "true");
    expect((await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect((await button.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(44);
    await expect(dial).toContainText(limits);
    await expect(dial).not.toContainText(/one tap from you sends|tap approve, and it posts|posted inside your rules/i);
  }
  await expect(dial.getByText("Simulated reply", { exact: true })).toHaveCount(2);
  await expect(dial).toContainText("Check the receipt");
  await dial.evaluate(node => node.scrollIntoView({ block: "start", behavior: "instant" }));
  await shot("auto");
  const pricing = page.locator("#pricing");
  await expect(pricing).toContainText("Simulated booking email and social comment replies");
  await expect(pricing).toContainText("Pro does not guarantee publishing access");
  await pricing.getByText("Simulated booking email and social comment replies").evaluate(node =>
    node.scrollIntoView({ block: "center", behavior: "instant" }));
  await shot("pro");
  for (const route of ["terms", "privacy"]) {
    await page.goto("/" + route);
    const policy = page.getByText("Approve first is the default", { exact: false });
    await expect(policy).toContainText("band owner enables Auto within rules");
    await expect(policy).toContainText("without another approval");
    await expect(policy).toContainText("connected account");
    await expect(policy).toContainText("live publishing");
    await policy.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
    await shot(route);
  }
  expect(writes).toEqual([]);
});
