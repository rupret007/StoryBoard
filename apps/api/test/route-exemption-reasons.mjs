// Shared, justified reasons for every exact route that is NOT required to
// resolve band membership (publicRoutes, outsideArtistPolicy) and for scoped
// routes with a narrower, explicit restriction (personalWrites, ownerGets).
// isolation-sweep.test.mjs and tenant-inventory.test.mjs both import this —
// it is a plain data module, not a test file, so importing it from two test
// files never double-registers a test() call.

export const publicRoutes = new Map(Object.entries({
  "GET /calendar-feed/:token.ics": "Private token and current membership authorize only the linked band calendar",
  "GET /health": "Liveness probe",
  "GET /api/health": "Liveness probe with queue depth, failed jobs, and stuck queue state",
  "GET /ready": "Readiness probe",
  "GET /meta": "Public product metadata",
  "GET /auth/operator/google/start": "Starts operator sign-in before a session exists",
  "GET /auth/operator/google/callback": "Checks the OAuth state cookie and establishes the session",
  "GET /auth/dev/login": "Dev bypass is gated by server configuration",
  "GET /auth/google/callback": "Checks signed state, matching session, membership and owner role",
  "GET /auth/meta/callback": "Checks signed state, matching session, membership and owner role",
  "GET /auth/youtube-publish/callback": "Checks signed state, matching session, membership and owner role",
  "GET /auth/tiktok/callback": "Checks signed state, matching session, membership and owner role",
  "GET /social/media/:id/public/:token": "Token grants access to the associated media file",
  "POST /integrations/stripe/webhook": "Checks the Stripe signature on the raw body",
  "POST /billing/webhook": "Checks the Stripe signature on the raw body",
  "POST /integrations/grokbot/callback": "Checks the Grok Bot HMAC signature and timestamp on the raw body; answers become notes or pending approvals only",
  "POST /integrations/telegram/webhook": "Redeems a /start registration token and checks the webhook secret when configured",
  "POST /public/waitlist": "Public waitlist signup endpoint with rate limiting and email normalization",
  "PATCH /public/waitlist/answers": "Updates waitlist qualification answers using the one-time answer token",
  "GET /public/unsubscribe": "Mail clients open the List-Unsubscribe link as GET; the opaque token is the credential and no band data is read",
  "POST /public/unsubscribe": "Opaque hashed token identifies one operator's system email preference; answers the same for unknown tokens and reads no band data"
}));

export const outsideArtistPolicy = new Map(Object.entries({
  "GET /auth/me": "Operator-scoped membership enumeration",
  "POST /auth/logout": "Clears the operator's session cookie",
  "GET /notification-preferences": "Reads only the signed-in operator's own system email preferences",
  "PATCH /notification-preferences": "Changes only the signed-in operator's own system email preferences",
  "POST /memberships/invites/preview": "Pending invite token and signed-in email scope read-only band and role details",
  "POST /memberships/invites/accept": "Pending invite token and signed-in email grant membership",
  "GET /onboarding/eligibility": "Checks workspace creation eligibility for the signed-in operator",
  "POST /onboarding/artist": "Creates the first workspace only when sign-up policy permits and the operator has no memberships",
  "GET /admin/jobs": "Cross-band failure history requires the platform administrator email",
  "GET /admin/bands": "Platform-admin-only operational band console gated by PLATFORM_ADMIN_EMAIL / BOOTSTRAP_OWNER_EMAIL",
  "PATCH /admin/bands/:artistId/kill-switches": "Platform-admin-only per-band kill switches gated by PLATFORM_ADMIN_EMAIL / BOOTSTRAP_OWNER_EMAIL",
  "POST /admin/waitlist/cohorts": "Platform admin issues new-workspace codes without selecting a band",
  "GET /admin/waitlist": "Platform-admin-only waitlist listing gated by PLATFORM_ADMIN_EMAIL / BOOTSTRAP_OWNER_EMAIL",
  "GET /admin/waitlist.csv": "Platform-admin-only waitlist CSV export gated by PLATFORM_ADMIN_EMAIL / BOOTSTRAP_OWNER_EMAIL"
}));

export const personalWrites = new Map(Object.entries({
  "PATCH /integrations/google/personal": "Changes only the caller’s own sender preference",
  "DELETE /integrations/google/personal": "Deletes only the caller’s own band-scoped Gmail grant",
  "POST /calendar-feed": "Rotates the caller’s own band-scoped read credential",
  "DELETE /calendar-feed": "Revokes the caller’s own band-scoped read credential",
  "POST /auth/session/artist": "Changes the operator's current band to one they belong to",
  "PATCH /workflow/preferences": "Updates the caller's preferences for their own membership",
  "PATCH /workflow/notifications/:id/read": "Marks a notification for the current band and recipient"
}));

export const ownerGets = new Set([
  "GET /manager/social-inbox/comment-alerts", "GET /manager/social-inbox/comment-review/:draftId",
  "GET /integrations/google/authorize", "GET /social/connect/:provider/start", "GET /audit-events/export", "GET /booking-agent/sending-health",
  "GET /artists/export.zip", "GET /artists/deletion"
]);
