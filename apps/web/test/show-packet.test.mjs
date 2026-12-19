import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const folder = "../src/app/(app)/setlists/[id]/stage";
const packetModule = loadWebModule(`${folder}/show-packet.ts`);
const {
  addChannel, clampStagePercent, defaultShowPacketLayout, formatShowPacketText, isStarterChannelList,
  isStarterMonitorList, normalizeShowPacket, nudgeStageMarker, readShowPacket, removeChannel,
  resetShowPacketRoster, setChannelNotes, stageRuntimeLabel, stageRuntimeSummary, stageSongs, stageTapStyle
} = packetModule;

const items = [
  {
    id: "house",
    itemType: "song",
    transitionNotes: "Watch the drummer",
    song: { title: "House Lights Down", musicalKey: "E", bpm: 128, durationSeconds: 210, notes: "Count the band in on 4", lyrics: "Count in — lights down" }
  },
  { id: "retune", itemType: "break", label: "Retune", transitionNotes: null, song: null },
  {
    id: "second",
    itemType: "song",
    song: { title: "Second Wind", musicalKey: "A", bpm: 110, durationSeconds: 245, notes: null, lyrics: "Bass starts alone" }
  },
  {
    id: "open",
    itemType: "song",
    song: { title: "Open Road", musicalKey: "G", bpm: 96, durationSeconds: null, lyrics: null, notes: null }
  }
];

function mount(componentPath, exportName) {
  let mounted;
  const loaded = loadWebModule(componentPath, {
    imports: {
      react: {
        useState: (initial) => mounted.useState(initial),
        useRef(initial) { return { current: initial }; },
        useEffect() {}
      },
      "./show-packet": packetModule
    }
  });
  mounted = mountComponent(loaded[exportName]);
  return {
    render(props) {
      return elements(mounted.render(props));
    }
  };
}

test("set runtime adds song durations and leaves breaks and missing songs explicit", () => {
  const songs = stageSongs(items, { house: "E standard" });
  const summary = stageRuntimeSummary(songs);
  assert.equal(summary.songCount, 3);
  assert.equal(summary.breakCount, 1);
  assert.equal(summary.totalSongDurationSeconds, 455);
  assert.equal(summary.unknownDurationSongCount, 1);
  assert.equal(stageRuntimeLabel(summary), "Set runtime 7:35 known · 1 missing");

  const timed = stageSongs(items.slice(0, 3), {});
  assert.equal(stageRuntimeLabel(stageRuntimeSummary(timed)), "Set runtime 7:35");
  assert.equal(timed[0].tuning, null);
  assert.equal(stageSongs(items, { house: "  Drop D  " })[0].tuning, "Drop D");
});

test("show packet copy is a draft of the setlist, plot, and input list", () => {
  const layout = setChannelNotes(defaultShowPacketLayout(), 1, "pad the kick");
  const songs = stageSongs(items.slice(0, 2), { house: "E standard" });
  const text = formatShowPacketText({ title: "Friday set", songs, layout });
  assert.match(text, /^SHOW PACKET - Friday set/);
  assert.match(text, /Set runtime 3:30/);
  assert.match(text, /1\. House Lights Down - Key E - Tuning E standard - 128 BPM - 3:30/);
  assert.match(text, /Cue: Count the band in on 4\nWatch the drummer/);
  assert.match(text, /Lyrics: Count in — lights down/);
  assert.match(text, /^Retune$/m);
  assert.match(text, /Drums - 50% across, 18% from upstage/);
  assert.match(text, /Lead vox - 50% across, 66% from upstage/);
  assert.match(text, /Ch 1 - Kick - Beta 52 - Short boom - pad the kick/);
  assert.match(text, /Ch 8 - Bass - DI - - - XLR from pedalboard/);
  assert.doesNotMatch(text, /INPUT LIST - Starter template/);
  assert.match(text, /MONITOR MIXES - Starter template/);
  assert.match(text, /Mix 1 - Lead vox - Vocal, kick, guitar/);
  assert.match(text, /Draft only\. Nothing is sent\.$/);
  assert.doesNotMatch(text, /mailto:|sms:|tel:/);
  assert.equal(text.includes("Open Road"), false);
});

