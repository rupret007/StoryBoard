import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test("a private Home alert opens one recorded comment and cannot approve a changed reply", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const sourceArtistId = me.memberships.find((membership: { role: string }) => membership.role === "owner").artistId;
  const createdBand = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId, name: `Test Signal ${Date.now()}` }
  });
  expect(createdBand.ok(), await createdBand.text()).toBe(true);
  const { artistId } = await createdBand.json();
  expect((await page.request.post(`${api}/auth/session/artist`, { headers: { origin: web }, data: { artistId } })).ok()).toBe(true);
  const headers = { origin: web, "x-artist-id": artistId };
  const inbox = api + "/manager/social-inbox";
  const seed = async (externalId: string, body: string) => {
    const recorded = await page.request.post(inbox, {
      headers, data: { externalId, platform: "instagram", kind: "comment", authorLabel: "Casey", body }
    });
    expect(recorded.ok(), await recorded.text()).toBe(true);
    const itemId = (await recorded.json()).recordedId;
    const drafted = await page.request.post(inbox + "/" + itemId + "/draft-reply", { headers, data: {} });
    expect(drafted.ok(), await drafted.text()).toBe(true);
    return (await drafted.json()).draftId as string;
  };
  const earlier = await seed("night-one", "Great show at the lake!");
  const newer = await seed("night-two", "Loved your set at the park!");
  const approvals: string[] = [];
  let alertReads = 0;
  page.on("request", request => {
    if (request.url() === inbox + "/comment-alerts") alertReads += 1;
    if (request.method() === "POST" && request.url().startsWith(inbox)) approvals.push(request.url());
  });
  const alert = page.getByTestId("comment-alert");
  const open = alert.getByRole("link", { name: "Review reply" });
  const decide = page.getByRole("button", { name: "Approve this reply" });
  const capture = async (name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.screenshot({ path: `e2e-artifacts/mobile-390/owner-${name}.png` });
  };
  await page.goto("/dashboard");
  await expect(open).toHaveAttribute("href", "/social/review/" + newer);
  await expect(alert).not.toContainText(/Casey|lake|park/);
  await alert.getByRole("button", { name: "Next reply" }).click();
  await expect(open).toHaveAttribute("href", "/social/review/" + earlier);
  expect(alertReads).toBe(0);
  const refreshed = page.waitForResponse(response => response.url() === inbox + "/comment-alerts");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await refreshed;
  expect(alertReads).toBe(1);
  await expect(open).toHaveAttribute("href", "/social/review/" + earlier);
  await capture("alert");
  await open.click();
  await expect(page.getByText("Great show at the lake!")).toBeVisible();
  await expect(page.getByText("Loved your set at the park!")).toHaveCount(0);
  await expect(decide).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("connect-gmail-banner")).toHaveCount(0);
  await capture("decision");
  expect(approvals).toEqual([]);
  await decide.click();
  await expect(page.getByText("Approved in BandDuder. Nothing was posted.")).toBeVisible();
  await expect(decide).toHaveCount(0);
  await capture("approved");
  await page.getByRole("link", { name: "Back to Home" }).click();
  await expect(open).toHaveAttribute("href", "/social/review/" + newer);
  await open.click();
  await expect(page.getByText("Loved your set at the park!")).toBeVisible();
  const replacement = await seed("night-two", "Thanks for the new encore!");
  expect(replacement).not.toBe(newer);
  await decide.click();
  await expect(page.getByText(/Couldn’t confirm this decision/)).toBeVisible();
  await expect(decide).toHaveCount(0);
  await capture("changed");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Reply unavailable" })).toBeVisible();
  await expect(decide).toHaveCount(0);
  expect(approvals).toEqual([earlier, newer].map(id => inbox + "/comment-review/" + id + "/approve"));
  const pending = await page.request.get(inbox + "/comment-alerts", { headers });
  expect((await pending.json()).reviews.map((row: { draftId: string }) => row.draftId)).toEqual([replacement]);

  await page.goto("/social/review/" + replacement);
  await page.getByRole("button", { name: "Edit reply" }).click();
  const editor = page.getByLabel("Edit your reply");
  await editor.fill("Casey, thanks for singing along with us!");
  await expect(decide).toHaveCount(0);
  await capture("editing");
  await page.getByRole("button", { name: "Save and review" }).click();
  await expect(page.getByTestId("review-words")).toHaveText("Casey, thanks for singing along with us!");
  await expect(decide).toBeVisible();
  const editedUrl = page.url();
  expect(editedUrl).not.toContain(replacement);
  await capture("edited");
  await page.goto("/social/review/" + replacement);
  await expect(page.getByRole("heading", { name: "Reply unavailable" })).toBeVisible();
  await page.goto(editedUrl);
  await page.getByRole("button", { name: "Skip reply" }).click();
  await expect(decide).toHaveCount(0);
  await capture("skip");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(decide).toBeVisible();
  await page.getByRole("button", { name: "Skip reply" }).click();
  await page.getByRole("button", { name: "Confirm skip" }).click();
  await expect(page.getByText("Skipped. Nothing was approved or posted.")).toBeVisible();
  const heldId = await seed("night-two", "What time are doors?");
  await page.goto("/social/review/" + heldId);
  await expect(decide).toHaveCount(0);
  await expect(page.getByText(/This comment changed/)).toBeVisible();
  await capture("held");
  await page.getByRole("button", { name: "Skip reply" }).click();
  await page.getByRole("button", { name: "Confirm skip" }).click();
  await expect(page.getByText("Skipped. Nothing was approved or posted.")).toBeVisible();
  await expect(page.getByText(/This comment changed/)).toHaveCount(0);
  const latest = await page.request.get(inbox + "/comment-alerts", { headers });
  expect((await latest.json()).reviews).toEqual([]);
  const dropped = await seed("night-three", "Great show!");
  await page.goto("/social/review/" + dropped);
  await page.getByRole("button", { name: "Edit reply" }).click();
  await editor.fill("Thanks for coming out tonight!");
  await page.route("**/comment-review/*/revise", route => route.abort());
  await page.getByRole("button", { name: "Save and review" }).click();
  await expect(page.getByLabel(/Your edit/)).toHaveValue("Thanks for coming out tonight!");
  await expect(decide).toHaveCount(0);
  await capture("unconfirmed");
  expect(approvals.filter(path => path.endsWith("/approve"))).toHaveLength(2);
});
