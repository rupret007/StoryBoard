/**
 * Local, on-device speech capture only. No network request, model call, or
 * upload ever happens in this module, and no language pack is ever
 * requested. A positive capability result requires the engine to confirm
 * native `processLocally` support and resolve the static `available()`
 * probe to exactly "available" before `start()` is ever called. Every other
 * outcome (missing constructor, downloadable, downloading, a rejected or
 * never-settling probe) keeps the caller on typed entry.
 *
 * See https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/available_static
 * and https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/processLocally
 */

export const LOCAL_TRANSCRIPT_DURATION_CAP_MS = 60_000;
export const LOCAL_TRANSCRIPT_PREFLIGHT_TIMEOUT_MS = 4_000;
export const LOCAL_TRANSCRIPT_PERMISSION_TIMEOUT_MS = 15_000;

export type LocalSpeechAvailability = "available" | "downloadable" | "downloading" | "unavailable" | "unknown" | "error";

export type SpeechRecognitionResultLike = { readonly 0: { readonly transcript: string }; readonly isFinal: boolean };
export type SpeechRecognitionEventLike = {
  readonly resultIndex?: number;
  readonly results: ArrayLike<SpeechRecognitionResultLike>;
};
export type SpeechRecognitionErrorEventLike = { readonly error?: string };

export type SpeechRecognitionLike = {
  lang: string;
  continuous?: boolean;
  interimResults?: boolean;
  processLocally?: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
};

export type SpeechRecognitionCtorLike = {
  new (): SpeechRecognitionLike;
  available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string> | string;
};

export type SpeechRecognitionScope = {
  SpeechRecognition?: SpeechRecognitionCtorLike;
  webkitSpeechRecognition?: SpeechRecognitionCtorLike;
};

export function getSpeechRecognitionCtor(scope: SpeechRecognitionScope): SpeechRecognitionCtorLike | null {
  const ctor = scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
  return typeof ctor === "function" ? ctor : null;
}

type Budget<T> = { settled: "resolved"; value: T } | { settled: "rejected"; reason: unknown } | { settled: "timeout" };

/** A late resolution or rejection after the timer fires changes nothing: the budget already settled once. */
function withBudget<T>(input: Promise<T>, timeoutMs: number): Promise<Budget<T>> {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve({ settled: "timeout" });
    }, timeoutMs);
    input.then(
      (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ settled: "resolved", value });
      },
      (reason) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ settled: "rejected", reason });
      }
    );
  });
}

/**
 * Required preflight: constructor presence alone is not support. `processLocally`
 * must be a settable, native property that reads back `true`, and the static
 * availability probe must resolve to exactly "available" for this language with
 * `processLocally` requested. A probe that never settles within `timeoutMs`
 * reads as "unknown", never "available"; a rejected probe reads as "error".
 */
export async function checkLocalSpeechSupport(
  Ctor: SpeechRecognitionCtorLike | null,
  lang: string,
  timeoutMs: number = LOCAL_TRANSCRIPT_PREFLIGHT_TIMEOUT_MS
): Promise<LocalSpeechAvailability> {
  if (!Ctor || typeof Ctor.available !== "function") return "unavailable";
  let probe: SpeechRecognitionLike;
  try {
    probe = new Ctor();
  } catch {
    return "unavailable";
  }
  if (!("processLocally" in probe)) return "unavailable";
  try {
    probe.processLocally = true;
  } catch {
    return "unavailable";
  }
  if (probe.processLocally !== true) return "unavailable";
  let call: Promise<string>;
  try {
    call = Promise.resolve(Ctor.available({ langs: [lang], processLocally: true }));
  } catch {
    return "error";
  }
  const outcome = await withBudget(call, timeoutMs);
  if (outcome.settled === "timeout") return "unknown";
  if (outcome.settled === "rejected") return "error";
  const value = outcome.value;
  return value === "available" || value === "downloadable" || value === "downloading" || value === "unavailable" ? value : "unknown";
}

export type LocalTranscriptCallbacks = {
  onPartial?: (text: string) => void;
  onFinal: (text: string) => void;
  /** Any abnormal end: engine error, a pass that captured no final phrase, or an abort. Never fires alongside onFinal. */
  onCaptureEnd?: () => void;
  onStopped: (reason: "error" | "no-speech") => void;
};

export type LocalTranscriptHandle = {
  abort(): void;
  /** Graceful end, e.g. a user-initiated "Stop recording": lets speech already captured still reach `onFinal`/the partial-preserving `onStopped` path, unlike `abort()`. */
  stop(): void;
};

/**
 * Starts exactly one local recognition pass, capped at `durationCapMs`. The cap
 * calls `stop()`, not `abort()`, so speech already captured still reaches
 * `onFinal`; an explicit `abort()` call discards everything in progress. A
 * `stale` flag guards every callback so a result or error arriving after
 * `abort()` is called never reaches the caller. A final result also calls
 * `stop()` on the engine itself: some engines keep listening (and holding
 * microphone access) past the result that already satisfied `onFinal` unless
 * told to stop, even though `onend` never fires to say so.
 */