test("stage plot positions clamp and a saved packet survives a round trip", () => {
  assert.equal(clampStagePercent(120, 50), 92);
  assert.equal(clampStagePercent(-4, 50), 8);
  assert.equal(clampStagePercent("nope", 50), 50);
  const nudged = nudgeStageMarker(defaultShowPacketLayout(), "drums", -4, 6);
  assert.equal(nudged.markers[0].id, "drums");
  assert.equal(nudged.markers[0].x, 46);
  assert.equal(nudged.markers[0].y, 24);
  const saved = normalizeShowPacket({
    markers: [{ id: "bass", x: 400, y: 1 }, { id: "not-a-player", x: 10, y: 10 }],
    channels: [
      { source: "Vocal", micDi: "SM58", stand: "Straight", notes: "wireless" },
      { id: "gtr", source: "Guitar", micDi: "DI", stand: "", notes: "" }
    ],
    monitors: [{ mix: "Mix A", who: "Both", notes: "more click" }],
    tunings: { house: " Eb ", "__proto__": "nope", bad: 12 }
  });
  assert.equal(saved.markers.find((marker) => marker.id === "bass").x, 92);
  assert.equal(saved.markers.find((marker) => marker.id === "bass").y, 8);
  assert.equal(saved.markers.find((marker) => marker.id === "drums").x, 50);
  assert.equal(saved.channels.length, 2);
  assert.equal(saved.channels[0].channel, 1);
  assert.equal(saved.channels[0].source, "Vocal");
  assert.equal(saved.channels[0].notes, "wireless");
  assert.equal(saved.channels[1].id, "gtr");
  assert.equal(saved.monitors.length, 1);
  assert.equal(saved.monitors[0].who, "Both");
  assert.equal(saved.monitors[0].notes, "more click");
  assert.equal(isStarterChannelList(saved.channels), false);
  const untouched = normalizeShowPacket({ tunings: {} });
  assert.equal(untouched.channels.length, 15);
  assert.equal(isStarterChannelList(untouched.channels), true);
  assert.equal(isStarterMonitorList(untouched.monitors), true);
  assert.equal(JSON.stringify(saved.tunings), JSON.stringify({ house: "Eb" }));
  assert.equal(readShowPacket("{").markers[0].id, "drums");
  const roundTrip = readShowPacket(JSON.stringify(nudged));
  assert.equal(roundTrip.markers[0].x, 46);
});

test("inline lyrics stay collapsed until opened and the setlist shows the runtime", () => {
  const view = mount(`${folder}/stage-setlist.tsx`, "StageSetlist");
  let layout = defaultShowPacketLayout();
  const props = () => ({
    items,
    layout,
    activeId: "house",
    onJump() {},
    onLayout(next) { layout = next; }
  });
  const closed = view.render(props());
  assert.equal(closed.some((node) => node.props?.children === "Count in — lights down"), false);
  assert.match(textOf(closed.find((node) => node.props?.["data-testid"] === "stage-setlist-runtime")), /Set runtime 7:35 known · 1 missing/);
  const lyrics = closed.find((node) => node.props?.["aria-label"] === "Lyrics for House Lights Down");
  assert.equal(lyrics.props["aria-expanded"], false);
  assert.equal(lyrics.props.style.minHeight, 44);
  assert.equal(lyrics.props.style.minWidth, 44);
  lyrics.props.onClick();
  const open = view.render(props());
  assert.match(textOf(open.find((node) => node.props?.id === "stage-lyrics-house")), /Count in — lights down/);
  assert.match(textOf(open.find((node) => node.props?.id === "stage-lyrics-house")), /Count the band in on 4/);
  assert.match(textOf(open.find((node) => node.props?.id === "stage-lyrics-house")), /Watch the drummer/);
  assert.equal(open.some((node) => node.props?.children === "Open lyric Doc"), false);
  const tuning = open.find((node) => node.props?.["aria-label"] === "Tuning for House Lights Down");
  tuning.props.onChange({ target: { value: "Drop D" } });
  assert.equal(layout.tunings.house, "Drop D");
  layout = defaultShowPacketLayout();
  const tuningInput = () => view.render(props()).find((node) => node.props?.["aria-label"] === "Tuning for House Lights Down");
  for (const key of "Half step down") {
    const input = tuningInput();
    input.props.onChange({ target: { value: `${input.props.value}${key}` } });
  }
  assert.equal(tuningInput().props.value, "Half step down", "spaces survive typing one key at a time");
  assert.equal(stageSongs(items, layout.tunings)[0].tuning, "Half step down");
  for (const node of open) {
    if (node.type !== "button" && node.type !== "input") continue;
    assert.ok(node.props.style.minHeight >= 44);
    assert.ok(node.props.style.minWidth >= 44);
  }
});

