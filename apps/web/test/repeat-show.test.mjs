import test from "node:test";
import assert from "node:assert/strict";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

function addEventForm({ pageProps, events = [], createImpl, router = { refresh() {} }, globals } = {}) {
  const requests = [];
  const opened = [];
  let mounted;
  const { OperationsClient } = loadWebModule("../src/app/(app)/operations/operations-client.tsx", {
    ...(globals ? { globals } : {}),
    imports: {
      "@storyboard/ui": { Badge: "span", EmptyState: "div", SurfaceCard: "section" },
      "@/lib/api": {
        ApiHttpError: Error, publicApiBaseUrl: "",
        apiFetch: async (path, init) => {
          requests.push({ path, init });
          if (createImpl) return createImpl(path, init, requests);
          return { id: "example-event" };
        }
      },
      "next/navigation": { useRouter: () => router },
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
  const props = pageProps ?? {
    artistId: "example-band", currentOperatorId: "op-1", accessState: "manage", eventsAvailable: true, readinessAvailable: true,
    setlistsAvailable: true, songsAvailable: true, bookingsAvailable: true, projectsAvailable: true, dealsAvailable: true, invoicesAvailable: true,
    eventTimeZones: { defaultZone: "America/Chicago", choices: [] },
    initialEvents: events, timeOffRows: [], timeOffRules: [], initialReadiness: [], initialSongs: [], initialSetlists: [],
    initialBookings: [], initialProjects: [], initialDeals: [], initialInvoices: [], initialExpenses: [],
    initialSettlements: [], initialTemplates: [], members: [], contacts: [], venues: [], isOwner: true, loadError: null
  };
  const page = mountComponent(OperationsClient);
  mounted = page;
  const workspace = () => {
    const current = mounted;
    mounted = page;
    try { return elements(page.render(props)).find(({ type }) => type?.name === "Events").props; } finally { mounted = current; }
  };
  const eventsNode = elements(page.render(props)).find(({ type }) => type?.name === "Events");
  assert.ok(eventsNode, "Shows workspace is rendered");
  mounted = mountComponent(eventsNode.type);
  const render = () => elements(mounted.render({
    ...eventsNode.props,
    openWorkspace: (tab, eventId) => opened.push({ tab, eventId })
  }));
  const field = (label) => {
    const wrapper = render().find(({ type, props: attrs }) => type === "label" &&
      elements(attrs.children).some(({ props: child }) => child?.children === label));
    assert.ok(wrapper, `${label} is on the Add event form`);
    return elements(wrapper.props.children).find(({ type }) => type === "input" || type === "select");
  };
  return {
    requests,
    opened,
    nodes: render,
    renderChild(node) {
      const parent = mounted;
      mounted = mountComponent(node.type);
      try { return elements(mounted.render(node.props)); } finally { mounted = parent; }
    },
    field,
    workspace,
    fill: (label, value) => field(label).props.onChange({ target: { value } }),
    text: () => JSON.stringify(render().map(({ props: attrs }) => attrs?.children ?? attrs)),
    buttons: () => render().filter(({ type }) => type === "button").map(({ props: attrs }) => attrs),
    submit: () => render().find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} })
  };
}

async function bandEventForm(artistId, timezone, calendarZone = null) {
  const { default: OperationsPage } = loadWebModule("../src/app/(app)/operations/page.tsx", {
    imports: {
      "@/components/booking-source": { bookingSource: async () => null },
      "@/lib/api-server": {
        serverApiFetch: async (path, options) => {
          if (path === "/auth/me") return {
            operator: { id: "op-1" }, currentArtistId: artistId,
            memberships: [{ artistId: "other", role: "owner" }, { artistId, role: "member" }]
          };
          if (path === "/manager/settings") return { timezone: options.artistId === artistId ? timezone : "UTC" };
          return [];
        },
        serverBandZone: async (id) => id === artistId ? calendarZone : "UTC"
      },
      "@storyboard/ui": { PageHeader: "header" },
      "../calendar/calendar-feed-card": { CalendarFeedCard: "div" },
      "./merch-cards": { MerchInventory: "div" },
      "./operations-client": { OperationsClient: "operations-client" }
    }
  });
  const page = await OperationsPage({ searchParams: Promise.resolve({ tab: "events" }) });
  const pageProps = elements(page).find(({ type }) => type === "operations-client").props;
  return addEventForm({ pageProps });
}

