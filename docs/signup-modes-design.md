# StoryBoard sign-up modes and email magic links

**DESIGN ONLY · Implementation pending.** The proposed settings, endpoints,
and email login flow below are design sketches.

## Current account and band access

- **Google creates the operator account.** `/auth/operator/google/start`
  sets a signed, ten-minute state cookie. The callback validates state and the
  Google ID token, then upserts `Operator` by `googleSub` with the normalized
  email and name. The callback requires an email and subject. It has no
  `email_verified` check or invite check before the upsert. Google sign-in and
  per-band Google provider access use separate flows. See the
  [auth controller](../apps/api/src/auth/auth.controller.ts),
  [auth service](../apps/api/src/auth/auth.service.ts) and
  [operator authentication guide](auth-operators.md).
- **The session identifies the operator.** `sb_session` is a signed,
  30-day cookie with an operator ID and optional current artist ID. It is
  HttpOnly, `SameSite=Lax`, and Secure in production. `SessionAuthGuard`
  verifies the cookie and loads the operator. For routes using
  `MembershipService.resolveArtistId`, selection prefers `x-artist-id`, then
  the `artistId` query, then the session selection, with the oldest membership
  as the fallback. A supplied selection must match an actual membership.
  `RolePolicyService` checks artist roles. A viewer can read the band and
  select its context. The global CSRF guard checks `Origin` or `Referer`
  against `WEB_URL` for production mutations outside its callback and webhook
  exceptions. See the
  [session cookie](../apps/api/src/auth/session-cookie.ts),
  [session guard](../apps/api/src/auth/session-auth.guard.ts),
  [membership resolver](../apps/api/src/auth/membership.service.ts) and
  [role policy](../apps/api/src/auth/role-policy.service.ts), and the
  [origin guard](../apps/api/src/auth/csrf-origin.guard.ts).
- **An operator can create a band.** A signed-in operator with zero memberships
  can create a workspace and its owner membership through `POST /onboarding/artist`.
  An existing owner can create another workspace through Team. A development-only
  bypass can create or reuse the configured local operator, and the local seed
  assigns that account an owner membership on the demo band. See
  [onboarding](../apps/api/src/memberships/onboarding.service.ts) and
  [the seed](../prisma/seed.mjs).
- **An owner invites a person into an existing band.** The owner chooses
  `owner`, `member`, or `viewer` (`member` by default) and shares the
  `/onboarding?invite=…` link. Google sign-in carries the
  link through its state cookie. The signed-in invitee must accept it with the
  matching email. The database stores a SHA-256 digest of the random token and
  the invite defaults to 14 days. A transactional claim consumes the pending
  invite and creates the membership and audit records. If the membership exists,
  its existing role wins. The session then selects the invited band. Invite
  creation also enqueues a best-effort Gmail draft job (mock if disconnected).
  See [invitations](invitations.md),
  [membership routes](../apps/api/src/memberships/memberships.controller.ts),
  [invite handling](../apps/api/src/memberships/invites.service.ts) and
  [the draft job](../apps/api/src/workflow-automation/workflow-job-processor.service.ts).

The current account creation flow has no instance sign-up setting and email
magic-link login is unimplemented. An invitation governs access to an
existing band. Anyone admitted by the Google OAuth setup can currently
create an operator and, with zero memberships, start a separate workspace.

## Proposed instance policy

Set the mode in deployment configuration. The host administrator manages it
even when several bands share the same instance. An artist owner manages
their band's invites. Existing operators can continue signing in under all
three modes with an already established credential. Changing mode does not
remove any membership. Login and new membership grants remain separate.

| Mode | Eligibility to create an operator account |
| --- | --- |
| `invite_only` (default) | Verified email plus a valid pending artist invite for that email, or the one-time first-owner bootstrap. |
| `allowlist` | Verified address on the instance list, its exact domain on the list, a valid matching invite, or the one-time bootstrap. Empty lists admit only the invite and bootstrap paths. |
| `open` | Any verified address, subject to signup limits. A matching invite can still grant access to its band. |

Normalize addresses consistently across policy, invites, and identities. Trim
and lowercase as the current invite flow does. Parse and canonicalize domain
names, match the domain exactly, and reject ambiguous input. A rule for
`example.com` does not implicitly cover its subdomains. Preserve mailbox tags
and dots. Validate Google tokens and require `email_verified` for new account
creation and when using a Google email as fresh proof for an invite. Magic-link
redemption supplies mailbox proof for that method.

**Workspace creation.** A matching invite is permission to join the specific
band at the invited role. It cannot authorize creating a separate workspace.
In `invite_only`, first-workspace creation is limited to bootstrap. In
`allowlist` or `open`, the first-workspace endpoint may create an isolated
workspace and its owner membership once the operator proves current eligibility.
Keep the existing owner-only check for additional workspaces, with no new
capability for viewers. Require a pending, unexpired invite for access to any
existing band regardless of sign-up mode. Membership checks remain authoritative.

