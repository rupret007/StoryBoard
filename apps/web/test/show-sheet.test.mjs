import assert from "node:assert/strict";
import test from "node:test";
import { formatShowSheet, resolveStageModeUrl, showSheetForClipboard } from "../src/lib/band-manager-view.ts";

test("the show sheet prints recorded fields and skips anything missing", () => {
  const full = formatShowSheet({
    title: "Trees",
    startsAt: "2026-12-12T23:00:00.000Z",
    timezone: "America/Chicago",
    venueName: "Trees",
    city: "Dallas",
    locationName: "Side door",
    loadInAt: "2026-12-12T22:00:00.000Z",
    soundcheckAt: "2026-12-12T22:30:00.000Z",
    doorsAt: "2026-12-12T23:30:00.000Z",
    setAt: "2026-12-13T01:00:00.000Z",
    curfewAt: "2026-12-13T04:00:00.000Z",
    contactName: "Alex Rivera",
    contactRole: "FOH",
    parkingNotes: "Alley dock",
    showNotes: "Quiet load-in",
    stagePath: "/setlists/set-1/stage"
  });
  assert.equal(full, [
    "Trees",
    "Sat, Dec 12",
    "Trees · Dallas",
    "Load-in: 4:00 PM",
    "Soundcheck: 4:30 PM",
    "Doors: 5:30 PM",
    "Set: 7:00 PM",
    "Curfew: 10:00 PM",
    "Day-of: Alex Rivera · FOH",
    "Parking: Alley dock",
    "Show notes: Quiet load-in",
    "Stage mode: /setlists/set-1/stage"
  ].join("\n"));

  const sparse = formatShowSheet({
    title: "House show",
    startsAt: null,
    timezone: null,
    venueName: null,
    city: undefined,
    locationName: "  ",
    loadInAt: null,
    doorsAt: undefined,
    setAt: "",
    curfewAt: null,
    contactName: null,
    parkingNotes: null,
    showNotes: null,
    stagePath: null
  });
  assert.equal(sparse, "House show");
  assert.equal(sparse.includes("undefined"), false);
  assert.equal(sparse.includes("null"), false);
  assert.equal(formatShowSheet({ title: "  ", startsAt: null }).includes("undefined"), false);
});

test("a 7 PM Central evening show stays on that Central date", () => {
  const sheet = formatShowSheet({
    title: "Trees",
    startsAt: "2026-12-13T01:00:00.000Z",
    timezone: "America/Chicago",
    venueName: "Trees",
    city: "Dallas",
    setAt: "2026-12-13T01:00:00.000Z",
    loadInAt: undefined,
    doorsAt: null,
    curfewAt: null,
    showNotes: null
  });
  assert.match(sheet, /Sat, Dec 12/);
  assert.match(sheet, /Set: 7:00 PM/);
  assert.equal(sheet.includes("Dec 13"), false);
  assert.equal(sheet.includes("undefined"), false);
  assert.equal(sheet.includes("null"), false);
  assert.equal(sheet.includes("Load-in"), false);
  assert.equal(sheet.includes("Soundcheck"), false);
  assert.equal(sheet.includes("Doors"), false);
  assert.equal(sheet.includes("Curfew"), false);
});

test("stage mode is a full URL only for a safe relative path", () => {
  const full = formatShowSheet({
    title: "Trees",
    stagePath: "/setlists/set-1/stage",
    appOrigin: "https://storyboard.example"
  });
  assert.equal(full, ["Trees", "Stage mode: https://storyboard.example/setlists/set-1/stage"].join("\n"));

  const relative = formatShowSheet({ title: "Trees", stagePath: "/setlists/set-1/stage", appOrigin: "" });
  assert.equal(relative, ["Trees", "Stage mode: /setlists/set-1/stage"].join("\n"));
  assert.equal(formatShowSheet({ title: "Trees", stagePath: "/setlists/set-1/stage" }).includes("http"), false);
  assert.equal(resolveStageModeUrl("/setlists/set-1/stage", "   "), "/setlists/set-1/stage");

  const evil = formatShowSheet({
    title: "Trees",
    stagePath: "//evil.example/stage",
    appOrigin: "https://storyboard.example"
  });
  assert.equal(evil, "Trees");
  assert.equal(evil.includes("evil.example"), false);
  assert.equal(evil.includes("http"), false);
  assert.equal(resolveStageModeUrl("//evil.example", "https://storyboard.example"), null);

  const spoofed = formatShowSheet({
    title: "Trees",
    stagePath: "/setlists/set-1/stage",
    appOrigin: "//evil.example"
  });
  assert.equal(spoofed.includes("evil.example"), false);
  assert.match(spoofed, /Stage mode: \/setlists\/set-1\/stage$/);

  const copied = showSheetForClipboard(
    "Trees\nStage mode: /setlists/set-1/stage",
    "/setlists/set-1/stage",
    "https://storyboard.example"
  );
  assert.equal(copied, "Trees\nStage mode: https://storyboard.example/setlists/set-1/stage");
  const blocked = showSheetForClipboard("Trees\nStage mode: //evil.example", "//evil.example", "https://storyboard.example");
  assert.equal(blocked.includes("evil.example"), false);
  assert.equal(blocked.includes("https://"), false);

  for (const stagePath of ["/setlists/set-1/stage\u0000", "/setlists/\u0001set-1/stage", "/setlists/set-1/stage\u007f"]) {
    assert.equal(resolveStageModeUrl(stagePath, "https://storyboard.example"), null, stagePath);
    const sheet = formatShowSheet({ title: "Trees", stagePath, appOrigin: "https://storyboard.example" });
    assert.equal(sheet, "Trees");
    assert.equal(sheet.includes("stage"), false);
  }
});
