import assert from "node:assert/strict";
import test from "node:test";
import * as shared from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const button = (tree, label) => elements(tree).find(({ type, props }) => type === "button" && text({ type, props }) === label);
const settle = () => new Promise(setImmediate);
const plain = (value) => JSON.parse(JSON.stringify(value));

function captureInto(events) {
  return { captureBandEvent(event, properties) { events.push({ event, properties: { ...properties } }); return { sent: true, properties }; } };
}

// --- Settlement finalize -------------------------------------------------------------------------

function loadSettlementRow(events) {
  return loadWebModule("../src/app/(app)/operations/settlement-row.tsx", {
    imports: {
      "@storyboard/ui": { Badge: "span" },
      "./merch-cards": { merchMoney: (minor, currency) => `${currency} ${(minor / 100).toFixed(2)}` },
      "@/lib/observability/band-events": captureInto(events)
    }
  });
}

const settlement = (patch = {}) => ({
  id: "settlement-1", status: "draft", currency: "USD", grossMinor: 50000, expenseMinor: 10000, netMinor: 40000,
  updatedAt: "2026-12-01T10:00:00.000Z", event: { id: "show-1", title: "Example Hall show" },
  merch: { grossMinor: 0, units: 0, appliedMinor: 0, pendingMinor: 0 }, ...patch
});

async function finalizeWith(response, row = settlement()) {
  const events = [];
  const requests = [];
  const { SettlementRow } = loadSettlementRow(events);
  const save = async (path, json) => {
    requests.push({ path, json });
    if (response instanceof Error) throw response;
    return response;
  };
  const tree = SettlementRow({ settlement: row, canManage: true, isOwner: true, busy: false, save });
  button(tree, "Finalize PDF").props.onClick();
  await settle();
  return { events, requests };
}

test("show_settled takes the net sign from the finalize response, not from the row on screen", async () => {
  // The row says +$400; finalize recounted expenses and the server finalized a zero net.
  const zero = await finalizeWith({ id: "settlement-1", status: "finalized", netMinor: 0, expenseMinor: 50000 });
  assert.deepEqual(plain(zero.requests), [{ path: "/settlements/settlement-1/finalize", json: { expectedUpdatedAt: "2026-12-01T10:00:00.000Z" } }]);
  assert.deepEqual(zero.events, [{ event: "show_settled", properties: { status: "finalized", outcome: "net_zero" } }]);

  const positive = await finalizeWith({ status: "finalized", netMinor: 125 }, settlement({ netMinor: 0 }));
  assert.deepEqual(positive.events, [{ event: "show_settled", properties: { status: "finalized", outcome: "net_positive" } }]);

  const negative = await finalizeWith({ status: "finalized", netMinor: -1 });
  assert.deepEqual(negative.events, [{ event: "show_settled", properties: { status: "finalized", outcome: "net_negative" } }]);

  for (const { events } of [zero, positive, negative]) {
    const payload = JSON.stringify(events);
    for (const secret of ["40000", "125", "Example Hall", "settlement-1", "show-1", "2026-12-01"]) assert.equal(payload.includes(secret), false, secret);
  }
});

test("show_settled is not sent when finalize fails or the response does not prove a finalized net", async () => {
  for (const response of [
    new Error("The draft changed. Reload and review it before finalizing."),
    undefined,
    null,
    "ok",
    { status: "draft", netMinor: 40000 },
    { status: "finalized" },
    { status: "finalized", netMinor: "40000" },
    { status: "finalized", netMinor: 12.5 },
    { status: "finalized", netMinor: Number.NaN },
    { status: "finalized", netMinor: Number.MAX_SAFE_INTEGER + 2 }
  ]) {
    const { events, requests } = await finalizeWith(response);
    assert.equal(requests.length, 1);
    assert.deepEqual(events, [], `no event for ${String(response?.message ?? JSON.stringify(response))}`);
  }
});

test("finalize is owner-only and absent once finalized", () => {
  const { SettlementRow } = loadSettlementRow([]);
  const save = async () => { throw new Error("should not save"); };
  const member = SettlementRow({ settlement: settlement(), canManage: true, isOwner: false, busy: false, save });
  assert.equal(button(member, "Finalize PDF"), undefined);
  assert.match(text(member), /An owner finalizes the settlement\./);
  const done = SettlementRow({ settlement: settlement({ status: "finalized" }), canManage: true, isOwner: true, busy: false, save });
  assert.equal(button(done, "Finalize PDF"), undefined);
  const noVersion = SettlementRow({ settlement: settlement({ updatedAt: undefined }), canManage: true, isOwner: true, busy: false, save });
  assert.equal(button(noVersion, "Finalize PDF").props.disabled, true);
});

