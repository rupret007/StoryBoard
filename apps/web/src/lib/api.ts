import { operatorApiErrorMessage } from "@storyboard/shared";

function firstConfiguredUrl(...values: Array<string | undefined>): string | null {
  for (const value of values) {
    const configured = value?.trim();
    if (configured) return configured.replace(/\/$/, "");
  }
  return null;
}

/**
 * API origin safe to render into browser-visible links.
 *
 * INTERNAL_API_URL is intentionally excluded: it may be a private service
 * hostname (for example `http://api:4000` inside Docker Compose) that the
 * operator's browser cannot resolve.
 */
export function publicApiBaseUrl(): string {
  return (
    firstConfiguredUrl(
      process.env.NEXT_PUBLIC_API_URL,
      process.env.API_URL
    ) ?? "http://localhost:4000"
  );
}

export function apiBaseUrl(): string {
  if (typeof window === "undefined") {
    return (
      firstConfiguredUrl(
        process.env.INTERNAL_API_URL,
        process.env.API_URL,
        process.env.NEXT_PUBLIC_API_URL
      ) ??
      "http://localhost:4000"
    );
  }
  return publicApiBaseUrl();
}

export type ApiFetchInit = Omit<RequestInit, "body"> & {
  body?: RequestInit["body"];
  json?: unknown;
  /** Sent as `x-artist-id` when set */
  artistId?: string;
};

export class ApiHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiHttpError";
    this.status = status;
  }
}

/** Keep requests tied to the workspace rendered in this tab, even if another
 * tab changes the shared session cookie. API membership checks still apply. */
export function scopedApiFetch(artistId: string | null) {
  return async function fetchForBand<T>(path: string, init?: ApiFetchInit): Promise<T> {
    if (!artistId) throw new Error("Your band could not be verified. Reload this page before trying again.");
    return apiFetch<T>(path, { ...init, artistId });
  };
}

async function clearOfflineShows() {
  if (typeof window === "undefined") return;
  // Evict before navigation. Sign-out must still work if a chunk cannot load.
  try {
    const offline = await import("./offline-show");
    offline.clearOfflineShows();
  } catch {
    try { localStorage.removeItem("bandduder:offline-scope"); } catch { /* Storage blocked. */ }
  }
}

export async function apiFetch<T>(
  path: string,
  init?: ApiFetchInit
): Promise<T> {
  const base = apiBaseUrl();
  const url = `${base}${path.startsWith("/") ? path : `/${path}`}`;
  const {
    json,
    headers: initHeaders,
    body: initBody,
    artistId,
    ...rest
  } = init ?? {};
  const headers = new Headers(initHeaders);
  if (artistId?.trim()) {
    headers.set("x-artist-id", artistId.trim());
  }
  let body: BodyInit | null | undefined = initBody;
  if (json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(json);
  }
  const fetchInit: RequestInit = {
    ...rest,
    headers,
    credentials: "include"
  };
  if (body !== undefined && body !== null) {
    fetchInit.body = body;
  } else if (body === null) {
    fetchInit.body = null;
  }
  if (path === "/auth/logout") await clearOfflineShows();
  const res = await fetch(url, fetchInit);
  if (res.status === 401 || (res.ok && path === "/auth/session/artist")) await clearOfflineShows();
  if (!res.ok) {
    const text = await res.text();
    const message = operatorApiErrorMessage(text, `${res.status} ${res.statusText}`);
    const retry = res.status === 429 ? res.headers.get("Retry-After") : null;
    const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : 0;
    if (Number.isSafeInteger(seconds) && seconds > 0) {
      throw new ApiHttpError(429, `${message} Try again in ${seconds} second${seconds === 1 ? "" : "s"}.`);
    }
    throw new ApiHttpError(res.status, message);
  }
  const result = await res.json() as T;
  const key = headers.get("Idempotency-Key");
  if (key && path.startsWith("/approvals/")) {
    // Same store as reviewKey in ./approval-review. Looked up on globalThis so this
    // module needs no relative import (Node loads api.ts directly in unit tests).
    const store = (globalThis as { __bandduderApprovalReviewKeys?: Map<string, string> }).__bandduderApprovalReviewKeys;
    store?.forEach((pending, binding) => {
      if (key === pending) store.delete(binding);
    });
  }
  return result;
}
