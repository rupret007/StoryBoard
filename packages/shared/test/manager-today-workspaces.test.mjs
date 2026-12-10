import test from "node:test";
import assert from "node:assert/strict";
import { rankManagerToday, rankManagerTodayWorkspaces } from "../dist/index.js";

const item = (kind, key = kind) => ({ kind, key, title: key, detail: "Example next step.", href: "/tasks" });

test("the cross-band queue is ranked globally and preserves duplicate keys from different bands", () => {
  const first = { artistId: "band-a", ...rankManagerToday([item("overdue_tasks"), item("offer_waiting")]) };
  const second = { artistId: "band-b", ...rankManagerToday([item("venue_replies"), item("offer_waiting")]) };
  const list = rankManagerTodayWorkspaces([first, second]);
  assert.deepEqual(list.items.map(({ artistId, key, rank }) => [artistId, key, rank]), [
    ["band-b", "venue_replies", 1],
    ["band-a", "offer_waiting", 2],
    ["band-b", "offer_waiting", 3],
    ["band-a", "overdue_tasks", 4]
  ]);
});

test("workspace overflow and the global cap both count towards more waiting", () => {
  const rows = Array.from({ length: 9 }, (_, index) => item("offer_waiting", `offer-${index}`));
  const a = { artistId: "band-a", ...rankManagerToday(rows) };
  const b = { artistId: "band-b", ...rankManagerToday(rows) };
  const merged = rankManagerTodayWorkspaces([a, b]);
  assert.equal(merged.items.length, 7);
  assert.equal(merged.hiddenCount, 11);
});

test("nearer deadlines break ties before the per-band cap", () => {
  const muchLater = Array.from({ length: 8 }, (_, index) => ({
    ...item("hold_expiring", `hold-${index}`), dueOn: "2030-06-22"
  }));
  const earlier = { ...item("hold_expiring", "hold-z"), dueOn: "2030-06-15" };
  const workspace = { artistId: "band-a", ...rankManagerToday([...muchLater, earlier]) };
  assert.equal(rankManagerTodayWorkspaces([workspace]).items[0].key, earlier.key);
});
