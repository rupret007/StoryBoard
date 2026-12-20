"use client";

import { useEffect, useState } from "react";

function buildStartHref(apiBase: string, inviteToken?: string | undefined, nextPath?: string) {
  const params = new URLSearchParams();
  if (inviteToken) params.set("invite", inviteToken);
  if (!inviteToken && nextPath) params.set("next", nextPath);
  const query = params.toString();
  return `${apiBase}/auth/operator/google/start${query ? `?${query}` : ""}`;
}

export function GoogleSignInButton({ apiBase, inviteToken }: { apiBase: string; inviteToken?: string | undefined }) {
  const [href, setHref] = useState(() => buildStartHref(apiBase, inviteToken));

  useEffect(() => {
    const current = window.location.pathname + window.location.search;
    const next = current !== "/" && current !== "/login" ? current : undefined;
    setHref(buildStartHref(apiBase, inviteToken, next));
  }, [apiBase, inviteToken]);

  return (
    <a
      href={href}
      className="mt-6 inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--on-accent)] hover:opacity-95"
    >
      Continue with Google
    </a>
  );
}
