import { NextResponse, type NextRequest } from "next/server";

// Signed in visits to "/" (including the "/?signedIn=1" return from login) go to
// the dashboard with a real HTTP redirect, before the root loading screen streams.
// Signed out visits fall through so "/" renders the sign in screen.
export function middleware(request: NextRequest) {
  if (request.cookies.has("sb_session")) {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/"]
};
