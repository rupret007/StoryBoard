import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

test("Hey Duder checks just the requested nights without sending edits or reviving stale sources", async ({ page, context }) => {
  test.setTimeout(100000);
  const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
  const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.memberships.find((row: { role: string }) => row.role === "owner").artistId;
  const added = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: "Evening Parade " + Date.now() }
  });
  expect(added.ok(), await added.text()).toBeTruthy();
  const { artistId } = await added.json();
  const headers = { origin, "x-artist-id": artistId };
  async function save(url: string, data: object, method = "POST") {
    const response = await page.request.fetch(api + url, { method, headers, data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response;
  }
  await save("/auth/session/artist", { artistId });
  const fixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = fixture("../../../scripts/test-database.mjs");
  const { Client } = fixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  const year = new Date().getUTCFullYear() + 1;
  const first = 1 + (12 - new Date(Date.UTC(year, 2, 1)).getUTCDay()) % 7;
  const date = (day: number) => year + "-03-" + String(day).padStart(2, "0");
  const show = "show-" + artistId;
  const hold = "hold-" + artistId;
  const panel = page.locator('section[aria-labelledby="ask-storyboard-heading"]');
  const calendar = panel.getByRole("region", { name: "Band calendar" });
  const links = calendar.getByRole("link");
  const button = (name: string) => panel.getByRole("button", {name, exact:true});
  const draft = panel.getByRole("textbox", {name:"Pitch draft"});
  const change = panel.getByRole("textbox", {name:"Change this plan"});
  const shot = async (name: string) => {
    await calendar.evaluate(el => el.scrollIntoView({ block:"center", behavior:"instant" }));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path:"e2e-artifacts/mobile-390/calendar-" + name + ".png", scale:"css" });
  };
  await db.connect();
  try {
    await db.query('INSERT INTO "BandEvent" (id,"artistId",title,type,status,"startsAt",timezone,"updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())',
      [show,artistId,"Private show","gig","confirmed",date(first+1)+"T03:00:00Z","America/Chicago"]);
    for (const expired of [false,true]) {
      await db.query('INSERT INTO "BookingOpportunity" (id,"artistId",title,stage,"targetDate","holdExpiresOn","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,NOW())',
        [expired ? "expired-"+artistId : hold,artistId,"Private hold","hold",date(first+(expired ? 1 : 7)),expired ? "2001-01-01" : date(first+6)]);
    }
    const calls: string[] = [];
    await page.goto("/duder");
    page.on("request",r => {
      if (r.method() === "POST" && /manager|approv|calendar|book|social|send/.test(r.url())) calls.push(new URL(r.url()).pathname);
    });
    const input = page.locator("#storyboard-question");
    await input.fill("Hey, Duder! Find us a Friday or Saturday opening slot in OKC in March " + year + ". Check conflicts.");
    await input.press("Enter");
    await expect(calendar).toContainText("2 nights need review");
    await expect(links).toHaveCount(2);
    await expect(links.first()).toHaveAccessibleName(/Show on Fri/);
    await expect(links.first()).toHaveAttribute("href","/operations/events/"+show+"?planBand="+artistId);
    await expect(links.last()).toHaveAttribute("href","/booking?opportunity="+hold+"&planBand="+artistId+"#opportunity-"+hold);
    for (const source of await links.all()) {
      await expect(source).toHaveAttribute("target","_blank");
      const box = await source.boundingBox();
      expect(Math.min(box!.height,box!.width)).toBeGreaterThanOrEqual(44);
    }
    await expect(panel).not.toContainText(/Private show|Private hold/);
    await expect(draft).not.toHaveValue(/Private show|Private hold|available|confirmed/i);
    await shot("march");
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await shot("large");
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    await draft.fill("Keep this private edit");
    for (const link of await links.all()) {
      const popup = page.waitForEvent("popup");
      await link.click();
      const record = await popup;
      try {
        if (record.url().includes("/operations/events/")) {
          await expect(record.getByRole("heading", {name:"Private show",exact:true})).toBeVisible();
        } else {
          await expect(record.locator("#opportunity-" + hold)).toContainText("Private hold");
          await expect(record.locator("#opportunity-" + hold)).toBeVisible();
        }
      } finally {
        await record.close();
      }
      await expect(draft).toHaveValue("Keep this private edit");
    }
    await change.fill("Actually, Saturdays only");
    await change.press("Enter");
    await expect(calendar).toContainText("No recorded conflicts");
    await expect(links).toHaveCount(0);
    await calendar.locator("summary").press("Enter");
    await expect(calendar).toContainText("Sat, Mar");
    await expect(calendar.getByText(/with the band/)).toHaveCount(1);
    await expect(calendar).not.toContainText("Fri, Mar");
    await shot("saturdays");
    await button("Undo change").click();
    await expect(draft).toHaveValue("Keep this private edit");
    await expect(links).toHaveCount(2);
    await button("Edit city, dates or slot").click();
    await panel.getByRole("textbox", {name:"Destination city"}).fill("Tulsa");
    await button("Preview pitch").click();
    await expect(calendar).toContainText("Dates unchecked");
    await expect(links).toHaveCount(0);
    expect(calls).toEqual(["/manager/ask"]);
    await draft.fill("Private Tulsa edit");
    const sent = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith("/manager/ask/calendar"));
    await button("Check dates").click();
    const request = await sent;
    expect(request.headers()["x-artist-id"]).toBe(artistId);
    expect(request.postDataJSON()).toEqual({city:"Tulsa",month:"March",year:String(year),days:[5,6],slot:"opening"});
    await expect(links).toHaveCount(2);
    const member = await (await save("/manager/members",{name:"Private player"})).json();
    await save("/members/unavailability", {bandMemberId:member.id, startsOn:date(first+14), endsOn:date(first+14)});
    await button("Recheck").click();
    const away = calendar.getByRole("link",{name:/Time off on Fri/});
    await expect(away).toHaveAttribute("href","/operations?tab=events&planBand="+artistId+"#time-off");
    await expect(panel).not.toContainText("Private player");
    const opened = page.waitForEvent("popup");
    await away.click();
    const record = await opened;
    await expect(record.locator("#time-off")).toContainText("Private player");
    await record.close();
    await expect(draft).toHaveValue("Private Tulsa edit");
    // Both bands are authorized. Links from the draft must still guard against the wrong workspace.
    const alternate = await page.request.post(api + "/onboarding/additional-artist", {
      headers:{origin}, data:{sourceArtistId:artistId, name:"Daylight Atlas "+Date.now()}
    });
    expect(alternate.ok()).toBe(true);
    const second = (await alternate.json()).artistId;
    const addOther = async (path:string,data:object) => {
      const response = await page.request.post(api+path,{headers:{origin,"x-artist-id":second},data});
      expect(response.ok()).toBe(true);
      return response.json();
    };
    const player = await addOther("/manager/members",{name:"Daylight player"});
    await addOther("/members/unavailability",{bandMemberId:player.id,startsOn:date(first+14),endsOn:date(first+14)});
    await db.query('INSERT INTO "BookingOpportunity" (id,"artistId",title,stage,"targetDate","updatedAt") VALUES ($1,$2,$3,$4,$5,NOW())',
      ["other-"+second,second,"Daylight private offer","offer",date(first+7)]);
    await save("/auth/session/artist", { artistId });
    const band = (tab: typeof page) => tab.getByRole("combobox",{name:"Band",exact:true});
    await expect(band(page)).toHaveValue(artistId);
    const otherTab = await context.newPage();
    await otherTab.goto("/summary");
    await expect(band(otherTab)).toHaveValue(artistId);
    await band(otherTab).selectOption(second);
    await expect(band(otherTab)).toHaveValue(second);
    await expect(otherTab.getByRole("heading",{name:"What worked this month"})).toBeVisible();
    await page.bringToFront();
    await expect(band(page)).toHaveValue(artistId);
    expect((await (await page.request.get(api+"/auth/me")).json()).currentArtistId).toBe(second);
    for (const label of ["Time off","Hold","Show"]) {
      const opened = page.waitForEvent("popup");
      await calendar.getByRole("link",{name:new RegExp("^"+label+" on ")}).click();
      const record = await opened;
      try {
        await record.waitForLoadState("load");
        const mismatch = record.getByRole("heading",{name:"This link is for another band"});
        const body = record.locator("body");
        await expect(mismatch).toBeVisible();
        const content = await body.innerText();
        await record.screenshot({path:"e2e-artifacts/mobile-390/source-"+label.split(" ")[0]!.toLowerCase()+".png"});
        expect(content).not.toMatch(/Daylight player|Daylight private offer/);
        await expect(band(record)).toHaveValue(second);
        await expect(record.locator("main")).toContainText("Evening Parade");
        await expect(record.locator("#time-off")).toHaveCount(0);
        await expect(record.locator("#opportunity-other-"+second)).toHaveCount(0);
        if (label === "Show") {
          await band(record).selectOption(artistId);
          await expect(record.getByRole("heading",{name:"Private show",exact:true})).toBeVisible();
        }
      } finally {
        await record.close();
      }
      await expect(draft).toHaveValue("Private Tulsa edit");
    }
    await otherTab.close();
    await page.route("**/manager/ask/calendar", route => route.fulfill({status:503,json:{}}), {times:1});
    await button("Recheck").click();
    await expect(calendar).toContainText("Couldn’t check dates");
    await expect(links).toHaveCount(0);
    await expect(draft).toHaveValue("Private Tulsa edit");
    await shot("failure");
    // A second tab changed the session artist. Downgrade only this synthetic band.
    await save("/auth/session/artist", { artistId: sourceArtistId });
    const changed = await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE "artistId"=$2 AND "operatorId"=$3 AND role=$4',
      ["viewer",artistId,me.operator.id,"owner"]);
    expect(changed.rowCount).toBe(1);
    const denied = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/manager/ask/calendar"));
    await button("Check dates").click();
    expect((await denied).status()).toBe(403);
    await expect(panel.getByRole("alert")).toContainText("verify access");
    await expect(calendar).toHaveCount(0);
    await expect(draft).toHaveCount(0);
    expect(calls).toEqual(["/manager/ask", ...Array(4).fill("/manager/ask/calendar")]);
  } finally {
    await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE "artistId"=$2 AND "operatorId"=$3 AND role=$4',
      ["owner",artistId,me.operator.id,"viewer"]);
    await db.end();
    await save("/auth/session/artist", { artistId: sourceArtistId });
  }
});

