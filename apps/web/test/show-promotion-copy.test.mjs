import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const promotion = readFileSync(join(root, "packages/shared/src/show-promotion.ts"), "utf8");
const weekly = readFileSync(join(root, "packages/shared/src/social-weekly-plan.ts"), "utf8");
const kit = readFileSync(join(root, "apps/web/src/app/(app)/operations/events/[id]/promotion/promotion-kit.tsx"), "utf8");
const shows = readFileSync(join(root, "apps/web/src/app/(app)/operations/operations-client.tsx"), "utf8");

test("thank-you steps thank the venue and do not title the step as thanking fans", () => {
  assert.match(promotion, /title: "Thank the venue"/);
  assert.match(weekly, /title: "Thank the venue"/);
  assert.doesNotMatch(promotion, /Thank fans/);
  assert.doesNotMatch(weekly, /Thank fans/);
});

test("a Rad Dad weekly reminder does not claim the audience knows the choruses", () => {
  assert.match(weekly, /This week at \$\{place\}\./);
  assert.doesNotMatch(weekly, /know every chorus/);
});

test("a Rad Dad weekly promo idea does not invite the reader or claim a singalong", () => {
  assert.match(weekly, /announce: `\$\{place\} on \$\{when\}\.`/);
  assert.match(weekly, /"day-of": `Tonight at \$\{place\}\.`/);
  assert.doesNotMatch(weekly, /Come sing along|The singalong is the point|could open a singalong/);
});

test("the promotion kit asks for a public announcement check before sharing", () => {
  assert.match(kit, /Confirm the venue allows a public announcement before sharing\./);
});

test("a draft gig card asks to confirm the show and add the venue before promotion drafts", () => {
  assert.match(shows, /Confirm this show and add the venue to prepare promotion drafts\./);
  assert.match(shows, /This show is confirmed/);
  assert.match(shows, /Confirm show and prepare drafts/);
  assert.match(shows, /Nothing posts or sends\. Drafts wait for your approval\./);
  assert.match(shows, /data-testid=\{`show-promotion-next-\$\{event\.id\}`\}/);
});

test("a day-of draft does not assume the reader is coming", () => {
  assert.match(promotion, /The show is today\./);
  assert.doesNotMatch(promotion, /See you at the show today/);
});