for (const [artistId, timezone, expectedStart] of [
  ["ny-band", "America/New_York", "2031-07-12T00:00:00.000Z"],
  ["london-band", "Europe/London", "2031-07-11T19:00:00.000Z"]
]) {
  test(`Add event saves 8 PM in the band's saved ${timezone} without touching the timezone`, async () => {
    const form = await bandEventForm(artistId, timezone, "America/Chicago");
    form.fill("Title", "Night Market");
    form.fill("Starts", "2031-07-11T20:00");
    await form.submit();
    assert.equal(form.requests.length, 1);
    const { path, init } = form.requests[0];
    assert.deepEqual([init.method, path, init.artistId, init.json.timezone, init.json.startsAt],
      ["POST", "/events", artistId, timezone, expectedStart]);
    const select = form.field("Show timezone");
    assert.equal(select.props.value, timezone);
    assert.ok(elements(select).some(({ type, props }) => type === "option" && props.value === timezone));
  });
}

test("Add event uses the calendar zone when only that zone is saved", async () => {
  const form = await bandEventForm("tokyo-band", null, "Asia/Tokyo");
  assert.equal(form.field("Show timezone").props.value, "Asia/Tokyo");
});

test("Add event shows Central with no saved zone and lets the band choose London", async () => {
  const form = await bandEventForm("new-band", null);
  const select = form.field("Show timezone");
  assert.equal(select.props.value, "America/Chicago");
  const options = elements(select).filter(({ type }) => type === "option");
  assert.match(options.find(({ props }) => props.value === "America/Chicago").props.children, /Central/);
  assert.ok(options.some(({ props }) => props.value === "Europe/London"));
  form.fill("Title", "Night Market");
  form.fill("Starts", "2031-07-11T20:00");
  form.fill("Show timezone", "Europe/London");
  await form.submit();
  assert.equal(form.requests[0].init.json.timezone, "Europe/London");
  assert.equal(form.requests[0].init.json.startsAt, "2031-07-11T19:00:00.000Z");
});

test("the new London show's confirmation and details selectors display its recorded zone", () => {
  const form = addEventForm({ events: [{
    id: "london", title: "Night Market", type: "gig", status: "draft", participants: [],
    timezone: "Europe/London", startsAt: "2031-07-11T19:00:00.000Z"
  }] });
  const card = form.renderChild(form.nodes().find(({ type }) => type?.name === "EventCard"));
  for (const editor of ["ShowPromotionNextStep", "EventDetailsEditor"]) {
    const fields = form.renderChild(card.find(({ type }) => type?.name === editor));
    const select = fields.find(({ type, props }) => type === "select" && /timezone for/i.test(props["aria-label"]));
    assert.equal(select.props.value, "Europe/London");
    assert.ok(elements(select).some(({ type, props }) => type === "option" && props.value === "Europe/London"), editor);
  }
});

test("Add event rejects a missing hour instead of moving a New York show", async () => {
  const form = await bandEventForm("ny-band", "America/New_York");
  form.fill("Title", "Late show");
  form.fill("Starts", "2031-03-09T02:30");
  await form.submit();
  assert.equal(form.requests.length, 0);
  assert.match(form.text(), /does not exist in America\/New_York/);
});

