# StoryBoard social manager

Phase 1 is approve-and-post. Phase 2 records a local inbox and drafts replies. Phase 3a
stores a Monday draft and reads recorded snapshots. Phase 3b approves that
week locally and records a pasted analytics snapshot. Neither 3a nor 3b calls
a platform. StoryLiner stays a separate repo; its posting adapters and
Stalemate / Rad Dad voices were ported here. Do not archive it.

Official API pages were checked on 2026-10-15 before this code was written.
Meta developer HTML returned HTTP 403 from this environment; those citations
use the official URLs plus Meta's published limit text as reported on the live
guides that day.

## Hard rules (all phases)

- Nothing posts without an explicit `ApprovalRequest` (`actionType=social_post_batch`,
  `status=approved`, `approvedAt` set) and an audited owner decision.
  The approved snapshot is immutable; durable claims prevent replay or concurrent
  clicks from sending twice. Failed or uncertain sends require platform review,
  never an automatic retry.
- An ID alone does not prove public publication. Mock sends are `simulated`,
  YouTube receipts follow the state read back from YouTube (`private_upload`
  unless a readback says otherwise), and TikTok init receipts are
  `processing`. Only confirmed public post receipts are `posted`. Lost
  responses and interrupted sends stay unconfirmed.
- Every send attempt records `SocialSendLog` before the provider call and
  finalizes it with the result. Interrupted attempts retain an unknown outcome.
- Free official APIs only. No scraping, no browser bots, no X/Twitter.
- App secrets stay in env vars; publishing tokens stay in encrypted,
  artist-bound `IntegrationConnection` blobs matching the approved account. Never
  commit tokens.
- Caption drafts use a neutral voice by default. A saved, artist-scoped
  `SocialVoiceProfile` selects its built-in voice even after a workspace rename.
  An account-mismatch check runs before every send.
- Manager chat and Ask StoryBoard still will not draft or publish. Ask
  StoryBoard can answer `social_status` from records already stored for this
  band: the last confirmed public post, pending social approvals, stuck
  receipts, and promotion-kit tasks due in the next 14 days. That read does
  not call a model, Metricool, or a native platform. Manager shows the same
  read on the Social status card (`GET /manager/social-status`). Viewers can
  read it. Manager can save a weekly draft, approve that week locally, and
  record a pasted analytics snapshot. Those writes do not publish. The Social
  page is the only publish path.

## Video launch from one idea

Open **Social → Video launch** to prepare a full video and two posts using
the same teaser, one for each band profile. No show, connected account or model
key is needed. A member can also prepare a separate first-person share. Nothing
in this planner creates a drop, invokes Auto, approves a post or books a slot.

1. Supply the title, opening line and earliest public time with zone. The
   optional destination in the teaser is a public channel handle.
2. Review each draft. A revised opening updates untouched text. Check a retired
   phrase against custom edits and any pasted external draft. Watch the actual
   teaser to verify the opening text.
3. Compare the intended profile with the one shown in each composer. Check the
   page, linked profiles, Stories, existing uploads, drafts and scheduled queue.
   These are human checks. Matching labels do not establish provider identity.
4. Copy the exact owner brief after review. An optional assistant prompt uses
   just the title and opening line with common sensitive patterns removed.
   Possible credentials block the owner brief. Read the assistant preview
   for names and private details before sharing it. No model
   call or API credential is required. The existing connected caption tool is
   a separate flow.

Drafts last through Social tab switches within the same band. Leaving the page
can lose the draft. Store any needed brief privately before leaving. Verify
the actual platform status before any manual handoff or retry. Keep a replacement
on hold until the earlier queue entry is accounted for. Wait for the public
video and embedding permission before enabling a website player.

Rollback removes the planner tab and its in-memory helpers. No migration,
provider configuration or queue action is involved.

## Official limits and permissions (verified 2026-10-15)

### Facebook Pages (Graph API v23.0)

- Photo: `POST /{page-id}/photos`
- Video: `POST /{page-id}/videos`
- Feed text: `POST /{page-id}/feed`
- Show Event: disabled in this phase; it needs a separate durable approval
  and receipt before it can become a supported side effect.
- Permissions used in Connect: `pages_show_list`, `pages_manage_posts`,
  `pages_read_engagement`, `pages_manage_engagement`, `pages_read_user_content`,
  `pages_messaging`, `read_insights`
- App Review is not required when the app only manages Pages that the app's
  own admins already administer (Standard Access / dev mode).
