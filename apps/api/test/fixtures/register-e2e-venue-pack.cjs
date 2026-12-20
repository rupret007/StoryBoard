// Preloaded in the Playwright API process so the real resolver sees a fictional name collision.
const shared = require("@storyboard/shared");
const pack = require("../../../../packages/shared/test/fixtures/e2e-venue-pack.json");

shared.DFW_VENUE_PACK_CANONICAL.push(pack);
shared.DFW_WEB_APPLICATION_VENUE_SLUGS.add(pack.slug);
Object.assign(shared.VENUE_PACK_REGISTRY, shared.buildVenuePackRegistry([pack]));
