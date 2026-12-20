"use client";

import { useEffect, useState } from "react";
import { PLAN_COMPARISON_ROWS, PLAN_TIERS, type BandPlan, type BillingStatusResponse, type PlanUsage } from "@storyboard/shared";
import { apiFetch } from "@/lib/api";

const labels = {
  managerCalls: "Duder AI calls",
  captionCalls: "Social caption calls",
  totalTokens: "Total AI tokens",
  outputTokens: "Output tokens"
};

function Meter({ plan, meter }: { plan: BandPlan; meter: keyof PlanUsage }) {
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-semibold">{labels[meter]}</h4>
      {(["today", "month"] as const).map((period) => {
        const used = plan.usage[period][meter];
        const limit = plan.limits[meter][period === "today" ? "daily" : "monthly"];
        const count = `${used.toLocaleString()} of ${limit.toLocaleString()} ${period === "today" ? "today" : "this month"}`;
        return (
          <label key={period} className="block text-sm tabular-nums text-[var(--text-secondary)]">
            <span className="sr-only">{labels[meter]} </span>{count}
            <progress className="mt-1 block h-2 w-full accent-[var(--accent)]" max={limit || 1} value={Math.min(used, limit)} aria-valuetext={count} />
          </label>
        );
      })}
    </div>
  );
}

