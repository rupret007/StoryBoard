"use client";

import { ClosedDisclosure } from "@/components/closed-disclosure";
import { CommandBar } from "@/components/command-bar";

export function CommandDock({ artistId }: { artistId?: string }) {
  return (
    <ClosedDisclosure
      title="Command"
      testId="workspace-command-disclosure"
      className="mx-auto max-w-6xl"
      panelClassName="pb-2"
      buttonClassName="text-[var(--text-secondary)]"
      openEvent="storyboard:open-command"
    >
      <CommandBar {...(artistId ? { artistId } : {})} />
    </ClosedDisclosure>
  );
}
