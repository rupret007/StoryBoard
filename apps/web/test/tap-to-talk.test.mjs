import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(join(root, "src", file), "utf8");

const transcriptSrc = read("components/voice/local-transcript.ts");
const captureSrc = read("components/voice/memo-capture.tsx");
const panelSrc = read("app/(app)/manager/ask-storyboard-panel.tsx");

// ---------------------------------------------------------------------------
// local-transcript.ts — real preflight, engine, and consent logic, fake engines
// ---------------------------------------------------------------------------

function fakeCtor({ available, instance } = {}) {
  function Ctor() {
    Object.assign(this, {
      lang: "", continuous: false, interimResults: false, processLocally: false,
      onresult: null, onerror: null, onend: null,
      start() {}, stop() {}, abort() {},
      ...instance
    });
  }
  if (available !== undefined) Ctor.available = available;
  return Ctor;
}

test("checkLocalSpeechSupport requires a static available() method and treats anything but an exact match as its own state", async () => {
  const { checkLocalSpeechSupport } = loadWebModule("../src/components/voice/local-transcript.ts", { globals: { setTimeout, clearTimeout } });
  assert.equal(await checkLocalSpeechSupport(null, "en-US", 20), "unavailable", "no constructor at all");
  assert.equal(await checkLocalSpeechSupport(fakeCtor(), "en-US", 20), "unavailable", "constructor presence alone is not support");
  assert.equal(await checkLocalSpeechSupport(fakeCtor({ available: async () => "available" }), "en-US", 20), "available");
  assert.equal(await checkLocalSpeechSupport(fakeCtor({ available: async () => "downloadable" }), "en-US", 20), "downloadable", "a pack that could be installed is never treated as available");
  assert.equal(await checkLocalSpeechSupport(fakeCtor({ available: async () => "downloading" }), "en-US", 20), "downloading");
  assert.equal(await checkLocalSpeechSupport(fakeCtor({ available: async () => "unavailable" }), "en-US", 20), "unavailable");
  assert.equal(await checkLocalSpeechSupport(fakeCtor({ available: async () => "nonsense" }), "en-US", 20), "unknown", "an unrecognized value is unknown, not available");
});

test("checkLocalSpeechSupport rejects a processLocally property that is missing or does not read back true", async () => {
  const { checkLocalSpeechSupport } = loadWebModule("../src/components/voice/local-transcript.ts", { globals: { setTimeout, clearTimeout } });
  function NoProperty() { this.start = () => {}; this.stop = () => {}; this.abort = () => {}; }
  NoProperty.available = async () => "available";
  assert.equal(await checkLocalSpeechSupport(NoProperty, "en-US", 20), "unavailable", "processLocally must exist on the instance");

  function Rejecting() {
    this.start = () => {}; this.stop = () => {}; this.abort = () => {};
    Object.defineProperty(this, "processLocally", { get: () => false, set() {} });
  }
  Rejecting.available = async () => "available";
  assert.equal(await checkLocalSpeechSupport(Rejecting, "en-US", 20), "unavailable", "setting processLocally must read back true");
});

test("checkLocalSpeechSupport treats a never-settling probe as unknown (never available) and discards its late result", async () => {
  const { checkLocalSpeechSupport } = loadWebModule("../src/components/voice/local-transcript.ts", { globals: { setTimeout, clearTimeout } });
  let resolveLate;
  const late = new Promise((resolve) => { resolveLate = resolve; });
  const result = await checkLocalSpeechSupport(fakeCtor({ available: () => late }), "en-US", 15);
  assert.equal(result, "unknown");
  resolveLate("available");
  await new Promise((resolve) => setTimeout(resolve, 10));
  // Nothing to assert on `result` here: it is a plain value already returned. The point is
  // that resolving late does not throw, hang, or get read by anything still listening.
});

test("checkLocalSpeechSupport reads a rejected or throwing probe as error, not unavailable", async () => {
  const { checkLocalSpeechSupport } = loadWebModule("../src/components/voice/local-transcript.ts", { globals: { setTimeout, clearTimeout } });
  assert.equal(await checkLocalSpeechSupport(fakeCtor({ available: () => Promise.reject(new Error("boom")) }), "en-US", 50), "error");
  assert.equal(await checkLocalSpeechSupport(fakeCtor({ available: () => { throw new Error("sync boom"); } }), "en-US", 50), "error");
});

test("startLocalTranscript sets processLocally, hard stops at the duration cap, and discards late speech", async () => {
  const { startLocalTranscript } = loadWebModule("../src/components/voice/local-transcript.ts", { globals: { setTimeout, clearTimeout } });
  let stopped = 0, aborted = 0, started = 0, engine;
  function Ctor() {
    engine = this; this.processLocally = false;
    this.start = () => { started += 1; };
    this.stop = () => { stopped += 1; };
    this.abort = () => { aborted += 1; };
  }
  const onFinal = [];
  const onStopped = [];
  const handle = startLocalTranscript(Ctor, "en-US", {
    onFinal: (text) => onFinal.push(text),
    onStopped: (reason) => onStopped.push(reason)
  }, 10);
  assert.equal(engine.processLocally, true);
  assert.equal(engine.lang, "en-US");
  assert.equal(started, 1);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(stopped, 0);
  assert.equal(aborted, 1);
  engine.onresult({ results: [{ 0: { transcript: "late" }, isFinal: true, length: 1 }] });
  assert.deepEqual(onFinal, []);
  assert.deepEqual(onStopped, ["error"]);
  handle.abort();
  assert.equal(aborted, 1);
});

