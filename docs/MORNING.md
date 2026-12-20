# Morning booking: reconnect Gmail

Use this on a booking morning if pitches or reply checks are paused. Google
apps in Testing mode sign BandDuder out about every seven days, and an owner
can also remove access. BandDuder then marks the band `reconnect_required`
instead of failing silently.

Nothing is sent while you reconnect. BandDuder still does not search or
display the general inbox.

## What you will see

- An amber **Reconnect Gmail** banner at the top of every signed-in page for
  **owners** of this band. Members and viewers do not see it.
- On **Booking replies**, under Tracked Gmail threads: *Reconnect Google as an
  owner. Google signed BandDuder out, or the read-only Gmail permission is
  missing. Nothing was sent.*
- The **Morning booking inbox** (replies needing you, approvals waiting,
  expiring holds) cannot show new venue replies until Gmail works again. The
  overview itself has no reconnect button; use the banner above the page.

## Reconnect (owner only)

1. Sign in as an owner of the band you are booking for.
2. Tap **Reconnect Gmail** on the amber banner. That opens the per-band Google
   authorize route (`/integrations/google/authorize`).
3. Allow Gmail sending during Google consent. **Reconnect Gmail** does not ask
   to read mail. If you use reply checks or the Booking inbox **Inbox** card,
   tap **Connect inbox reading** in Booking inbox instead and allow
   **read-only Gmail** (`gmail.readonly`).
4. BandDuder returns with **Gmail connected**. Nothing was sent. To send a
   pitch, open **Approvals**, review the email, and choose **Approve and send**.
5. If the result says Google did not give lasting access, remove the existing
   Google OAuth app from that Google account's third-party access page. The
   consent screen may still show the pre-cutover app name. Then reconnect and
   grant the Gmail permissions you need.

Stored tokens are replaced, not deleted, so a reconnect picks up the same
band. A cancelled Google sign-in leaves the previous connection unchanged.

## After reconnect, check the morning list

1. Open **Booking replies**.
2. If this deployment has reply tracking on, an owner can enable **Periodic
   reply checks**. If checks are still off after a pitch has been sent,
   an owner can choose **Turn on reply checks** from Approvals. Both controls
   require Gmail read access.
3. Tap **Check for replies**. BandDuder looks only at campaign threads it
   created.
4. The Morning booking inbox then lists replies that need you, pending
   approvals, and holds that end today or soon.

Reply tracking also needs `GMAIL_REPLY_SYNC_ENABLED` on the server. If the
inbox says reply sync is disabled on this deployment, reconnecting Gmail
still restores drafts and sends through Approvals, but automatic reply checks
stay off. See the [developer runbook](developer-runbook.md) and
[Google OAuth](integrations-google-oauth.md).

## What reconnect does not do

- It does not send mail, create drafts, or approve anything.
- It does not turn reply checks on by itself; an owner still opts in.
- It does not read mail outside BandDuder-created campaign threads.
- Members and viewers cannot reconnect; ask an owner.
