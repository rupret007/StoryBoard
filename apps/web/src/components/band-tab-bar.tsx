"use client";

import { CalendarDays, MapPin, MessageSquare, Music, Tag } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ComponentType } from "react";
import { OPEN_ASK_MANAGER_EVENT } from "@/components/mobile/command-palette-items";

const tabs: { href: string; label: string; icon: ComponentType<{ className?: string }> }[] = [
  { href: "/dashboard", label: "Today", icon: CalendarDays },
  { href: "/booking", label: "Offers", icon: Tag },
  { href: "/show-day", label: "Show Day", icon: Music },
  { href: "/venues", label: "Venues", icon: MapPin }
];

function tabActive(href: string, pathname: string | null) {
  if (!pathname) return false;
  if (href === "/dashboard") return pathname === "/dashboard" || pathname === "/";
  if (href === "/booking") return pathname === "/booking" || pathname.startsWith("/booking/");
  if (href === "/show-day") return pathname === "/show-day" || pathname.startsWith("/show-day/") || pathname.startsWith("/operations/events/");
  return pathname === href || pathname.startsWith(`${href}/`);
}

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
    const query = window.matchMedia("(not (min-width: 64rem))");
    const sync = () => setPhone(query.matches);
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
        {tabs.map((tab) => {
          const active = tabActive(tab.href, pathname);
          const Icon = tab.icon;
          return (
            <li key={tab.href} className="min-w-0 flex-1">
              <Link
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-11 w-full min-w-0 flex-col items-center justify-center gap-0.5 border-t-2 px-1 text-[11px] font-semibold ${active ? "border-[var(--accent)] text-[var(--accent)]" : "border-transparent text-[var(--text-secondary)]"}`}
              >
                <Icon className="h-5 w-5 shrink-0" aria-hidden />
                <span className="max-w-full truncate">{tab.label}</span>
              </Link>
            </li>
          );
        })}
        <li className="min-w-0 flex-1">
          <button
            type="button"
            data-testid="band-tab-ask"
            aria-label="Open Ask Manager"
            className="flex min-h-11 w-full min-w-0 flex-col items-center justify-center gap-0.5 border-t-2 border-transparent px-1 text-[11px] font-semibold text-[var(--text-secondary)]"
            onClick={() => window.dispatchEvent(new Event(OPEN_ASK_MANAGER_EVENT))}
          >
            <MessageSquare className="h-5 w-5 shrink-0" aria-hidden />
            <span className="max-w-full truncate">Ask</span>
          </button>
        </li>
      </ul>
    </nav>
  );
}
