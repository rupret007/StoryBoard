"use client";

import { CalendarDays, MapPin, Music, Tag } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ComponentType } from "react";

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

function phoneViewport() {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(max-width: 1023px)").matches;
}

/** Phone destinations for the band-manager loop. Desktop keeps the full sidebar. */
export function BandTabBar() {
  const pathname = usePathname();
  const [phone, setPhone] = useState(phoneViewport);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 1023px)");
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
      className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--border)] bg-[var(--canvas)]/95 backdrop-blur lg:hidden"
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
                className={`flex min-h-11 flex-col items-center justify-center gap-0.5 border-t-2 px-1 text-[11px] font-semibold ${active ? "border-[var(--accent)] text-[var(--accent)]" : "border-transparent text-[var(--text-secondary)]"}`}
              >
                <Icon className="h-5 w-5 shrink-0" aria-hidden />
                <span className="whitespace-nowrap">{tab.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
