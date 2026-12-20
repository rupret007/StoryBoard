# Guardrails

This file records permanent repository guardrails. Each entry names the failure, the invariant that now prevents it, and the test or check that holds the line.

## Round 3 (PR #418)

### Stage-mode offline E2E sign-out lives in the Menu drawer

Stage-mode offline journeys sign out from the Menu drawer. The Sign out control is not on the persistent phone chrome.

**Guardrail:** E2E that signs out must open the Menu drawer before clicking Sign out.

### Platform-admin job history is an explicit route exemption

`GET /admin/jobs` is a platform-admin route. Round 1's cross-band route inventory test failed until that path was registered as a platform-admin exemption.

**Guardrail:** every controller route must resolve band membership or appear as an exact method and path in `publicOrPlatform` in `apps/api/test/artist-routes.mjs`. Prefix or controller-wide exemptions are not allowed. `GET /admin/jobs` stays on that list.

## Round 8

### CSV import writes stay on the resolved band

Venue, contact, and song CSV import preview and apply through the current band. Duplicate checks read only that band. A 500-row import must land 0 rows in another band.

**Guardrail:** `apps/api/test/csv-import.test.mjs` imports 500 venue, contact, and song rows for one band and asserts the other band is unchanged. Cross-band requests to the new import routes return 403.

### Per-band export is owner-only and artist-scoped

`GET /artists/export.zip` writes one CSV per artistId-scoped table from the Round 1 inventory, plus the Artist row. Queries filter by the resolved band. Secret fields are redacted. The download records `artist.exported`.

**Guardrail:** `apps/api/test/artist-export.test.mjs` checks that the export contains only the requesting band's rows across those tables, that members and viewers are refused, and that a foreign band header is 403. `ARTIST_EXPORT_TABLES` must match every Prisma model with `artistId`.

### Band deletion waits 14 days and leaves other bands alone

Owners can request deletion and cancel during the grace period. After 14 days the per-band deletion scan revokes stored credentials, then deletes the artist so the existing cascade can run. Other bands stay untouched.

**Guardrail:** `apps/api/test/artist-deletion.test.mjs` covers request, cancel, due execution, credential revoke hooks, and isolation. Due deletion calls `IntegrationCredentialsService.disconnectAllForDeletion` so Round 4 provider disconnect runs before the cascade. Usage-event deletes during that cascade require the transaction-local `storyboard.allow_band_delete` flag so the append-only journal cannot block band deletion or be wiped by ordinary writes.

### New artist routes stay on the isolation inventory

Round 8 added membership-scoped artist export, deletion, contact import, and song CSV import routes.

**Guardrail:** `apps/api/test/route-artist-scope.test.mjs` and `apps/api/test/isolation-sweep.test.mjs` fail if a new route skips `MembershipService.resolveArtistId` or if an owner-only GET is missing from the owner GET set.

### SWC getter exports need default imports in API tests

Nest SWC compiles multi-export modules with a getter helper. Node cannot see those names as ESM named exports.

**Guardrail:** API tests import those modules with a default import and then destructure, matching `apps/api/test/band-assets.test.mjs`. Round 8 CSV, export-table, and deletion tests follow that pattern.
