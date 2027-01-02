"use client";

import { APP_AUTH_SAVED_RECORDS_COPY } from "@storyboard/shared";
import { ReportProblem } from "@/components/report-problem";
import { appVersion } from "@/lib/app-version";
import { BandDuderLogo } from "@/components/brand/BandDuderLogo";

export default function WorkspaceError({ reset }: { reset: () => void }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-6">
      <BandDuderLogo compact className="h-10 w-10 rounded-xl" />
      <h1 className="text-xl font-semibold">BandDuder could not load this page</h1>
      <p className="text-sm text-[var(--text-secondary)]">{APP_AUTH_SAVED_RECORDS_COPY}</p>
      <button type="button" onClick={reset} className="sb-btn-primary">
        Try loading again
      </button>
      <a href="/" className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">
        Return to your band
      </a>
      <ReportProblem version={appVersion} />
    </main>
  );
}