test("stage lyrics stay on the page and a doc-only song explains how to paste them", () => {
  const withSong = (song) => [{ id: "house", itemType: "song", song: { title: "House Lights Down", ...song } }];
  assert.equal(stageSongs(withSong({ lyrics: "Count in", lyricsUrl: "https://docs.example.test/lyrics" }), {})[0].lyricsUrl, "https://docs.example.test/lyrics");
  assert.equal(stageSongs(withSong({ lyrics: "Count in", lyricsUrl: "  https://docs.example.test/lyrics  " }), {})[0].lyricsUrl, "https://docs.example.test/lyrics");
  for (const bad of ["javascript:alert(1)", "http://docs.example.test/lyrics", "data:text/html,hi", "notaurl", "", "https://user:secret@docs.example.test/lyrics", "https://docs.example.test/lyrics\n", "https://docs.example.test/\u0000lyrics"]) {
    assert.equal(stageSongs(withSong({ lyrics: "Count in", lyricsUrl: bad }), {})[0].lyricsUrl, null, bad);
  }

  const view = mount(`${folder}/stage-setlist.tsx`, "StageSetlist");
  const layout = defaultShowPacketLayout();
  const props = {
    items: withSong({ lyrics: "Count in", lyricsUrl: "https://docs.example.test/lyrics" }),
    layout,
    activeId: "house",
    onJump() {},
    onLayout() {}
  };
  const closed = view.render(props);
  assert.equal(closed.some((node) => node.type === "a" && node.props?.target === "_blank"), false);
  const toggle = closed.find((node) => node.props?.["aria-label"] === "Lyrics for House Lights Down");
  assert.equal(toggle.props["aria-expanded"], false);
  toggle.props.onClick();
  const open = view.render(props);
  const panel = open.find((node) => node.props?.id === "stage-lyrics-house");
  assert.match(textOf(panel), /Count in/);
  assert.equal(textOf(panel).includes("Open lyric Doc"), false);
  assert.equal(textOf(panel).includes("paste them into the song"), false);
  assert.equal(open.some((node) => node.type === "a" && node.props?.target === "_blank"), false);

  const docOnly = mount(`${folder}/stage-setlist.tsx`, "StageSetlist");
  const docProps = { ...props, items: withSong({ lyrics: null, lyricsUrl: "https://docs.example.test/lyrics" }) };
  docOnly.render(docProps).find((node) => node.props?.["aria-label"] === "Lyrics for House Lights Down").props.onClick();
  const note = docOnly.render(docProps).find((node) => node.props?.id === "stage-lyrics-house");
  assert.match(textOf(note), /Lyrics are in the Doc; paste them into the song to show them here\./);
  assert.equal(docOnly.render(docProps).some((node) => node.type === "a" && node.props?.target === "_blank"), false);
});

