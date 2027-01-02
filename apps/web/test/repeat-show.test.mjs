import test from "node:test";
import assert from "node:assert/strict";
import { URL } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

function addEventForm({ pageProps, events = [], createImpl, router = { refresh() {} }, holdRefresh = false, globals } = {}) {
  const requests = [];
  // Set while a show's own editor renders, so a test can run its effects with a picker on screen.
  let onEffect = () => {};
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
        useRef: (initial) => mounted.useRef(initial),
        useEffect: (run) => onEffect(run),
        useTransition() {
          const [pending, setPending] = mounted.useState(false);
          return [pending, (run) => { setPending(holdRefresh); run(); }];
        }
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
  const pageNodes = () => {
    const current = mounted;
    mounted = page;
    try { return elements(page.render(props)); } finally { mounted = current; }
  };
  const pageChild = (name) => pageNodes().find(({ type }) => type?.name === name);
  const eventsNode = pageChild("Events");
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
    pageChild,
    pageNodes,
    renderChild(node, afterMount) {
      const parent = mounted;
      mounted = mountComponent(node.type);
      try {
        if (afterMount) {
          const effects = [];
          onEffect = (run) => effects.push(run);
          mounted.render(node.props);
          onEffect = () => {};
          effects.forEach((run) => run());
          afterMount();
        }
        return elements(mounted.render(node.props));
      } finally { mounted = parent; onEffect = () => {}; }
    },
    /** One of the two editors on a show, kept mounted so it can be filled in and saved. */
    showEditor(name) {
      const card = this.renderChild(render().find(({ type }) => type?.name === "EventCard"));
      let node = card.find(({ type }) => type?.name === name);
      assert.ok(node, `${name} is on the show`);
      const editor = mountComponent(node.type);
      const effects = [];
      const nodes = () => {
        const parent = mounted;
        mounted = editor;
        effects.length = 0;
        onEffect = (run) => effects.push(run);
        try { return elements(editor.render(node.props)); } finally { mounted = parent; onEffect = () => {}; }
      };
      const labelled = (label) => {
        const found = nodes().find(({ props: attrs }) => attrs?.["aria-label"]?.startsWith(label));
        assert.ok(found, `${label} is in ${name}`);
        return found;
      };
      nodes(); // On screen before anything is changed or reloaded.
      const zone = () => nodes().find(({ type, props: attrs }) => type === "select" && /timezone for/i.test(attrs["aria-label"]));
      return {
        zone,
        zones: () => elements(zone()).filter(({ type }) => type === "option").map(({ props: attrs }) => attrs.value),
        value: (label) => labelled(label).props.value,
        fill(label, value) {
          const change = { target: { value } };
          labelled(label).props.onChange(change);
          nodes().find(({ type }) => type === "form").props.onChange?.(change);
        },
        alerts: () => nodes().filter(({ props }) => props.role === "alert").map(({ props }) => props.children),
        saveButton: () => nodes().find(({ type }) => type === "button").props,
        pickZone: (value) => zone().props.onChange({ target: { value } }),
        /** The show list reloads after another form saved this show. */
        reload(event) {
          node = { ...node, props: { ...node.props, event: { ...node.props.event, ...event } } };
          nodes();
          effects.forEach((run) => run());
        },
        /** The browser reports the picker near the screen. */
        comeOnScreen() {
          zone().props.ref?.({});
          nodes();
          effects.forEach((run) => run());
        },
        submit: () => nodes().find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} })
      };
    },
    field,
    workspace: () => pageChild("Events").props,
    fill: (label, value) => field(label).props.onChange({ target: { value } }),
    text: () => JSON.stringify(render().map(({ props: attrs }) => attrs?.children ?? attrs)),
    buttons: () => render().filter(({ type }) => type === "button").map(({ props: attrs }) => attrs),
    submit: () => render().find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} })
  };
}

/** Reports every watched element as on screen at once. */
class OnScreen {
  constructor(report) { this.report = report; }
  observe() { this.report([{ isIntersecting: true }]); }
  disconnect() {}
}

