# StoryBoard membership invitations (phase 3B)

## Model

- Table **`ArtistMembershipInvite`**: `artistId`, normalized **`email`**, **`role`** (`ArtistMembershipRole`), **`tokenHash`** (SHA-256 of the raw token; raw token is never stored), **`status`** (`pending` | `accepted` | `revoked` | `expired`), **`expiresAt`**, **`createdByOperatorId`**, optional accept/revoke timestamps and **`acceptedOperatorId`**.
- Expiry defaults from **`INVITE_EXPIRY_DAYS`** in `.env` (default **14**).

## Who can do what

- **Create / list / revoke** invites: **owners** of the artist only (`RolePolicyService.assertOwner`).
- **Accept** an invite: any **signed-in** operator whose **email matches** the invite (case-insensitive, trimmed). Creates or updates **`ArtistMembership`** and refreshes **`sb_session`** with **`currentArtistId`** set to that artist.

## API (all require session except OAuth callbacks)

| Action | Method | Path | Notes |
| ------ | ------ | ---- | ----- |
| Create | `POST` | `/memberships/invites` | Send `{ artistId, email, role, sendViaSystemMail? }`. The response includes `token` and `acceptUrl`. The default queues a Gmail draft through `invite.send`. An explicit `sendViaSystemMail: true` selects the system mail path below. |
| List pending | `GET` | `/memberships/invites?artistId=` | Owner only. Rows include **`deliveredAt`**, **`deliveryChannel`**, **`deliveryLastError`** for delivery status. |
| Revoke | `POST` | `/memberships/invites/:id/revoke` | Body: `{ artistId }`. |
| Accept | `POST` | `/memberships/invites/accept` | Body: `{ token }`. Sets session cookie. |

**Membership admin** (same module, owner only):

- `GET /memberships?artistId=` — roster with operator email/name.
- `PATCH /memberships` — body `{ artistId, operatorId, role }` (guardrails: cannot demote/remove sole owner).
- `DELETE /memberships?artistId=&operatorId=` — remove a member (not yourself).

## System mail

Only an owner can request system delivery when creating an invite. The API
returns `deliveryChannel` as `system_mail` when the HTTP provider accepts the
message, `mock` for the local outbox, `skipped` when disabled, or `failed` on
error. The invitation link remains available for manual sharing. This path
never queues a band Gmail draft. The Team form keeps its existing default.

Set `SYSTEM_MAIL_HTTP_URL`, `SYSTEM_MAIL_HTTP_TOKEN`, and `SYSTEM_MAIL_FROM`
together. Production requires an HTTPS provider. The adapter posts
`{ from, to, subject, text, headers }` as JSON with bearer authentication.
A successful response may include a message `id`. With all three settings
blank, production delivery is disabled and development and tests use a
bounded in-memory outbox. Development and tests also stay on that mock when
the three settings name a non-loopback provider, so a leftover `.env` cannot
send a real message.

Use a public HTTPS `API_URL` for one-click unsubscribe links. Operators can
read or change their own `productUpdates` and `weeklyDigest` flags with
`GET` and `PATCH /notification-preferences`. A mail client can open
`GET /public/unsubscribe?token=…`, and a provider can submit
`POST /public/unsubscribe?token=…`, without a session to disable both.
Only the token hash is stored. The endpoint returns the same success
response for previously used and unknown tokens. Invitation emails carry a
mailto unsubscribe address. Security emails omit unsubscribe headers.

## Onboarding without seed

- **`POST /onboarding/artist`** — body `{ name, slug? }`. Allowed only when the operator has **no** `ArtistMembership` rows. Creates **`Artist`** + **owner** membership, audits, and sets **`currentArtistId`** on the session cookie. The onboarding screen calls this **Create workspace**. The operator is the owner and invites bandmates next.
- **`POST /onboarding/additional-artist`** — body `{ name, sourceArtistId }`. An owner starts another empty band from **Team → Start another band**. Members, songs, shows, and money are not copied. Switch to the new band, then invite its people.
- **Accept invitation** on onboarding pastes a link or token. **Team → Invite a bandmate** shows the link to share. A Gmail draft may be prepared; nothing is sent until a person approves and executes it. The screen says when no email has gone out.

## Security notes

- **Token**: single use in practice (status moves to `accepted`); brute force mitigated by long random token + hash-at-rest.
- **Email binding**: accept checks the authenticated operator’s email against the invite; wrong account gets **400**.
- **CSRF**: mutating API requests in **production** should send **`Origin` or `Referer`** matching **`WEB_URL`**. Next.js **RSC** server fetches set **`Origin`** from **`WEB_URL`** in `serverApiFetch`. Development allows missing headers when `NODE_ENV !== "production"`.

## Audit actions

- `membership_invite.created`, `.revoked`, `.accepted`, `.system_mail_sent`, `.system_mail_mock`, `.system_mail_unavailable`
- `invite.delivery.completed`, `invite.delivery.failed`, `invite.delivery.skipped` (automation worker)
- `artist_membership.upsert_via_invite`, role changes, removals, onboarding creates

See `docs/auth-operators.md` for the role capability map.