test("stage plot and input list render, move, and copy without sending", async () => {
  let layout = defaultShowPacketLayout();
  let printed = 0;
  let copied = "";
  const songs = stageSongs(items.slice(0, 3), { house: "E standard" });
  const loaded = loadWebModule(`${folder}/stage-packet.tsx`, {
    imports: {
      react: { useState: (initial) => viewMounted.useState(initial) },
      "./show-packet": packetModule
    },
    globals: {
      window: { print: () => { printed += 1; } },
      navigator: { clipboard: { writeText: async (value) => { copied = value; } } }
    }
  });
  let viewMounted;
  viewMounted = mountComponent(loaded.StagePacket);
  const render = () => elements(viewMounted.render({
    title: "Friday set",
    songs,
    layout,
    onLayout(next) { layout = next; }
  }));
  const first = render();
  assert.match(markup(first), /Drums/);
  assert.match(markup(first), /Lead vox/);
  assert.match(markup(first), /Ch 1 - Kick - Beta 52/);
  assert.match(markup(first), /Draft only\. Copy and print stay on this device\. Nothing is sent\./);
  assert.match(markup(first), /Stage plot - Starter layout/);
  assert.match(markup(first), /These markers are a starter layout/);
  assert.equal(first.find((node) => node.props?.["data-testid"] === "stage-marker-drums").type, "g");
  const left = first.find((node) => node.props?.["aria-label"] === "Move Drums left");
  left.props.onClick();
  const moved = render();
  assert.match(markup(moved), /Drums - 46% across, 18% from upstage/);
  const notes = moved.find((node) => node.props?.["aria-label"] === "Notes for channel 1 Kick");
  notes.props.onChange({ target: { value: "pad the kick" } });
  const print = render().find((node) => node.props?.children === "Print show packet");
  const copy = render().find((node) => node.props?.children === "Copy show packet");
  print.props.onClick();
  await copy.props.onClick();
  assert.equal(printed, 1);
  assert.equal(copied, formatShowPacketText({ title: "Friday set", songs, layout }));
  assert.match(copied, /pad the kick/);
  assert.match(copied, /Draft only\. Nothing is sent\./);
  assert.doesNotMatch(copied, /mailto:|sms:/);
  assert.equal(render().find((node) => node.props?.role === "status").props.children, "Show packet copied. Nothing was sent.");
  const beforeReset = layout.channels[0].notes;
  const drumsAcross = layout.markers.find((marker) => marker.id === "drums").x;
  render().find((node) => node.props?.children === "Reset to starter template").props.onClick();
  assert.equal(layout.channels[0].notes, beforeReset);
  const confirming = render();
  confirming.find((node) => node.props?.children === "Keep my edits").props.onClick();
  assert.equal(layout.channels[0].notes, beforeReset);
  render().find((node) => node.props?.children === "Reset to starter template").props.onClick();
  render().find((node) => node.props?.children === "Reset inputs and monitors").props.onClick();
  assert.equal(layout.channels[0].notes, "");
  assert.equal(layout.channels[0].source, "Kick");
  assert.equal(layout.markers.find((marker) => marker.id === "drums").x, drumsAcross);
  for (const node of render()) {
    if (node.type !== "button" && node.type !== "input" && node.type !== "textarea") continue;
    const style = node.props.style ?? {};
    if (node.type === "textarea") continue;
    assert.ok(style.minHeight >= stageTapStyle.minHeight, node.props["aria-label"] || String(node.props.children));
    assert.ok(style.minWidth >= stageTapStyle.minWidth);
  }
});

