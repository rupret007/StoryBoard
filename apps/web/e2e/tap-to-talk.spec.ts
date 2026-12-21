import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const artifactDir = path.resolve(process.cwd(), "e2e-artifacts/mobile-390");
const transcript = "Draft a follow-up for Friday's show.";

test.use({ viewport: { width: 390, height: 844 }, trace: "off" });

/** Owner of a fresh, private band so Ask Duder (member/owner only) is reachable. */
async function privateBand(page: Page, name: string) {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const sourceArtistId = me.currentArtistId ?? me.memberships[0].artistId;
  const created = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web }, data: { sourceArtistId, name }
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { artistId } = await created.json();
  const selected = await page.request.post(`${api}/auth/session/artist`, {
    headers: { origin: web, "x-artist-id": artistId }, data: { artistId }
  });
  expect(selected.ok(), await selected.text()).toBe(true);
  return artistId;
}

/**
 * Playwright permission doubles for the Web Speech capability contract. No
 * real microphone or OS permission prompt is ever involved: `navigator.mediaDevices`
 * and `window.SpeechRecognition` are replaced before any page script runs.
 */
async function fakeLocalSpeech(page: Page, mode: "available" | "unsupported" | "pending", spoken: string = transcript) {
  await page.addInitScript(({ speechMode, text }) => {
    (window as unknown as { __micTrackStopped: number }).__micTrackStopped = 0;
    if (speechMode === "unsupported") {
      Object.defineProperty(window, "SpeechRecognition", { value: undefined, configurable: true });
      Object.defineProperty(window, "webkitSpeechRecognition", { value: undefined, configurable: true });
      return;
    }
    class FakeRecognition {
      lang = "";
      continuous = false;
      interimResults = false;
      processLocally = false;
      onresult: ((event: unknown) => void) | null = null;
      onerror: ((event: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        if (speechMode === "pending") return;
        setTimeout(() => {
          this.onresult?.({
            resultIndex: 0,
            results: [{ 0: { transcript: text }, isFinal: true, length: 1 }]
          });
        }, 30);
      }
      stop() {}
      abort() {}
    }
    (FakeRecognition as unknown as { available: () => Promise<string> }).available = async () => "available";
    (window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = FakeRecognition;
  }, { speechMode: mode, text: spoken });
}

async function fakeMicrophone(page: Page, outcome: "granted" | "denied") {
  await page.addInitScript((kind) => {
    const nav = navigator as unknown as { mediaDevices?: Record<string, unknown> };
    const devices = nav.mediaDevices ?? (nav.mediaDevices = {});
    devices.getUserMedia = async () => {
      if (kind === "denied") {
        throw Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
      }
      const track = {
        stop: () => { (window as unknown as { __micTrackStopped: number }).__micTrackStopped += 1; },
        kind: "audio"
      };
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    };
  }, outcome);
}

/**
 * Request interception for the whole journey, not just one state: zero audio/multipart
 * uploads ever, and zero calls to the draft-preparation or approval/send/publish
 * endpoints this panel can reach (via its separate, existing prepare button, or the
 * inline approval card) before a person's own explicit confirmation of one of those.
 */
function trackRequests(page: Page) {
  const audioRequests: string[] = [];
  const mutationRequests: string[] = [];
  const guardedPath = /\/(booking-campaigns\/follow-ups\/prepare|quiet-venues\/[^/]+\/prepare|approvals\/[^/]+\/(decide|approve|send)|social\/[^/]+\/(publish|send))/;
  page.on("request", (request) => {
    const type = request.headers()["content-type"] ?? "";
    if (type.startsWith("audio/") || type.startsWith("multipart/form-data")) audioRequests.push(request.url());
    const method = request.method();
    const { pathname } = new URL(request.url());
    if (method !== "GET" && guardedPath.test(pathname)) mutationRequests.push(`${method} ${pathname}`);
  });
  return { audioRequests, mutationRequests };
}

/** Deterministic /manager/ask doubles for scenarios (weekday-show choices, "approve" text) that must not depend on real band data. */
async function mockAsk(page: Page, responses: unknown[]) {
  let i = 0;
  const seenBodies: unknown[] = [];
  await page.route("**/manager/ask", async (route) => {
    seenBodies.push(route.request().postDataJSON());
    const next = responses[Math.min(i, responses.length - 1)];
    i += 1;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(next) });
  });
  return seenBodies;
}

