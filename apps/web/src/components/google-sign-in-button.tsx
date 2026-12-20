"use client";

import { useEffect, useState } from "react";

export function GoogleSignInButton({ apiBase, inviteQuery }: { apiBase: string; inviteQuery: string }) {
  const [href, setHref] = useState(`${apiBase}/auth/operator/google/start?placeholder=1${inviteQuery}`);

  useEffect(() => {
    const current = window.location.pathname + window.location.search;
    const next = current !== "/" && current !== "/login" ? `&next=${encodeURIComponent(current)}` : "";
    setHref(`${apiBase}/auth/operator/google/start?placeholder=1${inviteQuery}${next}`);
  }, [apiBase, inviteQuery]);

  return (
    <a
      href={href}
      className="mt-6 inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--on-accent)] hover:opacity-95"
    >
      Continue with Google
    </a>
  );
}