test("a 390px show packet does not use a horizontal layout wider than the phone", () => {
  const { StagePacket } = loadWebModule(`${folder}/stage-packet.tsx`, {
    imports: {
      react: {
        useState(initial) {
          return [typeof initial === "function" ? initial() : initial, () => undefined];
        }
      },
      "./show-packet": packetModule
    }
  });
  const html = renderToStaticMarkup(createElement(StagePacket, {
    title: "Friday set",
    songs: stageSongs(items, { house: "E standard" }),
    layout: defaultShowPacketLayout(),
    onLayout() {}
  }));
  assert.match(html, /max-w-full/);
  assert.match(html, /overflow-x-hidden/);
  assert.match(html, /overflow-wrap:anywhere/);
  assert.doesNotMatch(html, /min-width:\s*(?:[4-9]\d{2}|\d{4,})px|width:\s*(?:[4-9]\d{2}|\d{4,})px/);
  assert.match(html, /viewBox="0 0 100 100"/);
  assert.match(html, /w-full/);
});

test("a custom duo roster replaces the starter lineup and reset restores it", () => {
  const starter = defaultShowPacketLayout();
  const starterText = formatShowPacketText({ title: "Duo", songs: [], layout: starter });
  assert.match(starterText, /STAGE PLOT - Starter layout/);
  assert.match(starterText, /INPUT LIST - Starter template/);
  assert.match(starterText, /MONITOR MIXES - Starter template/);
  const added = addChannel(starter);
  assert.equal(added.channels.length, 16);
  assert.equal(added.channels[15].channel, 16);
  assert.equal(isStarterChannelList(added.channels), false);
  const removed = removeChannel(added, added.channels[15].id);
  assert.equal(removed.channels.length, 15);
  const duo = {
    ...starter,
    channels: [
      { id: "v", channel: 1, source: "Vocal", micDi: "SM58", stand: "Straight", notes: "" },
      { id: "g", channel: 2, source: "Guitar", micDi: "DI", stand: "", notes: "" }
    ],
    monitors: [{ id: "m", mix: "Mix 1", who: "Both", notes: "vocal" }]
  };
  const text = formatShowPacketText({ title: "Duo", songs: [], layout: duo });
  assert.doesNotMatch(text, /Starter template/);
  assert.match(text, /Ch 1 - Vocal - SM58 - Straight/);
  assert.equal(text.includes("Kick"), false);
  const restored = resetShowPacketRoster(duo);
  assert.equal(isStarterChannelList(restored.channels), true);
  assert.equal(isStarterMonitorList(restored.monitors), true);
  assert.equal(restored.markers[0].id, starter.markers[0].id);
  const stored = readShowPacket(JSON.stringify(duo));
  assert.equal(stored.channels.length, 2);
  assert.equal(stored.channels[1].source, "Guitar");
  assert.equal(stored.monitors[0].who, "Both");
});

test("stage mode keeps the phone controls the existing journey uses", () => {
  const source = readFileSync(new URL(`${folder}/stage-client.tsx`, import.meta.url), "utf8");
  const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
  for (const marker of ["data-stage-view", "Increase text size", "Decrease text size", ">Prev<", ">Next<", "Next song ·", "whitespace-pre-wrap", "Setlist position"]) {
    assert.match(source, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  assert.match(css, /body:has\(\[data-stage-view\]\) \[data-app-chrome\]/);
  assert.match(source, /stageTransportStep/);
  const controls = readFileSync(new URL(`${folder}/stage-controls.ts`, import.meta.url), "utf8");
  assert.match(controls, /input, textarea, select, \[contenteditable\]/);
  assert.match(source, /data-show-packet/);
  assert.match(css, /@media print[\s\S]*body:has\(\[data-show-packet\]\) \[data-stage-view\] \{\s*display: none !important;\s*\}/);
  assert.match(css, /body:has\(\[data-stage-view\]\):not\(:has\(\[data-show-packet\]\)\) \[data-stage-view\]/);
  assert.match(css, /body:has\(\[data-show-packet\]\) \.stage-screen/);
  assert.doesNotMatch(css, /body:has\(\[data-stage-view\]\) \.stage-screen,/);
});

function textOf(node) {
  return JSON.stringify(node?.props?.children ?? "");
}

function markup(nodes) {
  return nodes.map((node) => textOf(node)).join("\n");
}
