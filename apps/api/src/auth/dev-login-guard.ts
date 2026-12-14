import { AsyncLocalStorage } from "node:async_hooks";
import { ForbiddenException } from "@nestjs/common";
import type { SessionPayloadV1 } from "./session-cookie";

/**
 * Dev login (AUTH_DEV_BYPASS) signs every visitor in as one shared operator.
 * A session like that must never reach a real Google account: it cannot start
 * Google connect, use a band's stored Google grant, read Gmail or create a
 * real Gmail draft. Every check here fails closed.
 */
export const DEV_LOGIN_GOOGLE_BLOCKED_MESSAGE =
  "Dev login is a shared preview session, so it can't connect Google, use a real Google account, read Gmail or create Gmail drafts. Sign in with Google to do that.";

export class DevLoginGoogleBlockedException extends ForbiddenException {
  constructor() {
    super({ statusCode: 403, error: "Forbidden", code: "dev_login_google_blocked", message: DEV_LOGIN_GOOGLE_BLOCKED_MESSAGE });
  }
}

type ConfigReader = { get<T = unknown>(key: string): T | undefined };

export function devBypassEnabled(config: ConfigReader) {
  const value = config.get<boolean | string>("AUTH_DEV_BYPASS");
  return value === true || value === "true";
}

/** The operator Dev login signs in as. */
export function devLoginEmail(config: ConfigReader) {
  return (config.get<string>("SEED_OPERATOR_EMAIL")?.trim() || "dev@localhost").toLowerCase();
}

/**
 * True for a session Dev login created, and, while AUTH_DEV_BYPASS is on, for
 * any session of the operator Dev login signs in as (older cookies carry no
 * marker, and anyone can open Dev login as that operator).
 */
export function isDevBypassSession(
  config: ConfigReader,
  operator: { email?: string | null } | null | undefined,
  session: Pick<SessionPayloadV1, "devBypass"> | null | undefined
) {
  if (session?.devBypass === true) return true;
  if (!devBypassEnabled(config)) return false;
  return Boolean(operator?.email && operator.email.trim().toLowerCase() === devLoginEmail(config));
}

/** Throws the clear 403 for a Dev login session. */
export function assertNotDevLogin(operator: { devBypass?: boolean | undefined } | null | undefined) {
  if (operator?.devBypass === true) throw new DevLoginGoogleBlockedException();
}

/**
 * `forbid` is an HTTP request: reaching a real Google connection is a 403.
 * `mock` is a background job that a Dev login request queued: the job finishes
 * with mock Google adapters and never opens the band's stored grant.
 */
export type DevLoginGoogleMode = "forbid" | "mock";

type RequestAuthContext = { devBypass: boolean; googleMode: DevLoginGoogleMode };
const requestAuthContext = new AsyncLocalStorage<RequestAuthContext>();

/** Runs `fn` with a fresh per-request auth context. */
export function runWithRequestAuthContext<T>(fn: () => T, initial: Partial<RequestAuthContext> = {}): T {
  return requestAuthContext.run({
    devBypass: initial.devBypass === true,
    googleMode: initial.googleMode ?? "forbid"
  }, fn);
}

/** Called by the session guard once it knows the session came from Dev login. */
export function markDevBypassRequest() {
  const store = requestAuthContext.getStore();
  if (store) store.devBypass = true;
}

export function currentRequestIsDevBypass() {
  return requestAuthContext.getStore()?.devBypass === true;
}

/** True inside an HTTP request, or while the worker is running a job. */
export function requestAuthContextActive() {
  return requestAuthContext.getStore() !== undefined;
}

/**
 * Runs `fn` with no request auth context. The release gate calls evals from
 * an HTTP request, including Dev login. A background-job check has to leave
 * that request or it inherits the session.
 */
export function runOutsideRequestAuthContext<T>(fn: () => T): T {
  return requestAuthContext.exit(fn);
}

/**
 * How this Dev login context may touch Google. Null when the caller is not a
 * Dev login session. Jobs opt into `mock`; HTTP requests stay on `forbid`.
 */
export function currentRequestGoogleMode(): DevLoginGoogleMode | null {
  const store = requestAuthContext.getStore();
  if (!store?.devBypass) return null;
  return store.googleMode;
}

type HookHost = {
  addHook(name: "preHandler", hook: (request: unknown, reply: unknown, done: (error?: Error) => void) => void): unknown;
};

/** Gives every HTTP request its own auth context before Nest guards and handlers run. */
export function installRequestAuthContext(fastify: HookHost) {
  fastify.addHook("preHandler", (_request, _reply, done) => {
    runWithRequestAuthContext(() => done());
  });
}
