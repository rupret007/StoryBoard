import type { MetadataRoute } from "next";
import { BRAND_URL } from "@storyboard/shared";

const PUBLIC_SEARCH_PATHS = ["/", "/privacy", "/terms"] as const;

export default function sitemap(): MetadataRoute.Sitemap {
  return PUBLIC_SEARCH_PATHS.map((path) => ({
    url: path === "/" ? BRAND_URL : `${BRAND_URL}${path}`
  }));
}
