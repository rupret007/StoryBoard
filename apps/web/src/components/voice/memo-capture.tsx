"use client";

import { Loader2, Mic, Square, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
  checkLocalSpeechSupport,
  getSpeechRecognitionCtor,
  requestMicrophoneConsent,
  startLocalTranscript,
  stopAllTracks,
  LOCAL_TRANSCRIPT_DURATION_CAP_MS,
  LOCAL_TRANSCRIPT_PERMISSION_TIMEOUT_MS,
  LOCAL_TRANSCRIPT_PREFLIGHT_TIMEOUT_MS,
  type LocalTranscriptHandle,
  type SpeechRecognitionScope
} from "@/components/voice/local-transcript";

const PREFLIGHT_LANG = "en-US";
/** Matches the Ask question limit (`maxLength={400}` in ask-storyboard-panel.tsx / `askStoryBoardSchema`) so a memo can never arrive at Ask over the server's own limit. */
const MEMO_MAX_LENGTH = 400;

type Status = "idle" | "checking" | "requesting" | "listening" | "blocked";

type BlockedReason =
  | "unsupported"
  | "downloadable"
  | "downloading"
  | "preflight_unknown"
  | "preflight_error"
  | "denied"
  | "mic_unavailable"
  | "permission_timeout"
  | "recognition_error"
  | "no_speech";

const BLOCKED_COPY: Record<BlockedReason, string> = {
  unsupported: "This browser does not support on-device speech recognition. Type your memo below instead.",
  downloadable: "This browser can add local speech support, but BandDuder never installs it automatically. Type your memo below instead.",
  downloading: "Local speech support is still installing on this device. Type your memo below instead.",
  preflight_unknown: "Could not confirm on-device speech support in time. Type your memo below instead.",
  preflight_error: "On-device speech support could not be checked. Type your memo below instead.",
  denied: "Microphone access was not granted. Type your memo below instead.",
  mic_unavailable: "No microphone is available on this device. Type your memo below instead.",
  permission_timeout: "The microphone request timed out. Type your memo below instead.",
  recognition_error: "The recording stopped unexpectedly. Type your memo below instead.",
  no_speech: "No speech was captured. Type your memo below, or try the mic again."
};

function speechScope(): SpeechRecognitionScope {
  return typeof window === "undefined" ? {} : (window as unknown as SpeechRecognitionScope);
}

/**
 * A short rehearsal memo, captured by local on-device speech or typed by
 * hand, previewed inside the existing draft-only Ask path. Recording never
 * uploads audio: the engine's own local transcript text is the only output,
 * and every exit (cancel, tab hidden, unmount, band switch, or a stale
 * capability result) stops every acquired media track and aborts any
 * in-progress recognition. Nothing here can approve or send anything;
 * "Use this" only hands reviewed text to the Ask flow already gated by a
 * person's separate confirmation.
 */
