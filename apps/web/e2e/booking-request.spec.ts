import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

test("Book a show and Ask keep the same destination and dates in a private phone draft", async ({ page }) => {
  const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
  const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.currentArtistId ?? me.memberships[0].artistId;
  const added = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: "Lantern Parade " + Date.now() }
  });
  expect(added.ok()).toBe(true);
  const { artistId } = await added.json();
  const select = async (id: string) => {
    expect((await page.request.post(api + "/auth/session/artist", { headers: { origin }, data: { artistId: id } })).ok()).toBe(true);
  };
  await select(artistId);
  const calls: string[] = [];
  page.on("request", r => {
    const path = new URL(r.url()).pathname;
    if (r.method() === "POST" && /manager|approv|calendar|social|book|publish|send|draft/.test(path)) calls.push(path);
  });
  const year = String(new Date().getUTCFullYear() + 1);
  const input = page.locator("#storyboard-question");
  const panel = page.locator('section[aria-labelledby="ask-storyboard-heading"]');
  const button = (name: string) => panel.getByRole("button", { name, exact: true });
  const body = panel.getByRole("textbox", { name: "Pitch draft", exact: true });
  const shot = async (name: string) => {
    await panel.evaluate(el => el.scrollIntoView({ block: "start", behavior: "instant" }));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/booking-" + name + ".png" });
  };
  try {
    await page.goto("/dashboard");
    const goal = "Find us a Friday or Saturday opening slot in Oklahoma City in March " + year +
      ". Check who we know, prepare a pitch and help us promote the show if we get booked.";
    await input.fill(goal);
    await button("Ask").click();
    await expect(body).toHaveValue(new RegExp("opening slot in Oklahoma City on a Friday or Saturday in March " + year));
    const heading = panel.getByRole("heading", { name: /Book a show/ });
    await expect(heading).toBeFocused();
    const text = await body.inputValue();
    await expect(panel.getByRole("textbox", { name: "Subject", exact: true })).toHaveValue("Opening slot in Oklahoma City for March " + year);
    await shot("opening");
    const summary = panel.locator("summary").filter({ hasText: "Your original request" });
    await summary.press("Enter");
    await expect(panel.getByText(goal, { exact: true })).toBeVisible();
    await summary.press("Enter");
    await body.fill(text + "\nCustom private edit");
    await button("Edit city, dates or slot").click();
    await panel.getByRole("textbox", { name: "Destination city", exact: true }).fill("Tulsa");
    await button("Cancel").click();
    await expect(body).toHaveValue(text + "\nCustom private edit");
    await button("Edit city, dates or slot").click();
    await panel.getByRole("textbox", { name: "Destination city", exact: true }).fill("Tulsa");
    await button("Preview pitch").click();
    await expect(heading).toBeFocused();
    await expect(body).toHaveValue(/in Tulsa on a Friday or Saturday/);
    await panel.locator("summary").filter({ hasText: "Previous draft" }).click();
    await expect(panel.getByText(/Custom private edit/)).toBeVisible();
    await body.fill("Second private edit");
    await button("Edit city, dates or slot").click();
    await panel.getByRole("button", { name: "Saturday", exact: true }).click();
    await button("Preview pitch").click();
    await panel.locator("summary").filter({ hasText: "Previous draft" }).click();
    await expect(panel.getByText("Second private edit", { exact: true })).toBeVisible();
    await expect(panel.getByText(/Custom private edit/)).toBeVisible();
    await panel.getByText("Second private edit", { exact: true }).evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await page.screenshot({ path: "e2e-artifacts/mobile-390/booking-versions.png" });
    await panel.locator("summary").filter({ hasText: "Previous draft" }).click();
    await button("Close plan").click();
    await button("Keep editing").click();
    await expect(body).toHaveValue(/in Tulsa/);
    await button("Close plan").click();
    await button("Discard plan").click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(goal);
    await input.clear();
    await button("Book a show").click();
    await panel.getByRole("textbox", { name: "Destination city", exact: true }).fill("Oklahoma City");
    await panel.getByRole("combobox", { name: "Month", exact: true }).selectOption("March");
    await panel.getByRole("textbox", { name: "Year", exact: true }).fill(year);
    await panel.getByRole("combobox", { name: "What do you want to play?", exact: true }).selectOption("opening");
    for (const name of ["Friday", "Saturday"]) {
      const night = button(name);
      await night.click();
      await expect(night).toHaveAttribute("aria-pressed", "true");
      const box = await night.boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }
    await shot("preset");
    await button("Preview pitch").click();
    await expect(body).toHaveValue(text);
    await page.goto("/duder");
    await input.fill("Find us an opening slot in Tulsa on Thursdays in April.");
    await button("Ask").click();
    await expect(panel).toContainText("Which year");
    await expect(button("Preview pitch")).toBeDisabled();
    const thursday = button("Thursday");
    await expect(thursday).toHaveAttribute("aria-pressed", "true");
    expect((await thursday.boundingBox())!.height).toEqual((await button("Wednesday").boundingBox())!.height);
    expect(await thursday.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await shot("year");
    await panel.getByRole("textbox", { name: "Year", exact: true }).fill(year);
    await button("Preview pitch").click();
    await expect(body).toHaveValue(new RegExp("in Tulsa on a Thursday in April " + year));
    await shot("thursday");
    await page.reload();
    await input.fill("Find us a Friday opening slot in Tulsa in April " + year + " except the first Friday.");
    await button("Ask").click();
    await expect(button("Friday")).toHaveAttribute("aria-pressed", "false");
    await button("Friday").click();
    await expect(button("Preview pitch")).toBeDisabled();
    await expect(body).toHaveCount(0);
    const wholeMonth = panel.getByRole("checkbox", { name: "Use the selected nights across the whole month instead" });
    await expect(wholeMonth).not.toBeChecked();
    await shot("exception");
    const preview = await button("Preview pitch").boundingBox();
    const navigation = await page.getByTestId("band-tab-bar").boundingBox();
    expect(preview!.y + preview!.height).toBeLessThanOrEqual(navigation!.y);
    const close = await button("Close plan").boundingBox();
    expect(close!.y + close!.height).toBeLessThanOrEqual(navigation!.y);
    const choice = wholeMonth.locator("..");
    const hitArea = await choice.boundingBox();
    expect(hitArea!.height).toBeGreaterThanOrEqual(44);
    expect(hitArea!.width).toBeGreaterThanOrEqual(44);
    await choice.click();
    await expect(wholeMonth).toBeChecked();
    await button("Preview pitch").click();
    await expect(body).toHaveValue(new RegExp("in Tulsa on a Friday in April " + year));
    await page.evaluate((message) => {
      window.dispatchEvent(new CustomEvent("storyboard:open-ask-manager", { detail: message }));
    }, goal);
    const drawer = page.getByRole("dialog", { name: "Ask Duder" });
    await drawer.getByRole("button", { name: "Send to the manager" }).click();
    await expect(drawer.getByRole("textbox", { name: "Pitch draft", exact: true })).toHaveValue(text);
    await expect(drawer.getByRole("button", { name: "Send to Grok Bot" })).toHaveCount(0);
    await expect(drawer.getByRole("heading", { name: /Book a show · Lantern Parade/ })).toBeVisible();
    expect(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/booking-drawer.png" });
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    const nextQuestion = "What is our next show?";
    await page.evaluate(message => {
      window.dispatchEvent(new CustomEvent("storyboard:open-ask-manager", { detail: message }));
    }, nextQuestion);
    await expect(drawer.getByText(nextQuestion, { exact: true })).toBeVisible();
    await expect(drawer.getByRole("textbox", { name: "Pitch draft", exact: true })).toHaveValue(text);
    await drawer.getByRole("button", { name: "Close plan" }).click();
    await drawer.getByRole("button", { name: "Discard plan" }).click();
    const nextInput = drawer.getByRole("textbox", { name: "Message the manager" });
    await expect(nextInput).toHaveValue(nextQuestion);
    await expect(nextInput).toBeFocused();
    // Rechecking from the drawer also clears the plan on denied access.
    await nextInput.fill(goal);
    await drawer.getByRole("button", { name: "Send to the manager" }).click();
    await page.route("**/manager/ask/calendar", route => route.fulfill({status:403,json:{}}), {times:1});
    await drawer.getByRole("button", {name:"Recheck",exact:true}).click();
    await expect(drawer.getByRole("alert")).toContainText("verify access");
    await expect(drawer.getByRole("textbox", {name:"Pitch draft"})).toHaveCount(0);
    await expect(nextInput).toHaveValue("");
    // Keep both the page plan and a drawer plan mounted while changing bands.
    await nextInput.fill(goal);
    await drawer.getByRole("button", { name: "Send to the manager" }).click();
    await expect(drawer.getByRole("textbox", { name: "Pitch draft", exact: true })).toHaveValue(text);
    await page.keyboard.press("Escape");
    const switcher = page.getByRole("combobox", { name: "Band", exact: true });
    await switcher.selectOption(sourceArtistId);
    await expect(switcher).toHaveValue(sourceArtistId);
    await expect(input).toHaveValue("");
    await expect(body).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("storyboard:open-ask-manager")));
    await expect(drawer).toBeVisible();
    await expect(nextInput).toHaveValue("");
    await expect(drawer.getByRole("textbox", { name: "Pitch draft", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    expect(calls).toEqual([...Array(4).fill("/manager/ask"), ...Array(2).fill("/manager/assistant"), "/manager/ask/calendar", "/manager/assistant"]);
  } finally {
    await select(sourceArtistId);
  }
});