export function PlanUsageCard({ artistId, isOwner, result }: { artistId: string; isOwner: boolean; result: string | undefined }) {
  const [billing, setBilling] = useState<BillingStatusResponse | null>(null);
  const [polls, setPolls] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sessionError, setSessionError] = useState(false);
  const confirming = result === "success" && polls < 12 && billing?.artistId === artistId && billing.stripeConfigured && billing.billingStatus === "waitlist_beta";
  const banner = result === "success" ? (confirming || !billing
    ? "Checkout complete. Your plan updates when Stripe confirms your subscription."
    : "Checkout complete. Your Pro subscription is confirmed.")
    : result === "canceled" ? "Checkout canceled. Your plan hasn’t changed." : null;

  async function openBilling() {
    if (!billing || !isOwner || busy) return;
    setBusy(true);
    setSessionError(false);
    try {
      const path = billing.tier === "FREE" ? "/billing/checkout" : "/billing/portal";
      const { url } = await apiFetch<{ url: string }>(path, { artistId, method: "POST" });
      window.location.assign(url);
    } catch {
      setSessionError(true);
      setBusy(false);
    }
  }

  const [plan, setPlan] = useState<BandPlan | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // After returning from Checkout, re-check billing for up to a minute while Stripe confirms the subscription.
  useEffect(() => {
    if (result !== "success" || polls >= 12) return;
    if (billing && billing.billingStatus !== "waitlist_beta") return;
    const timer = setTimeout(() => { setPolls(polls + 1); setAttempt(attempt + 1); }, 5000);
    return () => clearTimeout(timer);
  }, [result, polls, billing, attempt]);

  useEffect(() => {
    const controller = new AbortController();
    const options = { artistId, cache: "no-store", signal: controller.signal } as const;
    Promise.all([apiFetch<BandPlan>("/plan", options), apiFetch<BillingStatusResponse>("/billing/status", options)])
      .then(([usage, status]) => {
        if (controller.signal.aborted) return;
        if (usage.artistId !== artistId || status.artistId !== artistId) throw new Error("Band changed");
        setPlan(usage);
        setBilling(status);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [artistId, attempt]);

  return (
    <section aria-labelledby="plan-title" className="space-y-4 rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-4 text-[var(--text-primary)] sm:p-6">
      {banner && !dismissed && <div role="status" className="rounded-lg bg-[var(--surface-2)] p-3 text-sm">
        {banner}
        <button className="block min-h-11 min-w-11 font-semibold text-[var(--accent)]" onClick={() => {
          setDismissed(true);
          const url = new URL(window.location.href);
          url.searchParams.delete("billing");
          window.history.replaceState(window.history.state, "", url);
        }}>Dismiss</button>
      </div>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="plan-title" className="text-lg font-semibold">Plan and usage</h2>
        {plan?.artistId === artistId && (
          <span className="rounded-full border border-[var(--border)] px-3 py-1 text-sm font-semibold text-[var(--accent)]">
            {plan.tier === "PRO" ? "Pro" : "Free"}
          </span>
        )}
      </div>
      {billing?.artistId === artistId && <div className="space-y-3 text-sm">
        <p>{billing.statusMessage}</p>
        {billing.cancelAtPeriodEnd && <p>Pro ends {billing.currentPeriodEnd
          ? "on " + new Date(billing.currentPeriodEnd).toLocaleDateString()
          : "at the end of this billing period"}. Your band will return to Free.</p>}
        <p className="text-[var(--text-secondary)]">Free includes unlimited shows and setlists. Pro adds automation, team roles and settlement splits for $10/month.</p>
        {!isOwner && <p>Only a band owner can change billing.</p>}
        {(billing.tier === "FREE" || billing.portalAvailable) &&
          <button className="sb-btn-primary min-h-11 w-full disabled:opacity-60" disabled={!isOwner || busy ||
            (billing.tier === "FREE" ? !billing.checkoutAvailable || confirming : !billing.portalAvailable)} onClick={openBilling}>
            {busy ? "Opening Stripe…" : confirming && billing.tier === "FREE" ? "Confirming your subscription…"
              : billing.tier === "FREE" ? "Upgrade to Pro ($" + PLAN_TIERS.PRO.monthlyPriceCents / 100 + "/mo)" : "Manage billing"}
          </button>}
        {sessionError && <p role="alert">We couldn’t open Stripe. Refresh and try again.</p>}
      </div>}
      {failed ? (
        <div role="alert">
          <p>We could not load usage.</p>
          <button className="sb-btn-secondary mt-2 min-h-11" onClick={() => { setFailed(false); setAttempt(attempt + 1); }}>Try again</button>
        </div>
      ) : plan?.artistId === artistId ? (
        <PlanDetails plan={plan} />
      ) : <p role="status">Loading usage…</p>}
    </section>
  );
}

function PlanDetails({ plan }: { plan: BandPlan }) {
  const ratios = (Object.keys(labels) as (keyof PlanUsage)[]).flatMap((key) => [
    plan.limits[key].daily ? plan.usage.today[key] / plan.limits[key].daily : 1,
    plan.limits[key].monthly ? plan.usage.month[key] / plan.limits[key].monthly : 1
  ]);
  const peak = Math.max(...ratios);
  return (
    <>
      <details className="border-t border-[var(--border)]">
        <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-[var(--accent)]">Compare plans</summary>
        <table className="w-full table-fixed wrap-anywhere text-left text-sm">
          <thead><tr><th className="w-1/2 py-2">Feature</th><th>Free</th><th>Pro</th></tr></thead>
          <tbody>
            {PLAN_COMPARISON_ROWS.map(([label, free, pro]) => (
              <tr key={label} className="border-t border-[var(--border)] text-[var(--text-secondary)]">
                <th scope="row" className="py-2 pr-2 font-normal">{label}</th><td>{free}</td><td>{pro}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      <div className="grid gap-5 sm:grid-cols-2">
        <Meter plan={plan} meter="managerCalls" />
        <Meter plan={plan} meter="captionCalls" />
      </div>
      <p className="text-sm text-[var(--text-secondary)]">One request can use more than one call.</p>
      {peak >= 0.8 && <p role="status" className="text-sm font-medium">
        {peak >= 1 ? "Your band reached an AI limit. You can still write and approve drafts." : "Your band has used at least 80% of an AI allowance."}
      </p>}
      <details>
        <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-[var(--accent)]">Usage details</summary>
        <div className="grid gap-5 sm:grid-cols-2">
          <Meter plan={plan} meter="totalTokens" />
          <Meter plan={plan} meter="outputTokens" />
        </div>
        <p className="mt-3 text-sm text-[var(--text-secondary)]">Daily counts reset at midnight UTC. Monthly counts reset on the first day of each month at midnight UTC.</p>
      </details>
      <h3 className="font-semibold">Included in your plan</h3>
      <ul className="list-disc space-y-1 pl-5 text-sm text-[var(--text-secondary)]">
        {PLAN_TIERS[plan.tier].highlights.map((item) => <li key={item}>{item}</li>)}
      </ul>
      <p className="text-sm">Automation starts on Approve first. Owners can change it per channel.</p>
    </>
  );
}
