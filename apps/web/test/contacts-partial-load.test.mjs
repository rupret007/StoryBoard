import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const page = readFileSync(join(root, "src/app/(app)/contacts/page.tsx"), "utf8");
const client = readFileSync(join(root, "src/app/(app)/contacts/contacts-client.tsx"), "utf8");

test("contacts load independently of venues", () => {
  assert.match(page, /Promise\.allSettled\(/);
  assert.match(page, /let contextError = ""/);
  assert.match(page, /contactRows\.status === "fulfilled"/);
  assert.match(page, /contextError=\{contextError\}/);
  assert.doesNotMatch(page, /\[contacts, venues\] = await Promise\.all\(/);
});

test("a venue fetch failure does not hide recorded contacts", () => {
  assert.match(client, /contextError/);
  assert.match(client, /Reload venues/);
  assert.match(client, /\{loadError \? null : initialContacts\.length === 0 \?/);
});

test("a failed venue lookup cannot turn an email edit into a new contact", async () => {
  const ui = { PageHeader: () => null, SurfaceCard: "section" };
  const clientModule = loadWebModule("../src/app/(app)/contacts/contacts-client.tsx", {
    imports: { "@storyboard/ui": ui, "next/navigation": { useRouter: () => ({}) }, "@/lib/api": {} }
  });
  const { default: ContactsPage } = loadWebModule("../src/app/(app)/contacts/page.tsx", {
    imports: {
      "@storyboard/ui": ui,
      "./contacts-client": clientModule,
      "@/lib/api-server": { serverApiFetch: async path => {
        if (path === "/auth/me") return { currentArtistId: "band", memberships: [{ artistId: "band", role: "member" }] };
        if (path === "/contacts") return [{ id: "casey", venueId: "blue", fullName: "Casey Lewis" }];
        if (path === "/venues") throw new Error("500 Internal Server Error");
        throw new Error(path);
      } }
    }
  });
  const html = renderToStaticMarkup(await ContactsPage({ searchParams: Promise.resolve({ venue: "blue", contact: "casey" }) }));
  assert.match(html, /Casey Lewis/);
  assert.match(html, /Reload venues/);
  assert.doesNotMatch(html, /<form|Add contact|Create contact|no longer linked/);
});
