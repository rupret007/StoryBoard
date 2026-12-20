import path from "node:path";
import { config as loadEnv } from "dotenv";
import type { NextConfig } from "next";

loadEnv({ path: path.join(__dirname, "../../.env") });

const nextConfig: NextConfig = {
  reactStrictMode: true,
  typedRoutes: false,
  transpilePackages: ["@storyboard/shared", "@storyboard/ui"],
  // The root loading screen streams a 200 shell before these server redirects run,
  // which turns them into late client side redirects that can cancel the next
  // navigation. Config redirects answer with a real HTTP redirect instead.
  // "/" is deliberately not redirected here: signed out visitors must get the
  // sign in screen itself at "/". Signed in visits to "/" are redirected by src/middleware.ts.
  async redirects() {
    return [
      { source: "/setlists", destination: "/operations?tab=music", permanent: false }
    ];
  }
};

export default nextConfig;
