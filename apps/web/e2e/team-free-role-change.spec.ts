import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";
import { createHmac, randomUUID } from "node:crypto";

test.use({ viewport: { width: 390, height: 844 }, trace: "off" });

test("Free band warns before Confirm that increasing access needs Pro, and remove then re-invite gives the new role", async ({ page, browser }) => {
  const fixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = fixture("../../../scripts/test-database.mjs");
  const { Client } = fixture("pg");
  const api = process.env.E2E_API_URL ?? "http://127.0.0.1:4000";
  const origin = process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000";
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.currentArtistId ?? me.memberships[0].artistId;
  const band = "Free Role Practice " + Date.now();
  const created = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: band }
  });
  expect(created.ok()).toBe(true);
  const { artistId } = await created.json();
  const plan = await (await page.request.get(api + "/plan", { headers: { "x-artist-id": artistId } })).json();
  expect(plan.tier).toBe("FREE");

  const id = randomUUID();
  const email = "wrong.role." + id.slice(0, 8) + "@example.test";
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  try {
    await db.query('INSERT INTO "Operator" (id,email,name,"updatedAt") VALUES ($1,$2,$3,NOW())', [id, email, "Sam Rivers"]);
    await db.query('INSERT INTO "ArtistMembership" (id,"operatorId","artistId",role) VALUES ($1,$2,$3,$4)',
      [randomUUID(), id, artistId, "viewer"]);

    await page.goto("/team");
    const role = page.getByRole("button", { name: "Role for " + email });
    await expect(role).toHaveText("Bandmate");
    const capture = async (state: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await page.screenshot({ path: "e2e-artifacts/mobile-390/team-free-role-" + state + ".png", animations: "disabled" });
    };
    let writes = 0;
    page.on("request", request => {
      if (request.method() === "PATCH" && request.url().endsWith("/memberships")) writes++;
    });

    // Before the tap on a new role: the panel already says what works on Free.
    await role.click();
    const advice = page.getByRole("note");
    await expect(advice).toHaveText(
      `Increasing access needs BandDuder Pro. On Free, remove ${email} and invite them again with the right role.`
    );
    const change = page.getByRole("button", { name: "Change " + email + " to Manager" });
    await expect(change).toBeVisible();
    await advice.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await expect(advice).toBeInViewport({ ratio: 1 });
    await expect(change).toBeInViewport({ ratio: 1 });
    await capture("panel");

    // Before the tap on Confirm: the dialog repeats it for the chosen role.
    await change.click();
    const dialog = page.getByRole("dialog", { name: "Confirm role change" });
    await expect(dialog.getByRole("note")).toHaveText(
      `Increasing access needs BandDuder Pro. On Free, remove ${email} and invite them again as Manager.`
    );
    const confirm = dialog.getByRole("button", { name: "Confirm role change" });
    await expect(confirm).toBeVisible();
    expect(writes).toBe(0);
    await dialog.evaluate(el => window.scrollBy({ top: el.getBoundingClientRect().top - 124, behavior: "instant" }));
    await expect(dialog.getByRole("note")).toBeInViewport({ ratio: 1 });
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await capture("confirm");
    await dialog.getByRole("button", { name: "Cancel role change" }).click();
    await expect(dialog).toHaveCount(0);

    // Follow the advice: remove the mate, then invite them again as Manager.
    page.once("dialog", confirm => confirm.accept());
    await page.getByRole("button", { name: "Remove " + email }).click();
    await expect(role).toHaveCount(0);
    const gone = await db.query('SELECT role FROM "ArtistMembership" WHERE "operatorId"=$1 AND "artistId"=$2', [id, artistId]);
    expect(gone.rowCount).toBe(0);

    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByRole("combobox", { name: "Role", exact: true }).selectOption("member");
    await page.getByRole("button", { name: "Invite", exact: true }).click();
    await expect(page.getByText(`No email has been sent. Share this link with ${email}.`)).toBeVisible();
    const inviteUrl = await page.getByLabel("Invitation link").inputValue();
    const token = new URL(inviteUrl).searchParams.get("invite")!;

    // The mate accepts from their own account (synthetic local session, as in pilot-access).
    const secret = process.env.SESSION_SECRET;
    expect(secret).toBeTruthy();
    const mateContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mate = await mateContext.newPage();
    const payload = Buffer.from(JSON.stringify({ v: 1, operatorId: id, currentArtistId: null, iat: Date.now(), exp: Date.now() + 3600000 })).toString("base64url");
    const signed = `${payload}.${createHmac("sha256", secret!).update(payload).digest("base64url")}`;
    await mateContext.addCookies([{ name: "sb_session", value: signed, url: origin, httpOnly: true, sameSite: "Lax" }]);
    await mate.goto(inviteUrl);
    await expect(mate.getByRole("heading", { name: `Join ${band}`, exact: true })).toBeVisible();
    await mate.getByRole("button", { name: `Join ${band}`, exact: true }).click();
    await expect(mate).toHaveURL(/\/dashboard$/);
    await mateContext.close();

    const stored = await db.query('SELECT role FROM "ArtistMembership" WHERE "operatorId"=$1 AND "artistId"=$2', [id, artistId]);
    expect(stored.rows[0].role).toBe("member");
    await page.reload();
    await expect(role).toHaveText("Manager");
    expect(writes).toBe(0);
    await role.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await expect(role).toBeInViewport({ ratio: 1 });
    await capture("reinvited");
  } finally {
    await db.query('DELETE FROM "ArtistMembership" WHERE "operatorId"=$1 AND "artistId"=$2', [id, artistId]);
    await db.end();
    await page.request.post(api + "/auth/session/artist", { headers: { origin }, data: { artistId: sourceArtistId } });
  }
});