**First owner.** On a genuinely empty instance, let the host administrator
temporarily designate one verified address, such as `owner@example.com`,
through private deployment configuration. That operator claims bootstrap and
supplies the band name. In one transaction consume the grant, create the
operator if needed, create the workspace and owner membership, and audit the
result. Require the instance to be empty at claim time and serialize concurrent
claims. Remove the bootstrap setting after success. Use Google for bootstrap
when email login is disabled.

## Optional email magic-link login

Keep this method off by default. Development and tests use an in-memory mock
mail adapter with a test-only outbox. A deployed instance with email login
enabled but no explicitly selected and configured real auth email adapter sends
nothing. Keep transactional auth mail separate from Gmail and other existing
provider adapters and approval flows.

1. The operator submits an email and, when applicable, an invitation context.
   Use the same generic `202`, headers and browser-binding behavior for
   accepted, disallowed, unknown, and throttled addresses and provider failures.
   Apply limits before dispatch, and keep delivery latency out of the response.
   Defer account creation to redemption. Established email credentials and potentially eligible
   new accounts can receive links after policy and abuse checks.
2. Generate an opaque token from at least 32 cryptographically random bytes.
   Store only its unique SHA-256 digest, the normalized email, purpose, browser
   binding digest, and optional invite reference. Start with a ten-minute expiry
   and invalidate older outstanding challenges of the same purpose and browser
   binding when issuing a replacement. Build the HTTPS link from the configured
   web origin and treat the raw value as transient. Avoid durable jobs carrying
   the raw token. A failed delivery can be followed by a fresh user request.
3. Land on a web page on the configured origin. Use a URL fragment for the
   opaque token, remove it from the address bar after reading it into memory,
   and use an explicit confirmation button. The landing GET does not redeem
   the link. Use `Cache-Control: no-store`, `Referrer-Policy: no-referrer` and
   keep third-party scripts and telemetry off the page. Send the token only in
   a same-origin POST body, with CSRF proof tied to the login request's
   short-lived, HttpOnly browser cookie. For split web/API hosts, use a web-origin
   handler and preserve the origin check through a trusted hop.
4. Conditionally claim the still-unused and unexpired token in a transaction.
   Recheck its browser binding, purpose, eligibility, and current invite or
   bootstrap status. When applicable, atomically create the operator, redeem
   the invite and grant its band membership, and write audit records. Issue
   `sb_session` after commit. For login, use the established operator ID and
   resolve any selected artist through membership. Invalidate sibling challenges
   of the same address and purpose on successful redemption. Concurrent claims
   can grant access once. Invalid, consumed and expired challenges share a generic
   failure path. Use fixed application redirects.

**Account linking.** Google continues to key accounts by the provider subject.
For an existing Google operator, require a recent authenticated sign-in and
mailbox confirmation to enroll magic-link login. An email match alone cannot
attach a credential. Apply the same account-linking rule before attaching
Google sign-in to a magic-link account. Handle collisions through authenticated
recovery and audit all credential changes. Keep ownership stable through email
changes or provider identity conflicts.

## Data model sketch

| Record | Fields and constraints |
| --- | --- |
| Instance configuration | `signupMode` defaults to `invite_only`, exact emails/domains default to empty, magic links default to disabled, and the auth mail adapter defaults to disabled in a deployment. Optional first-owner email comes from host configuration. |
| First-owner claim | Singleton with `claimedAt`, `operatorId`, `artistId`. Record it in the same transaction as the first workspace and owner membership. |
| `OperatorEmailCredential` | `operatorId`, unique `normalizedEmail`, `verifiedAt`, `revokedAt`. A revoked credential is ineligible for login. Keep the existing unique Google subject and check for email collisions across both creation methods. |
| `AuthChallenge` | Unique `tokenHash`, `purpose` (Google handoff, email login, email signup, or email enrollment), `normalizedEmail`, optional provider subject/`operatorId`/`inviteId`, `browserBindingHash`, `createdAt`, `expiresAt`, `consumedAt`, and `revokedAt`. Use a separate opaque value per purpose and prune expired records on a bounded retention schedule. |
| Rate limit counters | Shared store with bounded TTLs for instance, trusted client address and keyed email digest. Separate request and redemption budgets. Store no raw tokens in counters. |

Reuse `Operator`, `ArtistMembership`, `ArtistMembershipInvite`, and the
existing audit service. Authentication records are instance-scoped. Band
changes from enrollment derive the artist from the checked invite or the
bootstrap-created row. Scope subsequent artist requests through
`SessionAuthGuard`, `CurrentOperator`, `x-artist-id` and `MembershipService`.
Use `RolePolicyService` for write permissions and audit grants in the same
transaction. Viewers retain read-only band access.

## API sketch

These routes and changes are proposed. The public auth POSTs require the
configured web origin and CSRF proof. Public requests do not select a band
or supply a role directly.

