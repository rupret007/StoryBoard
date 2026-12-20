"use client";

import { useState, useRef, useCallback } from "react";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "/api";

type Props = {
  compact?: boolean;
  source?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
};

export function WaitlistInlineForm({ compact, source, utmSource, utmMedium, utmCampaign }: Props) {
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<"idle" | "submitting" | "success" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const [answerToken, setAnswerToken] = useState<string | null>(null);
  const renderedAt = useRef(Date.now());
  const honeypotRef = useRef<HTMLInputElement>(null);

  const handleSubmit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (status === "submitting") return;
    setStatus("submitting");
    setErrorMsg("");

    try {
      const res = await fetch(`${API_BASE}/public/waitlist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          email: email.trim(),
          website: honeypotRef.current?.value || "",
          renderedAt: renderedAt.current,
          source: source || undefined,
          utmSource: utmSource || undefined,
          utmMedium: utmMedium || undefined,
          utmCampaign: utmCampaign || undefined
        })
      });

      if (res.ok || res.status === 202) {
        const data = await res.json();
        setAnswerToken(data.answerToken ?? null);
        setStatus("success");
      } else {
        const text = await res.text();
        let msg = "Something went wrong. Try again.";
        try {
          const parsed = JSON.parse(text);
          if (parsed.message) msg = parsed.message;
        } catch { /* use default */ }
        setErrorMsg(msg);
        setStatus("error");
      }
    } catch {
      setErrorMsg("Could not reach the server. Try again.");
      setStatus("error");
    }
  }, [email, status, source, utmSource, utmMedium, utmCampaign]);

  if (status === "success") {
    return (
      <div aria-live="polite">
        {!compact && <SuccessState answerToken={answerToken} />}
        {compact && (
          <p className="text-sm text-[var(--success)]">
            You&apos;re on the list. We&apos;ll reach out when your band can get in.
          </p>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className={compact ? "" : "mt-6"}>
      <div className={compact ? "flex gap-2" : "flex flex-col gap-3 sm:flex-row sm:gap-2"}>
        <label htmlFor={compact ? "waitlist-email-compact" : "waitlist-email"} className="sr-only">Email</label>
        <input
          id={compact ? "waitlist-email-compact" : "waitlist-email"}
          type="email"
          required
          placeholder="your@email.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="sb-input flex-1"
          autoComplete="email"
        />
        {/* Honeypot — hidden from humans */}
        <input
          ref={honeypotRef}
          type="text"
          name="website"
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
          className="absolute -left-[9999px] h-0 w-0 opacity-0"
        />
        <button
          type="submit"
          disabled={status === "submitting"}
          className={compact ? "sb-btn-primary whitespace-nowrap" : "sb-btn-primary whitespace-nowrap sm:w-auto"}
        >
          {status === "submitting" ? "Joining..." : "Join the waitlist"}
        </button>
      </div>
      {errorMsg && (
        <p role="alert" className="mt-2 text-sm text-[var(--danger)]">{errorMsg}</p>
      )}
      {!compact && (
        <p className="mt-3 text-xs text-[var(--text-muted)]">
          We&apos;ll only email you about BandDuder. No spam.
        </p>
      )}
    </form>
  );
}

function SuccessState({ answerToken }: { answerToken: string | null }) {
  return (
    <div className="mt-6 rounded-xl border border-[var(--border)] bg-[var(--surface-1)] px-6 py-5">
      <h3 className="text-lg font-semibold text-[var(--text-primary)]">You&apos;re on the list.</h3>
      <p className="mt-2 text-sm text-[var(--text-secondary)]">
        We&apos;ll reach out when your band can get in.
      </p>
      {answerToken && <QualificationFlow answerToken={answerToken} />}
    </div>
  );
}

function QualificationFlow({ answerToken }: { answerToken: string }) {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState({
    bandName: "",
    bandType: "",
    biggestPain: "",
    booksShows: "",
    paysForTools: "",
    interviewOptIn: false
  });
  const [submitted, setSubmitted] = useState(false);

  const update = (key: string, value: string | boolean) =>
    setAnswers((prev) => ({ ...prev, [key]: value }));

  const submitAnswers = async () => {
    try {
      await fetch(`${API_BASE}/public/waitlist/answers`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ answerToken, ...answers })
      });
    } catch { /* silent */ }
    setSubmitted(true);
  };

  if (submitted) {
    return (
      <p className="mt-4 text-sm text-[var(--text-secondary)]">
        Thanks for the details. That helps us prioritize.
      </p>
    );
  }

  const questions = [
    <div key="bandName">
      <label htmlFor="q-band-name" className="sb-label mb-2">Band name (optional)</label>
      <input
        id="q-band-name"
        type="text"
        placeholder="Your band"
        maxLength={200}
        value={answers.bandName}
        onChange={(e) => update("bandName", e.target.value)}
        className="sb-input"
      />
    </div>,
    <div key="bandType">
      <label htmlFor="q-band-type" className="sb-label mb-2">What kind of band?</label>
      <select
        id="q-band-type"
        value={answers.bandType}
        onChange={(e) => update("bandType", e.target.value)}
        className="sb-select"
      >
        <option value="">Choose one</option>
        <option value="cover">Cover band</option>
        <option value="original">Original band</option>
        <option value="tribute">Tribute band</option>
        <option value="solo-duo">Solo or duo</option>
        <option value="booking-manager">Booking manager</option>
        <option value="other">Other</option>
      </select>
    </div>,
    <div key="biggestPain">
      <label htmlFor="q-pain" className="sb-label mb-2">What eats the most time?</label>
      <select
        id="q-pain"
        value={answers.biggestPain}
        onChange={(e) => update("biggestPain", e.target.value)}
        className="sb-select"
      >
        <option value="">Choose one</option>
        <option value="getting_venues_to_reply">Getting venues to reply</option>
        <option value="keeping_track_of_followups">Keeping track of follow-ups</option>
        <option value="show_day_details">Show day details</option>
        <option value="scheduling_rehearsals_members">Scheduling rehearsals and members</option>
        <option value="social_media_posts">Social media posts</option>
        <option value="tracking_money_from_shows">Tracking money from shows</option>
        <option value="too_many_apps_spreadsheets">Too many apps and spreadsheets</option>
      </select>
    </div>,
    <div key="booksShows">
      <label htmlFor="q-books" className="sb-label mb-2">Do you book the band&apos;s shows?</label>
      <select
        id="q-books"
        value={answers.booksShows}
        onChange={(e) => update("booksShows", e.target.value)}
        className="sb-select"
      >
        <option value="">Choose one</option>
        <option value="yes">Yes</option>
        <option value="sometimes">Sometimes</option>
        <option value="no">No</option>
      </select>
    </div>,
    <div key="paysForTools">
      <label htmlFor="q-pays" className="sb-label mb-2">Do you already pay for band or music tools?</label>
      <select
        id="q-pays"
        value={answers.paysForTools}
        onChange={(e) => update("paysForTools", e.target.value)}
        className="sb-select"
      >
        <option value="">Choose one</option>
        <option value="yes">Yes</option>
        <option value="no">No</option>
        <option value="mix">A mix of free and paid</option>
      </select>
      <label className="mt-4 flex min-h-11 items-center gap-3 text-sm text-[var(--text-secondary)]">
        <input
          type="checkbox"
          checked={answers.interviewOptIn}
          onChange={(e) => update("interviewOptIn", e.target.checked)}
          className="h-5 w-5 rounded border-[var(--control-border)] bg-[var(--surface-0)]"
        />
        I&apos;d do a quick 15-minute call to help shape BandDuder
      </label>
    </div>
  ];

  return (
    <div className="mt-6">
      <p className="mb-4 text-xs text-[var(--text-muted)]">
        A few quick questions to help us prioritize (all optional):
      </p>
      {questions[step]}
      <div className="mt-4 flex gap-2">
        {step < questions.length - 1 ? (
          <button
            type="button"
            onClick={() => setStep((s) => s + 1)}
            className="sb-btn-secondary text-sm"
          >
            Next
          </button>
        ) : (
          <button
            type="button"
            onClick={submitAnswers}
            className="sb-btn-primary text-sm"
          >
            Done
          </button>
        )}
        {step > 0 && (
          <button
            type="button"
            onClick={() => setStep((s) => s - 1)}
            className="sb-btn-ghost text-sm"
          >
            Back
          </button>
        )}
        <button
          type="button"
          onClick={submitAnswers}
          className="sb-btn-ghost ml-auto text-sm"
        >
          Skip
        </button>
      </div>
    </div>
  );
}