export function MemoCapture({
  artistId,
  disabled,
  onUseTranscript
}: {
  artistId: string;
  disabled?: boolean;
  onUseTranscript: (text: string) => void;
}) {
  const [status, setStatus] = useState<Status>("idle");
  const [blockedReason, setBlockedReason] = useState<BlockedReason | null>(null);
  const [partial, setPartial] = useState("");
  const [text, setText] = useState("");
  const sessionRef = useRef(0);
  const partialRef = useRef("");
  const streamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<LocalTranscriptHandle | null>(null);
  /** True once the person edits the textarea while a capture is in flight; a dictation result must not clobber a deliberate manual edit. */
  const editedDuringCaptureRef = useRef(false);
  const textareaId = useId();

  function stopEverything() {
    sessionRef.current += 1;
    recognitionRef.current?.abort();
    recognitionRef.current = null;
    stopAllTracks(streamRef.current);
    streamRef.current = null;
  }

  function reset() {
    stopEverything();
    partialRef.current = "";
    editedDuringCaptureRef.current = false;
    setStatus("idle");
    setBlockedReason(null);
    setPartial("");
  }

  // A new band clears any in-progress capture and draft text; this component
  // is also remounted by key={artistId} in its current callers, which alone
  // guarantees this, but the reset stays here as a direct, provable guard.
  useEffect(() => {
    reset();
    setText("");
  }, [artistId]);

  useEffect(() => {
    function onVisibilityChange() {
      if (document.hidden) reset();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      stopEverything();
    };
  }, []);

  async function startCapture() {
    if (disabled || (status !== "idle" && status !== "blocked")) return;
    const mySession = ++sessionRef.current;
    setBlockedReason(null);
    setPartial("");
    partialRef.current = "";
    editedDuringCaptureRef.current = false;
    setStatus("checking");
    const scope = speechScope();
    const Ctor = getSpeechRecognitionCtor(scope);
    const availability = await checkLocalSpeechSupport(Ctor, PREFLIGHT_LANG, LOCAL_TRANSCRIPT_PREFLIGHT_TIMEOUT_MS);
    if (sessionRef.current !== mySession) return;
    if (!Ctor || availability !== "available") {
      setStatus("blocked");
      setBlockedReason(
        !Ctor ? "unsupported"
          : availability === "downloadable" ? "downloadable"
          : availability === "downloading" ? "downloading"
          : availability === "unknown" ? "preflight_unknown"
          : availability === "error" ? "preflight_error"
          : "unsupported"
      );
      return;
    }
    setStatus("requesting");
    const permission = await requestMicrophoneConsent(
      typeof navigator === "undefined" ? undefined : navigator.mediaDevices,
      LOCAL_TRANSCRIPT_PERMISSION_TIMEOUT_MS
    );
    if (sessionRef.current !== mySession) {
      if (permission.kind === "granted") stopAllTracks(permission.stream);
      return;
    }
    if (permission.kind !== "granted") {
      setStatus("blocked");
      setBlockedReason(
        permission.kind === "denied" ? "denied" : permission.kind === "timeout" ? "permission_timeout" : "mic_unavailable"
      );
      return;
    }
    streamRef.current = permission.stream;
    setStatus("listening");
    recognitionRef.current = startLocalTranscript(
      Ctor,
      PREFLIGHT_LANG,
      {
        onCaptureEnd: () => {
          if (sessionRef.current !== mySession) return;
          stopAllTracks(streamRef.current);
          streamRef.current = null;
        },
        onPartial: (value) => {
          if (sessionRef.current !== mySession) return;
          partialRef.current = value;
          setPartial(value);
        },
        onFinal: (value) => {
          if (sessionRef.current !== mySession) return;
          stopAllTracks(streamRef.current);
          streamRef.current = null;
          recognitionRef.current = null;
          partialRef.current = "";
          setStatus("idle");
          setPartial("");
          // A deliberate edit made while listening wins; dictation never overwrites it.
          if (!editedDuringCaptureRef.current) setText(value.trim());
        },
        onStopped: (reason) => {
          if (sessionRef.current !== mySession) return;
          stopAllTracks(streamRef.current);
          streamRef.current = null;
          recognitionRef.current = null;
          const captured = partialRef.current.trim();
          partialRef.current = "";
          if (captured) {
            setStatus("idle");
            setPartial("");
            if (!editedDuringCaptureRef.current) setText(captured);
            return;
          }
          setStatus("blocked");
          setPartial("");
          setBlockedReason(reason === "error" ? "recognition_error" : "no_speech");
        }
      },
      LOCAL_TRANSCRIPT_DURATION_CAP_MS
    );
  }

  /** Deliberately finishing a memo: ends listening gracefully so speech already captured survives for review, unlike Cancel. */
  function stopCapture() {
    recognitionRef.current?.stop();
  }

  function cancelCapture() {
    reset();
  }

  const tooLong = text.length > MEMO_MAX_LENGTH;

  function useThis() {
    const value = text.trim();
    if (!value || tooLong) return;
    onUseTranscript(value);
    setText("");
  }

  const listening = status === "listening";
  const busy = status === "checking" || status === "requesting";
  const cancellable = busy || listening;

  const statusCopy =
    status === "checking" ? "Checking on-device speech support…"
      : status === "requesting" ? "Requesting microphone access…"
      : status === "listening" ? `Listening (stops automatically at ${Math.round(LOCAL_TRANSCRIPT_DURATION_CAP_MS / 1000)}s)…`
      : status === "blocked" && blockedReason ? BLOCKED_COPY[blockedReason]
      : "Local speech only. Your voice is never uploaded.";

  return (
    <div className="space-y-2" data-testid="memo-capture">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="sb-btn-secondary min-h-11 min-w-11"
          aria-pressed={listening}
          aria-label={listening ? "Stop recording" : "Record a memo"}
          disabled={(!listening && disabled) || busy}
          onClick={() => { if (listening) stopCapture(); else void startCapture(); }}
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : listening ? <Square className="h-4 w-4" aria-hidden /> : <Mic className="h-4 w-4" aria-hidden />}
        </button>
        {cancellable ? (
          <button type="button" className="sb-btn-ghost min-h-11 min-w-11" aria-label="Cancel recording" onClick={cancelCapture}>
            <X className="h-4 w-4" aria-hidden />
          </button>
        ) : null}
        <p className="min-w-0 flex-1 wrap-anywhere text-xs text-[var(--text-secondary)]" role="status" aria-live="polite">
          {statusCopy}
        </p>
      </div>
      {listening && partial ? (
        <p className="wrap-anywhere text-sm text-[var(--text-secondary)]" role="status" aria-live="polite" data-testid="memo-partial-transcript">
          {partial}
        </p>
      ) : null}
      {tooLong ? <p role="alert">Shorten your memo to 400 characters before using it. You have {text.length}.</p> : null}
      <label htmlFor={textareaId} className="sb-label block">Memo</label>
      <textarea
        id={textareaId}
        className="sb-input min-h-11 w-full resize-y"
        rows={3}
        maxLength={MEMO_MAX_LENGTH}
        value={text}
        disabled={disabled}
        placeholder="Type your memo, or tap the mic to dictate."
        onChange={(event) => {
          // Listening (or the capture callbacks still settling) while the person types: their edit wins.
          if (listening || busy) editedDuringCaptureRef.current = true;
          setText(event.target.value);
        }}
      />
      <p id={`${textareaId}-use-this-hint`} className="text-xs text-[var(--text-secondary)]">
        BandDuder gets the text only when you tap Use this. Audio stays on this device.
      </p>
      <button
        type="button"
        className="sb-btn-primary min-h-11"
        aria-describedby={`${textareaId}-use-this-hint`}
        disabled={disabled || !text.trim() || cancellable || tooLong}
        onClick={useThis}
      >
        Use this
      </button>
    </div>
  );
}