async function capture(page: Page, name: string, panel: Locator) {
  const section = panel.getByTestId(name === "memo-choices" ? "memo-show-choices" : "memo-capture");
  await section.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await expect.poll(() => section.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return [rect.top + 2, rect.bottom - 2].every(y => el.contains(document.elementFromPoint(rect.left + 5, y)));
  })).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  for (const control of await panel.getByTestId("memo-capture").locator("button").all()) {
    const box = await control.boundingBox();
    expect(box?.height, `${name}: tap target height`).toBeGreaterThanOrEqual(44);
    expect(box?.width, `${name}: tap target width`).toBeGreaterThanOrEqual(44);
  }
  await page.screenshot({ path: path.join(artifactDir, `tap-to-talk-${name}.png`) });
}

test.beforeAll(async () => {
  await mkdir(artifactDir, { recursive: true });
});

test("empty state: typed entry is ready before any mic tap, and no audio is ever uploaded", async ({ page }) => {
  const { audioRequests, mutationRequests } = trackRequests(page);
  await fakeLocalSpeech(page, "available");
  await fakeMicrophone(page, "granted");
  await privateBand(page, "Tap Talk Empty");
  await page.goto("/duder");
  const panel = page.getByRole("region", { name: "Ask Duder" });
  await expect(panel.getByTestId("memo-capture")).toBeVisible();
  await expect(panel.getByRole("textbox", { name: "Memo", exact: true })).toHaveValue("");
  await expect(panel.getByRole("button", { name: "Use this" })).toBeDisabled();
  await capture(page, "empty", panel);
  expect(audioRequests).toEqual([]);
  expect(mutationRequests).toEqual([]);
});

test("success state: a dictated memo gets a real answer from /manager/ask, carrying source: \"memo\"", async ({ page }) => {
  const { audioRequests, mutationRequests } = trackRequests(page);
  await fakeLocalSpeech(page, "available");
  await fakeMicrophone(page, "granted");
  await privateBand(page, "Tap Talk Success");
  await page.goto("/duder");
  const panel = page.getByRole("region", { name: "Ask Duder" });
  await panel.getByRole("button", { name: "Record a memo" }).click();
  await expect(panel.getByRole("textbox", { name: "Memo", exact: true })).toHaveValue(transcript, { timeout: 10_000 });
  expect(await page.evaluate(() => (window as unknown as { __micTrackStopped: number }).__micTrackStopped)).toBeGreaterThanOrEqual(1);
  await capture(page, "success", panel);
  const [askResponse] = await Promise.all([
    page.waitForResponse((response) => response.url().includes("/manager/ask") && response.request().method() === "POST"),
    panel.getByRole("button", { name: "Use this" }).click()
  ]);
  // A real round trip, not just a button-text reset that would also pass after a failed Ask.
  expect(askResponse.ok(), await askResponse.text()).toBe(true);
  expect(askResponse.request().postDataJSON()).toMatchObject({ question: transcript, source: "memo" });
  await expect(panel.locator("#storyboard-question")).toHaveValue(transcript);
  await expect(panel.getByRole("button", { name: "Ask", exact: true })).toHaveText("Ask", { timeout: 15_000 });
  await expect(panel.getByRole("alert")).toHaveCount(0);
  const { answer } = await askResponse.json();
  expect(answer.trim().length).toBeGreaterThan(0);
  await expect(panel.getByText(answer, { exact: true })).toBeVisible();
  const field = panel.locator("#storyboard-question");
  await field.press("Control+a");
  await field.press("Backspace");
  await field.press("Control+z");
  await expect(field).toHaveValue("");
  expect(audioRequests).toEqual([]);
  expect(mutationRequests).toEqual([]);
});

