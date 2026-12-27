import { ReportProblem } from "@/components/report-problem";
import { appVersion } from "@/lib/app-version";
import { serverBandAccess } from "@/lib/api-server";
import { StageClient } from "./stage-client";

export default async function StagePage({
  params,
  searchParams
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const from = Array.isArray(query.from) ? query.from[0] : query.from;
  const fromHome = from === "home";
  const access = await serverBandAccess().catch(() => null);
  const artistId = access?.artistId ?? null;
  const scope = access ? `${access.operatorId}:${artistId}` : null;
  return (
    <StageClient
      key={`${artistId}:${id}`}
      artistId={artistId}
      id={id}
      scope={scope}
      reportProblem={<div className="stage-noprint"><ReportProblem version={appVersion} /></div>}
      exitHref={fromHome ? "/dashboard#bandmate-mode-toggle" : "/operations?tab=music"}
    />
  );
}