- Docs:
  - https://developers.facebook.com/docs/pages-api/posts
  - https://developers.facebook.com/docs/video-api/guides/publishing
  - https://developers.facebook.com/docs/graph-api/overview/access-levels
  - https://developers.facebook.com/docs/graph-api/reference/page/events

### Instagram Content Publishing

- Create container `POST /{ig-user-id}/media`, then
  `POST /{ig-user-id}/media_publish`. Video containers must be `FINISHED`
  before publish.
- Media must be a public `https` URL. Business/Creator account linked to the
  Page.
- Live guide (Requirements → Limitations) states **100 API-published posts
  in a 24-hour moving period**. The same page's carousel section and
  `GET /{ig-user-id}/content_publishing_limit?fields=quota_usage,config` still
  document `quota_total` as **currently 50** / 86400 seconds. Phase 1 queries
  `content_publishing_limit` and refuses when `quota_usage >= quota_total`.
- Scopes: `instagram_basic`, `instagram_content_publish`, plus comment /
  message / insights scopes reserved for Phase 2–3.
- Docs:
  - https://developers.facebook.com/docs/instagram-platform/content-publishing
  - https://developers.facebook.com/docs/instagram-api/reference/ig-user/content_publishing_limit

### YouTube Data API v3

- Upload: `POST https://www.googleapis.com/upload/youtube/v3/videos`
  (`videos.insert`, resumable). Connect requests
  `https://www.googleapis.com/auth/youtube.force-ssl`, which covers insert,
  list, update, captions and thumbnails. Older upload-only logins must reconnect
  before any real upload so the channel and result can be verified.
- Official quota (2026-10-15): default **100 `videos.insert` calls per day**
  at **1 unit each** in the Video Uploads bucket, plus **10,000 units/day**
  for other methods. Daily reset at midnight PT.
- Default to **`privacyStatus=private`**. Check actual project restrictions and
  visibility on readback. An approved request alone never proves publication.
- An owner may instead choose unlisted, public now, or a scheduled public
  release for one approval. The choice, local time, zone, UTC time, channel,
  video, details and audience are bound to that approval. Auto never carries
  one out, even for private uploads. A scheduled release is YouTube-only.
  Review each other destination separately to prevent an immediate send.
- A schedule is `status.privacyStatus=private` plus a future UTC
  `status.publishAt`. YouTube accepts it only for a private, never-published
  video, and a past time publishes at once. BandDuder rejects elapsed,
  missing and repeated local times at approval, again at execution, and
  before each upload chunk.
- Reusing a private upload calls `videos.update` with `part=status` only. Every
  writable status value read just before the change is sent back. The title,
  description, tags, thumbnail and captions are not in the request.
- Only a live receipt from this band and channel can be reused. The browser
  sends a saved target ID, never a video ID. Details, audience and publication
  history are compared with the reviewed copy first. One receipt can back one
  release.
- `videos.list` decides the recorded state. Public counts only when YouTube says
  public and processed. The public oEmbed endpoint is extra evidence that the
  watch link answers. It does not prove playback everywhere. Blocks, age limits
  and rejections are recorded separately. Use **Watch on YouTube** on a
  confirmed public receipt to check playback. A schedule has no watch link.
- **Check YouTube** (`POST /social/posts/:id/youtube-check`) is an owner-only
  read. It settles uncertain results and confirms a passed schedule. It never
  uploads, updates or resends. There is no background poll.
- Docs:
  - https://developers.google.com/youtube/v3/docs/videos/insert
  - https://developers.google.com/youtube/v3/docs/videos/update
  - https://developers.google.com/youtube/v3/docs/videos#status.publishAt
  - https://developers.google.com/youtube/v3/determine_quota_cost
  - https://developers.google.com/youtube/v3/guides/quota_and_compliance_audits

### TikTok Content Posting API

- Phase 1 uses **upload-to-inbox / draft**, not Direct Post:
  `POST /v2/post/publish/inbox/video/init/` (`video.upload`).
  Photos use `/v2/post/publish/content/init/` with `post_mode=MEDIA_UPLOAD`.
- Init returns a `publish_id` tracking asynchronous transfer. It is logged
  as `processing`, never as a delivered inbox draft or public post. Check
  TikTok for completion and finish publication in the app.
- Unaudited clients: private / `SELF_ONLY` for Direct Post; inbox draft is
  the supported unaudited path.
- Docs:
  - https://developers.tiktok.com/doc/content-posting-api-get-started-upload-content
  - https://developers.tiktok.com/doc/content-posting-api-get-started
  - https://developers.tiktok.com/doc/content-sharing-guidelines

