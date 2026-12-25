import test from "node:test";
import assert from "node:assert/strict";
import { formatRecordedShowTime } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

function addEventForm() {
  const requests = [];
  let mounted;
  const { OperationsClient } = loadWebModule("../src/app/(app)/operations/operations-client.tsx", {
    imports: {
      "@storyboard/ui": { Badge: "span", EmptyState: "div", SurfaceCard: "section" },
      "@/lib/api": {
        ApiHttpError: Error, publicApiBaseUrl: "",
        apiFetch: async (path, init) => { requests.push({ path, init }); return { id: "example-event" }; }
      },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      ...Object.fromEntries([
        ["conflict-warning", "ConflictWarning"], ["time-off", "TimeOff"], ["ledger-card", "LedgerCard"],
        ["settlement-sheet-card", "SettlementSheetCard"], ["payouts-card", "PayoutsCard"],
        ["advance-packet-card", "AdvancePacketCard"], ["settlement-row", "SettlementRow"],
        ["my-availability", "MyAvailability"], ["catalog-import-form", "CatalogImportForm"],
        ["operations-show-control", "OperationsShowControl"], ["setlist-builder", "SetlistBuilder"]
      ].map(([file, name]) => [`./${file}`, { [name]: "div" }])),
      react: {
        useState: (initial) => mounted.useState(initial),
        useEffect: () => {},
        useTransition: () => [false, (run) => run()]
      }
    }
  });
  const props = {
    artistId: "example-band", accessState: "manage", eventsAvailable: true, readinessAvailable: true,
    initialEvents: [], timeOffRows: [], timeOffRules: [], initialReadiness: [], initialSongs: [], initialSetlists: [],
    initialBookings: [], initialProjects: [], initialDeals: [], initialInvoices: [], initialExpenses: [],
    initialSettlements: [], initialTemplates: [], members: [], contacts: [], venues: []
  };
  const page = mountComponent(OperationsClient);
  mounted = page;
  const events = elements(page.render(props)).find(({ type }) => type?.name === "Events");
  assert.ok(events, "Shows workspace is rendered");
  mounted = mountComponent(events.type);
  const render = () => elements(mounted.render(events.props));
  const field = (label) => {
    const wrapper = render().find(({ type, props: attrs }) => type === "label" &&
      elements(attrs.children).some(({ props: child }) => child?.children === label));
    assert.ok(wrapper, `${label} is on the Add event form`);
    return elements(wrapper.props.children).find(({ type }) => type === "input" || type === "select");
  };
  return {
    requests,
    fill: (label, value) => field(label).props.onChange({ target: { value } }),
    value: (label) => field(label).props.value,
    alert: () => render().find(({ props: attrs }) => attrs?.role === "alert"),
    submit: () => render().find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} })
  };
}

test("a Saturday evening show is saved in the chosen timezone, whatever zone the phone is in", async () => {
  const deviceZone = process.env.TZ;
  try {
    for (const device of ["UTC", "Asia/Tokyo", "America/Chicago"]) {
      process.env.TZ = device;
      const form = addEventForm();
      assert.equal(form.value("Show timezone"), "America/Chicago");
      form.fill("Title", "Example Saturday Show");
      form.fill("Starts", "2026-12-26T20:30");
      await form.submit();
      assert.equal(form.requests.length, 1);
      const { path, init } = form.requests[0];
      assert.equal(path, "/events");
      assert.equal(init.json.startsAt, "2026-12-27T02:30:00.000Z", device);
      assert.equal(init.json.timezone, "America/Chicago");
      const listed = formatRecordedShowTime(init.json.startsAt, init.json.timezone);
      assert.match(listed, /Sat, Dec 26, 2026/);
      assert.match(listed, /8:30 PM/);
    }
  } finally {
    if (deviceZone === undefined) delete process.env.TZ;
    else process.env.TZ = deviceZone;
  }
});

test("another show timezone is used and recorded", async () => {
  const form = addEventForm();
  form.fill("Title", "Example Eastern Show");
  form.fill("Starts", "2026-12-26T20:30");
  form.fill("Show timezone", "America/New_York");
  await form.submit();
  assert.equal(form.requests[0].init.json.startsAt, "2026-12-27T01:30:00.000Z");
  assert.equal(form.requests[0].init.json.timezone, "America/New_York");
});

test("an event without a start keeps both the time and the timezone unrecorded", async () => {
  const form = addEventForm();
  form.fill("Title", "Example undated show");
  await form.submit();
  assert.equal(form.requests[0].init.json.startsAt, null);
  assert.equal(form.requests[0].init.json.timezone, null);
});

test("a start time that clocks skip is refused and nothing is saved", async () => {
  const form = addEventForm();
  form.fill("Title", "Example skipped hour");
  form.fill("Starts", "2027-03-14T02:30");
  await form.submit();
  assert.equal(form.requests.length, 0);
  assert.match(JSON.stringify(form.alert().props.children), /No event was saved\./);
});
