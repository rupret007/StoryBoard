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
  // Keep the public landing page and /login outside the workspace redirects.
  async redirects() {
    return [
      { source: "/manager", destination: "/duder", permanent: false },
      { source: "/notifications", destination: "/settings", permanent: false },
      { source: "/home", destination: "/dashboard", permanent: false },
      { source: "/today", destination: "/dashboard", permanent: false },
      { source: "/shows", destination: "/operations", permanent: false },
      { source: "/setlists", destination: "/operations?tab=music", permanent: false }
    ];
  }
};

export default nextConfig;