test("recheck after midnight drops yesterday, ignores a late result and asks for new dates after the last night", async ({ page }) => {
  const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
  await page.goto(api + "/auth/dev/login");
  await page.goto("/duder");
  const panel = page.locator('section[aria-labelledby="ask-storyboard-heading"]');
  const cal = panel.getByRole("region", {name:"Band calendar"});
  const draft = panel.getByRole("textbox", {name:"Pitch draft"});
  const change = panel.getByRole("textbox", {name:"Change this plan"});
  const check = cal.getByRole("button", {name:"Check dates",exact:true});
  const days = ["2027-03-26","2027-03-27"];
  const snapshot = (today: string) => ({
    city:"Tulsa", zone:"America/Chicago", today,
    nights:days.filter(date => date >= today).map(date => ({date,sources:[]}))
  });
  const request = { city:"Tulsa", days:[5,6], month:"March", year:"2027", slot:"opening" };
  await page.clock.setFixedTime(new Date("2027-03-27T04:59:00Z"));
  await page.route("**/manager/ask", route => route.fulfill({json:{
    answer:"Private",mode:"deterministic",bandName:"Fixture",citations:[],proposal:null,
    bookingPlan:{request, today:days[0], signOff:"", calendar:snapshot(days[0]!)}
  }}));
  await page.locator("#storyboard-question").fill("Book a show");
  await page.locator("#storyboard-question").press("Enter");
  await expect(cal).toContainText("2 nights to confirm");
  await page.route("**/manager/ask/calendar", route => route.fulfill({json:{calendar:{
    ...snapshot(days[0]!),nights:days.map((date,index) => ({date,sources:[{kind:index ? "travel":"busy",href:null}]}))
  }}}), {times:1});
  await cal.getByRole("button", {name:"Recheck"}).click();
  await expect(cal).toContainText("Shared member busy");
  await expect(cal).toContainText("Check travel");
  await expect(cal.getByRole("link")).toHaveCount(0);
  await draft.fill("Keep my edit");
  async function tomorrow(instant: string) {
    await page.clock.setFixedTime(new Date(instant));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(check).toBeVisible();
  }
  await tomorrow("2027-03-27T05:01:00Z");
  await page.route("**/manager/ask/calendar", route => route.fulfill({json:{calendar:snapshot(days[1]!)}}), {times:1});
  await check.click();
  await expect(cal).toContainText("1 night to confirm");
  await expect(draft).toHaveValue("Keep my edit");
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/manager/ask/calendar", async route => {
    await wait;
    await route.fulfill({json:{calendar:snapshot(days[1]!)}});
  },{times:1});
  const response = page.waitForResponse(r => r.request().method()==="POST" && r.url().endsWith("/manager/ask/calendar"));
  await cal.getByRole("button", {name:"Recheck"}).click();
  await expect(cal).toContainText("Checking dates");
  await change.fill("April");
  await change.press("Enter");
  await expect(draft).toHaveValue(/April/);
  release();
  await response;
  await expect(cal).toContainText("Dates unchecked");
  await panel.getByRole("button", {name:"Undo change"}).click();
  await expect(check).toBeVisible();
  await expect(draft).toHaveValue("Keep my edit");
  await tomorrow("2027-03-28T05:01:00Z");
  await page.route("**/manager/ask/calendar", route => route.fulfill({json:{calendar:null,revise:true}}), {times:1});
  await check.click();
  await expect(cal).toContainText("Choose upcoming dates");
  await expect(draft).toHaveValue("Keep my edit");
});