| Surface | Proposed contract |
| --- | --- |
| Existing Google start and callback | Preserve state validation. An established subject may sign in. For a new subject, verify the email and carry the result and optional invite binding in a short-lived server-side challenge. Require confirmation before signup and before consuming an invite. |
| `POST /auth/signup/complete` | Confirm verified Google handoff and consume the invite, claim bootstrap with band name, or enroll under `allowlist`/`open`. Recheck current policy and commit before issuing a session. |
| `POST /auth/magic-link/request` | Accept `{ email, inviteToken? }` from the web form. Resolve an optional invite server-side, bind the challenge to that invite, and return the generic `202`. |
| `GET /auth/magic-link` (web) | Render the confirmation page. The browser holds the token from the fragment. |
| `POST /auth/magic-link/redeem` | Accept `{ token, bandName? }` with browser binding and CSRF proof. Verify and atomically claim the token and any related grant. Issue the ordinary session on success. |
| `POST /auth/magic-link/enroll` | Require a session and recent re-authentication. Start mailbox verification for the current operator. At redemption, require the same operator session as well as the browser binding. |
| Existing invite acceptance and onboarding | Keep signed-in invite acceptance for existing operators with verified email proof. Enforce the workspace-creation policy on the server even for direct API calls. An invite's band and role come from the invite row. |

## Threat model

| Risk | Proposed control |
| --- | --- |
| Account takeover via email collision, unverified identity or changed address | Verified proof for new grants, subject-based Google login, explicit linking with both credentials, unique identities and audited changes. Fail closed on collisions. |
| Invite theft, replay or race with revocation | Bind the challenge to the verified email and specific invite. Reread at redemption and conditionally consume the grant in the membership transaction. Keep role input server-controlled. |
| Login CSRF, forwarded links and mail scanners | Require confirmation on the initiating browser and a same-origin POST with browser binding and CSRF proof. Reject a mismatched or absent origin at the web handler. Landing GET performs no authentication. |
| Enumeration, brute force and spam | Uniform public responses and comparable timing, including disabled or misconfigured delivery. Rate-limit requests and redemptions per trusted client address, normalized email digest and instance. For an initial configuration, try three requests per address per 15 minutes, with separate client and global ceilings. Fail closed on dispatch if abuse controls are unavailable. |
| Token leaks and open redirects | Short expiry, hashed storage, transient delivery, allowlisted app destinations, and token redaction for logs, traces, analytics and errors. Avoid putting secrets in audit data and use minimal retention for challenge metadata. |
| Cross-band access or role escalation | Host-admin policy, one-time bootstrap, checked invite role and artist, unchanged membership uniqueness, role checks, and verified artist context on protected requests. Audit policy version changes, grants and credential enrollment with bounded metadata. |
| Provider or process failure | Treat uncertain dispatch as uncertain. A user may request a fresh link within limits. Never send through an unconfigured adapter, and produce no provider writes outside the explicitly configured auth email flow. |

## Test plan

- Table-test the three policies with existing identities, pending, expired,
  revoked and wrong-email invites, allowlist canonicalization, malformed
  policy, exact domains and subdomain rejection, verified and unverified Google
  claims, and disabled mail. Use fixtures such as `member@example.com`.
- Test token expiry boundaries, browser and purpose binding, replay, parallel
  claims and revocation races against real transaction boundaries. Force audit
  failure to check rollback. Test first-owner races and email identity
  collisions. Check that sessions are issued only after commit.
- Test origin/CSRF failures, malicious redirects, scanner GETs, response and
  timing parity, rate limits across processes, provider failures, store outages,
  and redaction. Use the mock outbox to assert sends only for eligible requests
  and zero real calls in dev/tests or with missing deployment credentials.
- Exercise Google and invite onboarding, magic-link enroll/login, and supported
  browser flows on split web/API hosts. Verify old memberships and role
  restrictions, an invited viewer's read-only band access, and rejection of
  cross-band reads or writes. Exercise Google-only operation on upgrade and
  after turning magic links off.

## Rollout plan

1. Add the schema and policy resolution with `invite_only` as the default.
   Inventory existing identities, confirmed owner access, and new-instance
   bootstrap before enforcing account creation checks. Preserve existing
   operator IDs and memberships. Exercise the first-owner path on an empty copy.
2. Enable enforcement on a test instance with Google sign-in and controlled
   invites. Verify preexisting members still sign in. Deploy with `invite_only`
   and magic links off. Require an explicit host-admin opt-in for `allowlist`
   or `open` and audit the applied policy.
3. Add magic links behind a separate opt-in. Verify mock delivery and abuse
   controls first. Review sender setup and exercise the chosen real adapter on
   a controlled instance before production activation. Review owner recovery
   before permitting a magic-link-only account. During a delivery incident,
   stop issuing and redeeming magic links, expire outstanding challenges and
   count on established Google credentials or the reviewed recovery path.

## Open questions for the owner

- Should `allowlist` or `open` be allowed to create workspaces by default, or
  should first-workspace creation be a separate host-administrator setting?
- Should explicit invites bypass the allowlist as proposed, and is exact domain
  matching sufficient for the bands that will use it?
- Is same-browser redemption acceptable, including when email opens on a phone?
  What is the recovery procedure for lost mailbox access or a magic-link-only owner?
- Who will operate the email sender, approve its retention and abuse budgets,
  and review policy change and recovery audit events?
- What deployment choice should replace the proposed bootstrap when recovering
  an instance that contains workspaces but has lost all owner access?

Email delivery, browser compatibility, timing parity and operating thresholds
are unverified until the design is implemented and tested.
