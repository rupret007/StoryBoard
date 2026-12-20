import { cache } from "react";
import type { GmailStatus } from "@/components/connect-gmail-banner";
import type { ApprovalLifecycleCounts } from "./types";
import { operatorApiErrorMessage } from "@storyboard/shared";
import { cookies } from "next/headers";
import {
  apiBaseUrl,
  ApiHttpError,
  type ApiFetchInit
} from "./api";

export { ApiHttpError };

export type AuthMeResponse = {
  operator: { id: string; email: string; name: string | null };
  memberships: {
    artistId: string;
    role: string;
    artistName: string;
    artistSlug: string;
  }[];
  currentArtistId: string | null;
  devLogin?: boolean;
  shell?: { artistId: string; approvalAttention: ApprovalLifecycleCounts | null; gmail: GmailStatus | null };
};

// React cache is scoped to this render. Layout and page share one session snapshot.
export const serverSession = cache(() =>
  serverApiFetch<AuthMeResponse>("/auth/me?shell=1", { cache: "no-store" })
);

/** Resolve once before loading a workspace so its reads, role and later browser
 * writes all use the same band. Missing access is an error, never a default ID. */
export async function serverBandAccess() {
  const me = await serverSession();
  const membership = me.memberships.find((row) => row.artistId === me.currentArtistId) ?? me.memberships[0];
  if (!membership) throw new Error("Your band could not be verified. Reload this page before trying again.");
  const canManage = membership.role === "owner" || membership.role === "member";
  const accessState: "manage" | "read_only" | "unavailable" = canManage ? "manage" : membership.role === "viewer" ? "read_only" : "unavailable";
  return {
    operatorId: me.operator.id,
    artistId: membership.artistId,
    artistName: membership.artistName,
    /** Used to label Demo Band records as sample data. */
    artistSlug: membership.artistSlug ?? null,
    role: membership.role,
    canManage,
    isOwner: membership.role === "owner",
    accessState,
    memberships: me.memberships.map(({ artistId, artistName }) => ({ artistId, artistName }))
  };
}

/** Recorded booking-agent zone, or null when it cannot be read. Does not create settings. */
export async function serverBandZone(artistId: string) {
  try {
    const settings = await serverApiFetch<{ timeZone?: string | null }>("/booking-agent/settings", {
      artistId,
      cache: "no-store"
    });
    const zone = settings.timeZone?.trim();
    return zone || null;
  } catch {
    return null;
  }
}

/**
 * Forward the browser cookie jar to the StoryBoard API during RSC fetches
 * so session auth works on the server.
 */
export async function serverApiFetch<T>(
  path: string,
  init?: ApiFetchInit
): Promise<T> {
  const jar = await cookies();
  const pairs = jar.getAll();
  const cookieHeader =
    pairs.length > 0 ? pairs.map((c) => `${c.name}=${c.value}`).join("; ") : "";
  const {
    json,
    body: initBody,
    artistId,
    headers: initHeaders,
    ...rest
  } = init ?? {};
  const headers = new Headers(initHeaders);
  if (cookieHeader) {
    headers.set("Cookie", cookieHeader);
  }
  if (artistId?.trim()) {
    headers.set("x-artist-id", artistId.trim());
  }
  const webUrl = process.env.WEB_URL;
  if (webUrl) {
    try {
      headers.set("Origin", new URL(webUrl).origin);
    } catch {
      /* ignore */
    }
  }
  const base = apiBaseUrl();
  const url = `${base}${path.startsWith("/") ? path : `/${path}`}`;
  let body: BodyInit | null | undefined = initBody;
  if (json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(json);
  }
  const requestInit: RequestInit = {
    ...rest,
    headers,
    credentials: "include"
  };
  if (body !== undefined) {
    requestInit.body = body ?? null;
  }
  const res = await fetch(url, requestInit);
  if (!res.ok) {
    const text = await res.text();
    throw new ApiHttpError(
      res.status,
      operatorApiErrorMessage(text, `${res.status} ${res.statusText}`)
    );
  }
  return res.json() as Promise<T>;
}