// --- Booking stage editor ------------------------------------------------------------------------

const opportunity = (patch = {}) => ({
  id: "opp-1", artistId: "test-band", title: "Example Room show", stage: "hold", updatedAt: "2026-12-01T10:00:00.000Z",
  targetDate: null, venue: null, proposedFeeMinor: null, proposedCurrency: null, negotiationConditions: null, ...patch
});

class ApiHttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function loadStageEditor(events, respond) {
  let component;
  const requests = [];
  const saved = [];
  const { BookingStageEditor } = loadWebModule("../src/app/(app)/booking/booking-stage-editor.tsx", {
    imports: {
      "@storyboard/shared": shared,
      react: { useState: (initial) => component.useState(initial) },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "@/lib/api": { ApiHttpError, apiFetch: async (path, init) => { requests.push({ path, init }); return respond(path, init); } },
      "@/lib/observability/band-events": captureInto(events),
      "@/lib/booking-conflicts": { bookingConflictSummary: () => null },
      "./booking-conflict-warning": { useBookingConflictLookup: () => null }
    },
    globals: { AbortSignal }
  });
  component = mountComponent(BookingStageEditor);
  return { component, requests, saved };
}

async function moveStage(from, to, respond) {
  const events = [];
  const harness = loadStageEditor(events, respond);
  const props = { opportunity: opportunity({ stage: from }), artistId: "test-band", canManage: true, dateConflicts: undefined, onSaved: (row) => harness.saved.push(row) };
  let tree = harness.component.render(props);
  elements(tree).find(({ type }) => type === "select").props.onChange({ target: { value: to } });
  tree = harness.component.render(props);
  button(tree, "Review stage change").props.onClick();
  tree = harness.component.render(props);
  assert.equal(events.length, 0, "reviewing a stage sends nothing");
  button(tree, "Save reviewed stage").props.onClick();
  await settle();
  assert.equal(harness.requests.length, 1, "the save reached the server");
  return { events, ...harness, tree: harness.component.render(props) };
}

const savedAs = (stage) => async () => opportunity({ stage, updatedAt: "2026-12-01T10:05:00.000Z" });

test("hold to offer sends hold_released only after the server saved the new stage", async () => {
  const { events, requests, saved } = await moveStage("hold", "offer", savedAs("offer"));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, "/booking-opportunities/opp-1/stage");
  assert.deepEqual(plain(requests[0].init.json), { stage: "offer", expectedUpdatedAt: "2026-12-01T10:00:00.000Z" });
  assert.deepEqual(events, [{ event: "hold_released", properties: { reason: "stage_changed" } }]);
  assert.equal(saved.length, 1);
  assert.equal(JSON.stringify(events).includes("Example Room"), false);
});

test("hold to confirmed is a show, not a released hold; offer to hold is a new hold", async () => {
  const confirmed = await moveStage("hold", "confirmed", savedAs("confirmed"));
  assert.deepEqual(confirmed.events, [{ event: "show_created", properties: { status: "confirmed" } }]);
  const held = await moveStage("offer", "hold", savedAs("hold"));
  assert.deepEqual(held.events, [{ event: "hold_created", properties: { status: "held" } }]);
  const closed = await moveStage("hold", "closed", savedAs("closed"));
  assert.deepEqual(closed.events, [{ event: "hold_released", properties: { reason: "stage_changed" } }]);
});

test("no event when the save fails, conflicts, or comes back unverified", async () => {
  const failed = await moveStage("hold", "offer", async () => { throw new Error("Network down"); });
  assert.deepEqual(failed.events, []);
  assert.equal(failed.saved.length, 0);
  assert.match(text(failed.tree), /Save is not confirmed here/);

  const stale = await moveStage("hold", "offer", async () => {
    throw new ApiHttpError(409, "This opportunity changed after you reviewed it.");
  });
  assert.deepEqual(stale.events, []);
  assert.equal(stale.saved.length, 0);
  assert.match(text(stale.tree), /Save is not confirmed here/);

  const wrongStage = await moveStage("hold", "offer", savedAs("hold"));
  assert.deepEqual(wrongStage.events, [], "the saved stage did not match the request");
  assert.equal(wrongStage.saved.length, 0);
  assert.match(text(wrongStage.tree), /could not be verified/);

  const otherBand = await moveStage("hold", "offer", async () => opportunity({ stage: "offer", artistId: "other-band", updatedAt: "2026-12-01T10:05:00.000Z" }));
  assert.deepEqual(otherBand.events, [], "a response for another band is not verified");
});