async function bandEventForm(artistId, timezone, calendarZone = null, { events = [], role = "member" } = {}) {
  const { default: OperationsPage } = loadWebModule("../src/app/(app)/operations/page.tsx", {
    imports: {
      "@/components/booking-source": { bookingSource: async () => null },
      "@/lib/api-server": {
        serverApiFetch: async (path, options) => {
          if (path === "/auth/me") return {
            operator: { id: "op-1" }, currentArtistId: artistId,
            memberships: [{ artistId: "other", role: "owner" }, { artistId, role }]
          };
          if (path === "/events") return events;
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
  return addEventForm({ pageProps, globals: { IntersectionObserver: OnScreen } });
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

const undated = { id: "tba", title: "Date to come", type: "gig", status: "draft", participants: [], startsAt: null, timezone: null };

const showDraft = { ...undated, updatedAt: "2027-09-01T00:00:00.000Z" };

async function checkStalledRefresh(save) {
  let refreshes = 0;
  let expire;
  const window = {
    location: { href: "https://example.test/operations?tab=events" },
    history: { replaceState() {} },
    setTimeout(run) { expire = run; }
  };
  const form = addEventForm({
    events: [showDraft], globals: { URL, window }, holdRefresh: true,
    router: { refresh() { refreshes++; } }
  });
  await save(form);
  assert.equal(refreshes, 1);
  assert.equal(form.workspace().busy, true);
  const notice = form.pageChild("SavedShowRefresh");
  assert.ok(notice, "the pending refresh tells the bandleader the save succeeded");
  const nodes = form.renderChild(notice, () => expire());
  assert.match(nodes.find(({ props }) => props.role === "status").props.children, /Show saved.*refresh/i);
  const retry = nodes.find(({ type, props }) => type === "button" && props.children === "Retry refresh");
  assert.ok(retry && !retry.props.disabled);
  retry.props.onClick();
  assert.equal(refreshes, 2);
  assert.equal(form.requests.length, 1);
}

test("a saved show explains a stalled refresh and retries without a second write", () =>
  checkStalledRefresh(async (form) => {
    const show = form.showEditor("ShowPromotionNextStep");
    show.fill("Starts for", "2027-09-11T20:00");
    await show.submit();
  }));

test("saved after-show facts also offer a retry during a stalled refresh", () =>
  checkStalledRefresh((form) => form.workspace().create("/events/tba/after-show", { attendance: 40 })));

function firstSaveConflicts() {
  return addEventForm({
    events: [showDraft], globals: { Error },
    createImpl(_path, _init, requests) {
      if (requests.length === 1) throw Object.assign(new Error("Conflicts on that date: Main Hall hold."), { status: 409 });
      return { id: showDraft.id };
    }
  });
}

test("a date conflict after leaving Shows reports the unsaved edit on Deals", async () => {
  const form = firstSaveConflicts();
  const show = form.showEditor("ShowPromotionNextStep");
  show.fill("Starts for", "2027-09-11T20:00");
  const saving = show.submit();
  form.workspace().openWorkspace("deals");
  assert.ok(form.pageChild("Deals"));
  await saving;

  const alert = form.pageNodes().find(({ props }) => props.role === "alert");
  assert.ok(alert, "Deals must tell the bandleader the show was not saved");
  assert.match(renderToStaticMarkup(alert), /show not saved.*date conflict/i);
  assert.equal(form.requests.length, 1);
});

test("changing the show card date after a hold conflict sends a fresh save", async () => {
  const form = firstSaveConflicts();
  const show = form.showEditor("ShowPromotionNextStep");
  show.fill("Starts for", "2027-09-11T20:00");
  await show.submit();
  assert.equal(show.saveButton().children, "Save despite conflicts");
  show.fill("Starts for", "2027-09-12T20:00");
  const label = show.saveButton().children;
  await show.submit();
  const { json } = form.requests[1].init;
  assert.equal(json.startsAt, "2027-09-13T01:00:00.000Z");
  assert.equal(json.expectedUpdatedAt, showDraft.updatedAt);
  assert.equal(Object.hasOwn(json, "acknowledgeConflicts"), false);
  assert.equal(label, "Save show details");
});

const editors = [["ShowPromotionNextStep", "Starts for", "Venue name for"], ["EventDetailsEditor", "Event start for", "Location name for"]];

for (const [editor, startLabel] of editors) {
  test(`${editor}: a venue or address edited during save still shows the refusal for the same date`, async () => {
    const form = firstSaveConflicts();
    const show = form.showEditor(editor);
    show.fill(startLabel, "2027-09-11T20:00");
    const saving = show.submit();
    show.fill(editor === "ShowPromotionNextStep" ? "Venue name for" : "Address for", "Oak Street");
    await saving;
    assert.ok(show.alerts().includes("Conflicts on that date: Main Hall hold."));
    assert.equal(show.saveButton().children, "Save despite conflicts");
    await show.submit();
    assert.equal(form.requests[1].init.json.acknowledgeConflicts, true);
  });

  test(`${editor}: a late hold conflict cannot authorize the date typed during the save`, async () => {
    const form = firstSaveConflicts();
    const show = form.showEditor(editor);
    show.fill(startLabel, "2027-09-11T20:00");
    const saving = show.submit();
    show.fill(startLabel, "2027-09-12T20:00");
    await saving;
    const messages = show.alerts();
    const label = show.saveButton().children;
    await show.submit();
    assert.equal(form.requests[0].init.json.startsAt, "2027-09-12T01:00:00.000Z");
    assert.equal(form.requests[1].init.json.startsAt, "2027-09-13T01:00:00.000Z");
    assert.equal(Object.hasOwn(form.requests[1].init.json, "acknowledgeConflicts"), false);
    assert.notEqual(label, "Save despite conflicts");
    assert.match(messages.join(" "), /not saved.*check/i);
  });

  test(`${editor}: a date filled in later is saved on the London band's own clock`, async () => {
    const form = await bandEventForm("london-band", "Europe/London", null, { events: [undated] });
    const show = form.showEditor(editor);
    assert.equal(show.zone().props.value, "Europe/London");
    show.fill(startLabel, "2027-10-02T20:00");
    await show.submit();
    const { path, init } = form.requests[0];
    assert.deepEqual([init.method, path, init.json.timezone, init.json.startsAt],
      ["PATCH", "/events/tba", "Europe/London", "2027-10-02T19:00:00.000Z"]);
  });

  test(`${editor}: a show saved on Central can be moved to any zone Add event offers`, async () => {
    const central = { ...undated, startsAt: "2027-09-12T00:00:00.000Z", timezone: "America/Chicago" };
    const form = await bandEventForm("new-band", null, null, { events: [central] });
    const show = form.showEditor(editor);
    assert.equal(show.zone().props.value, "America/Chicago");
    show.comeOnScreen();
    const offered = elements(form.field("Show timezone")).filter(({ type }) => type === "option").map(({ props }) => props.value);
    assert.ok(offered.length > 400);
    assert.deepEqual(show.zones(), offered);
    show.pickZone("Asia/Tokyo");
    await show.submit();
    assert.equal(form.requests[0].init.json.timezone, "Asia/Tokyo");
    assert.equal(form.requests[0].init.json.startsAt, "2027-09-11T10:00:00.000Z", "7 PM stays 7 PM, now in Tokyo");
  });

  test(`${editor}: a start recorded without a zone reads on the band's clock and does not move on save`, async () => {
    const form = await bandEventForm("tokyo-band", "Asia/Tokyo", null, { events: [{ ...undated, startsAt: "2031-07-11T10:00:00.000Z" }] });
    const show = form.showEditor(editor);
    assert.equal(show.value(startLabel), "2031-07-11T19:00");
    await show.submit();
    assert.deepEqual([form.requests[0].init.json.timezone, form.requests[0].init.json.startsAt], ["Asia/Tokyo", "2031-07-11T10:00:00.000Z"]);
  });

  test(`${editor}: saving a show with no times records a zone only when someone picked one`, async () => {
    const form = await bandEventForm("new-band", null, null, { events: [undated] });
    const show = form.showEditor(editor);
    await show.submit();
    assert.equal(form.requests[0].init.json.timezone, null);
    show.pickZone("Europe/London");
    await show.submit();
    assert.equal(form.requests[1].init.json.timezone, "Europe/London");
  });
}

for (const [editor, startLabel] of editors) {
  test(`${editor}: saving does not undo the date and zone the other editor just saved`, async () => {
    const form = await bandEventForm("new-band", null, null, { events: [undated] });
    const show = form.showEditor(editor);
    show.reload({ startsAt: "2027-10-02T19:00:00.000Z", timezone: "Europe/London", status: "hold", locationName: "The Example Room" });
    assert.deepEqual([show.zone().props.value, show.value(startLabel)], ["Europe/London", "2027-10-02T20:00"]);
    await show.submit();
    const { timezone, startsAt, status, locationName } = form.requests[0].init.json;
    assert.deepEqual([timezone, startsAt, status, locationName], ["Europe/London", "2027-10-02T19:00:00.000Z", "hold", "The Example Room"]);
  });
}

const planned = {
  ...undated, timezone: "America/Chicago", startsAt: "2027-09-12T00:00:00.000Z", endsAt: null,
  loadInAt: "2027-09-11T21:00:00.000Z", soundcheckAt: "2027-09-11T22:00:00.000Z", doorsAt: "2027-09-11T23:00:00.000Z",
  setAt: "2027-09-12T00:30:00.000Z", curfewAt: "2027-09-12T04:00:00.000Z"
};
const plannedInLondon = {
  timezone: "Europe/London", startsAt: "2027-09-11T18:00:00.000Z", endsAt: null,
  loadInAt: "2027-09-11T15:00:00.000Z", soundcheckAt: "2027-09-11T16:00:00.000Z", doorsAt: "2027-09-11T17:00:00.000Z",
  setAt: "2027-09-11T18:30:00.000Z", curfewAt: "2027-09-11T22:00:00.000Z"
};

for (const [editor] of editors) {
  test(`${editor}: moving a show to another zone keeps every time of the day on the same hour`, async () => {
    const form = await bandEventForm("new-band", null, null, { events: [planned] });
    const show = form.showEditor(editor);
    show.pickZone("Europe/London");
    await show.submit();
    const saved = form.requests[0].init.json;
    assert.deepEqual(Object.fromEntries(Object.keys(plannedInLondon).map((name) => [name, saved[name]])), plannedInLondon);
  });
}

test("a workspace refresh updates untouched details before the next show save", async () => {
  const form = addEventForm({ events: [planned] });
  const show = form.showEditor("EventDetailsEditor");
  show.reload({ productionNotes: "Side entrance", guaranteeMinor: 25000, address: "8 Dock St" });
  show.fill("Load-in for", "2027-09-11T15:30");
  await show.submit();
  const { productionNotes, guaranteeMinor, address } = form.requests[0].init.json;
  assert.deepEqual([productionNotes, guaranteeMinor, address], ["Side entrance", 25000, "8 Dock St"]);
});

test("the card leaves the other times out of a save that does not move the zone", async () => {
  const form = await bandEventForm("new-band", null, null, { events: [planned] });
  const show = form.showEditor("ShowPromotionNextStep");
  show.fill("Venue name for", "The Example Room");
  await show.submit();
  assert.deepEqual(Object.keys(form.requests[0].init.json).filter((name) => /loadIn|soundcheck|doors|setAt|curfew/.test(name)), []);
});

test("the card never clears a time it does not have yet", async () => {
  const form = await bandEventForm("new-band", null, null, { events: [{ ...planned, loadInAt: null }] });
  const show = form.showEditor("ShowPromotionNextStep");
  show.pickZone("Europe/London");
  await show.submit();
  const saved = form.requests[0].init.json;
  assert.deepEqual(["loadInAt" in saved, saved.setAt, saved.endsAt], [false, plannedInLondon.setAt, null]);
});

for (const [editor, , venueLabel] of editors) {
  test(`${editor}: a venue name saved with a trailing space still follows the other editor`, async () => {
    const form = await bandEventForm("new-band", null, null, { events: [planned] });
    const show = form.showEditor(editor);
    show.fill(venueLabel, "The Example Room ");
    await show.submit();
    assert.equal(form.requests[0].init.json.locationName, "The Example Room");
    show.reload({ locationName: "The Example Room" });
    show.reload({ locationName: "Other Hall" });
    assert.equal(show.value(venueLabel), "Other Hall");
  });
}

for (const [editor, startLabel] of editors) {
  test(`${editor}: what someone is typing stays when the show list reloads`, async () => {
    const form = await bandEventForm("new-band", null, null, { events: [planned] });
    const show = form.showEditor(editor);
    show.fill(startLabel, "2027-09-11T20:00");
    show.reload({ participants: [], locationName: "The Example Room" });
    assert.equal(show.value(startLabel), "2027-09-11T20:00", "another fact was saved");
    show.fill(startLabel, "2027-09-11T20:30");
    show.reload({ startsAt: "2027-09-12T01:00:00.000Z" });
    assert.equal(show.value(startLabel), "2027-09-11T20:30", "the 8:00 PM save landed after 8:30 was typed");
    show.reload({ timezone: "Europe/London" });
    assert.deepEqual([show.zone().props.value, show.value(startLabel)], ["Europe/London", "2027-09-11T20:30"]);
  });
}

test("Add event keeps a zone picked for a show with no date yet, and leaves an untouched one unset", async () => {
  const form = await bandEventForm("new-band", null);
  form.fill("Title", "Date to come");
  await form.submit();
  assert.equal(form.requests[0].init.json.timezone, null);
  form.fill("Title", "Date to come");
  form.fill("Show timezone", "Europe/London");
  await form.submit();
  assert.deepEqual([form.requests[1].init.json.startsAt, form.requests[1].init.json.timezone], [null, "Europe/London"]);
});

test("a viewer sees an undated show on the band's clock", async () => {
  const form = await bandEventForm("london-band", "Europe/London", null, { events: [undated], role: "viewer" });
  assert.equal(form.showEditor("EventDetailsEditor").zone().props.value, "Europe/London");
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

test("the Shows setlist action opens the editor before scrolling to its picker", () => {
  const details = { open: false };
  const scrolled = [];
  let focused;
  const document = {
    getElementById: (id) => ({
      closest: (selector) => selector === "details" ? details : null,
      focus: () => { if (details.open) focused = id; },
      scrollIntoView: () => scrolled.push({ id, visible: details.open })
    })
  };
  const form = addEventForm({ globals: { document } });
  form.workspace().openWorkspace("events", "show-1", "setlist");
  form.renderChild(form.pageChild("Events"), () => {});
  assert.deepEqual(scrolled, [{ id: "event-setlist-show-1", visible: true }]);
  assert.equal(focused, "event-setlist-show-1");
});