test("mocked weekday-show choices: Use this previews a choice, then an actionable draft, with zero mutations before any confirmation", async ({ page }) => {
  const { audioRequests, mutationRequests } = trackRequests(page);
  const seenAskBodies = await mockAsk(page, [
    {
      bandName: "Tap Talk Choices", answer: "Which show did you mean?", citations: [], proposal: null, mode: "deterministic",
      memoChoices: [
        { id: "show-1", label: "The Hideout — Fri, Jan 9 — Tap Talk Choices" },
        { id: "show-2", label: "Mercury Lounge — Fri, Jan 16 — Tap Talk Choices" }
      ]
    },
    { bandName: "Tap Talk Choices", answer: "Review The Hideout follow-up.", citations: [], proposal: { kind: "campaign_follow_up", recipientId: "fixture-1", label: "Prepare one draft" }, mode: "deterministic" }
  ]);
  await fakeLocalSpeech(page, "available");
  await fakeMicrophone(page, "granted");
  const band = await privateBand(page, "Tap Talk Choices");
  await page.route("**/approvals/fixture-draft/card", route => route.fulfill({ json: {
    artistId: band, approvalId: "fixture-draft", contentHash: "a".repeat(64), revision: 1,
    status: "pending", delivery: "none", mailbox: "mock", mailboxChanged: false, threadId: null,
    message: { to: "venue@example.test", subject: "The Hideout follow-up", body: "Thanks for Friday." },
    canEdit: false, canReadHistory: false, canDecide: false, canSend: false, recipientLocked: true,
    report: { verdict: "pass", findings: [] }
  } }));
  await page.goto("/duder");
  const panel = page.getByRole("region", { name: "Ask Duder" });
  await panel.getByRole("button", { name: "Record a memo" }).click();
  await expect(panel.getByRole("textbox", { name: "Memo", exact: true })).toHaveValue(transcript, { timeout: 10_000 });
  await panel.getByRole("button", { name: "Use this" }).click();
  await expect(panel.getByTestId("memo-show-choices")).toBeVisible();
  await expect(panel).toContainText("Tap Talk Choices");
  const choice = panel.getByRole("button", { name: "The Hideout — Fri, Jan 9 — Tap Talk Choices" });
  await expect(choice).toBeVisible();
  await capture(page, "memo-choices", panel);
  await choice.click();
  await expect(panel).toContainText("Review The Hideout follow-up.");
  await expect(panel.getByTestId("memo-show-choices")).toHaveCount(0);
  expect(seenAskBodies).toEqual([
    { question: transcript, source: "memo" },
    { question: transcript, source: "memo", memoShowId: "show-1" }
  ]);
  expect(audioRequests).toEqual([]);
  expect(mutationRequests).toEqual([]);
  const prepared: unknown[] = [];
  await page.route("**/booking-campaigns/follow-ups/prepare", async route => {
    prepared.push(route.request().postDataJSON());
    await route.fulfill({ json: { approvals: [{ approval: { id: "fixture-draft" } }] } });
  });
  await panel.getByRole("button", { name: "Prepare one draft" }).click();
  await expect.poll(() => prepared).toEqual([{ recipientIds: ["fixture-1"], draftOnly: true }]);
  const card = panel.getByRole("region", { name: "Review email" });
  await expect(card).toContainText("The Hideout follow-up");
  await expect(card).toContainText("Revision 1");
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Prepare one draft" })).toHaveCount(0);
  expect(mutationRequests).toEqual(["POST /booking-campaigns/follow-ups/prepare"]);
  expect(audioRequests).toEqual([]);
});

test("a transcript containing the word \"approve\" only ever becomes reviewable text; it cannot authorize or send anything", async ({ page }) => {
  const { audioRequests, mutationRequests } = trackRequests(page);
  const spoken = "Approve the OKC deal and send it.";
  await mockAsk(page, [{ bandName: "Tap Talk Approve", answer: "Here's what I found.", citations: [], proposal: null, mode: "deterministic" }]);
  await fakeLocalSpeech(page, "available", spoken);
  await fakeMicrophone(page, "granted");
  await privateBand(page, "Tap Talk Approve");
  await page.goto("/duder");
  const panel = page.getByRole("region", { name: "Ask Duder" });
  await panel.getByRole("button", { name: "Record a memo" }).click();
  await expect(panel.getByRole("textbox", { name: "Memo", exact: true })).toHaveValue(spoken, { timeout: 10_000 });
  await panel.getByRole("button", { name: "Use this" }).click();
  await expect(panel.locator("#storyboard-question")).toHaveValue(spoken);
  await expect(panel.getByRole("button", { name: "Ask", exact: true })).toHaveText("Ask", { timeout: 15_000 });
  expect(await panel.getByRole("button", { name: /approve/i }).count()).toBe(0);
  const response = panel.getByRole("status").filter({ hasText: "Here's what I found." });
  await expect(response).toBeVisible();
  await expect(response).not.toContainText(/approved|sent|confirmed/i);
  await expect(panel.getByRole("region", { name: "Review email" })).toHaveCount(0);
  expect(audioRequests).toEqual([]);
  expect(mutationRequests).toEqual([]);
});

