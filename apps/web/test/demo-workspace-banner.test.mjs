import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const demo = { artistId: "demo-id", artistName: "Demo Band", artistSlug: "demo-band", role: "viewer" };
const example = { artistId: "example-id", artistName: "Demo Band", artistSlug: "example-band", role: "owner" };

async function renderLayout(currentArtistId, memberships, activeArtistId) {
  const { default: AppLayout } = loadWebModule("../src/app/(app)/layout.tsx", {
    imports: {
      "@/components/api-unreachable-card": {},
      "@/components/onboarding-gate": {},
      "@/components/sign-in-gate": {},

      "@/components/connect-gmail-banner": { ConnectGmailBanner: () => null },
      "@/components/google-connect-notice": { GoogleConnectNoticeBanner: () => null },
      "@/components/app-shell": {
        AppShell: ({ artistId, children }) => {
          assert.equal(artistId, activeArtistId);
          return children;
        }
      },
      "@/lib/api-server": {
        serverApiFetch: async (path, options) => {
          if (path === "/auth/me") return { operator: { email: "viewer@example.com" }, memberships, currentArtistId };
          assert.equal(path, "/dashboard/stats");
          assert.equal(options.artistId, activeArtistId);
          return { approvalAttention: null };
        }
      }
    }
  });
  return renderToStaticMarkup(await AppLayout({ children: "Workspace content" }));
}

test("the banner follows the resolved demo slug rather than the name or other memberships", async () => {
  const banner = /aria-label="Demo workspace"[^>]*><strong>Demo workspace<\/strong> <span>Fictional sample data — nothing here is real and nothing is sent<\/span>/;
  assert.match(await renderLayout(demo.artistId, [example, demo], demo.artistId), banner);
  assert.match(await renderLayout(null, [demo, example], demo.artistId), banner);
  assert.doesNotMatch(await renderLayout(example.artistId, [demo, example], example.artistId), /Demo workspace/);
  assert.doesNotMatch(await renderLayout("missing-id", [example, demo], example.artistId), /Demo workspace/);
});