test("a final result stops the engine itself even when onend never fires, and a later callback is ignored", () => {
  const { startLocalTranscript } = loadWebModule("../src/components/voice/local-transcript.ts", { globals: { setTimeout, clearTimeout } });
  let engine, stopped = 0, aborted = 0;
  function Ctor() {
    engine = this; this.processLocally = false;
    this.start = () => {};
    this.stop = () => { stopped += 1; };
    this.abort = () => { aborted += 1; };
  }
  const onFinal = [];
  const onStopped = [];
  startLocalTranscript(Ctor, "en-US", {
    onFinal: (text) => onFinal.push(text),
    onStopped: (reason) => onStopped.push(reason)
  }, 60_000);
  engine.onresult({ results: [{ 0: { transcript: "hello" }, isFinal: true, length: 1 }] });
  assert.deepEqual(onFinal, ["hello"]);
  assert.equal(stopped, 1, "the engine itself must be stopped so it cannot retain microphone access beyond the final result");
  assert.equal(aborted, 0);
  // Simulates an engine that never fires onend after a final result.
  engine.onresult({ results: [{ 0: { transcript: "late" }, isFinal: true, length: 1 }] });
  assert.deepEqual(onFinal, ["hello"], "a result delivered after finalization must be ignored");
  engine.onerror({ error: "network" });
  assert.deepEqual(onStopped, [], "no stray callback after finalization reaches onStopped");
});

test("the handle's stop() method requests a graceful stop() (not abort()) and still lets captured speech finalize, like the duration cap", async () => {
  const { startLocalTranscript } = loadWebModule("../src/components/voice/local-transcript.ts", { globals: { setTimeout, clearTimeout } });
  let stopped = 0, aborted = 0, engine;
  function Ctor() {
    engine = this; this.processLocally = false;
    this.start = () => {};
    this.stop = () => { stopped += 1; };
    this.abort = () => { aborted += 1; };
  }
  const onFinal = [];
  const onStopped = [];
  const handle = startLocalTranscript(Ctor, "en-US", {
    onFinal: (text) => onFinal.push(text),
    onStopped: (reason) => onStopped.push(reason)
  }, 60_000);
  handle.stop();
  assert.equal(stopped, 1);
  assert.equal(aborted, 0);
  engine.onresult({ results: [{ 0: { transcript: "stopped speech" }, isFinal: true, length: 1 }] });
  assert.deepEqual(onFinal, ["stopped speech"], "speech already captured still reaches onFinal after a graceful stop()");
  assert.deepEqual(onStopped, []);
});

test("startLocalTranscript.abort() discards an in-progress pass; a result delivered afterward never reaches onFinal", () => {
  const { startLocalTranscript } = loadWebModule("../src/components/voice/local-transcript.ts", { globals: { setTimeout, clearTimeout } });
  let engine;
  function Ctor() { engine = this; this.processLocally = false; this.start = () => {}; this.stop = () => {}; this.abort = () => {}; }
  const onFinal = [];
  const handle = startLocalTranscript(Ctor, "en-US", { onFinal: (text) => onFinal.push(text), onStopped: () => {} }, 60_000);
  handle.abort();
  engine.onresult({ results: [{ 0: { transcript: "late" }, isFinal: true, length: 1 }] });
  assert.deepEqual(onFinal, [], "a result delivered after abort() must never reach the caller");
});

test("startLocalTranscript reports no-speech when the engine ends without ever producing a final phrase", () => {
  const { startLocalTranscript } = loadWebModule("../src/components/voice/local-transcript.ts", { globals: { setTimeout, clearTimeout } });
  let engine;
  function Ctor() { engine = this; this.processLocally = false; this.start = () => {}; this.stop = () => {}; this.abort = () => {}; }
  const onStopped = [];
  startLocalTranscript(Ctor, "en-US", { onFinal: () => { throw new Error("must not finalize"); }, onStopped: (reason) => onStopped.push(reason) }, 60_000);
  engine.onend();
  assert.deepEqual(onStopped, ["no-speech"]);
});

test("startLocalTranscript maps an engine error other than no-speech to error", () => {
  const { startLocalTranscript } = loadWebModule("../src/components/voice/local-transcript.ts", { globals: { setTimeout, clearTimeout } });
  let engine;
  function Ctor() { engine = this; this.processLocally = false; this.start = () => {}; this.stop = () => {}; this.abort = () => {}; }
  const onStopped = [];
  startLocalTranscript(Ctor, "en-US", { onFinal: () => {}, onStopped: (reason) => onStopped.push(reason) }, 60_000);
  engine.onerror({ error: "network" });
  assert.deepEqual(onStopped, ["error"]);
});

test("startLocalTranscript delivers partial text through onPartial without ever calling onFinal early", () => {
  const { startLocalTranscript } = loadWebModule("../src/components/voice/local-transcript.ts", { globals: { setTimeout, clearTimeout } });
  let engine;
  function Ctor() { engine = this; this.processLocally = false; this.start = () => {}; this.stop = () => {}; this.abort = () => {}; }
  const partials = [];
  const finals = [];
  startLocalTranscript(Ctor, "en-US", { onPartial: (t) => partials.push(t), onFinal: (t) => finals.push(t), onStopped: () => {} }, 60_000);
  engine.onresult({ results: [{ 0: { transcript: "friday" }, isFinal: false, length: 1 }] });
  assert.deepEqual(partials, ["friday"]);
  assert.deepEqual(finals, []);
  engine.onend();
});

test("requestMicrophoneConsent distinguishes denial, missing hardware, and a timed-out prompt, and stops a grant that arrives late", async () => {
  const { requestMicrophoneConsent } = loadWebModule("../src/components/voice/local-transcript.ts", { globals: { setTimeout, clearTimeout } });
  assert.equal((await requestMicrophoneConsent(undefined, 20)).kind, "unavailable");
  assert.deepEqual(
    { ...await requestMicrophoneConsent({ getUserMedia: () => Promise.reject(Object.assign(new Error(), { name: "NotAllowedError" })) }, 20) },
    { kind: "denied" }
  );
  assert.deepEqual(
    { ...await requestMicrophoneConsent({ getUserMedia: () => Promise.reject(Object.assign(new Error(), { name: "NotFoundError" })) }, 20) },
    { kind: "unavailable" }
  );
  let stopped = 0;
  let resolveLate;
  const late = new Promise((resolve) => { resolveLate = resolve; });
  const outcome = await requestMicrophoneConsent({ getUserMedia: () => late }, 15);
  assert.deepEqual({ ...outcome }, { kind: "timeout" });
  resolveLate({ getTracks: () => [{ stop: () => { stopped += 1; } }] });
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(stopped, 1, "a microphone grant that arrives after the timeout must still be stopped");
});

