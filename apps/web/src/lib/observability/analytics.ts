/**
 * The web app's only way to send product analytics. Every payload goes through
 * the typed builder in `@storyboard/shared`.
 *
 * This module never imports posthog-js. `client.ts` binds it as the transport,
 * and only when NEXT_PUBLIC_POSTHOG_KEY is set.
 */
import { buildAnalyticsEvent, isAnalyticsId, type AnalyticsEventName, type AnalyticsProps } from "@storyboard/shared";

export type AnalyticsTransport = {
  capture: (event: string, properties: Record<string, string | number | boolean>) => void;
  identify: (userId: string) => void;
  reset: () => void;
};

type Identity = { userId: string; isDemo: boolean };
type Pending = { name: AnalyticsEventName; props: Record<string, unknown> };

/** Page effects can run before PostHog has loaded or the user is known. */
const PENDING_MAX = 20;

let transport: AnalyticsTransport | null = null;
let identity: Identity | null = null;
let identifiedUserId: string | null = null;
let pending: Pending[] = [];

function configured() {
  try {
    return typeof window !== "undefined" && Boolean(process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim());
  } catch {
    return false;
  }
}

function active() {
  return transport !== null || configured();
}

function deliver(name: AnalyticsEventName, props: Record<string, unknown>) {
  if (!transport || !identity) return;
  const built = buildAnalyticsEvent(name, { ...props, is_demo: identity.isDemo } as AnalyticsProps<AnalyticsEventName>);
  if (built) transport.capture(built.event, built.properties);
}

function apply() {
  if (!transport || !identity) return;
  try {
    if (identifiedUserId !== identity.userId) {
      // The internal id only. No person properties, ever.
      transport.identify(identity.userId);
      identifiedUserId = identity.userId;
    }
    for (const event of pending.splice(0)) deliver(event.name, event.props);
  } catch {
    // Analytics must never break the page.
  }
}

export function bindAnalyticsTransport(next: AnalyticsTransport | null) {
  transport = next;
  identifiedUserId = null;
  apply();
}

/** Records one catalog event. A no-op without a key. */
export function track<N extends AnalyticsEventName>(name: N, props: Omit<AnalyticsProps<N>, "is_demo">) {
  if (!active()) return;
  if (!transport || !identity) {
    if (pending.length < PENDING_MAX) pending.push({ name, props: props as Record<string, unknown> });
    return;
  }
  try {
    deliver(name, props as Record<string, unknown>);
  } catch {
    // Analytics must never break the page.
  }
}

export function identifyUser(userId: string, isDemo: boolean) {
  if (!active() || !isAnalyticsId(userId)) return;
  identity = { userId, isDemo };
  apply();
}

/** Call on sign-out so the next person on this browser is not joined to this one. */
export function resetAnalytics() {
  identity = null;
  identifiedUserId = null;
  pending = [];
  try {
    transport?.reset();
  } catch {
    // Analytics must never break sign-out.
  }
}
