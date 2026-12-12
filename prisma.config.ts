import "dotenv/config";
import { defineConfig } from "prisma/config";
import { resolvePrismaDatasourceUrl } from "./prisma/datasource-url.mjs";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations"
  },
  datasource: {
    // Neon: pooled DATABASE_URL for the app, direct URL here for migrate deploy.
    url: resolvePrismaDatasourceUrl(process.env)
  }
});
