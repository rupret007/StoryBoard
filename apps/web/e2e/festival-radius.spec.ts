import { mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";

test.use({viewport:{width:390,height:844},deviceScaleFactor:1});
test("festival radius stays read-only from Ask through evidence and failures", async ({page,baseURL})=>{
  const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/,"");
  const origin = new URL(baseURL!).origin;
  for (const url of [api,origin]) expect(["localhost","127.0.0.1"]).toContain(new URL(url).hostname);
  const dir = "e2e-artifacts/mobile-390";
  await mkdir(dir,{recursive:true});
  await page.goto(api+"/auth/dev/login");
  const me = await (await page.request.get(api+"/auth/me")).json();
  const workspace = await page.request.post(api+"/onboarding/additional-artist",{
    headers:{origin},data:{sourceArtistId:me.currentArtistId ?? me.memberships[0].artistId,name:"Synthetic Festival Quartet"}
  });
  expect(workspace.ok()).toBeTruthy();
  const {artistId} = await workspace.json();
  const headers = {origin,"x-artist-id":artistId};
  async function post(path:string,data:unknown) {
    const response = await page.request.post(api+path,{headers,data});
    expect(response.ok(),await response.text()).toBeTruthy();
    return response.json();
  }
  await post("/auth/session/artist",{artistId});
  const profile = await page.request.put(api+"/booking-profile",{headers,data:{homeCity:"DFW",homeRegion:"TX"}});
  expect(profile.ok()).toBeTruthy();
  await post("/venues",{name:"Home Hall",city:"DFW",region:"TX",lat:32,lng:-97});
  const venue = await post("/venues",{name:"River Stage",city:"River",lat:33,lng:-97});
  await post("/booking-prospects",{kind:"festival",name:"River Music Festival",city:"River",venueId:venue.id,
    websiteUrl:"https://music.synthetic.org/program",sourceMetadata:{submitted:true,originalsOnly:true,checkedAt:"2025-01-01"}});
  await post("/booking-prospects",{kind:"festival",name:"Valley Fest",city:"Valley",sourceMetadata:{year:2027,formYear:2026}});
  const requests:unknown[] = [];
  page.on("request",request=>{
    if (request.url() === api+"/festival-discovery" && request.method()==="POST") requests.push(request.postDataJSON());
  });
  await page.goto("/booking");
  await page.getByRole("button",{name:"Menu",exact:true}).click();
  await page.getByTestId("command-palette-trigger").filter({visible:true}).click();
  await page.getByRole("combobox",{name:"Jump to"}).fill("Find festivals within 200 miles of DFW");
  await page.getByTestId("ask-duder-fallback").click();
  const drawer = page.getByRole("dialog",{name:"Ask Duder"});
  await drawer.getByRole("button",{name:"Send to the manager"}).click();
  await expect(drawer).toContainText("River Music Festival");
  const evidence = drawer.getByRole("link",{name:"Review saved festivals in Prospects"});
  await expect(evidence).toHaveAttribute("href","/booking?tab=venues&festivalRadius=200#festivals");
  await evidence.press("Enter");
  const panel = page.locator("#festivals");
  const radius = panel.getByRole("spinbutton");
  const submit = panel.getByRole("button",{name:"Find festivals"});
  const consent = panel.getByRole("checkbox");
  await expect(radius).toHaveValue("200");
  await expect(consent).toHaveCount(0);
  expect(requests).toHaveLength(0);
  async function capture(state:string) {
    await panel.evaluate(el=>el.scrollIntoView({block:"start",behavior:"instant"}));
    if (state === "success" || state === "outage") {
      const link = panel.getByRole("link");
      await expect(link).toBeInViewport({ratio:1});
      expect(await link.evaluate(el=>{
        const rect = el.getBoundingClientRect();
        return [rect.top + 1,rect.bottom - 1].every(y =>
          el.contains(document.elementFromPoint(rect.left + rect.width / 2,y)));
      }),"The complete evidence link clears both fixed navigation bars").toBe(true);
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({path:`${dir}/festival-radius-${state}.png`,fullPage:false});
  }
  await radius.focus();
  await page.keyboard.press("Tab");
  await expect(submit).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(panel.getByText(/Previously submitted/)).toBeVisible();
  expect(requests[0]).toEqual({radius:200,consent:false});
  await expect(panel.getByText(/Years disagree/)).toBeVisible();
  await expect(panel.getByText("Distance unknown")).toBeVisible();
  const checked = panel.getByText("Checked 2025-01-01",{exact:true});
  await expect(checked).toBeVisible();
  expect(await checked.evaluate(el=>{
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects().length;
  })).toBe(1);
  await expect(panel.getByRole("button",{name:/apply|pitch|send/i})).toHaveCount(0);
  await submit.focus();
  await page.keyboard.press("Tab");
  await expect(panel.getByRole("link")).toBeFocused();
  await capture("success");
  await radius.fill("1");
  await submit.press("Enter");
  await expect(panel.getByText(/No verified distances/)).toBeVisible();
  await capture("empty");
  await radius.fill("200");
  // Simulate a stale client that still shows the provider after authorization was removed.
  await page.route("**/festival-discovery",route=>route.continue({
    postData:JSON.stringify({radius:200,consent:true})
  }),{times:1});
  await submit.press("Enter");
  await expect(panel.getByRole("status")).toContainText("Ticketmaster unavailable");
  await expect(panel.getByText(/Previously submitted/)).toBeVisible();
  await capture("outage");
  await page.route("**/festival-discovery",route=>route.continue({
    headers:{...route.request().headers(),"x-artist-id":"synthetic-foreign-artist"}
  }),{times:1});
  await submit.press("Enter");
  await expect(panel.getByRole("alert")).toContainText("access denied");
  await capture("denied");
  await page.route("**/festival-discovery",route=>route.continue({
    postData:JSON.stringify({radius:200,consent:false,confirmedVenueId:"missing-venue"})
  }),{times:1});
  await submit.press("Enter");
  await expect(panel.getByRole("alert")).toContainText("unavailable");
  await capture("error");
});
