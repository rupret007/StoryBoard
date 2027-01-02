import { expect, test } from "@playwright/test";
import { sentryReleaseName } from "@storyboard/shared";
import pkg from "../package.json";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const version = sentryReleaseName(process.env.NEXT_PUBLIC_SENTRY_RELEASE) ?? pkg.version;

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["clipboard-read", "clipboard-write"] });

for (const [name, url, route] of [
  ["glossary", "/help/glossary?band=Blue+Ridge&contact=dana@venue.example#private-message", "/help/glossary"],
  ["review", "/social/review/dana@venue.example?band=Blue+Ridge#private-message", "/social/review/[draftId]"],
  ["onboarding", "/onboarding?invite=private-token", "/onboarding"],
  ["missing offline show", "/show-day?eventId=willow-kazoo-917", "/show-day"],
  ["failed show", "/operations/events/rusty-harmonica-204?band=Blue+Ridge#private-message", "/operations/events/[id]"],
  ["failed project", "/operations/projects/willow-kazoo-917?contact=dana@venue.example", "/operations/projects/[id]"],
  ["stage", "/setlists/private-set/stage#2", "/setlists/[id]/stage"]
] as const) {
  test(`report a problem from ${name} copies only the route and version without sending`, async ({ page }) => {
    await page.goto(`${api}/auth/dev/login`);
    if (name === "missing offline show") {
      await page.evaluate(async () => {
        await navigator.serviceWorker.register("/sw.js");
        await navigator.serviceWorker.ready;
      });
      await page.context().route("**/show-day?eventId=willow-kazoo-917", (route) =>
        route.fulfill({ status: 503, body: "Unavailable" })
      );
      expect((await page.goto(url))?.fromServiceWorker()).toBe(true);
      await expect(page.getByText(/No current copy/)).toBeVisible();
      await expect(page.getByRole("button", { name: "Report a problem" })).toBeVisible();
      await Promise.all([
        page.waitForEvent("load"),
        page.getByRole("button", { name: "Retry" }).tap()
      ]);
      await page.waitForLoadState("networkidle");
      await expect(page.getByText(/No current copy/)).toBeVisible();
    } else {
      await page.goto(url, { waitUntil: "networkidle" });
    }
    if (name.startsWith("failed")) {
      const retry = page.getByRole("button", { name: "Try loading again" });
      await retry.tap();
      await expect(retry).toBeVisible();
      await page.reload({ waitUntil: "networkidle" });
      await expect(retry).toBeVisible();
    }
    const open = page.getByRole("button", { name: "Report a problem" });
    await expect(open).toBeVisible();
    await open.scrollIntoViewIfNeeded();
    const requests: string[] = [];
    page.on("request", (request) => requests.push(`${request.method()} ${request.url()}`));

    await open.tap();
    const dialog = page.getByRole("dialog", { name: "Report a problem" });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await expect(dialog.locator('a[href^="mailto:"]')).toHaveCount(0);
    await expect(dialog).toContainText("Copy this text, then add what went wrong in your message.");
    await expect(dialog).toContainText("Ask the person who invited you how to reach the BandDuder team.");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: `e2e-artifacts/mobile-390/report-${name}.png` });
    const expected = `Problem report\nPage: ${route}\nVersion: ${version}\n\nWhat went wrong?`;
    await expect(dialog.getByLabel("Report text")).toHaveValue(expected);
    await dialog.getByRole("button", { name: "Copy text" }).tap();
    await expect(dialog.getByRole("status")).toContainText("Copied.");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
    await dialog.getByRole("button", { name: "Close" }).tap();
    await expect(dialog).toBeHidden();
    if (name !== "stage") await expect(open).toBeFocused();
    expect(requests).toEqual([]);
  });
}