test("stopAllTracks stops every track and tolerates a track that throws on stop()", () => {
  const { stopAllTracks } = loadWebModule("../src/components/voice/local-transcript.ts", { globals: { setTimeout, clearTimeout } });
  let stops = 0;
  const stream = { getTracks: () => [{ stop: () => { stops += 1; } }, { stop: () => { throw new Error("already stopped"); } }] };
  assert.doesNotThrow(() => stopAllTracks(stream));
  assert.equal(stops, 1);
  assert.doesNotThrow(() => stopAllTracks(null));
  assert.doesNotThrow(() => stopAllTracks(undefined));
});

test("local-transcript.ts never calls a network API, a cloud speech provider, or logs recognized text", () => {
  assert.doesNotMatch(transcriptSrc, /fetch\(/);
  assert.doesNotMatch(transcriptSrc, /XMLHttpRequest/);
  assert.doesNotMatch(transcriptSrc, /console\./);
  assert.doesNotMatch(transcriptSrc, /openai|whisper|azure|google\.cloud|aws/i);
  assert.match(transcriptSrc, /processLocally/, "the local-only contract is explicit");
  assert.match(transcriptSrc, /LOCAL_TRANSCRIPT_DURATION_CAP_MS = 60_000/);
});

// ---------------------------------------------------------------------------
// memo-capture.tsx — the real component, a fake local-transcript backend
// ---------------------------------------------------------------------------

function fakeTranscriptModule(scenario = {}) {
  const calls = { checkLocalSpeechSupport: [], requestMicrophoneConsent: [], startLocalTranscript: [], stopAllTracks: [] };
  let capturedCallbacks = null;
  let abortCalls = 0;
  let stopCalls = 0;
  const module = {
    getSpeechRecognitionCtor: () => ("ctor" in scenario ? scenario.ctor : {}),
    checkLocalSpeechSupport: async (...args) => { calls.checkLocalSpeechSupport.push(args); return scenario.availability ?? "available"; },
    requestMicrophoneConsent: async (...args) => {
      calls.requestMicrophoneConsent.push(args);
      return scenario.permission ?? { kind: "granted", stream: scenario.stream ?? { getTracks: () => [] } };
    },
    startLocalTranscript: (Ctor, lang, callbacks) => {
      capturedCallbacks = callbacks;
      calls.startLocalTranscript.push({ Ctor, lang });
      return { abort: () => { abortCalls += 1; }, stop: () => { stopCalls += 1; } };
    },
    stopAllTracks: (stream) => { calls.stopAllTracks.push(stream); },
    LOCAL_TRANSCRIPT_DURATION_CAP_MS: 60_000,
    LOCAL_TRANSCRIPT_PERMISSION_TIMEOUT_MS: 15_000,
    LOCAL_TRANSCRIPT_PREFLIGHT_TIMEOUT_MS: 4_000
  };
  return { module, calls, getCallbacks: () => capturedCallbacks, abortCalls: () => abortCalls, stopCalls: () => stopCalls };
}

function mountMemoCapture(transcriptModule) {
  const stub = () => null;
  let mounted;
  const { MemoCapture } = loadWebModule("../src/components/voice/memo-capture.tsx", {
    globals: { window: {}, navigator: { mediaDevices: {} } },
    imports: {
      "lucide-react": { Mic: stub, Square: stub, X: stub, Loader2: stub },
      "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: "fragment" },
      react: {
        useState: (value) => mounted.useState(value),
        useRef: (value) => mounted.useRef(value),
        useEffect() { /* effect-driven guardrails are covered by source assertions below */ },
        useId: () => "memo-capture-test"
      },
      "@/components/voice/local-transcript": transcriptModule
    }
  });
  mounted = mountComponent(MemoCapture);
  return (props) => elements(mounted.render(props));
}

test("an unsupported browser never requests the microphone, and typed entry works from the first render", async () => {
  const fake = fakeTranscriptModule({ ctor: null, availability: "unavailable" });
  const render = mountMemoCapture(fake.module);
  const handed = [];
  let nodes = render({ artistId: "band-a", onUseTranscript: (text) => handed.push(text) });
  const textarea = () => nodes.find((n) => n.type === "textarea");
  assert.ok(textarea(), "typed entry is present before any mic interaction");
  assert.equal(textarea().props.value, "");
  const micButton = () => nodes.find((n) => n.props?.["aria-label"] === "Record a memo");
  assert.ok(micButton(), "the mic control also renders from the first paint");
  micButton().props.onClick();
  await new Promise(setImmediate);
  nodes = render({ artistId: "band-a", onUseTranscript: (text) => handed.push(text) });
  assert.equal(fake.calls.requestMicrophoneConsent.length, 0, "an unsupported browser never asks for microphone access");
  assert.equal(
    nodes.find((n) => n.props?.role === "status").props.children,
    "This browser does not support on-device speech recognition. Type your memo below instead."
  );
  textarea().props.onChange({ target: { value: "typed instead" } });
  nodes = render({ artistId: "band-a", onUseTranscript: (text) => handed.push(text) });
  assert.equal(textarea().props.value, "typed instead");
  assert.equal(nodes.find((n) => n.type === "button" && n.props.children === "Use this").props.disabled, false);
});

test("capability is always checked before the microphone is ever requested, for a supported engine", async () => {
  const fake = fakeTranscriptModule({ availability: "available" });
  const render = mountMemoCapture(fake.module);
  let nodes = render({ artistId: "band-a", onUseTranscript: () => {} });
  nodes.find((n) => n.props?.["aria-label"] === "Record a memo").props.onClick();
  await new Promise(setImmediate);
  render({ artistId: "band-a", onUseTranscript: () => {} });
  assert.equal(fake.calls.checkLocalSpeechSupport.length, 1);
  assert.equal(fake.calls.requestMicrophoneConsent.length, 1);
  assert.equal(fake.calls.startLocalTranscript.length, 1);
});

test("a full dictation pass fills the memo for review, stops the track on completion, and only Use this hands text to the caller", async () => {
  const fake = fakeTranscriptModule({ availability: "available" });
  const render = mountMemoCapture(fake.module);
  const handed = [];
  const props = { artistId: "band-a", onUseTranscript: (text) => handed.push(text) };
  let nodes = render(props);
  nodes.find((n) => n.props?.["aria-label"] === "Record a memo").props.onClick();
  await new Promise(setImmediate);
  nodes = render(props);
  assert.ok(nodes.find((n) => n.props?.["aria-label"] === "Stop recording"), "the control becomes Stop while listening");
  assert.ok(nodes.find((n) => n.props?.["aria-label"] === "Cancel recording"), "Cancel is offered while listening");

  fake.getCallbacks().onPartial("friday's show follow");
  nodes = render(props);
  assert.equal(nodes.find((n) => n.props?.["data-testid"] === "memo-partial-transcript")?.props.children, "friday's show follow");
  assert.deepEqual(handed, [], "no text reaches the caller before Use this is tapped");

  fake.getCallbacks().onFinal("Draft a follow-up for Friday's show.");
  nodes = render(props);
  assert.equal(fake.calls.stopAllTracks.length, 1, "the media track is stopped as soon as a final transcript arrives");
  const textarea = nodes.find((n) => n.type === "textarea");
  assert.equal(textarea.props.value, "Draft a follow-up for Friday's show.");
  assert.deepEqual(handed, [], "a captured transcript still requires an explicit Use this tap");

  const useThis = nodes.find((n) => n.type === "button" && n.props.children === "Use this");
  assert.equal(useThis.props.disabled, false);
  useThis.props.onClick();
  assert.deepEqual(handed, ["Draft a follow-up for Friday's show."]);
  nodes = render(props);
  assert.equal(nodes.find((n) => n.type === "textarea").props.value, "", "the memo clears once it is handed off");
});

test("a denied microphone blocks listening but keeps typed entry live, and cancelling mid-request starts no recognition", async () => {
  const fake = fakeTranscriptModule({ availability: "available", permission: { kind: "denied" } });
  const render = mountMemoCapture(fake.module);
  let nodes = render({ artistId: "band-a", onUseTranscript: () => {} });
  nodes.find((n) => n.props?.["aria-label"] === "Record a memo").props.onClick();
  await new Promise(setImmediate);
  nodes = render({ artistId: "band-a", onUseTranscript: () => {} });
  assert.equal(
    nodes.find((n) => n.props?.role === "status").props.children,
    "Microphone access was not granted. Type your memo below instead."
  );
  assert.equal(fake.calls.startLocalTranscript.length, 0, "recognition never starts without a granted microphone");
  nodes.find((n) => n.type === "textarea").props.onChange({ target: { value: "typed after denial" } });
  nodes = render({ artistId: "band-a", onUseTranscript: () => {} });
  assert.equal(nodes.find((n) => n.type === "textarea").props.value, "typed after denial");
});

test("cancelling while listening aborts recognition, stops the media track immediately, and discards whatever was captured so far", async () => {
  const fake = fakeTranscriptModule({ availability: "available" });
  const render = mountMemoCapture(fake.module);
  const props = { artistId: "band-a", onUseTranscript: () => {} };
  let nodes = render(props);
  nodes.find((n) => n.props?.["aria-label"] === "Record a memo").props.onClick();
  await new Promise(setImmediate);
  fake.getCallbacks().onPartial("a partial phrase about to be discarded");
  nodes = render(props);
  nodes.find((n) => n.props?.["aria-label"] === "Cancel recording").props.onClick();
  assert.equal(fake.abortCalls(), 1);
  assert.equal(fake.stopCalls(), 0, "Cancel discards; it must never call the graceful stop()");
  nodes = render(props);
  assert.equal(
    nodes.find((n) => n.props?.role === "status").props.children,
    "Local speech only. Your voice is never uploaded.",
    "cancelling returns to the resting state, not a blocked explanation"
  );
  assert.equal(nodes.find((n) => n.type === "textarea").props.value, "", "Cancel must discard captured speech, not write it into the memo");
  assert.equal(nodes.find((n) => n.props?.["aria-label"] === "Record a memo")?.props.disabled, false);
});

test("tapping Stop recording calls the engine's stop(), not abort(), and preserves the captured transcript for review", async () => {
  const fake = fakeTranscriptModule({ availability: "available" });
  const render = mountMemoCapture(fake.module);
  const props = { artistId: "band-a", onUseTranscript: () => {} };
  let nodes = render(props);
  nodes.find((n) => n.props?.["aria-label"] === "Record a memo").props.onClick();
  await new Promise(setImmediate);
  fake.getCallbacks().onPartial("a memo finished deliberately");
  nodes = render({ ...props, disabled: true });
  assert.equal(nodes.find(n => n.props?.["aria-label"] === "Stop recording").props.disabled, false);
  nodes.find((n) => n.props?.["aria-label"] === "Stop recording").props.onClick();
  assert.equal(fake.stopCalls(), 1, "Stop must request a graceful stop(), not discard");
  assert.equal(fake.abortCalls(), 0);
  // The engine ends naturally after stop() and hands back whatever was captured, same as the duration cap.
  fake.getCallbacks().onStopped("no-speech");
  nodes = render(props);
  assert.equal(nodes.find((n) => n.type === "textarea").props.value, "a memo finished deliberately", "Stop must preserve captured speech for review, unlike Cancel");
});

test("typed and dictated memo text are both capped at 400 characters, matching the Ask question limit", async () => {
  const fake = fakeTranscriptModule({ availability: "available" });
  const render = mountMemoCapture(fake.module);
  const props = { artistId: "band-a", onUseTranscript: () => {} };
  let nodes = render(props);
  const long = "x".repeat(401);
  assert.equal(nodes.find((n) => n.type === "textarea").props.maxLength, 400, "the HTML limit matches the Ask question limit");
  // The HTML maxLength attribute does not clamp a programmatic onChange value in this harness,
  // so a 401-character typed value exercises the component's own rejection, not just the browser's.
  nodes.find((n) => n.type === "textarea").props.onChange({ target: { value: long } });
  nodes = render(props);
  const check = () => {
    nodes = render(props);
    assert.equal(nodes.find(n => n.type === "textarea").props.value, long);
    assert.ok(nodes.find(n => n.props?.role === "alert"));
    assert.equal(nodes.find(n => n.props?.children === "Use this").props.disabled, true);
    nodes.find(n => n.type === "textarea").props.onChange({ target: { value: long.slice(0,400) } });
    nodes = render(props);
    assert.equal(nodes.find(n => n.props?.children === "Use this").props.disabled, false);
  };
  check();
  for (const final of [true, false]) {
    nodes.find(n => n.props?.["aria-label"] === "Record a memo").props.onClick();
    await new Promise(setImmediate);
    if (final) fake.getCallbacks().onFinal(long);
    else { fake.getCallbacks().onPartial(long); fake.getCallbacks().onStopped("error"); }
    check();
  }
});

test("a manual edit made while listening is preserved; the dictation result does not overwrite it", async () => {
  const fake = fakeTranscriptModule({ availability: "available" });
  const render = mountMemoCapture(fake.module);
  const props = { artistId: "band-a", onUseTranscript: () => {} };
  let nodes = render(props);
  nodes.find((n) => n.props?.["aria-label"] === "Record a memo").props.onClick();
  await new Promise(setImmediate);
  nodes = render(props);
  // The textarea is not disabled while listening, so a person can edit it mid-capture.
  nodes.find((n) => n.type === "textarea").props.onChange({ target: { value: "manually edited while listening" } });
  fake.getCallbacks().onFinal("dictation result that must not win");
  nodes = render(props);
  assert.equal(nodes.find((n) => n.type === "textarea").props.value, "manually edited while listening", "a deliberate edit made during capture must survive a dictation result");
});

test("a 60-second cap that captured only interim speech still offers it for review instead of losing it", async () => {
  const fake = fakeTranscriptModule({ availability: "available" });
  const render = mountMemoCapture(fake.module);
  const props = { artistId: "band-a", onUseTranscript: () => {} };
  let nodes = render(props);
  nodes.find((n) => n.props?.["aria-label"] === "Record a memo").props.onClick();
  await new Promise(setImmediate);
  fake.getCallbacks().onPartial("a partial phrase");
  fake.getCallbacks().onStopped("no-speech");
  nodes = render(props);
  assert.equal(nodes.find((n) => n.type === "textarea").props.value, "a partial phrase");
  assert.equal(
    nodes.find((n) => n.props?.role === "status").props.children,
    "Local speech only. Your voice is never uploaded."
  );
});

test("an engine error with no captured speech falls back to typed entry and names what happened", async () => {
  const fake = fakeTranscriptModule({ availability: "available" });
  const render = mountMemoCapture(fake.module);
  const props = { artistId: "band-a", onUseTranscript: () => {} };
  let nodes = render(props);
  nodes.find((n) => n.props?.["aria-label"] === "Record a memo").props.onClick();
  await new Promise(setImmediate);
  fake.getCallbacks().onStopped("error");
  nodes = render(props);
  assert.equal(nodes.find((n) => n.type === "textarea").props.value, "");
  assert.equal(
    nodes.find((n) => n.props?.role === "status").props.children,
    "The recording stopped unexpectedly. Type your memo below instead."
  );
});

test("band switch clears an in-progress draft (the effect calls reset() and clears typed text)", () => {
  const fake = fakeTranscriptModule({ availability: "available" });
  const stub = () => null;
  let mounted;
  const { MemoCapture } = loadWebModule("../src/components/voice/memo-capture.tsx", {
    globals: {
      window: {},
      navigator: { mediaDevices: {} },
      document: { hidden: false, addEventListener() {}, removeEventListener() {} }
    },
    imports: {
      "lucide-react": { Mic: stub, Square: stub, X: stub, Loader2: stub },
      "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: "fragment" },
      react: {
        useState: (value) => mounted.useState(value),
        useRef: (value) => mounted.useRef(value),
        useEffect: (fn) => mounted.useEffect(fn),
        useId: () => "memo-capture-test"
      },
      "@/components/voice/local-transcript": fake.module
    }
  });
  mounted = mountComponent(MemoCapture);
  let nodes = elements(mounted.render({ artistId: "band-a", onUseTranscript: () => {} }));
  nodes.find((n) => n.type === "textarea").props.onChange({ target: { value: "draft for band a" } });
  nodes = elements(mounted.render({ artistId: "band-b", onUseTranscript: () => {} }));
  assert.equal(nodes.find((n) => n.type === "textarea").props.value, "", "a new band clears the previous band's draft text");
});

test("the mic, cancel, and Use this controls stay 44px tap targets, and the band-switch and visibility guards are wired", () => {
  assert.match(captureSrc, /className="sb-btn-secondary min-h-11 min-w-11"/, "mic control");
  assert.match(captureSrc, /className="sb-btn-ghost min-h-11 min-w-11"/, "cancel control");
  assert.match(captureSrc, /className="sb-btn-primary min-h-11"[^>]*disabled=\{disabled \|\| !text\.trim\(\) \|\| cancellable \|\| tooLong\}/, "Use this stays disabled until there is reviewed text and nothing is in flight");
  assert.match(captureSrc, /useEffect\(\(\) => \{\s*reset\(\);\s*setText\(""\);\s*\}, \[artistId\]\);/, "switching bands resets capture state and clears the draft");
  assert.match(captureSrc, /addEventListener\("visibilitychange", onVisibilityChange\)/);
  assert.match(captureSrc, /if \(document\.hidden\) reset\(\);/, "a hidden tab aborts any in-progress capture");
  assert.match(captureSrc, /removeEventListener\("visibilitychange", onVisibilityChange\);\s*stopEverything\(\);/, "unmount stops every track and aborts recognition");
  assert.match(captureSrc, /sessionRef\.current !== mySession/, "a stale async result after cancel/band-switch is discarded");
});

test("Stop recording and Cancel recording are wired to different handlers, Use this explains what it shares, and the memo limit matches Ask's", () => {
  assert.match(captureSrc, /const MEMO_MAX_LENGTH = 400;/, "the memo limit matches the Ask question limit, not the old 2000");
  assert.match(captureSrc, /onClick=\{\(\) => \{ if \(listening\) stopCapture\(\); else void startCapture\(\); \}\}/, "the main control calls stopCapture(), not cancelCapture(), while listening");
  assert.match(captureSrc, /function stopCapture\(\) \{\s*recognitionRef\.current\?\.stop\(\);\s*\}/, "Stop requests a graceful stop() so captured speech survives");
  assert.match(captureSrc, /onClick=\{cancelCapture\}/, "Cancel recording still discards via reset()/abort()");
  assert.match(captureSrc, /BandDuder gets the text only when you tap Use this\. Audio stays on this device\./, "Use this explains it shares text, never audio");
  assert.match(captureSrc, /editedDuringCaptureRef/, "a manual edit made during capture is tracked so dictation cannot clobber it");
});

test("memo-capture.tsx never calls the API, the network, or logs recognized words, and only reads Web Speech / media APIs through local-transcript.ts", () => {
  assert.doesNotMatch(captureSrc, /@\/lib\/api/);
  assert.doesNotMatch(captureSrc, /fetch\(/);
  assert.doesNotMatch(captureSrc, /console\./);
  assert.doesNotMatch(captureSrc, /getUserMedia|SpeechRecognition\(\)/, "media and speech APIs are only touched inside local-transcript.ts");
  assert.match(captureSrc, /from "@\/components\/voice\/local-transcript"/);
});

// ---------------------------------------------------------------------------
// ask-storyboard-panel.tsx — wiring into the existing draft-only Ask path
// ---------------------------------------------------------------------------

test("the memo hands reviewed text into the existing Ask path, and Use this cannot itself authorize anything", () => {
  assert.match(panelSrc, /import \{ MemoCapture \} from "@\/components\/voice\/memo-capture";/);
  assert.match(panelSrc, /\{!home \? <MemoCapture artistId=\{artistId\} disabled=\{Boolean\(busy\)\} onUseTranscript=\{useMemoTranscript\} \/> : null\}/);
  assert.match(panelSrc, /function useMemoTranscript\(text: string\) \{\s*memoSource\.current = true;\s*setQuestion\(text\);\s*void submitAsk\(text, \{\}\);\s*\}/);
  // useMemoTranscript and chooseMemoShow only ever call setQuestion/submitAsk; neither calls
  // prepare() or sets an approval id directly, so a transcript or a show choice cannot approve
  // or send anything on its own — only the existing, separate prepare button can.
  const fn = panelSrc.slice(panelSrc.indexOf("function useMemoTranscript"), panelSrc.indexOf("async function prepare"));
  assert.doesNotMatch(fn, /prepare\(|setApprovalId\(/);
  assert.match(panelSrc, /async function submitAsk\(text: string, memo\?: \{ memoShowId\?: string \}\) \{/, "Ask submission is shared between typing and voice");
});

test("memo-sourced text always carries source: \"memo\" on first review and on any resubmit; typed Ask keeps the plain body", () => {
  assert.match(
    panelSrc,
    /if \(memo\) \{\s*body\.source = "memo";\s*if \(memo\.memoShowId\) body\.memoShowId = memo\.memoShowId;\s*\}/,
    "source: \"memo\" is set whenever submitAsk is called with a memo flag, for both the first review and any memoShowId resubmit"
  );
  assert.match(panelSrc, /submitAsk\(question, memoSource\.current \? \{\} : undefined\)/);
});

test("a band switch resets the session so a delayed response from the previous band can never populate this one", () => {
  assert.match(panelSrc, /const sessionRef = useRef\(0\);/);
  assert.match(panelSrc, /useEffect\(\(\) => \{\s*sessionRef\.current \+= 1;\s*memoSource\.current = false;\s*memoQuestionRef\.current = null;\s*setQuestion\(""\);\s*setResult\(null\);\s*setError\(null\);\s*setApprovalId\(null\);\s*setBusy\(null\);\s*\}, \[artistId\]\);/, "switching bands resets the question, result, error, approval id, memo choice, and busy flag");
  for (const fn of ["submitAsk", "prepare"]) {
    const body = panelSrc.slice(panelSrc.indexOf(`function ${fn}`), panelSrc.indexOf(`function ${fn}`) + 2000);
    assert.match(body, /const mySession = sessionRef\.current;/, `${fn} captures the session before awaiting`);
    assert.match(body, /if \(sessionRef\.current !== mySession\) return;/, `${fn} discards a stale response after a band switch`);
  }
});

// ---------------------------------------------------------------------------
// ask-storyboard-panel.tsx — mounted, with the real component logic and a
// fake /manager/ask, so the memo weekday-show round trip is exercised end to
// end rather than only checked by source regex.
// ---------------------------------------------------------------------------

function fakeAskApi(responses) {
  const calls = [];
  let i = 0;
  const fetchForBand = async (path, init) => {
    calls.push({ path, body: structuredClone(init?.json) });
    const next = responses[Math.min(i, responses.length - 1)];
    i += 1;
    if (next instanceof Error) throw next;
    return next;
  };
  return { module: { scopedApiFetch: () => fetchForBand }, calls };
}

function mountAskPanel(apiModule) {
  let lastBand;
  let mounted;
  const { AskStoryBoardPanel } = loadWebModule("../src/app/(app)/manager/ask-storyboard-panel.tsx", {
    globals: { Error, AbortSignal },
    imports: {
      "@storyboard/shared": { DUDER_LABELS: { ask: "Ask Duder" } },
      "@/components/approval-card/inline-approval-card": { InlineApprovalCard: "inline-approval-card" },
      "@/components/voice/memo-capture": { MemoCapture: "memo-capture" },
      "next/link": { default: "a" },
      "@/components/brand/DuderAvatar": { DuderAvatar: "duder-avatar" },
      "@/lib/api": apiModule,
      "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: "fragment" },
      react: {
        useState: (value) => mounted.useState(value),
        useRef: (value) => mounted.useRef(value),
        useEffect(fn, [band]) {
          if (lastBand !== band) { lastBand = band; fn(); }
        }
      }
    }
  });
  mounted = mountComponent(AskStoryBoardPanel);
  return (props) => elements(mounted.render(props));
}

test("a typed question keeps the plain { question } body, and a real proposal can be prepared into an approval card", async () => {
  const fake = fakeAskApi([
    { bandName: "Rad Dad", answer: "Found it.", citations: [], proposal: { kind: "quiet_venue_follow_up", opportunityId: "opp-1", label: "Prepare follow-up" }, mode: "deterministic" },
    { approval: { id: "appr-1" } }
  ]);
  const render = mountAskPanel(fake.module);
  let nodes = render({ artistId: "band-a" });
  nodes.find((n) => n.props?.id === "storyboard-question").props.onChange({ target: { value: "What's pending for OKC?" } });
  nodes = render({ artistId: "band-a" });
  void nodes.find((n) => n.type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  nodes = render({ artistId: "band-a" });
  assert.deepEqual(fake.calls[0], { path: "/manager/ask", body: { question: "What's pending for OKC?" } }, "a typed question never carries a source or memoShowId field");
  const proposalButton = nodes.find((n) => n.type === "button" && n.props.children === "Prepare follow-up");
  assert.ok(proposalButton, "the existing prepare button renders for a real proposal");
  proposalButton.props.onClick();
  await new Promise(setImmediate);
  nodes = render({ artistId: "band-a" });
  assert.deepEqual(fake.calls[1], { path: "/quiet-venues/opp-1/prepare", body: {} });
  const card = nodes.find((n) => n.type === "inline-approval-card");
  assert.ok(card, "preparing the proposal attaches the inline approval card");
  assert.equal(card.props.approvalId, "appr-1");
});

test("a memo transcript's first review always carries source: \"memo\" with no memoShowId", async () => {
  const fake = fakeAskApi([{ bandName: "Rad Dad", answer: "Got it.", citations: [], proposal: null, mode: "deterministic" }]);
  const render = mountAskPanel(fake.module);
  let nodes = render({ artistId: "band-a" });
  nodes.find((n) => n.type === "memo-capture").props.onUseTranscript("Draft a follow-up for Friday's show.");
  await new Promise(setImmediate);
  nodes = render({ artistId: "band-a" });
  assert.deepEqual(
    fake.calls[0],
    { path: "/manager/ask", body: { question: "Draft a follow-up for Friday's show.", source: "memo" } }
  );
  assert.equal(nodes.find((n) => n.props?.id === "storyboard-question").props.value, "Draft a follow-up for Friday's show.");
});

test("one or more weekday-show matches explicitly show the band and require a choice before anything else renders; picking one resubmits the original memo text with memoShowId", async () => {
  const fake = fakeAskApi([
    {
      bandName: "Rad Dad",
      answer: "Which show did you mean?",
      citations: [],
      // A proposal present alongside memoChoices must still not render: the choice gate wins.
      proposal: { kind: "quiet_venue_follow_up", opportunityId: "ignored-opp", label: "Should not render" },
      mode: "deterministic",
      memoChoices: [
        { id: "show-1", label: "The Hideout — Fri, Jan 9 — Rad Dad" },
        { id: "show-2", label: "Mercury Lounge — Fri, Jan 16 — Rad Dad" }
      ]
    },
    { bandName: "Rad Dad", answer: "What's the exact booking title?", citations: [], proposal: null, mode: "deterministic" }
  ]);
  const render = mountAskPanel(fake.module);
  let nodes = render({ artistId: "band-a" });
  nodes.find((n) => n.type === "memo-capture").props.onUseTranscript("Draft a follow-up for Friday's show.");
  await new Promise(setImmediate);
  nodes = render({ artistId: "band-a" });
  assert.ok(nodes.find((n) => n.props?.["data-testid"] === "memo-show-choices"), "the choice list renders");
  assert.ok(nodes.find((n) => n.type === "p" && n.props.children === "Rad Dad"), "the band is explicitly shown alongside the choices");
  assert.equal(nodes.find((n) => n.type === "inline-approval-card"), undefined, "no approval card while a choice is pending");
  assert.equal(nodes.find((n) => n.type === "button" && n.props.children === "Should not render"), undefined, "a proposal cannot render while a weekday-show choice is required");
  const choiceOne = nodes.find((n) => n.type === "button" && n.props.children === "The Hideout — Fri, Jan 9 — Rad Dad");
  assert.ok(choiceOne, "each choice label includes venue, title, and date");
  choiceOne.props.onClick();
  await new Promise(setImmediate);
  nodes = render({ artistId: "band-a" });
  assert.deepEqual(
    fake.calls[1],
    { path: "/manager/ask", body: { question: "Draft a follow-up for Friday's show.", source: "memo", memoShowId: "show-1" } },
    "choosing a show resubmits the original memo question, not the new answer text"
  );
  assert.equal(nodes.find((n) => n.props?.["data-testid"] === "memo-show-choices"), undefined, "the choice list clears once the server responds without memoChoices");
  assert.ok(nodes.find((n) => n.type === "p" && n.props.children === "What's the exact booking title?"), "the server's next question is shown for the person to answer");
});

test("the actual instance must retain local mode and a broken stop must release the pass", () => {
  let timer;
  const { startLocalTranscript } = loadWebModule("../src/components/voice/local-transcript.ts", {
    globals: { setTimeout: fn => { timer = fn; return 1; }, clearTimeout: () => {} }
  });
  let starts = 0, aborts = 0, releases = 0, errors = 0;
  const callbacks = {
    onCaptureEnd: () => releases++, onFinal: () => assert.fail("unexpected final"),
    onStopped: reason => { assert.equal(reason, "error"); errors++; }
  };
  function Unsupported() { this.start = () => { starts++; }; }
  startLocalTranscript(Unsupported, "en-US", callbacks);
  assert.equal(starts, 0);
  assert.equal(errors, 1);
  for (const stop of [() => { throw new Error("stop failed"); }, () => {}]) {
    const Ctor = fakeCtor({ instance: { stop, abort: () => aborts++ } });
    startLocalTranscript(Ctor, "en-US", callbacks);
    timer();
    if (aborts < releases) timer();
  }
  assert.equal(releases, 2);
  assert.equal(aborts, 2);
  assert.equal(errors, 3);
});

test("edited memo retains source on Ask retry until cleared and loses stale choices", async () => {
  const answer = { bandName: "Sample", answer: "Choose", citations: [], memoChoices: [{id:"1", label:"Club"}] };
  const fake = fakeAskApi([answer, answer, answer]);
  const render = mountAskPanel(fake.module);
  const nodes = () => render({ artistId: "band-a" });
  nodes().find(n => n.type === "memo-capture").props.onUseTranscript("First memo");
  await new Promise(setImmediate);
  const edit = value => nodes().find(n => n.props?.id === "storyboard-question").props.onChange({target:{value}});
  const ask = () => nodes().find(n => n.type === "form").props.onSubmit({preventDefault() {}});
  edit("Updated memo");
  await ask();
  assert.equal(fake.calls[1].body.source, "memo");
  edit("");
  assert.equal(nodes().some(n => n.props?.["data-testid"] === "memo-show-choices"), false);
  edit("New typed question");
  await ask();
  assert.deepEqual(fake.calls[2].body, {question:"New typed question"});
});

test("a final phrase forces shutdown after an unresponsive or throwing stop", () => {
  for (const fails of [true, false]) {
    let fire, engine, aborted = 0;
    const { startLocalTranscript } = loadWebModule("../src/components/voice/local-transcript.ts", {
      globals: { setTimeout(fn) { fire = fn; return 1; }, clearTimeout() { fire = null; } }
    });
    const words = [];
    function Ctor() {
      engine = this;
      this.processLocally = false;
      this.start = () => {};
      this.stop = () => { if (fails) throw new Error("not supported"); };
      this.abort = () => { aborted++; };
    }
    startLocalTranscript(Ctor, "en-US", { onFinal: x => words.push(x), onStopped: assert.fail });
    const phrase = { results: [{ 0: { transcript: "memo" }, isFinal: true }] };
    engine.onresult(phrase);
    fire?.();
    engine.onresult(phrase);
    assert.equal(aborted, 1);
    assert.deepEqual(words, ["memo"]);
  }
});

test("watchdog error after stop preserves interim speech and stops tracks", async () => {
  const fake = fakeTranscriptModule({ availability: "available" });
  const render = mountMemoCapture(fake.module);
  const props = { artistId: "band-a", onUseTranscript: assert.fail };
  render(props).find(n => n.props?.["aria-label"] === "Record a memo").props.onClick();
  await new Promise(setImmediate);
  fake.getCallbacks().onPartial("partial");
  render(props).find(n => n.props?.["aria-label"] === "Stop recording").props.onClick();
  fake.getCallbacks().onStopped("error");
  assert.ok(fake.calls.stopAllTracks.some(Boolean));
  assert.equal(render(props).find(n => n.type === "textarea").props.value, "partial");
});

test("delayed Ask and Prepare responses cannot cross a band switch", async () => {
  for (const prepare of [false, true]) {
    let finish;
    const pending = new Promise(done => { finish = done; });
    const answer = { bandName: "A", answer: "Private", citations: [],
      proposal: {kind:"campaign_follow_up", recipientId:"recipient-a", label:"Create draft"} };
    const fake = fakeAskApi(prepare ? [answer, pending] : [pending]);
    const render = mountAskPanel(fake.module);
    const a = () => render({ artistId:"band-a" });
    const b = () => render({ artistId:"band-b" });
    a().find(n => n.type === "memo-capture").props.onUseTranscript("Private");
    await new Promise(setImmediate);
    if (prepare) a().find(n => n.type === "button" && n.props.children === "Create draft").props.onClick();
    assert.equal(fake.calls.length, prepare ? 2 : 1);
    b();
    finish(prepare ? { approvals:[{approval:{id:"a"}}] } : { ...answer, memoChoices:[{id:"a",label:"Private"}], approvalId:"a" });
    await new Promise(setImmediate);
    const next = b();
    assert.equal(next.find(n => n.props?.id === "storyboard-question").props.value, "");
    assert.equal(next.some(n => n.type === "inline-approval-card" || n.props?.role === "status" || n.props?.["data-testid"] === "memo-show-choices"), false);
  }
});
