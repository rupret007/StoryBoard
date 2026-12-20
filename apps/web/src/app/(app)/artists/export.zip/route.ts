import { apiBaseUrl } from "@/lib/api";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const artistId = query.get("artistId")?.trim();
  if (!artistId) return new Response("Band is required", { status: 400 });
  query.delete("artistId");
  const suffix = query.toString();
  const response = await fetch(`${apiBaseUrl()}/artists/export.zip${suffix ? `?${suffix}` : ""}`, {
    cache: "no-store",
    headers: { cookie: request.headers.get("cookie") ?? "", "x-artist-id": artistId }
  });
  const headers = new Headers({ "cache-control": "no-store" });
  for (const name of ["content-type", "content-disposition"]) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(response.body, { status: response.status, headers });
}
