import { expect, test } from "@playwright/test";

test("search engines get only the public pages, and each one opens signed out", async ({ page, request }) => {
  const sitemap = await request.get("/sitemap.xml", { maxRedirects: 0 });
  expect(sitemap.status()).toBe(200);
  expect(sitemap.headers()["content-type"]).toContain("xml");
  const listed = [...(await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => String(match[1]));
  expect(listed).toEqual([
    "https://bandduder.com",
    "https://bandduder.com/privacy",
    "https://bandduder.com/terms"
  ]);

  const robots = await request.get("/robots.txt", { maxRedirects: 0 });
  expect(robots.status()).toBe(200);
  expect(await robots.text()).toContain("Sitemap: https://bandduder.com/sitemap.xml");

  for (const url of listed) {
    const path = new URL(url).pathname;
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(200);
    expect(new URL(page.url()).pathname, path).toBe(path);
    await expect(page.locator("h1").first()).toBeVisible();
  }
});
