import { apiBaseUrl } from "@/lib/api";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const artistId = query.get("artistId")?.trim();
  const headers = new Headers({ "cache-control": "private, no-store" });
  if (!artistId || !/^[\w-]+$/.test(id)) return new Response("File or band is invalid.", { status: 400, headers });

  const inline = query.get("inline") === "1" ? "?inline=1" : "";
  const response = await fetch(`${apiBaseUrl()}/assets/${id}/download${inline}`, {
    cache: "no-store", redirect: "error",
    headers: { cookie: request.headers.get("cookie") ?? "", "x-artist-id": artistId }
  });
  for (const name of ["content-type", "content-disposition", "x-content-type-options", "content-security-policy"]) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(response.body, { status: response.status, headers });
}
