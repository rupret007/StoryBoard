import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

test("only owners can explicitly check Gmail and uncertainty leaves Mark sent available", async () => {
  let mounted;
  const calls = [];
  const row = { id: "c", kind: "band", name: "Sample Band", status: "active", warmthBand: "new",
    openLedger: {}, reasons: [], evidence: [], markSentTouchId: "touch/1", nextStep: { state: "wait", reason: "mark_sent_first" } };
  const initial = { view: "all", rows: [row] };
  let status = "unconfirmed";
  const { NetworkClient } = loadWebModule("../src/app/(app)/network/network-client.tsx", { imports: {
    "@storyboard/ui": { Badge: "span", SurfaceCard: "div" },
    "next/link": "a",
    react: { useState: (v) => mounted.useState(v), useMemo: (fn) => fn(), useEffect: () => {} },
    "@/lib/api": { scopedApiFetch: (artist) => async (path, options) => {
      calls.push([artist, path, options.method]);
      if (path.includes("connections?")) return { ...initial, rows: [{ ...row, markSentTouchId: null }] };
      return { status };
    } }
  } });
  mounted = mountComponent(NetworkClient);
  const render = (isOwner) => elements(mounted.render({ initial, canManage: true, artistId: "band-a", isOwner }));
  const button = (owner, label) => render(owner).find((el) => el.type === "button" && el.props.children === label);
  assert.equal(button(false, "Check Gmail"), undefined);
  assert.ok(button(false, "Mark sent"));
  const check = button(true, "Check Gmail");
  assert.ok(check);
  assert.deepEqual(calls, []);
  await check.props.onClick();
  assert.deepEqual(calls, [["band-a", "/networking/touches/touch%2F1/check-sent", "POST"]]);
  assert.ok(button(true, "Mark sent"));
  status = "confirmed";
  await button(true, "Check Gmail").props.onClick();
  assert.equal(button(true, "Mark sent"), undefined);
  assert.equal(calls.length, 3);
  assert.match(calls[2][1], /connections\?view=all/);
});