## Phase 1 — approve and post (built)

Flow: drop a photo/video file (drag-and-drop or picker, including phone)
or an optional public URL + note → chunked store on the server with
progress → the manager LLM drafts 2–3 caption variants per platform
(template fallback when `OPENAI_ENABLED` is off) → one **Approve & post** →
adapter calls from the local file → separate confirmed-public, private-upload,
processing, unknown, or simulated receipts. Configured caption-provider errors
return a sanitized failure with no drop or approval created; templates are
reserved for explicitly disabled or unconfigured caption generation.

Caption prompts separate note data from fixed instructions. Instruction overrides,
role delimiters, and similar attacks in notes or fact fields are rejected before
the provider call, including when templates are used. Validation rejects malformed
or incomplete batches and detected unsupported links, dates, times, prices,
locations, venues, lineups, and hashtags across every caption, title, and variant.
Generated wording must use supplied fact spans and a small presentation vocabulary;
venue and lineup relations also require evidence. These conservative lexical
checks can reject otherwise reasonable paraphrases and do not verify whether a
user-supplied fact is true; the owner must review every caption.
`#chicago` and other recognized city tags require that place in the data. Instagram/TikTok stay short;
Facebook is longer; YouTube is a title plus description.

Caption SDK calls have a 30-second timeout and no retries. Before each call,
`ArtistAiUsageDaily` atomically reserves one attempt for the active band across
API processes using the database's UTC day. `SOCIAL_CAPTION_DAILY_CALL_LIMIT`
defaults to 100; zero disables calls. Failed, rate-limited, timed-out, or invalid
responses consume their reservation. A missing migration, unavailable database,
invalid setting, or exhausted cap blocks generation with no fallback draft.
Disabled/unconfigured LLM templates do not consume a call. Apply the forward
`20261219210000_artist_ai_usage_daily` migration before enabling drafting.
This cap covers Social caption calls; it does not change Manager chat budgets.

| Platform | How Phase 1 sends the file |
| --- | --- |
| Facebook | Local photo as `source` upload; local video as Graph **resumable** `upload_phase` start/transfer/finish. Public `https` URL still works. |
| Instagram | Video: resumable (`upload_type=resumable` + rupload). Photo: hosted token URL (`API_URL` must be public https) or an existing `https` URL. |
| YouTube | Resumable `videos.insert` from the stored file (chunked `Content-Range`) |
| TikTok | Inbox draft via **FILE_UPLOAD** (`video_size` / `chunk_size` / `total_chunk_count`) then PUT chunks. `publish_id` only. |

Local files live under `SOCIAL_MEDIA_DIR` (default `data/social-media`). Photos
max 20 MB, videos max 2 GB, 8 MB chunks. Official transfer docs:

- https://developers.facebook.com/docs/graph-api/video-uploads
- https://developers.facebook.com/docs/instagram-platform/content-publishing
- https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol
- https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide

Connect buttons (owner-only) start OAuth for Meta, YouTube upload, and TikTok.
Publishing requires a verified, encrypted connection for this band; global
env-var tokens cannot silently choose a destination for another workspace. `SOCIAL_ADAPTER=mock`
is the default; mock mode provisions workspace-bound accounts so local demo
never talks to a live API.

## Phase 2 — reply inbox (local digest, built)

The digest is local. StoryBoard does not call Meta, YouTube, TikTok, or any
comment or messaging API. Webhooks and polling are not implemented. TikTok
stays a manual reminder (no ordinary-developer reply API). Standing auto-rules
stay off.

Each pasted item is triaged (`thanks`, `question`, `booking`, `troll`, `spam`)
and can get a drafted reply in that band's voice using
`SocialVoiceProfile.confirmedFacts` only. Unknown facts are flagged for Jeff
instead of being invented.

Daily digest: checkboxes + **Approve selected**. Each selected draft gets one
local `ApprovalRequest` (`actionType=social_reply_draft`, `status=approved`,
`approvedAt` set). That action is not executable. Approving the same draft
again does not add a second row. Zero `SocialSendLog` rows are written.

- `GET /manager/social-inbox` lists the open band. Booking and venue DMs come
  first. `?category=` filters `thanks`, `question`, `booking`, `troll`, or
  `spam`. Viewers can read.
- `POST /manager/social-inbox` records a paste, including a TikTok reminder.
- `POST /manager/social-inbox/:id/draft-reply` saves one local
  `SocialReplyDraft`.
- `POST /manager/social-inbox/approve-selected` approves the checked drafts.

