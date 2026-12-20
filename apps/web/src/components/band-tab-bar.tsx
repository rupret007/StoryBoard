"use client";

import { House, Megaphone, Music, Sparkles, SquareKanban } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ComponentType } from "react";

import { PRIMARY_NAV, primaryNavActive } from "@storyboard/shared";

export const primaryIcons: Record<(typeof PRIMARY_NAV)[number]["href"], ComponentType<{ className?: string }>> = {
  "/dashboard": House,
  "/booking": SquareKanban,
  "/operations": Music,
  "/social": Megaphone,
  "/duder": Sparkles
};

/**
 * Phone destinations for the band-manager loop. Desktop keeps the full sidebar.
 * Start hidden so the server HTML matches the first client render; the effect
 * shows the bar only on a phone.
 * The query is the exact complement of Tailwind lg (min-width: 64rem), so a
 * fractional width such as 1023.5px still gets the bar. The bottom padding keeps
 * the tabs above the home indicator now that the viewport uses viewport-fit=cover. Reading matchMedia in the initial state
 * hydrates a different tree on a phone and throws React 418.
 */
export function BandTabBar() {
  const pathname = usePathname();
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 64rem)");
    const sync = () => setPhone(!query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  if (!phone) return null;
  return (
    <nav
      aria-label="Band manager"
      data-app-chrome
      data-testid="band-tab-bar"
      className="fixed inset-x-0 bottom-0 z-40 overflow-x-hidden border-t border-[var(--border)] bg-[var(--canvas)]/95 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] backdrop-blur lg:hidden"
    >
      <ul className="mx-auto flex max-w-lg">
        {PRIMARY_NAV.map((tab) => {
          const active = primaryNavActive(tab.href, pathname);
          const Icon = primaryIcons[tab.href];
          return (
            <li key={tab.href} className="min-w-0 flex-1">
              <Link
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-14 w-full min-w-0 flex-col items-center justify-center gap-0.5 border-t-2 px-1 text-[11px] font-semibold ${active ? "border-[var(--accent)] text-[var(--accent)]" : "border-transparent text-[var(--text-secondary)]"}`}
              >
                <Icon className="h-5 w-5 shrink-0" aria-hidden />
                <span className="max-w-full truncate">{tab.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
