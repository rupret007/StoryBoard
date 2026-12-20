import { redirect } from "next/navigation";

export default async function CampaignRedirect({ searchParams }: {
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  // Setup and the weekly loop use this to keep campaign creation draft-only.
  const { from } = await searchParams;
  const source = typeof from === "string" ? `&from=${encodeURIComponent(from)}` : "";
  redirect(`/booking?tab=campaigns${source}`);
}