Members can record, draft, and approve. Viewers cannot. Another band's item
is not found. Client DTOs omit secrets, bearer URLs, and local storage paths.

Permissions still unused until a later live-read phase:
`pages_read_user_content`, `pages_manage_engagement`, `pages_messaging`,
`instagram_manage_comments`, `instagram_manage_messages`. YouTube
`comments.insert` (50 units) is also unused, although the connected
`youtube.force-ssl` scope would allow it.

## Phase 3 — weekly plan and analytics

Monday plan from the show calendar: promo-arc items per confirmed gig plus
filler ideas from `SocialMediaAsset`. A member approves the week in one pass
(`SocialWeeklyPlan`).

### 3a — local draft and recorded reads (built)

- `GET /manager/social-weekly-plans` and `GET /manager/social-weekly-plans/:id`
  list saved plans for the open band.
- `POST /manager/social-weekly-plans/draft` writes a local `drafted` plan from
  confirmed gigs and ready `SocialMediaAsset` rows. Members can save it.
  Viewers can read it. A week already waiting or approved is left unchanged.
- `GET /manager/social-analytics-snapshots` and
  `GET /manager/social-analytics-snapshots/:id` return snapshots already
  stored for the band.

### 3b — one-pass approval and pasted snapshots (built)

`POST /manager/social-weekly-plans/:id/approve` approves a drafted week.
Each readable item gets one local `ApprovalRequest`
(`actionType=social_weekly_plan_item`, `status=approved`, `approvedAt` set).
That action is not executable, so approving it cannot post. Approving the
same week again does not add a second row. Zero `SocialSendLog` rows are
written. Meta, YouTube, TikTok, and GoatCounter are not called.

`POST /manager/social-analytics-snapshots` stores a pasted baseline or weekly
snapshot for GoatCounter, Facebook, Instagram, YouTube, or TikTok. Counts are
reach, views, followers, subscribers, landing-page arrivals, qualifying plays,
spend, and a note. A GoatCounter snapshot can also store site code `stalemate`
or `raddad`, UTM attribution (`utm_source`, `utm_medium`, `utm_campaign`,
optional `utm_content`), and a local pass or fail for the production checks.
`baselineKind` is `historical_prelaunch` or `launch_refresh`. A launch refresh
does not replace the Dec 17 historical counts. Secret-like fields, bearer URLs,
and local storage paths are rejected. The response is redacted.

`GET /manager/prelaunch-analytics` reads that handoff for the open band.
Stalemate and Rad Dad have equal marketing priority. Readiness is `completed`,
`pending_verification`, or `launch_blocking`. Rad Dad launch blockers are marked
`AWAITING TRAVIS`. The production checklist is a GoatCounter hit check, a UTM
capture check, a bio/Linktree click-through check, and the baseline refresh
gate. The route does not call GoatCounter, Meta, YouTube, or Metricool.

Page Insights, IG Insights, YouTube Analytics, and TikTok Display reads are
still not called. Client DTOs omit storage paths, bearer URLs, and secret-like
metric fields. Stalemate and Rad Dad drafts use the saved voice, or the band
name when no voice is saved. An unknown band stays on the neutral voice.
Venue/promoter "share their post" work stays a manual reminder.

## Data model (Phase 1 + later)

```
Artist
  └ SocialVoiceProfile          one voice per workspace (stalemate | rad_dad | unknown)
  └ SocialAccount               connected Page / IG / channel / open_id + bound voice
  └ SocialMediaAsset            public https media
  └ SocialPost                  one drop
       └ SocialPostTarget       per-platform caption / Event flag / platform id
       └ SocialSendLog          every attempt
       └ ApprovalRequest        the only authorization to send
  └ SocialInboxItem / SocialReplyDraft     Phase 2
  └ SocialWeeklyPlan / SocialAnalyticsSnapshot   Phase 3
```

`IntegrationConnection.provider` values `meta`, `youtube_publish`, and `tiktok`
hold encrypted OAuth secrets and verified destination IDs. Client DTOs omit
credentials, local storage paths, and provider media bearer URLs. Page tokens
never go in git.

## What Jeff still connects

1. Meta developer app (free), admin on both band Pages, Business/Creator IG
   linked to each Page, Messages → allow connected-tools access.
2. Google Cloud project, YouTube Data API enabled, OAuth consent **In
   production**, Connect YouTube once per channel. Optional compliance audit
   before public API uploads.
3. TikTok developer app + `video.upload`. Inbox draft works before the audit.

StoryLiner is not deleted or archived. Confirm before any later retirement.
