"use client";

import { useState } from "react";
import { Check, Mail, MessageCircle, Megaphone, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";

type Level = "draft" | "approve" | "auto";

const levels: { id: Level; label: string; summary: string }[] = [
  { id: "draft", label: "Draft only", summary: "Review drafts at your own pace. No automatic delivery." },
  { id: "approve", label: "Approve first", summary: "Review each item before taking action. Approval alone does not confirm delivery." },
  { id: "auto", label: "Auto within rules", summary: "The owner approves the rules in advance. Eligible social posts can publish without another approval. Booking email and social comment replies stay simulated." }
];

type Example = {
  icon: ReactNode;
  channel: string;
  scenario: string;
  outcomes: Record<Level, { status: string; body: string }>;
  hold: string;
};

const examples: Example[] = [
  {
    icon: <Mail className="h-5 w-5 text-[var(--accent)]" aria-hidden />,
    channel: "Booking email replies",
    scenario: "A venue writes: “Do you have the first Saturday in June open?”",
    outcomes: {
      draft: { status: "Draft saved", body: "Check your calendar before offering a date. This sample reply stays in drafts." },
      approve: { status: "Waiting for your tap", body: "Review the practice reply in Approvals. The booking agent cannot email the venue." },
      auto: { status: "Simulated reply", body: "Preview the suggested response and check availability. No live email goes out." }
    },
    hold: "An enabled booking agent can create, confirm or release holds in your band calendar. It has a separate kill switch."
  },
  {
    icon: <Megaphone className="h-5 w-5 text-[var(--accent)]" aria-hidden />,
    channel: "Social posts",
    scenario: "Friday’s show poster is ready for your connected social pages.",
    outcomes: {
      draft: { status: "Draft saved", body: "Duder writes a caption for each platform in your band’s voice and saves them as drafts." },
      approve: { status: "Waiting for your tap", body: "Review the caption. Check that your connected account supports live publishing. Check each account in Social after approval." },
      auto: { status: "Eligible for publishing", body: "This post fits the daily limit and falls outside quiet hours. Check each account in Social for the result." }
    },
    hold: "Pause channels to stop new automatic posts."
  },
  {
    icon: <MessageCircle className="h-5 w-5 text-[var(--accent)]" aria-hidden />,
    channel: "Social replies",
    scenario: "A fan comments: “Great show last night! When are you back?”",
    outcomes: {
      draft: { status: "Draft saved", body: "Review a sample thank-you. Add a date only after your next show is confirmed." },
      approve: { status: "Waiting for your tap", body: "Review the sample reply in your inbox. Approval does not publish a comment." },
      auto: { status: "Simulated reply", body: "Preview a thank-you. The comment stays unpublished." }
    },
    hold: "Spam, trolls, complaints, and booking asks still wait for you."
  }
];

const guardrails = [
  "Confidence scoring against your minimum",
  "Daily caps and quiet hours for automatic actions",
  "Opt-out checks for outreach",
  "Money, contract, and dispute holds",
  "Activity log for automation decisions",
  "Pause automatic posts and replies"
];

export function AutomationDialShowcase() {
  const [level, setLevel] = useState<Level>("approve");
  const active = levels.find((row) => row.id === level) ?? levels[1]!;

  return (
    <section id="automation-dial" aria-labelledby="automation-dial-title" className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:py-20">
      <span className="sb-kicker">Controlled Automation</span>
      <h2 id="automation-dial-title" className="mt-2 text-2xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-3xl">
        Try your automation settings
      </h2>
      <p className="mt-3 max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)] sm:text-base">
        This is an example. Nothing here sends or publishes. Booking email and social comment replies are simulated. Social posts need a connected account with live publishing enabled for your band.
      </p>

      <div className="mt-8 rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-4 shadow-[var(--shadow-md)] sm:p-6">
        <div role="group" aria-label="Automation level" className="grid grid-cols-3 gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-0)] p-1">
          {levels.map((row) => {
            const selected = row.id === level;
            return (
              <button
                key={row.id}
                type="button"
                aria-pressed={selected}
                onClick={() => setLevel(row.id)}
                className={[
                  "min-h-11 rounded-lg px-2 py-2 text-xs font-semibold leading-tight transition-colors sm:text-sm",
                  selected ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--text-secondary)] hover:bg-[var(--surface-2)]"
                ].join(" ")}
              >
                {row.label}
              </button>
            );
          })}
        </div>
        <p className="mt-4 text-sm font-medium text-[var(--text-primary)]" aria-live="polite">
          {active.label}: <span className="font-normal text-[var(--text-secondary)]">{active.summary}</span>
        </p>

        <ul className="mt-6 grid gap-4 lg:grid-cols-3">
          {examples.map((example) => {
            const outcome = example.outcomes[level];
            return (
              <li key={example.channel} className="flex min-w-0 flex-col rounded-lg border border-[var(--border)] bg-[var(--surface-0)] p-4">
                <div className="flex items-center gap-2">
                  {example.icon}
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">{example.channel}</h3>
                </div>
                <p className="mt-3 text-sm italic text-[var(--text-muted)]">{example.scenario}</p>
                <span
                  className={[
                    "mt-4 inline-flex w-fit items-center rounded-md border px-2 py-0.5 text-xs font-semibold",
                    level === "auto"
                      ? "border-cyan-500/25 bg-[var(--accent-muted)] text-[var(--accent)]"
                      : "border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-secondary)]"
                  ].join(" ")}
                >
                  {outcome.status}
                </span>
                <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">{outcome.body}</p>
                <p className="mt-auto flex items-start gap-2 pt-4 text-xs text-[var(--text-muted)]">
                  <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden />
                  {example.hold}
                </p>
              </li>
            );
          })}
        </ul>

        <div className="mt-6 border-t border-[var(--border)] pt-5">
          <p className="text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">What keeps automatic actions in check</p>
          <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {guardrails.map((item) => (
              <li key={item} className="flex items-start gap-2 text-sm text-[var(--text-secondary)]">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden />
                {item}
              </li>
            ))}
          </ul>
          <p className="mt-4 text-sm leading-relaxed text-[var(--text-secondary)]">
            Preview smart follow-up timing with your band’s spacing. Replies, bounces and opt-outs stop the sequence.
            Show-day readiness previews flag missing advance packets, setlists and load-in times at 7 days, 24 hours and 4 hours out.
          </p>
        </div>
      </div>
    </section>
  );
}
