import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const OPEN_COMMAND_PALETTE_EVENT = "storyboard:open-command-palette";

function load(storage, events) {
  let mounted;
  const { BandmateQuickStart, BANDMATE_QUICK_START_STORAGE_KEY } = loadWebModule(
    "../src/app/(app)/dashboard/bandmate-quick-start.tsx",
    {
      imports: {
        "@storyboard/ui": { SurfaceCard: "section" },
        "next/link": { default: "a" },
        "@storyboard/shared": {
          formatRecordedShowTime: () => "Date not recorded",
          showDayHref: (eventId) => `/show-day?eventId=${eventId}`,
          stageModeHref: (setlistId) => `/setlists/${setlistId}/stage`
        },
        "@/components/mobile/command-palette-items": { OPEN_COMMAND_PALETTE_EVENT },
        react: {
          useState: (initial) => mounted.useState(initial),
          useEffect: () => {},
          useSyncExternalStore: (_subscribe, snapshot, getServerSnapshot) => {
            events.serverSnapshot = getServerSnapshot;
            return snapshot();
          }
        }
      },
      globals: {
        Event,
        window: {
          localStorage: storage,
          dispatchEvent(event) {
            events.dispatched.push(event.type);
          },
          addEventListener() {},
          removeEventListener() {}
        }
      }
    }
  );
  mounted = mountComponent(BandmateQuickStart);
  return {
    key: BANDMATE_QUICK_START_STORAGE_KEY,
    render: (bands) => mounted.render({ bands })
  };
}

function memoryStorage(initial) {
  const values = new Map(initial);
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value)
  };
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat())
  .filter((child) => typeof child === "string")
  .join(" ");

test("the quick start renders four bandmate paths and stays dismissed", () => {
  const events = { dispatched: [] };
  const storage = memoryStorage();
  const card = load(storage, events);
  const bands = ["Rad Dad", "Stalemate"];
  const tree = card.render(bands);
  const html = renderToStaticMarkup(tree);
  assert.equal(events.serverSnapshot(), false);
  assert.match(html, /Quick Start for Bandmates/);
  assert.match(html, /Drafts stay drafts until someone approves them/);
  assert.match(html, /min-h-11/);
  const links = elements(tree).filter(({ type }) => type === "a");
  assert.deepEqual(links.map(({ props }) => props.href), [
    "/booking-inbox",
    "/calendar#subscribe-calendar",
    "/operations?tab=music"
  ]);
  assert.match(text(links[0]), /Review a venue outreach draft/);
  assert.match(text(links[0]), /Booking Inbox/);
  assert.match(text(links[1]), /iPhone \.ics calendar/);
  assert.match(text(links[2]), /Stage Mode/);
  assert.match(text(links[2]), /wake lock/);
  for (const link of links) assert.match(link.props.className, /min-h-11/);

  const buttons = elements(tree).filter(({ type }) => type === "button");
  const switchButton = buttons.find((button) => text(button).includes("Rad Dad"));
  const dismiss = buttons.find((button) => button.props["aria-label"] === "Dismiss quick start");
  assert.match(text(switchButton), /Switch between Rad Dad and Stalemate/);
  assert.match(switchButton.props.className, /min-h-11/);
  assert.match(dismiss.props.className, /min-h-11/);
  switchButton.props.onClick();
  assert.deepEqual(events.dispatched, [OPEN_COMMAND_PALETTE_EVENT]);

  dismiss.props.onClick();
  assert.equal(storage.getItem(card.key), "true");
  assert.equal(card.render(bands), null);
  assert.equal(load(storage, { dispatched: [] }).render(bands), null);
});

test("one band or many bands keep the switch path generic", () => {
  const storage = memoryStorage();
  const single = load(storage, { dispatched: [] });
  assert.match(text(single.render(["Example Band"])), /Switch bands/);
  assert.doesNotMatch(text(single.render(["Example Band"])), /Switch between Example Band/);
  const many = load(memoryStorage(), { dispatched: [] });
  assert.match(text(many.render(["One", "Two", "Three"])), /Switch bands/);
});

test("a blocked browser keeps the quick start and says the dismissal was not saved", () => {
  const storage = {
    getItem: () => null,
    setItem() {
      throw new Error("storage blocked");
    }
  };
  const card = load(storage, { dispatched: [] });
  const dismiss = elements(card.render([])).find(({ type, props }) => type === "button" && text({ props }) === "Dismiss");
  dismiss.props.onClick();
  const again = card.render();
  assert.match(text(again), /Quick Start for Bandmates/);
  assert.match(text(again), /could not save your dismissal/);
});