test("adding the same show twice says it is already there and opens the existing draft", async () => {
  const existing = {
    id: "show-1", type: "gig", status: "draft", title: "Night Market",
    startsAt: "2031-04-12T01:00:00.000Z", timezone: "America/Chicago", participants: [], conflicts: []
  };
  const form = addEventForm({
    events: [existing],
    createImpl: async (_path, init) => {
      if (init.json.allowDuplicate) return { id: "show-2" };
      return { ...existing, alreadyRecorded: true };
    }
  });
  form.fill("Title", "Night Market");
  form.fill("Starts", "2031-04-11T20:00");
  await form.submit();
  assert.equal(form.requests.length, 1);
  assert.equal(form.requests[0].init.json.allowDuplicate, undefined);
  assert.match(form.text(), /already on the list/i);
  assert.deepEqual(form.opened, [{ tab: "events", eventId: "show-1" }]);
  const again = form.buttons().find((button) => /Add another/.test(JSON.stringify(button.children)));
  assert.ok(again, "asks before saving another copy");
  assert.match(again.className, /min-h-11/);
  await again.onClick();
  assert.equal(form.requests.length, 2);
  assert.equal(form.requests[1].init.json.allowDuplicate, true);
});

test("the already-on-the-list notice and Add another sit on the existing show, not down in the form", async () => {
  const show = (id, title) => ({
    id, type: "gig", status: "draft", title, startsAt: "2031-04-12T01:00:00.000Z",
    timezone: "America/Chicago", participants: [], conflicts: []
  });
  const says = (node) => /already on the list.*Add another with this name and time/s.test(JSON.stringify(elements(node).map(({ props }) => props?.children)));
  const repeated = async (events) => {
    const form = addEventForm({ events, createImpl: async () => ({ ...show("show-1", "Night Market"), alreadyRecorded: true }) });
    form.fill("Title", "Night Market");
    form.fill("Starts", "2031-04-11T20:00");
    await form.submit();
    return {
      form: says(form.nodes().find(({ type }) => type === "form")),
      cards: form.nodes().filter(({ type }) => type?.name === "EventCard").filter((card) => says(card.props.children)).map(({ props }) => props.event.id)
    };
  };
  assert.deepEqual(await repeated([show("show-0", "Early Fair"), show("show-1", "Night Market"), show("show-2", "Late Fair")]),
    { form: false, cards: ["show-1"] });
  // The list on this page may be older than the saved show. Then the form still has to say it.
  assert.deepEqual(await repeated([show("show-0", "Early Fair")]), { form: true, cards: [] });
});

test("a save after a show was opened loads the new address in place instead of refreshing the old one", async () => {
  const calls = [];
  const location = { href: "https://example.test/operations?tab=events", pathname: "/operations", search: "?tab=events" };
  const window = { location, history: { replaceState(_state, _title, url) { location.search = url.slice(url.indexOf("?")); location.href = `https://example.test${url}`; } } };
  const form = addEventForm({ globals: { URL, window }, router: { refresh: () => calls.push("refresh"), replace: (path, options) => calls.push(`replace ${path} scroll ${options.scroll}`) } });
  await form.workspace().create("/events", {});
  form.workspace().openWorkspace("events", "show-1");
  await form.workspace().create("/events", {});
  assert.deepEqual(calls, ["refresh", "replace /operations?tab=events&event=show-1 scroll false"]);
});

test("Add another stays available when saving the copy fails", async () => {
  const form = addEventForm({
    createImpl: async (_path, init) => {
      if (init.json.allowDuplicate) throw new Error("offline");
      return { id: "show-1", alreadyRecorded: true };
    }
  });
  form.fill("Title", "Night Market");
  form.fill("Starts", "2031-04-11T20:00");
  await form.submit();
  const another = () => form.buttons().find((button) => /Add another/.test(JSON.stringify(button.children)));
  await another().onClick();
  assert.equal(form.requests.length, 2);
  assert.ok(another(), "the person can still choose to add it");
});

test("two different shows on one day still save from the form", async () => {
  const form = addEventForm({
    createImpl: async (_path, init) => ({ id: init.json.title === "Sunday Matinee" ? "show-a" : "show-b" })
  });
  form.fill("Title", "Sunday Matinee");
  form.fill("Starts", "2031-04-12T13:00");
  await form.submit();
  form.fill("Title", "Sunday Evening");
  form.fill("Starts", "2031-04-12T20:00");
  await form.submit();
  assert.equal(form.requests.length, 2);
  assert.equal(form.requests[0].init.json.title, "Sunday Matinee");
  assert.equal(form.requests[1].init.json.title, "Sunday Evening");
  assert.doesNotMatch(form.text(), /already on the list/i);
});