export function startLocalTranscript(
  Ctor: SpeechRecognitionCtorLike,
  lang: string,
  callbacks: LocalTranscriptCallbacks,
  durationCapMs: number = LOCAL_TRANSCRIPT_DURATION_CAP_MS
): LocalTranscriptHandle {
  let recognition: InstanceType<SpeechRecognitionCtorLike>;
  try {
    recognition = new Ctor();
    if (!("processLocally" in recognition)) throw new Error("Local recognition unavailable");
    recognition.lang = lang;
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.processLocally = true;
    if (recognition.processLocally !== true) throw new Error("Local recognition unavailable");
  } catch {
    callbacks.onStopped("error");
    return { abort() {}, stop() {} };
  }
  const deadline = Date.now() + durationCapMs;
  const remaining = () => Math.max(0, deadline - Date.now());
  let stale = false;
  let stopping = false;
  let shutdown: ReturnType<typeof setTimeout> | null = null;
  const abortUnresponsive = () => {
    if (shutdown) clearTimeout(shutdown);
    shutdown = null;
    try { recognition.abort(); } catch { /* already closed */ }
  };
  let capTimer: ReturnType<typeof setTimeout> | null = null;

  const finish = () => {
    stale = true;
    if (capTimer) {
      clearTimeout(capTimer);
      capTimer = null;
    }
  };

  const forceEnd = () => {
    if (stale) return;
    finish();
    try { recognition.abort(); } catch { /* already closed */ }
    callbacks.onStopped("error");
  };

  recognition.onresult = (event) => {
    if (stale) return;
    if (!remaining()) { forceEnd(); return; }
    let finalText = "";
    let partialText = "";
    const start = event.resultIndex ?? 0;
    for (let i = start; i < event.results.length; i++) {
      const result = event.results[i];
      if (!result) continue;
      const transcript = result[0]?.transcript ?? "";
      if (result.isFinal) finalText += transcript;
      else partialText += transcript;
    }
    if (partialText && callbacks.onPartial) callbacks.onPartial(partialText);
    if (finalText) {
      finish();
      shutdown = setTimeout(abortUnresponsive, Math.min(500, remaining()));
      try { recognition.stop(); } catch { abortUnresponsive(); }
      callbacks.onFinal(finalText);
    }
  };
  recognition.onerror = (event) => {
    if (stale) return;
    finish();
    callbacks.onStopped(event.error === "no-speech" ? "no-speech" : "error");
  };
  recognition.onend = () => {
    if (shutdown) clearTimeout(shutdown);
    shutdown = null;
    if (stale) return;
    finish();
    callbacks.onStopped("no-speech");
  };

  try {
    recognition.start();
  } catch {
    finish();
    callbacks.onStopped("error");
    return { abort() {}, stop() {} };
  }

  /** Manual Stop only: ask the engine to end gracefully, giving a captured final phrase a short grace period before giving up. */
  const requestStop = () => {
    if (stale || stopping) return;
    stopping = true;
    if (capTimer) {
      clearTimeout(capTimer);
      capTimer = null;
    }
    callbacks.onCaptureEnd?.();
    capTimer = setTimeout(forceEnd, Math.min(1000, remaining()));
    try {
      recognition.stop();
    } catch {
      forceEnd();
    }
  };

  if (!stale) capTimer = setTimeout(() => {
    if (stale) return;
    callbacks.onCaptureEnd?.();
    forceEnd();
  }, remaining());

  return {
    abort() {
      if (stale) return;
      finish();
      try {
        recognition.abort();
      } catch {
        /* already stopping */
      }
    },
    stop() {
      requestStop();
    }
  };
}

export function stopAllTracks(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      /* already stopped */
    }
  }
}

export type MediaPermissionOutcome =
  | { kind: "granted"; stream: MediaStream }
  | { kind: "denied" }
  | { kind: "unavailable" }
  | { kind: "timeout" };

/**
 * Explicit mic consent, bounded so an unattended OS prompt cannot hold the UI
 * open forever. A grant that arrives after the timeout is stopped immediately
 * and never reaches the caller; a late rejection is ignored either way.
 */
export async function requestMicrophoneConsent(
  mediaDevices: Pick<MediaDevices, "getUserMedia"> | undefined,
  timeoutMs: number = LOCAL_TRANSCRIPT_PERMISSION_TIMEOUT_MS
): Promise<MediaPermissionOutcome> {
  if (!mediaDevices || typeof mediaDevices.getUserMedia !== "function") return { kind: "unavailable" };
  let call: Promise<MediaStream>;
  try {
    call = mediaDevices.getUserMedia({ audio: true });
  } catch {
    return { kind: "unavailable" };
  }
  const outcome = await withBudget(call, timeoutMs);
  if (outcome.settled === "timeout") {
    call.then(stopAllTracks, () => { /* a late rejection needs no cleanup */ });
    return { kind: "timeout" };
  }
  if (outcome.settled === "rejected") {
    const name = (outcome.reason as { name?: string } | null | undefined)?.name;
    return { kind: name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError" ? "denied" : "unavailable" };
  }
  return { kind: "granted", stream: outcome.value };
}
