import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");

function examplePdf() {
  let text = "%PDF-1.4\n";
  const offsets = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> >>"
  ].map((body, index) => {
    const offset = text.length;
    text += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  return Buffer.from(`${text}xref\n0 4\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${text.length}\n%%EOF\n`);
}

test("manages band files on a phone in its own workspace", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band Files ${Date.now().toString(36)}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);

  await page.goto("/assets");
  await expect(page.getByText("No files yet. Upload your stage plot and input list so every show has them.")).toBeVisible();
  const file = page.getByLabel("File", { exact: true });
  const plot = `${"ExamplePlot".repeat(10)}.pdf`;
  await file.setInputFiles({ name: plot, mimeType: "application/pdf", buffer: examplePdf() });
  await page.getByRole("button", { name: "Upload file" }).click();
  const plotCard = page.getByRole("listitem").filter({ hasText: plot });
  await expect(plotCard).toBeVisible();

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC", "base64");
  await file.setInputFiles({ name: "Example logo.png", mimeType: "image/png", buffer: png });
  await page.getByLabel("Kind", { exact: true }).selectOption("logo");
  await page.getByRole("button", { name: "Upload file" }).click();
  const logo = page.getByRole("listitem").filter({ hasText: "Example logo.png" });
  await expect(logo).toBeVisible();

  for (const [card, mime] of [[plotCard, "application/pdf"], [logo, "image/png"]] as const) {
    const href = await card.getByRole("link", { name: "Download" }).getAttribute("href");
    const response = await page.request.get(href!);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toBe(mime);
    expect(response.headers()["content-disposition"]).toMatch(/^attachment;/);
  }
  await expect(logo.locator("img")).toHaveAttribute("src", /inline=1/);
  await file.setInputFiles({ name: "Example.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg/>") });
  await page.getByRole("button", { name: "Upload file" }).click();
  // Next adds its own empty route-announcer alert; target the upload alert by its text.
  await expect(page.getByRole("alert").filter({ hasText: "Files must be PDF, PNG, JPEG, or WebP" }))
    .toHaveText("Files must be PDF, PNG, JPEG, or WebP and under 10 MB.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

  page.once("dialog", (dialog) => void dialog.accept());
  await logo.getByRole("button", { name: "Delete" }).click();
  await expect(logo).toHaveCount(0);
  await expect(plotCard).toBeVisible();
});