test("error state: a browser without local speech support explains itself and keeps the keyboard path", async ({ page }) => {
  const { audioRequests, mutationRequests } = trackRequests(page);
  await fakeLocalSpeech(page, "unsupported");
  await privateBand(page, "Tap Talk Unsupported");
  await page.goto("/duder");
  const panel = page.getByRole("region", { name: "Ask Duder" });
  await panel.getByRole("button", { name: "Record a memo" }).click();
  await expect(panel).toContainText("This browser does not support on-device speech recognition.");
  await panel.getByRole("textbox", { name: "Memo", exact: true }).fill("Typed instead of dictated.");
  await expect(panel.getByRole("button", { name: "Use this" })).toBeEnabled();
  await capture(page, "error", panel);
  expect(audioRequests).toEqual([]);
  expect(mutationRequests).toEqual([]);
});

test("denied state: a refused microphone blocks listening without losing typed entry", async ({ page }) => {
  const { audioRequests, mutationRequests } = trackRequests(page);
  await fakeLocalSpeech(page, "available");
  await fakeMicrophone(page, "denied");
  await privateBand(page, "Tap Talk Denied");
  await page.goto("/duder");
  const panel = page.getByRole("region", { name: "Ask Duder" });
  await panel.getByRole("button", { name: "Record a memo" }).click();
  await expect(panel).toContainText("Microphone access was not granted.");
  await panel.getByRole("textbox", { name: "Memo", exact: true }).fill("Still typed after denial.");
  await expect(panel.getByRole("button", { name: "Use this" })).toBeEnabled();
  await capture(page, "denied", panel);
  expect(audioRequests).toEqual([]);
  expect(mutationRequests).toEqual([]);
});

test("cancel: tapping Cancel mid-recording aborts, stops the track, and discards without ever calling Use this", async ({ page }) => {
  const { audioRequests, mutationRequests } = trackRequests(page);
  await fakeLocalSpeech(page, "pending");
  await fakeMicrophone(page, "granted");
  await privateBand(page, "Tap Talk Cancel");
  await page.goto("/duder");
  const panel = page.getByRole("region", { name: "Ask Duder" });
  await panel.getByRole("button", { name: "Record a memo" }).click();
  await expect(panel.getByRole("button", { name: "Cancel recording" })).toBeVisible();
  await panel.getByRole("button", { name: "Cancel recording" }).click();
  await expect(panel.getByRole("button", { name: "Record a memo" })).toBeVisible();
  await expect(panel.getByRole("textbox", { name: "Memo", exact: true })).toHaveValue("");
  await expect(panel.locator("#storyboard-question")).toHaveValue("");
  expect(await page.evaluate(() => (window as unknown as { __micTrackStopped: number }).__micTrackStopped)).toBeGreaterThanOrEqual(1);
  expect(audioRequests).toEqual([]);
  expect(mutationRequests).toEqual([]);
});

test("keyboard: one Tab skips the disabled Ask button and reaches the mic directly, and the whole journey completes without a pointer", async ({ page }) => {
  const { audioRequests, mutationRequests } = trackRequests(page);
  await mockAsk(page, [{ bandName: "Tap Talk Keyboard", answer: "Here's what I found.", citations: [], proposal: null, mode: "deterministic" }]);
  await fakeLocalSpeech(page, "available");
  await fakeMicrophone(page, "granted");
  await privateBand(page, "Tap Talk Keyboard");
  await page.goto("/duder");
  const panel = page.getByRole("region", { name: "Ask Duder" });
  await panel.getByLabel("Question for this band").focus();
  // The Ask submit button is disabled while the question is empty, so it is skipped in tab order.
  await expect(panel.getByRole("button", { name: "Ask", exact: true })).toBeDisabled();
  await page.keyboard.press("Tab");
  await expect(panel.getByRole("button", { name: "Record a memo" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("textbox", { name: "Memo", exact: true })).toHaveValue(transcript, { timeout: 10_000 });
  await page.keyboard.press("Tab"); // the memo textarea (Cancel is gone once capture has finished)
  await page.keyboard.press("Tab"); // Use this
  await expect(panel.getByRole("button", { name: "Use this" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(panel.locator("#storyboard-question")).toHaveValue(transcript);
  await expect(panel.getByRole("button", { name: "Ask", exact: true })).toHaveText("Ask", { timeout: 15_000 });
  expect(audioRequests).toEqual([]);
  expect(mutationRequests).toEqual([]);
});
