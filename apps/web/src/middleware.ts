import { NextResponse, type NextRequest } from "next/server";

function safePath(value: string | null): string | null {
  if (!value) return null;
  if (!value.startsWith("/")) return null;
  if (value.startsWith("//") || value.startsWith("/\\")) return null;
  if (value.length > 512) return null;
  return value;
}

export function middleware(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;
  const hasSession = request.cookies.has("sb_session");

  if (pathname === "/signin") {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }

  if (pathname === "/" && searchParams.has("authError")) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }

  if (pathname === "/" && searchParams.get("signedIn") === "1") {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    url.searchParams.delete("signedIn");
    return NextResponse.redirect(url);
  }

  if (hasSession && (pathname === "/" || pathname === "/login")) {
    const url = request.nextUrl.clone();
    const next = safePath(searchParams.get("next"));
    url.pathname = next ?? "/dashboard";
    url.search = "";
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/", "/login", "/signin"]
};
