# Guardrails

This file records permanent repository guardrails. Each entry names the failure, the invariant that now prevents it, and the test or check that holds the line.

## Booking agent availability fixtures
- The agent test double assumed every opportunity query used a stage list. Keep the negotiation and date window queries distinct. The agent open dates test in `booking-agent-tick.test.mjs` covers holds through their final day, expired and undated expiries, offers, confirmed dates and other bands.

## Social reply review
- A stale owner screen could save an old door time by appending a word. Recompute an unedited draft under the band lock before editing or approving. The stale doors test in `apps/api/test/social-inbox.test.mjs` checks the rejected edit leaves the ID, audit and owner flag untouched and a fresh redraft can be edited.
- An orphaned source key made changed, failed, sent and pending replies look locally approved. Preserve delivery states, require the matching link and evidence for a local receipt, and keep conflicts read-only. The API source-key and simulated receipt cases and the web inbox card test check these outcomes.
- Indented internal notes passed approval even when the digest flagged them. Use `socialInboxDraftFlags` for the digest, phone, owner and DM checks. The shared, API and phone inbox suites cover indentation, blank notes, removing a note and approval afterward.
- A same-line internal note such as “That is not on file. Needs Jeff: doors” passed owner approval because the digest only matched a note at the start of a line. Keep `Needs Jeff:` held wherever it appears in the saved reply, and leave ordinary prose such as “The club needs Jeff to check.” unflagged. The shared digest test, the social-inbox unit test and the phone inbox test cover that same-line hold.
- A second identical tap looked uncertain. A successful bound replay creates zero new approvals and confirms the same local decision. The phone test rejects mismatched IDs, counts or send flags. The API unit and integration races require one stored decision, one winner against Skip and separate audit evidence per actor. Check reviewed siblings before advising a DM redraft.
- A page of spam could hide every later DM. Page in received-time and ID order, classify current text and keep the 50-decision limit, pause and cap stops. The API sweep test puts a stale-flag DM after a full page of spam and trolls.
- Home and the digest read one approval per draft. Batch source keys within the open band, restrict digest evidence to displayed items and share facts and opt-out reads across a DM selection. The API inbox tests count reads and isolate foreign keys.
- Home passed an undefined band name into an optional string prop. Omit the name when unavailable and pass the current band's name when present. `apps/web/test/home-hub.test.mjs` checks both paths alongside the band-scoped alert.
- A broken JSX condition exposed Review reply for members and closed drafts. Keep it on readable owner comments only, keep checked comments out of DM approval and lead with the highest-priority group. The rendered card tests exercise role, history, hidden text and booking priority.
- A substring match let June 12 answer June 1. Match whole dates in both hold checks and quoted facts, including an explicit year. The shared inbox suite checks ordinals, other nights, ISO dates and mixed facts.
- Named song requests picked up a venue from the same words. The shared inbox test keeps “Can you play Harbor Light?” on the song hold without quoting a place. Keep negative opt-out controls on an author who has not already opted out, as in the API “Don't write me off” case.

- A stale selection could approve revised wording on another device. Serialize inbox changes by band and give changed drafts a fresh ID. The unit and integration social-inbox tests cover stable retries, concurrent redrafts, approval racing a revision and rejection of an entire selection containing an obsolete ID.

- Older races could leave competing drafts for one comment. Hold automatic replies and reject even a single selection on ambiguous items. The social-inbox legacy duplicate test requires a fresh review after consolidation.

- A competing draft must never override an approved reply or hide a hold. Social inbox and controlled automation integration tests verify safe approval retries, an explicit reviewed warning and a recorded automation hold.

- A newer abandoned draft hid reviewed replies. The shared presenter test puts delivery history first. Phone and API social inbox tests keep sent, failed, pending and linked replies out of local approval and redrafting. Check the original conversation after a failed delivery.

- A later local approval could hide a failed or sent delivery. Shared tests prioritize those states, API tests reject misleading redraft messages and controlled automation tests ensure neither a direct retry nor the sweep attempts an uncertain reply.

- Retrying a prior local approval could obscure a failed, sent or pending reply on the same comment. The legacy duplicate test now requires a conversation check before returning a successful retry.

## Owner reply changes
- Extra spaces or a line break in “not sure” bypassed the uncertainty check. Match whitespace consistently and reject both variants in the social inbox integration test.
- A lost edit response hid typed words and a completed skip still offered next steps. The phone test aborts a save, checks the copyable text and verifies skip clears outdated guidance.
- A changed comment with missing facts could become impossible to close. Allow a fresh draft or an owner skip while retaining the Auto hold. Controlled automation tests cover doors, booking, negative and unclear updates.
- After an owner edit or skip, a later paste of the same comment ID can replace the source and redraft. Relaxed owner review then offered Approve on that new draft. Keep a redraft on an owner-only comment skip-only, and keep a first-time doors question reviewable. The social-inbox unit test covers the changed-comment skip, and the owner phone test still expects “This comment changed.”
- After a reply was approved, a later paste of the same comment ID with new wording kept the old approved comment and dropped the new paste with no error. Keep the approved wording, refuse the changed paste, and send nothing. The social-inbox unit test covers the kept approval and the refused change.
- A skip-only changed comment stayed off the Home alert, so an owner who started from Home could miss it. Keep that skip-only draft on the private alert, still without comment text. The social-inbox unit test covers the alert before and after the owner skip.
- Saving an edit as a normal draft would expose it to bulk approval and Auto. Keep the comment owner-only through changes, use a new draft ID for each revision and require another decision. Social inbox and controlled automation integration tests cover stale taps, simultaneous edits, changed comments and a later Auto rule.
- After an owner edit, the saved reply is `pending_approval` until that owner approves it. A later comment-path check treated every `pending_approval` as already submitted, so Approve on the edited reply failed. Let the individual owner path approve that edited draft. Keep bulk approval blocked, and keep a failed or sent sibling on the conversation check. The social-inbox unit test edits one comment reply, refuses bulk approval, then saves the owner decision.
- Skipping is a decision to leave one comment unanswered. The owner phone test distinguishes Cancel, Decide later and Confirm skip. The integration test verifies skip creates no approval and cannot enter bulk approval.

- Short edits could bypass the ambiguity check. Share the normalized wording check with Auto. The social inbox integration suite rejects “Not sure”, “Possibly” and full-width “ＴＢＤ”. The isolation suite compares edit and skip against missing drafts across bands.
- Opening booking and missing-fact comments for owner review dropped the reply wording check, so an owner could save “Not sure” or “Pay us $500.” Keep ambiguous and payment-promise edits off the review path. Keep a short clear owner edit such as “Thanks!” and keep a priced answer such as “Tickets are $15.” reviewable. The social-inbox unit test covers those edits.

## Owner alert on Home
- The reply reminder added a second initial read and the review screen showed unrelated email setup. Owner reply browser tests require the initial Home aggregate, a refresh on return and no Gmail banner on the review screen. Gmail banner tests keep the booking prompt and prevent unrelated client reads.
- The Home comment alert named the platform but not the band. Keep the band name on that private reminder and keep comment text off it. The comment alert copy test checks both.
- The Home comment alert named the band and platform, but not that the provider account is unverified. Keep “Account unverified.” on that private reminder. The comment alert copy test checks that line.

- The transaction refused non-owners but the approval controller still entered the service. The isolation sweep checks all three comment review routes for member and viewer refusal before the service runs. Keep the transaction membership check for concurrent demotions.

- Cross-band isolation lacked a real foreign reply target. The isolation integration test now opens a valid second-band review as its owner, compares foreign read and approval attempts with missing IDs and checks reply history stays unchanged.

## Individual comment review
- A phone apostrophe or line break in an opt-out left the comment and earlier replies eligible for approval. Use the same risk-text normalization as Auto for inbox opt-outs and preserve the original wording for review. The phone-formatted opt-out test in `apps/api/test/social-inbox.test.mjs` checks the skipped comment, a stale owner tap and an earlier DM.
- Bulk selections did not bind a decision to the wording an owner saw. The individual review path checks membership, band, comment and reply under the band lock. The social inbox integration test rejects altered fields, different operators, old links, second taps and batches.
- An individual owner approval saved only record IDs, so later changes to the comment or reply went unnoticed. Save a hash of the exact local wording with the approval and check it on replay. Never copy the text into the payload, backfill older approvals, or treat the hash as provider identity or delivery. The unit and integration social-inbox tests cover changed wording, malformed and missing bindings, and unchanged replays.
- A bulk approve-selected replay did not prove the owner comment-review path. After a saved owner decision, retry the same `/comment-review/:draftId/approve` snapshot, require the saved binding even if a later bulk replay omits it, and keep a missing approval distinct from a failed or uncertain delivery. The social-inbox unit and integration tests cover owner replay, role loss, stale snapshots, missing bindings and delivery holds.
- A private Home reminder must never quote the comment or imply live delivery. Owner reply phone tests check two comments by the same person, a changed comment, one local approval and no automatic replacement.
- Social inbox hid individual review for unedited comments, so an owner on that screen only had bulk approval. Show Review reply for one eligible recorded comment, keep booking DMs off that path, and state on the review screen that the provider account and original post are unverified. Booking comments stay on the same owner path. The social inbox card test covers owner-only access, the booking-comment Review reply link, and the booking-DM exclusion.

- Repeated spaces hid eligible replies and phone punctuation bypassed an opt-out check. Keep exact unredacted wording on the review screen and normalize whitespace and apostrophes only for risk checks. Automation policy and social inbox integration tests enforce both behaviors.

- Keyboard apostrophe variants could bypass opt-outs. Automation policy tests cover seven forms in both the reply flags and the candidate scorer, including accents that split during Unicode normalization.

## Social inbox reply evidence
- An opaque item ID containing “9pm” caused a false invented-hours failure. Keep that ID pattern in the integration fixture. Check the fan's actual linked reply for the verified door time and invented hours. Keep credential and foreign-band assertions on the whole response.
- Thanks drafts assumed the commenter attended. Named band voices said “Glad you came” or “Glad you were in the room” for comments such as “Loved the set”. Thank someone for coming or watching only when that comment says so. Otherwise keep a neutral note. The shared social-inbox tests cover ambiguous praise, a video comment, a self-reported attendance line and a YouTube “Great show”.
- An owner edit could still save “Glad you came out” for a comment that never said the person attended. Keep that claim off the owner path unless the recorded comment says they came or watched. The shared helper, social-inbox unit test, and owner-review copy cover that edit.
- Praise such as “Just watched the live video” or “You guys were unreal” missed thanks triage, so the owner never got a review alert. Classify those lines as thanks and keep a question such as “What video is this?” on the question path. The shared social-inbox tests cover both.
- A compliment such as “What a show!” classified as a question and could draft “That is not on file.” Keep “what a” compliments off the question path, and leave a real ask such as “What time are doors?” as a question. The shared social-inbox test covers those lines, and the social-inbox unit test keeps “What a show!” reviewable without that missing-fact line.
- A greeting such as “How are you?” or a how-compliment such as “How cool is this song?” classified as a question and could draft “That is not on file.” Keep those lines off the question path, keep a thanks line such as “Loved the set?” as thanks, and leave a real ask such as “How was the show?” or “What time are doors?” as a question. The shared social-inbox test covers those lines, and the social-inbox unit test keeps the greeting reviewable without that missing-fact line.
- A greeting such as “How are you doing today?” still classified as a question and drafted “That is not on file.” Keep a greeting with today or tonight off the question path, and leave a real ask such as “How was the show?” as a question. The shared social-inbox test covers those lines, and the social-inbox unit test keeps “How are you doing today?” reviewable without that missing-fact line.
- A thanks line with a later ask such as “Loved the set. Encore?” or “Loved the set, encore?” classified as thanks and drafted “Thanks for the note.” Keep a thanks-only question mark as thanks, and leave a later ask on the question path. The shared social-inbox test covers those lines, and the social-inbox unit test keeps “Loved the set. Encore?” reviewable without the thanks-only reply.
- A longer ask after thanks such as “Thanks, can you send the setlist?” or “Loved the set, any chance of vinyl?” still classified as thanks and skipped the fact hold. Keep a leftover ask on the question path, and leave a praise line such as “Loved the set, so good?” as thanks. The shared social-inbox test covers those lines, and the social-inbox unit test keeps the setlist ask on hold.
- A leftover reply on a comment that now asks to stop showed Review reply, then failed as unavailable. Keep that leftover review skip-only so the owner can close it, and keep a current skip draft off the review path. The social-inbox unit test covers the leftover reply and still refuses review of a skip draft.
- A leftover reply on a comment that now reads as spam or a troll showed Review reply, then failed as unavailable. Keep that leftover review skip-only so the owner can close it, and keep a current spam or troll skip draft off the review path. The social-inbox unit test covers the leftover reply and still refuses review of a skip draft.
- A readable comment whose stored reply draft was hidden still showed Review reply, then failed as unavailable. Keep that hidden draft off Review reply, and keep Draft reply again. The social inbox card test hides Review on that draft. The integration test already refuses that review.
- Recording a comment left the owner without a draft or Home alert until a second tap. After a successful record, draft the local reply unless one already exists. Keep approval separate and send nothing. The social inbox card test checks the record path drafts once and still says nothing was sent.
- An opt-out such as “Please stop replying” or “Thanks, but don’t contact me” could still get a thanks draft. Skip the reply and keep skipping one comment separate from a later opt-out. The shared social-inbox tests cover those lines and leave “Don't stop believing” alone.
- Owner review reused the Auto opt-out hold, so a comment such as “Don't stop believing” drafted a reply, showed Review reply, then failed as unavailable. Keep owner review on the inbox opt-out. Auto can still hold a bare “stop”. The social-inbox unit test keeps “Don't stop believing” reviewable and still skips “Please stop replying”.
- Inbox opt-out matched a bare “please stop” or “remove me”, so “Please stop by the merch table” and “Can you remove me from the photo?” skipped the reply. Keep opt-out on a request to stop replies or contact. Leave a visit line, a guest-list removal, and a photo untag on the reply path. Still skip “Please remove me” and “Please remove me from your list”. The shared social-inbox test and the social-inbox unit test cover those lines.
- Inbox opt-out missed “Stop commenting” and “Don't comment”, so those comments could still get a reply draft. It also treated “Don't stop replying” as an opt-out. Skip a request to stop comments, and leave “Don't stop replying” on the review path. The shared social-inbox test and the social-inbox unit test cover those lines.
- Inbox opt-out also missed “Please stop DMing me”, “Never contact me again”, and “No more replies”, so those messages could still get a reply draft. Skip those asks too. The shared social-inbox test covers those lines, and the social-inbox unit test keeps a DM that says “Please stop DMing me” skipped.
- Inbox opt-out then treated ordinary lines such as “Don't reply with spoilers”, “Don't comment on the mix”, and “No more replies needed” as a request to stop. Keep a real stop ask skipped, and leave those ordinary comments on the review path. The shared social-inbox test and the social-inbox unit test cover those lines.
- Inbox opt-out missed “Stop sending me messages”, “Please stop texting me”, and “Don't send me messages”, so those messages could still get a reply draft. Skip those asks, and leave ordinary lines such as “Don't send me spoilers” on the review path. The shared social-inbox test covers those lines, and the social-inbox unit test keeps a DM that says “Stop sending me messages” skipped.
- Inbox opt-out also missed “Don't respond to me”, “Please stop responding”, “No more DMs”, and “Leave us alone”, so those messages could still get a reply draft. Skip those asks, and leave ordinary lines such as “Don't respond with spoilers” on the review path. The shared social-inbox test covers those lines, and the social-inbox unit test keeps a DM that says “Don't respond to me” skipped.
- A same-text re-paste after an owner skip reset `needsReply`, so the skipped comment looked open again. Keep an owner skip closed on replay. The social-inbox unit test covers that replay.
- After DM replies were approved, a failed list reload said those replies were not approved. Keep a successful approval distinct from a later reload failure. The social inbox card test checks that copy.
- A later comment from the same recorded author could still get a thanks draft after that author opted out. Skip further local replies for that band, platform, and recorded name. This is not a provider account. The social inbox unit test keeps another author and another band drafting.
- A refund complaint drafted “Noted.” That neither holds the request nor refuses a promise. Use a holding line with no refund, blame, or investigation claim. The shared social-inbox tests cover the vocal-and-refund comment.
- A complaint stayed off owner review and could still enter bulk approval. Keep complaint comments on the individual owner path, refuse bulk approval, and do not approve a draft that still contains Needs Jeff notes. The social inbox card test covers the owner link and the missing-fact hold.
- A booking DM that still named a missing date could be bulk approved, while owner review already refused a Needs Jeff draft. Keep that hold on the DM bulk path too, hide Select until the draft matches the facts on file, and keep Draft reply again. The social-inbox unit and integration tests refuse that approval. The social inbox card test hides Select on that draft and keeps Approve selected disabled if that draft is already checked.
- A Needs Jeff comment still needs its own owner review. Keep bulk approval of that comment on the owner-review refusal, not the DM missing-fact message. The social-inbox unit test covers a payment comment and a play-date comment.
- After a recorded author opts out, bulk approval of that author's earlier comment still needs its own owner review. Keep that comment on the owner-review refusal, not the DM opt-out message. The social-inbox unit test covers that later opt-out.
- A redacted DM could still be selected and bulk approved, while owner review already hides a redacted comment. Keep that DM off Select and refuse the bulk approval. Auto holds it too. The social-inbox unit and integration tests refuse that approval. The social inbox card test hides Select on that draft and keeps Approve selected disabled if that draft is already checked. The Auto integration test holds a thanks DM whose stored text includes a hidden token.
- A TikTok DM could still be selected and bulk approved, while Auto already holds TikTok and the card already says BandDuder does not reply on TikTok. Keep that DM off Select and refuse the bulk approval. A TikTok comment stays on the owner-review refusal. The social-inbox unit and integration tests refuse that DM approval. The social inbox card test hides Select on that draft and keeps Approve selected disabled if that draft is already checked.
- A booking comment with a fee could be bulk approved by a member. Keep booking comments on the same owner path as complaints. Booking DMs stay on the inbox bulk path. The social inbox card test covers the booking-comment Review reply link and still hides it for a booking DM.
- A Stalemate booking draft said “We'll look” with no approved review. Ask for the date, room, and offer without promising a look. The shared social-inbox test covers that booking line.
- A thanks comment that asked for payment stayed off owner review and could still be bulk approved. Keep financial or contract comments on the individual owner path. The social inbox card and owner-review tests cover “Thanks, please send payment”.
- A thanks comment that asked for payment drafted “Thanks for the note.” with no hold, so the owner could approve a reply that ignored the ask. Keep a payment ask on hold even when the topic list does not name it. The shared draft test and the social-inbox unit test cover “Thanks, please send payment” and leave “Thanks, that was priceless” unheld.
- A thanks line such as “Thanks, can you send the setlist” drafted “Thanks for the note.” with no hold, so the owner could approve a reply that ignored the ask. Keep a fact ask on hold even when the comment also says thanks. Leave a plain thanks comment unheld. The shared draft test and the social-inbox unit test cover that setlist line.
- A negative comment such as “This was terrible.” drafted “Noted.” and could be bulk approved. Hold that comment for the owner, and do not dismiss the fan. The shared draft test and the social inbox card test cover that line.
- A thanks line hid a refund or a negative review, so “Loved the set, I want my money back.” drafted “Thanks for the note.” Keep complaint and negative wording ahead of thanks triage. The shared social-inbox tests cover those mixed lines and leave a plain thanks comment on the thanks path.
- A refund question such as “Can I get a refund?” classified as a normal question and drafted “That is not on file.” Keep complaint and negative wording ahead of question triage too. The shared social-inbox tests cover that question and “What time are doors? I want a refund”, and leave “What time are doors?” on the question path.
- A redraft trusted the stored triage label, so a refund comment saved as a question could draft “That is not on file.” again. Classify from the current comment text on list, review, a same-text re-paste, redraft, Auto hold, and approval, and save that label on a write. Keep the recorded reply on a same-text re-paste. The shared digest test and the social-inbox unit test cover a stale question label on “Can I get a refund?”.
- After that label caught up, owner review could still approve the old question draft “That is not on file.” for “Can I get a refund?”. Keep an unedited comment draft on the reply current rules would write. If it is out of date, keep the review skip-only until someone drafts again. An owner edit stays on the owner’s wording. The social-inbox unit test covers the stale refund draft.
- After a recorded author asked to stop, an earlier reply from that author could still be approved, including an owner edit. Keep that earlier review skip-only until the owner skips it. The social-inbox unit test covers the later opt-out, and the integration fixtures keep opt-out comments on a different recorded author so the owner-edit path stays open.
- After a recorded author asked to stop, an earlier DM reply from that author could still be approved, and Auto could still send it. Keep that earlier DM unapproved until someone drafts it again. Auto holds it. The social-inbox unit test covers the later DM opt-out, and the Auto fixture keeps the opt-out on a different recorded author so later routine DMs stay separate.
- After the facts or classify rules changed, a DM could still be approved, and Auto could still send the old draft. Keep an unedited DM draft on the reply current rules would write. If it is out of date, leave it unapproved until someone drafts again. Auto holds it. The social-inbox unit test covers a stale refund draft and a door time that changed before redraft.
- After that check, a skip draft whose body started with “No reply.” still skipped the stale check, so a thanks DM could be approved as spam. Keep that skip draft unapproved until it matches the reply current rules would write. A real spam skip such as “Buy followers now” can still be approved. The social-inbox unit test covers the stale skip and the real spam skip.
- Owner review and the Home alert still trusted a stored spam label, so a thanks comment saved as spam could disappear from review. Keep review on the current comment wording. A real spam line such as “Buy followers” stays off that path. The social-inbox unit test covers the stale spam label, and the integration fixture uses a real spam body.
- A thanks comment saved as spam with `needsReply` false still showed Review reply, then failed as unavailable, and stayed off the Home alert. Keep owner review and the Home alert on the current comment wording, including that stored reply flag. An owner skip stays closed. The social-inbox unit test covers the stale reply flag.
- A later paste from the same author missed the edit warning when the earlier comment was saved as spam with `needsReply` false. Keep that warning on the current earlier wording. The social-inbox unit test covers the stale reply flag on that warning.
- A parking ask such as “Is there parking” or “Loved the set, is there parking” drafted a thanks or noted line with no hold. Keep that ask on hold unless a parking fact is on file. Ordinary parking-lot lines stay unheld. The shared social-inbox test covers the missing question mark and the thanks line.
- Auto skipped a thanks DM saved as spam with `needsReply` false. Keep the Auto sweep on the current DM wording. The controlled-automation integration test covers that stale reply flag.
- A next-show ask such as “When is the next show?” or “Where is the next show?” drafted “That is not on file.” with no hold. Keep those asks on hold unless a matching date or place fact is on file. Ordinary next-meeting and next-album lines stay unheld. The shared social-inbox test covers the next-show asks and those ordinary lines.
- A date ask such as “When do you play?” or “When do you play next?” drafted “That is not on file.” with no hold, while “Where do you play?” and “When are you playing?” already held. Keep those play-date asks on hold unless a matching date fact is on file. A song-timing line such as “When do you play that riff?” stays unheld. The shared social-inbox test covers those asks, a covering Friday fact, and the ordinary riff line.
- Complaint and refund comments classified as Unclear stayed off every Social inbox category filter except All. Add an Unclear filter so an owner can find those comments. The shared digest test keeps “Can I get a refund?” on the Unclear filter, and the social inbox card test shows that filter.
- Recording or redrafting while a category filter was on could hide the item just saved, because the list reloaded that filter. If the saved item is not in the filtered list, show All. The social inbox card test checks that record path.
- After a successful record or redraft, a failed list reload said the item was not saved or the reply was not drafted. Keep those writes distinct from a later reload failure. The social inbox card test checks both messages.
- Pasting an edited comment from the same author created a second local item with no warning, because the local id hashes the wording. Keep the earlier comment and tell the owner to check whether this is an edit. The social inbox tests cover the kept original and the phone notice.
- A local re-paste that only changed letter case matched the same local id, then treated the wording as new, deleted the draft, and could wipe an owner edit. Keep a local re-paste on the original recorded wording. Keep a provider id refresh on the exact source text. Match the recorded author without regard to case for the edit warning and a later opt-out. Keep `possibleEdit` on the record response even if Auto re-lists the inbox. The social-inbox unit test covers the case-only re-paste, the owner edit, the later opt-out, and a provider id refresh.
- A member could bulk approve a comment reply. Keep every comment reply on the individual owner path. DMs can still be approved in a selected batch. The social inbox card test hides Select on a comment and still offers it on a booking DM.
- A comment could still auto-reply if a band opted into Auto within rules. Keep every comment off that path, including the sweep. The controlled automation integration test holds a thanks comment after Auto is on, and the social inbox auto-hold source test checks the comment guard.
- The record form defaulted to DM, so a pasted comment missed owner review and the Home alert. Default Kind to Comment and keep DM available. The social inbox card test checks the default and the Comment hint.
- A Rad Dad weekly-plan thank-you said “Thanks for singing” with no attendance record. Thank the recorded venue only. The weekly-plan test covers that line.
- A weekly plan proposed a thank-you for a confirmed show that was not marked completed. Keep thank-you items on completed shows only. The weekly-plan test covers a confirmed show without a thank-you and a completed show with one.
- A weekly-plan idea said “the room” when the show had no location name. Use the recorded venue name, and skip the promo idea when neither the location nor the venue is recorded. The weekly-plan test covers both cases.
- A weekly-plan venue lookup followed `venueId` without checking the venue belonged to the open band. Scope that read by `artistId`, matching the other show queries. The weekly-plan unit test keeps a foreign venue name out of the draft. The campaign-guide unit test keeps a foreign venue name out of a generated caption and out of a ticket preview.
- A weekly-plan thank-you item was titled “Thank fans and the venue” with no attendance record. Title that item “Thank the venue”. The weekly-plan test checks the completed-show title.
- A Rad Dad weekly-plan reminder said “Bring the people who know every chorus” with no audience record. Keep that reminder on the recorded place only. The weekly-plan test checks the reminder line.
- A Rad Dad weekly-plan announce said “Come sing along” and a day-of idea said “The singalong is the point” with no attendance or format record. Keep those ideas on the recorded place and time. The show-promotion copy test checks those lines.
- A Rad Dad weekly-plan filler said a saved file “could open a singalong” with no format record. Keep that filler as an idea only. The show-promotion copy test checks that line.
- After comments left bulk Select, a drafted comment also lost Draft reply again. Keep redraft available for an unapproved comment, and keep Select on DMs only. The social inbox card test covers that split.
- After an owner skip, Social inbox still offered Draft reply again, but the API refuses that redraft. Hide redraft on an owner-skipped comment. Keep redraft for a skipped opt-out that the owner has not closed. The social inbox card test covers both.
- Social inbox mixed comment replies and DMs in one list, so owner comment review was hard to scan on a phone. Group Comment replies separately from DMs. The social inbox card test checks those headings.
- Social inbox named the platform and kind, but not that the provider account is unverified. Keep “Account unverified.” on each recorded item. The social inbox groups test checks that line.
- After comments left bulk Select, the reply-history phone test still tried to bulk-approve a comment. Keep that history check on a DM, and keep “Approve selected is for DMs only. Comment replies need the owner.” on the inbox. The social inbox groups test checks that line.
- The comment race test still allowed a bulk tap to approve a comment. Keep that tap on a 409. A redraft of the current matching draft can return beside an owner approval, but those two phones must not create two approvals or approve stale wording. An owner approval and a skip must not both succeed. The social-inbox unit test keeps review open after that matching redraft. The social-inbox integration race covers that split.
- Clearing the link on an already approved comment left that draft looking open, and Approve linked it again. A saved approval can replay only while that same draft stays linked to it. Keep that saved approval off review, the Home alert, skip, redraft, a later same-ID paste, and the Social inbox list as well. The social-inbox unit test covers the unlinked draft. The social inbox card test hides Review when a saved approval id is present.
- A stop-writing ask such as “Stop writing me” or “Don't write me” still drafted a reply. Skip those asks, and leave ordinary lines such as “Don't write me off” and “Stop writing songs about the road” on the review path. The shared social-inbox test covers those lines.
- A thanks comment that named another band's song drafted a generic note with no catalog hold. Keep that song unnamed, do not claim or deny it, and require an owner edit before approval. The shared social-inbox test covers “your song Dust Road” and leaves “Love this song!” unheld.
- “Can you play Harbor Light?” matched the booking phrase “can you play” and drafted a date-and-room ask. Keep a play request with no venue or date on a catalog hold, and keep venue or date play requests on the booking path. A song ask that only says “at the show” stays on the catalog hold. The shared social-inbox test covers those cases.
- The owner review screen said the provider account was unverified, but it did not say a local approval is only recorded wording. Keep saved, approved, submitted, and confirmed separate. The social inbox card test checks that review copy.
- A generic “Doors at seven” fact answered “What time are doors on Friday?” Keep a named night or room on hold unless the fact names that night or room. The same rule covers a Friday ticket-price question against a generic price. The shared social-inbox test covers the Friday doors question, a matching Friday fact, a venue-named doors question, and a Friday ticket question.
- “Is Friday’s show cancelled?” drafted a generic holding line with no show-status hold. Keep a named-night cancellation question on hold unless a fact names that night. The shared social-inbox test covers a generic confirmed-show fact and a matching Friday status fact.
- “Any chance of a vinyl release?” drafted a generic holding line with no release hold. Keep that question on hold unless a release fact is on file. The shared social-inbox test covers the vinyl question against an unrelated door-time fact.
- Merch, parking, and accessibility questions drafted a generic holding line with no named missing fact. Keep those questions on hold unless a matching fact is on file. The shared social-inbox test covers shirts, parking, and wheelchair access against an unrelated door-time fact.
- A generic merch fact answered “Do you sell shirts on Friday?” Keep a named night or room on hold for merch, parking, access, age, and release questions unless the fact names that night or room. The shared social-inbox test covers a Friday shirt question against a generic merch fact and a matching Friday merch fact.
- “What songs are you playing?” drafted a generic holding line with no setlist hold. Keep that question on hold unless a setlist fact is on file. The shared social-inbox test covers the setlist question against an unrelated door-time fact.
- “Is it all ages?” already had an age topic, but the missing-fact suite did not cover it. Keep that question on hold unless an age fact is on file. The shared social-inbox test covers the all-ages question against an unrelated door-time fact.
- “How long is the set?” drafted a generic holding line with no set-length hold. Keep that question on hold unless a set-length fact is on file. The shared social-inbox test covers the set-length question against an unrelated door-time fact.
- “Can I get on the guest list?” drafted a generic holding line with no guest-list hold. Keep that question on hold unless a guest-list fact is on file. The shared social-inbox test covers the guest-list question against an unrelated door-time fact.
- “Are you coming to Chicago?” did not hold a named city. Keep a coming-to city question on hold unless a fact names that city. The shared social-inbox test covers that question against an unrelated door-time fact.
- A fact that named Chicago still held “Coming to Chicago?” as a missing place, and “Where is the show?” ignored a recorded venue line such as “The show is at Harbor Light.” Keep those asks unheld when the fact names that city or room. A parking line that only says “venue” must not answer “Where is the show?”. The shared social-inbox test covers both covering facts and that parking line.
- A fact such as “The show is Friday.” still held “When is the show?” as a missing date. Keep that ask unheld when the fact names the show and the weekday. A door-time fact still leaves “When is the show?” on hold. The shared social-inbox test covers both facts.
- A fact such as “Shirts are at the table.” still held “Do you have merch?” because the merch ask matches “t-shirt” and not a bare “shirts” fact. Keep that ask unheld when the fact names shirts, hoodies, or merch. A Friday shirt question still needs a fact that names Friday. The shared social-inbox test covers both facts.
- A fact such as “Requests are welcome.” still held “Do you take requests?” because the request ask matches “take requests” and not a bare “requests” fact. Keep that ask unheld when the fact names requests. A Friday request question still needs a fact that names Friday. The shared social-inbox test covers both facts.
- A fact such as “Photos are allowed.” still held “Can I take photos?” because the photo ask matches “take photos” and not a bare “photos” fact. Keep that ask unheld when the fact names photos, pictures, cameras, or photography. A Friday photo question still needs a fact that names Friday. The shared social-inbox test covers those facts.
- A fact such as “Kids are welcome.” still held “Is it all ages?” and “Can I bring kids?” because the age fact match required “all ages”, “under 18”, or “18+”. Keep those asks unheld when the fact names kids, children, or minors. A Friday kids question still needs a fact that names Friday. The shared social-inbox test covers those facts.
- A fact such as “The set is 45 minutes.” still held “How long is the set?” because the set-length ask matches “set length” and not a minutes fact. Keep that ask unheld when the fact names a set length or a minute or hour count. A Friday set-length question still needs a fact that names Friday. The shared social-inbox test covers both facts.
- A fact such as “We sign after the show.” still held “Is there a meet and greet?” and “Will you sign after the show?” because the meet-and-greet ask matches “will you sign” and not a bare “we sign” fact. Keep those asks unheld when the fact names a meet and greet, signing, or autographs. A Friday meet-and-greet question still needs a fact that names Friday. The shared social-inbox test covers those facts.
- A fact such as “Support is The Night Owls.” still held “Who else is playing?” because the lineup ask matches “support act” and not a bare “support” fact. Keep that ask unheld when the fact names a lineup, opener, support, or opening act. A Friday lineup question still needs a fact that names Friday. The shared social-inbox test covers those facts.
- A fact such as “The room has a ramp.” still held “Is it accessible?” because the access fact match required wheelchair or accessible wording. Keep that ask unheld when the fact names a ramp. A Friday access question still needs a fact that names Friday. The shared social-inbox test covers both facts.
- A fact such as “Plus ones are welcome.” still held “Can I bring a plus one?” because the guest-list ask matches “plus one” and not a bare “plus ones” fact. Keep that ask unheld when the fact names a guest list or plus ones. A Friday plus-one question still needs a fact that names Friday. The shared social-inbox test covers those facts.
- An ordinary line such as “What room did you write that in?” or “Coming to the comments?” held a place fact, and a recorded venue line then answered that ordinary question with the show room. Keep a place hold on a show-location ask, and leave those ordinary lines unheld. “What room is the show in?” and “Coming to Chicago?” still hold. The shared social-inbox test covers those lines.
- Ordinary lines such as “Great hoodie”, “How many songs did you write?”, and “Are you free Friday to talk?” held a merch, set-length, or date fact, and a covering fact then answered those lines with show merch, set length, or the show date. Keep those holds on a merch, set-length, or date ask, and leave the ordinary lines unheld. “Do you have merch?”, “How long is the set?”, and “Are you free Friday?” still hold. “Coming to town?” still holds a place. The shared social-inbox test covers those lines.
- A named ask such as “Are you playing in Tulsa?” or “Are you playing Tulsa?” missed the city hold that “Play in Tulsa?” kept. Keep that named hold, and leave “Are you playing in the comments?” unheld. The shared social-inbox test covers those lines.
- A sentence-case ask such as “Coming to Chicago?” or “Play Free Bird” missed the named hold that the same words kept in lowercase. Keep those named holds when the comment starts with a capital letter. The shared social-inbox test covers both lines.
- A thanks line such as “Great show at Harbor Light!” held the venue name and hid Approve. An attendance line such as “I was at the Riverside Hall show Saturday” did the same. Keep those lines unheld, and leave a place ask such as “Coming to Harbor Light?” on hold. The shared social-inbox test covers those lines.
- “Do you take requests?” drafted a generic holding line with no request hold. Keep that question on hold unless a request fact is on file. The shared social-inbox test covers the request question against an unrelated door-time fact.
- “Can I take photos?” drafted a generic holding line with no photo-policy hold. Keep that question on hold unless a photo fact is on file. The shared social-inbox test covers the photo question against an unrelated door-time fact.
- “Is it 18+?” and “Can I bring kids?” missed the age hold, and “Can I bring a camera?” missed the photo hold. Keep those questions on hold unless a matching fact is on file. The shared social-inbox test and the missing-facts source test cover those lines.
- Meet-and-greet, rain-or-shine, and cash-only questions drafted a generic holding line with no named missing fact. Keep those questions on hold unless a matching fact is on file. The shared social-inbox test and the missing-facts source test cover those lines.
- Broad missing-fact holds treated ordinary lines such as “How long have you been a band?”, “Nice shirt!”, and “Ada said hi” as unanswered show questions. Keep those holds on the actual ask, and leave compliments and unrelated questions unheld. The shared social-inbox test covers those ordinary lines and still holds “Is Friday still on?”.
- “What time do you practice?” held a door time because the doors ask matched any “what time do you” line. Keep that hold on a door, show, or go-on ask, and leave a practice question unheld. The shared social-inbox test covers those lines.
- Ordinary questions such as “Where did you get that riff?”, “How old is this song?”, “Plus one for the encore”, and “What songs got you started?” still held a place, age, guest-list, or setlist fact. Keep those holds on a show-location, age-limit, guest-list, or setlist ask. The shared social-inbox test covers those ordinary lines and still holds “Where is the show?”, “How old do I have to be?”, “Can I bring a plus one?”, and “What songs are you playing?”.
- Ordinary lines such as “Great parking lot hang”, “That vinyl crackle is perfect”, “This mix is accessible to everyone”, and “21+ crowd energy” held a parking, release, access, or age fact. Keep those holds on the actual ask. The shared social-inbox test covers those ordinary lines and still holds “Where is parking?”, “Parking?”, “Do you sell vinyl?”, “Is it accessible?”, and “Is it 21+?”.
- A public booking comment that named a fee and a same-day yes must stay noncommittal. Keep the booking opener on date, room, and offer, and keep acceptance, availability, and deadline promises out of the draft. The shared social-inbox test covers the spring-festival $1,500 comment.
- Booking inbox draft starters promised a follow-up, availability, or a send. Keep those starters on a check with the band, and keep “I'll get back to you,” “we'd love to play,” and “send it over soon” out of the starter. The inbox-reader draft copy test checks those lines.
- Booking reply drafts for an offer or a date promised a callback, and a dated voice line said the date could work. Keep those drafts on a check with the band. The booking reply draft copy test checks those lines.
- A yes or interested booking reply locked the date or claimed open weeks with no confirmed calendar. Ask for the date and terms, and keep “lock it in,” “We can do,” and “dates that work for us” out of the starter. The booking reply draft copy test checks those lines.
- A quiet-venue follow-up claimed the band was flexible, locked an offer, or promised a later check. Keep those nudges on a date or offer question, with no calendar claim. The booking reply draft copy test checks those lines.

## Hey Duder
- Switching a second tab could send a time off or hold link to the wrong band and break the show link. Match the original band against the signed-in session before loading any source. The two-band browser case opens all three, checks the mismatch and returns to the show without losing private edits.
- The general agenda could not substantiate time off, shared conflicts or travel. Open the actual time off list for this band and leave private busy and travel warnings as text. Test all three targets and click through to the fixture member from the phone.
- A recheck after band midnight could wait forever for yesterday. Match the fresh check against remaining nights only. Preserve the wording and ask for new dates after the final night. Test midnight in Chicago, a late response after editing, and denied rechecks in both the drawer and page.
- Expanding quiet dates repeated the same availability advice. Keep one reminder across both states and count it in the expanded phone test.
- An incomplete plan explicitly assigned an undefined calendar during compilation. Omit the field until a valid check and reserve null for an outage. Verify both shapes in the booking request test and typecheck.
- A private booking plan omitted a show and hold already on the calendar. Use the same local dates and conflict checks as booking review. Test leap day, expired holds, one batch, safe links, filtered nights, edits, lost access and no event text or outgoing actions in the booking request and phone tests.
- A frame callback could run before the shortcut answer mounted. Move focus after the answer renders only when the user has not moved elsewhere. Exercise shortcut focus twice around the access-denied recovery.
- “Twenty one days” could shrink to one day and “less than” could become a minimum. Parse the entire duration after the reply question. Ask for clarification on unsupported bounds, compound numbers and “ago”. Test both question paths and keep unrelated follow-ups separate.
- Home lost the pitch topic after a network failure. Hide the previous answer but keep the topic during a retry. Interrupt a nine-day follow-up and assert the actual retried request is a pitch read.
- “Two weeks or more” defaulted to seven days. Verify fourteen days for the question and follow-up. Suggest an explicit minimum age for an unsupported strict cutoff.
- “The last week” lost the topic without an explicit number. Share duration parsing between initial and follow-up questions. Test a single implied week, a day, unsupported months and years, strict cutoffs and unrelated actions. Verify a month correction makes no new request on the phone.
- Addressing “Duder,” directly could expose a private request to general lookup. Verify bare greetings get the same private plan and metadata-only audit as “Hey Duder”.
- A greeted request to post omitted the no-post message. Apply the same greeting cleanup to the status answer and test the refusal with zero writes and zero model calls.
- “In the last two months” silently used seven days. Test last and past windows on the first question and the correction. Hide the previous Home result on invalid input while preserving the topic so the next correction works.
- Choosing a question shortcut lost keyboard focus when the button disappeared. Test that focus reaches the new answer without opening the keyboard.
- A comma after Hey or a colon after Duder could route a private pitch through ordinary lookup and record its text. Use the same greeting cleanup for routing and parsing. The service test covers punctuation, spacing, no provider call and metadata-only audit. The phone uses the comma variant.
- Unsupported month windows could show unrelated results or substitute seven days. Ask for a valid day or week count before reading, including follow-ups and out-of-range initial questions. Check the audit and request count.
- A path-aware email disclosure broke the disconnected preview test. Both banner fixtures provide a pathname and verify disconnected setup stays optional.
- Never show a previous Home answer as the result of a failed new question. Exercise an interrupted second request separately from the labeled history and retry in Hey Duder.
- A follow-up in weeks returned an unrelated overview. Test “two weeks” as a new 14-day read, and reject 1000 days before another question request. Preserve typed limits across both initial and follow-up reads.
- Clarifying which act should open skipped the question audit. Test a metadata-only event without the original request or venue details.
- Update draft and Undo disappeared with keyboard focus. Return focus to the local change field and assert both paths after clicking.
- At 200% text Undo squeezed the revision into a column one letter wide and the first question sat below the screen. Wrap the action onto its own line when needed and test readable width and initial visibility. Check the bottom edge of the enabled Ask button against fixed navigation at 200% after typing.
- Optional Gmail setup took priority over chat for a band without an account. Keep setup expandable on Duder and leave connected sender details, reconnection warnings and errors visible. Exercise account states in the banner tests and the disclosure on a phone.
- Earlier answers must disappear after a membership denial. Revoke the role after switching the shared session in another tab, assert a real 403 and check that the previous reply, question and history clear. A temporary network failure keeps the question available for retry.
- The phone question box was below the first screen. Check the full input, selected band name and saved chat destination at 390 × 844 in `hey-duder.spec.ts`. Keep the band name optional on Home and build both variants with strict optional props.
- Home Hey Duder hid that booking and questions work without a model key. Keep “No AI key needed.” on the Home ask panel. The Hey Duder copy test checks that line.
- “Hey Duder!” could send a private pitch request through general record search. Ignore the greeting for booking detection and extraction together. The booking service test forbids a provider call or the request text in the audit.
- “Can we get an opener?” returned unrelated records. Ask which band should open before reading opportunities or proposing a pitch. Keep the manager drawer’s existing chat and hold protections.
- “Actually, Saturdays only” lost the request. Limit a revision to one recognized change, keep the rest local, preserve custom edits and offer undo. The shared and browser tests reject exceptions, uncertain dates and delivery instructions.
- “Who hasn’t answered?” returned a general list. Check outgoing pitches with a visible age window and a mailbox reminder. The follow-up window uses a fresh read. Test reply direction, no repeated actions and clearing this page’s history on a band switch.

## Summary follows the visible band
- Returning through Menu after another tab switched bands left the old band in the header above a different report. Hide the entire report on disagreement, offer a reload and test recovery, outage, viewer access and zero proof audits in summary-band.spec.ts.
- A failed Summary read lacked an alert. In summary-scope.test.mjs verify all three reads use one band and no cache, missing access makes no requests and failures show a safe alert. Mount the draft status region before the result and verify the exact permission message.
- At 200% text the fixed header obscured the start of the band name when the draft button was centered. Give the button enough scroll margin to see the band and action together. Check the top and bottom of both elements against the actual phone controls in summary-band.spec.ts.
- Changing bands in a second tab could draft and audit the wrong monthly numbers, even after the visible band downgraded the editor to viewer. Pin every Summary read and the draft request to the membership on screen. Clear old drafts on band and month changes. In summary-band.spec.ts verify the displayed count, request header and stored audit band, and require a denied attempt to create no audit.

## Booking campaign recipients
- A campaign listed every venue in one pile, so Check Sent and They replied were hard to scan on a phone. Group recipients into Needs you, Check Sent, They replied, and Closed. The campaign follow-up test checks those headings.
- A campaign recipient showed a saved email with no check. Keep “Check this saved email before using it.” next to a saved address. The campaign follow-up test checks that line.
- Marking a campaign recipient Booked did not confirm a show, but the row did not say that. Keep “Recorded as booked. Confirm the show in Band Operations before promoting it.” on a booked recipient. The campaign follow-up test checks that line.
- A prospect row showed a saved buyer email with no check. Keep “Check this saved email before using it.” next to a saved buyer address. The prospects contact copy test checks that line.

## Settlement show picker
- The phone test expected a title alone after the settlement picker added dates. The mobile visual test now requires the full recorded date, time and zone for its UTC fixture.
- The settlement show list named only the title, so two nights at the same room were hard to tell apart. Include the recorded date when one is on file. The settlement show copy test checks that label.

## Venue rebooking
- After a show outcome said the band would play again, the venue card stopped at that label. Keep a private-pitch next step and send nothing. The venue rebook copy test checks that line.
- A venue with a show not paid as agreed still offered another date with no settlement check. Keep “Check the settlement before asking for another date. Nothing is sent.” when an unpaid show is on file. The venue rebook copy test checks that line.
- A venue marked would not play again still left the card with no next step. Keep “Do not prepare another pitch unless you decide to. Nothing is sent.” on that outcome. The venue rebook copy test checks that line.

## Booking follow-up recipients
- The weekly list could say the band was caught up while a campaign still needed dates. Keep the two creation links without that claim. The phone booking workspace test checks the next actions beside an expired reminder.
- A test opened Approvals without the route parameters used by reminder links. The approval reply checks now exercise both routes, a matching band and mismatched or repeated band parameters. Read neither the queue nor reply settings on a mismatch or missing access.
- The holds test expected a shared band key after Booking separated its panels. Check the holds key and props together and verify the three rendered panel keys remain distinct and band specific in the booking loop test.
- A date pause could erase the approval receipt when the last ready reminder left the queue. Keep the queue mounted for that band and suppress the empty message while dates need review. The phone booking workspace test verifies the receipt after refresh, the remaining venue and no execution.
- The scheduled mailbox test tried to approve a reminder for a nonexistent campaign. Use a saved campaign belonging to the band for both mailbox checks. In the same outreach integration test, a matching mailbox with a missing or foreign campaign must leave the request pending and unattempted.
- A missing Gmail message ID stored as `unknown` could qualify a reminder when the same placeholder appeared in the delivery and result. Treat it as unconfirmed. The scheduled legacy pitch cases in the cadence suite verify the original mailbox control and stop missing IDs before preparation and again at claim, with no provider call.
- A preserved form could take focus from the revision after a failed save and reload. The two-tab test counts the successful PATCH, simulates an outage on the second pitch and verifies focus stays on the refreshed revision with the original text preserved and saving disabled until review.
- A partially failed batch must preserve a successful recipient's own receipt. The tracked mailbox test in the cadence suite puts a failure first and checks the second address in both preview and preparation.
- A delayed focus on Recipient took the cursor back from Subject during immediate edits. Focus once when opening the form. The two-tab test in `duder-inline-approval.spec.ts` checks both tabs at each width, the selected field, saved recipient, subject and revision, and the stale tab's unsaved text before approval.
- Today used an empty approval as proof of a pitch. Give the positive manager-today fixture a matching campaign envelope and separately prove that an empty one offers no reminder or direct preparation.
- An absent receipt was described as a changed booker. Ask for a mailbox check when proof is missing. The cadence suite invalidates an approved scheduled draft's original receipt, covers two originals and a real draft, and verifies that the blocked claim calls no provider.
- Direct ESLint checks found implicit process globals in the cadence and do-not-contact fixtures. Keep the explicit Node import alongside the isolated database check and run the no-undef rule on both test files.
- A replacement contact inherited the former booker's thread before preparation, even when the old address was suppressed. Require the same normalized address in the original campaign slot and current band contact. Exercise both delivery modes, a mixed selection and a new contact record for the same mailbox in `booking-follow-up-cadence.test.mjs`.
- A saved approval and current contact could agree while the original pitch differed. Recheck the original address and thread before claiming a draft or send. Verify unchanged counters, pending deliveries and zero provider calls in the cadence suite.
- A wrong result or simulation could qualify a tracked reminder. Match the original recipient, campaign and provider receipt. Preserve isolated mock drafts only on the mock adapter. The cadence suite checks missing, duplicate and mismatched evidence, including an adapter change before review.
- The latest reminder could override the original thread or leave a stale quick review visible. Pin both the preview and subsequent draft to the original pitch. Recheck both paths in the cadence suite.

## Duder booking follow-ups
- On a phone the example warning could scroll offscreen and make sample nights look real. Label each draft preview where it appears and verify both headings and the visible example at 390 pixels.
- “Club 101” and an undated sentence could make fresh templates look stale. Match calendar dates after a heading instead of treating ordinary words or numbers as dates. Cover names with numbers, numeric dates and named months in both orders.
- Replacing the generated heading and date together could avoid verification. Each dated message must retain its own exact list even if another recipient’s draft still has it. Check both recipients and recheck after resetting an entire unsent batch.
- The follow-up template preview borrowed first-pitch wording and omitted the year. Use the live reminder formatter for the sample and verify both template kinds plus the actual phone preview.
- Matching a fixed introduction rejected “Here are the open dates we can offer” immediately before a valid list. Test varied wording with and without an additional date claim. Check the exact reviewed line separately from the introduction.
- A slash in Dallas/Fort Worth or a missing colon made a market heading fail approval. Allow punctuation in a heading before the exact date line. Check multiple place formats and reject another date on the same or following line.
- Preview only could record an outdated reminder as ready to send. Reuse the approval date check inside the preview transaction and assert a new hold leaves no preview or claim.
- A market name above an exact generated line made freshly prepared work look stale. Test a custom market heading and keep additional dated text subject to review.
- A blank line above an empty date slot kept the heading in front of a signature. Cover whitespace between the standalone heading and its token without rewriting saved text.
- Releasing an earlier hold pushed the reviewed sixth night off the shortlist. Recheck against the complete eligible window and cap only new suggestions and stored evidence at six. Test the unchanged draft through mock execution and a new six-night preview.
- A custom heading before an empty date placeholder treated the signature as a date. Omit only the standalone empty slot and its heading before rendering. Test that the undated draft still contains the original sign-off and can be approved.
- A colon or period after a heading made the same template fail repeatedly. Check punctuation with and without additional unreviewed dates before the generated line.
- A newly available night forced review even when all offered nights remained eligible. Check every listed night against the current options, refusing removed nights and changed windows.
- A viewer saw conflicting reminder instructions between Booking and Campaigns. Verify both views after switching a synthetic owner to viewer, with no reminder action in either.
- Hey Duder pointed to a mailbox when a campaign had expired. For a single verified match show the date issue and source without proposing a draft. Keep mailbox and contact checks ahead of new preparation.
- Viewers could follow paused reminders into a restricted review page. Test both saved and unsaved reminders with both permission levels and give viewers a next step they can use.
- A rejection followed by a released hold could reuse the rejected delivery and fail on a unique constraint. Test a fresh explicit request with identical text, keep the original rejection, refuse duplicate pending work and retain the scheduler’s original key.
- A generic note named no dates but a new hold made it stale. Bind undated reminders to the same campaign window and require a remaining eligible night for bounded campaigns. Test a new hold and a moved window separately.
- A custom heading could block a valid date line. Test bare headings alongside the reviewed line, a signature, changed dates and extra claims. Only the reviewed line may supply generated dates.
- At double text the contact date fit the page but the native picker clipped its year. Reduce the input’s horizontal padding and show the complete date beside it. Assert the year and inspect the enlarged picker.
- The campaign contact’s manual-send button and date field exceeded the phone width at double text. Constrain the action group and date field and verify the page width in the booking journey.
- After a hold changed, a stale approved reminder had no route back to review. Allow the existing revision-bound reset for unclaimed reminders only. Preserve all text and check duplicate resets, refusal after a delivery attempt and safe replacement after rejection.
- Three Pipeline siblings reused the same React key. Navigating to Campaigns left old approvals and hold controls on screen. Give each section a distinct band-specific key and test that keyboard navigation removes both old sections and leaves only one date notice.
- A late West Coast show could hide Saturday instead of Friday on a Central calendar. Expired holds could also suppress a valid date. Match the conflict check’s venue-local day and active hold rules. Exercise both in the same reminder.
- The phone test used an ambiguous opening pitch and stopped at the existing outreach guard. Start the test with the destination and an explicit request to open an existing show. Check the existing destination rules before navigating.
- A saved reminder could still appear ready after a campaign changed. Withhold the old preview, refuse approval and test rejection and fresh preparation for the new window.
- Changing a date inside a generated line could reuse the old evidence. Compare the actual generated line at review and delivery. Test a replaced date and a harmless greeting edit.
- Campaigns showed “None due” when a date check had stopped a reminder. Show the reason and a route to review the saved work or contact without enabling preparation. Check both Booking views on a phone.
- A reminder offered the same six January dates for unrelated March and May campaigns. Filter the shared calendar by each campaign before selecting six. Compare both previews with the saved approvals in one request and describe tentative dates only as possibilities.
- An expired or fully blocked campaign could still prepare a generic reminder. Test both conditions in list, preview and preparation. Never substitute dates outside the requested window.
- A new hold on an approved reminder date did not stop execution. Compare the reviewed window and dates inside the claim transaction and leave stale work unclaimed. Exercise a new hold with a recording adapter and assert zero calls.
- A new-draft check hid pending approvals when sync stopped or a campaign allowed sending. Keep the existing single-recipient review separate from permission to prepare new work. Exercise scheduled drafts, send approvals and ordinary drafts with sync off and a changed contact in ask-storyboard integration.
- “Who hasn't replied?” collapsed two shows for the same buyer and cited a campaign list. Keep each recipient and the last verified send date. Exercise the exact link, both campaigns, one reply and a simulated reminder in ask-storyboard integration and open the second recipient by keyboard in market-pitch-source.
- A test, draft, reminder alone, attempted send, sample address, wrong result or foreign nested record could qualify a follow-up. Require the original campaign receipt in this band before listing it or suggesting an addressed draft. Keep the reply, hold, uncertainty, suppression and stop checks. Exercise incomplete and cross-band records in ask-storyboard integration.
- A stale tab could prepare a follow-up to a new address. Duder's draft-only transaction rechecks the original destination and sender, opt-out, contact, cadence and matching thread. Exercise a contact edit after the suggestion and verify that no approval appears.
- A stale or incomplete sync looked like an unanswered pitch. Show the recorded limits, never assert that a thread was checked and keep a manual mailbox check even when a draft is due. Exercise disabled sync, an error, pre-pitch sync, resumed sync and audit redaction in ask-storyboard integration.

## Booking pitch receipts
- A simulated pitch gained credit from a later reminder draft in both What’s working and venue learning. Only count eligible initial drafts with independent evidence. Keep reported sends reversible and exclude reserved destinations. The mixed-history database test in outcome-learning and the report controls in whats-working exercise both paths.
- The follow-up limit could show an unconfirmed outcome without including it in the evidence list. The shared market-pitch-desk draft-limit test requires matching evidence and no provider claim in the brief.
- The phone screenshot showed two pitches in What’s working beside one receipt and a test. Use the same verified destination before counting provider mail for venue learning, preserve person-reported drafts and check both cards in market-pitch-source. The whats-working test covers unconfirmed and simulated outcomes.
- An incomplete test profile stopped the two-show phone replay before reaching the campaign. In market-pitch-source create a complete fictional booking profile and require each setup response to succeed before checking the visible labels.
- The browser suite required a real send label for simulated approvals. Both immediateSendFlow paths in booking-flow now require Test only, the no-email explanation and no Sent badge. Keep the separate positive receipt check in market-pitch-source.
- A reserved address without a subdomain increased the live pitch count. The Home scorecard checks the original destination against reserved email and public host rules. Its reserved-address test includes first pitches, follow-ups and a live-domain control.
- An earlier simulation could hide the real pitch waiting for a decision. Prefer the prepared pitch and its link. The market desk test checks both recipient orders and retains the simulation in the evidence list.
- Home and campaign rows labeled test sends as real. Only disclose the receipt classification for that recipient and link directly to the matching row. Exercise the real list and detail projection in market-pitch-desk, the simulated transport in pitch-send-retry and the labels in who-we-pitched.
- A realistic-looking message ID inflated the Home total. Require a verified send and preserve sample filters on the original destination, including follow-ups. See home-scorecard.test.mjs.
- A missing attempt time broke the summary. Keep an undated claim separate from a dated receipt and allow both to render, as checked by the missing delivery timestamps test.
- Test sends, a missing receipt or a receipt for someone else could displace a real pitch. Require a matching campaign, recipient, provider message and real send result. Keep simulations, manual reports, failures and unconfirmed attempts distinct in the desk and copied brief. Exercise both show orders in market-pitch-desk.test.mjs.
- A partial batch compared every address with one buyer. Match each draft by the recipient's position in the campaign or follow-up. Keep the successful recipient's evidence when a different email fails. The partial batch test also checks an actual contact change.
- Changing senders could turn an earlier pitch into a fresh recommendation. Preserve a verified historical send and require a manual mailbox check when the original sender cannot be verified. The old or private sender test checks the action and hides the unrelated mailbox.

## Booking reply evidence
- In CI an early scroll left the draft outside the phone viewport. In booking-answer load the saved reply link, require focus and visibility before repositioning for the image, and check the viewport again. Only the framing step can repeat.
- A consistent alternate sender could strand a deal. In deal-flow check the same sender or a member-logged call in the original conversation. Allow a reviewed booking without a new draft. Reject an unrelated sender and stale decisions.
- A generic stale-message warning hid the venue's specific date refusal. Keep the date check first in the acceptance transaction. The tracked-offer test in deal-flow checks both refusal reasons and zero committed events.
- An automatic message or contact edit prevented recording agreed terms. Require the latest human reply for acceptance, skip unsafe drafts with a reason and refuse stale decisions even when mail is paused. See deal-flow and the booking-answer phone link.
- An automatic response hid a human question. Keep the last real question available for manual reporting and correction while pausing drafts and reminders. Exercise both states in quiet-venues and booking-answer.
- Old drafts crowded out new questions. Keep superseded questions in history, outside the active and handled counts. Check before and after reporting the latest answer in quiet-venues.
- Date-only phone and text entries share a noon timestamp. Use entry order only between logged messages, keep real mailbox ties blocked and cover reminders, undo and deal acceptance in quiet-venues and deal-flow.
- Draft transport timeouts return a failed approval with unknown execution. Check both fields before recording the mailbox outcome in quiet-venues.
- A draft timeout stayed blocked after the mailbox check. Exercise uncertain, found and absent outcomes through the reconciliation service for answers and reminders in quiet-venues. No automatic retry and no receipt notes in the response.
- A phone or text reply has no email sender. Exercise the real manual logging service after a counter, with and without a linked delivery. Keep refusing imported messages missing a sender. See deal-flow.
- A later venue confirmation can arrive after an unavailable date. Check that stale consent creates no event, then submit the current reply ID from the inbox in deal-flow. Verify its phone link in booking-answer.
- A counter or acceptance after a new venue reply could stay bound to the original offer. Check the displayed message at preparation, preview and execution. Cover both paths plus stale decisions, wrong thread and sender in deal-flow and deal-flow-panel.
- Booking allows 20,000 characters but editing allows 10,000. Return the stored draft by revision and hash without resubmitting a body. Check long text, stale content and replay in deal-flow and approvals-one-tap.
- A stale acceptance or legacy phone draft can already be approved. Use the revision reset before rejecting, then draft from the current reply without booking again. Test approval recovery in deal-flow, approvals-one-tap and booking-answer.
- Multiple drafts before a report could strand an answer. Allow explicit reports without attributing a particular draft, preserve unknown execution stops and refuse duplicates. Hide report and undo on simultaneous questions. Check both cases in quiet-venues.
- Undoing a full sequence must leave the original answer report available again. Exercise three undos and re-report both follow-ups in order without preparing another draft in quiet-venues.
- Older follow-up drafts lack a message ID. Require an explicit answer first. Exercise one and two earlier drafts, undo, newer inbound, pending approval and mismatched contacts and threads in quiet-venues. Never convert an old draft into a send.
- An execution preview could promise a stale draft. Exercise both preview and execution after a newer message in reply-triage and quiet-venues.
- The offer coach can find a booking through the recipient or prospect when the message has no direct link. Recheck the same band and link order when creating the draft. Test both paths and a relink before execution in offer-coach.
- Execute offer coach and deal counter approvals in a simulated mailbox. Match normalized email while rejecting a changed recipient and never use a logged phone ID as a Gmail thread. Covered by offer-coach and deal-flow.
- A later negotiation can reference the same reply. Keep that draft separate from the two follow-up steps. Exercise a counter after the initial answer in quiet-venues.
- Count the synthetic reply in the owner export audit even with its report redacted. The artist-export test checks both the row count and absence of private values.
- Keep report bindings and approval IDs out of patch and analysis results and the owner CSV. Verify public results and export sentinels in reply-triage and artist-export.
- Stale undo and approved replies could act after a newer inbound. Check both decisions against the latest question and test before any mailbox call in reply-triage.
- A separate counter could suppress a valid reminder indefinitely. Bind draft checks to the exact inbound or nudge in quiet-venues.test.mjs.
- Strip the private report record from the public message through one tested projection. The reply-triage fixture checks the result and the API lint gate rejects unused projections or imports.
- A full inbox expanded the approval filter per reply. Bind one list of reply IDs per purpose, return only draft evidence and exercise the band and IDs in isolation-sweep.test.mjs. Include each linked artist in the test fixture.
- Both isolation fixtures now include campaign recipients. Remove their test campaigns before the artist and assert none remain in cross-band-isolation.test.mjs.
- A stale report error left old buttons on the screen. Refresh once without repeating the write and return focus to the result. Check both behaviors in booking-answer.spec.ts.
- Test a foreign reply ID on the actual HTTP route and a recipient belonging to another band in cross-band-isolation and reply-triage. Reject either without a write. Bound repeated reports and keep outcome analytics content-free even on capture failure.
- Older messages could still offer an answer after a new question arrived. Exercise the stale card, refresh, undo and new question in booking-answer.spec.ts and block the obsolete action server-side in reply-triage.test.mjs.
- Queue and message loaded independently could offer conflicting actions. Read the draft status on the message itself and test a manual report without queue data in booking-inbox-sync.test.mjs. Never imply receipt in the quiet card. Check the wording in quiet-venues-card.test.mjs.
- A second draft entry bypassed the inbox lock. Race both routes and require exactly one approval in reply-triage.test.mjs.
- A person can report an answer and undo it. Reject a stale version, new inbound, or lost access. Exercise both correction and audit in reply-triage.test.mjs.
- An old follow-up could still be prepared in Gmail after the conversation changed. Recheck the reported answer, latest reply, contact, booking, step and timing inside the claim. Exercise stale actions and both follow-up windows in quiet-venues.test.mjs.

- A completed draft approval hid the venue question. Keep it visible for a person to check, identify a simulated draft and prevent duplicate preparation. Exercise the full approval path in `reply-triage.test.mjs`.
- A draft started the follow-up clock. Check both the list and direct preparation nine days after a simulated draft in `quiet-venues.test.mjs`. Draft IDs, message IDs and execution timestamps alone never prove an answer.
- A deal acceptance starter promised to follow up about load-in and the advance. Ask the venue to send those details, and keep the follow-up promise out of the starter. The deal accept copy test checks that line.
- An interested booking next step said to reply with open dates and no calendar check. Keep that step on a calendar check first. The booking next-step copy test checks those lines.

## Guided social campaigns (roadmap 40)
- A template update hid the approved ticket for an unchanged gig. Only an exact match of the current or previous template, both revisions, frozen payload and binding can verify a link. New wording still needs review. The campaign guide and promotion kit tests check the prior ticket, moved venue, missing snapshot, altered copy and export hold.
- A gig completed after week approval lost its thank-you. Keep the week frozen and open the current promotion step from its day-of item. The API weekly-plan test checks Friday completion and the separate, unapproved thank-you. The weekly card test checks the link and guidance.
- Bind media to the band open in this tab. The phone spec changes the shared session, proves the original preview still loads and rejects conflicting, repeated or unauthorized band identifiers.

- Check the recovery links for missing Pro and accounts, selected tab contrast and keyboard expansion of the complete long link in social-campaign-guide.spec.ts.

- The social campaign phone test must first prove the 409 date conflict, then acknowledge the deliberate synthetic overlap before comparing separate venues and duplicate occurrences.

- Recheck paid weekly planning, membership, actor and live artist-owned evidence on each campaign request. Reject past shows, sibling accounts, changed occurrences and stale saves. Cover with social-campaign-guide.test.mjs and social-campaign-guide.spec.ts.
- Keep platform history separate and reject duplicate saves. Store only disabled draft targets without approval, dispatch or scheduling. Never treat upload readiness as rights evidence or send captions to telemetry.
- Keep the Week shortcut and keyboard access at 390px. Exercise success, empty, denied and recoverable error states in social-campaign-guide.spec.ts.
- An approved ticket CTA must still match the current promotion facts and kit. Hold stale links, flag missing rights, and reject unsupported links and relative dates that disagree with the venue calendar. A duplicate occurrence at the same instant must not create another platform draft. Covered by social-campaign-guide.test.mjs.
- More energy prefixed “Let’s pack the room!” with no capacity or attendance record. A later shortcut said “Come hear us live!” and still assumed the reader should come. Keep that shortcut on the recorded show status. The campaign guide copy test checks the replacement line.
- A generated Rad Dad Instagram caption added #singalong with no format record. Keep that tag off the generated caption. The campaign guide copy test checks the remaining tags.
- A campaign attendance caption said “Save the date and join us!” and a share caption said “Send this to a friend!” with no attendance record. Keep those calls to action on the recorded show date or details. The campaign guide copy test checks those lines.
- A campaign caption used the show title as the venue when no location was recorded. Use the recorded location or venue name, and leave the place out when neither is on file. The campaign guide test covers a title-only show.
- A generated campaign caption said “Join us live” or “Catch us live” and assumed the reader should come. Keep those leads on the recorded show. The campaign guide copy test checks the replacement line.
- A campaign preview drafted announcement captions without asking whether a public announcement is allowed. Keep a venue-permission check on the preview before sharing. The campaign guide copy test checks that line.
- A saved campaign must have no approval, Metricool post ID or send logs. Bind the next save to the exact platform revision, invalidate under account or actor changes and preserve local text on conflicts. Covered by both campaign suites.
- Treat a promotion as review-only. Require the latest approved row, its frozen payload, canonical binding, positive revision and current promotion kit. Missing or malformed snapshots leave tickets unverified. Never repair approval data from the guide.
- Validate generated captions with the save rules. If a complete link cannot fit, show the full verified URL separately and offer a short draft. Exercise a 500-character ticket URL on Instagram and Facebook.
- Same-time gigs stay protected across duplicate records when venue evidence agrees or is missing. Distinct recorded venues may have independent drafts. A changed membership, replaced target or changed draft version invalidates a pending save.
- Offer only complete, artist-owned local uploads that pass serving limits. Exercise authenticated media loading on expansion and retry after failure. Keep rights explicitly unverified.
- Check named keyboard tabs, 44px targets, retained edits after failed saves and the dimensions of each 390×844 viewport capture. Center separate views on evidence, comparison and save controls.

Coverage lives in `apps/api/test/social-campaign-guide.test.mjs`, `apps/api/test/integration/social-weekly-plan.test.mjs` and `apps/web/e2e/social-campaign-guide.spec.ts`.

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

**Guardrail:** `apps/api/test/artist-export.test.mjs` checks that the export contains only the requesting band's rows across those tables, that members and viewers are refused, and that a foreign band header is 403. `ARTIST_EXPORT_TABLES` must match every Prisma model with `artistId` except `BandLlmCredential`. The ZIP fixture excludes its table name, suffix and ciphertext.

### Band deletion waits 14 days and leaves other bands alone

Owners can request deletion and cancel during the grace period. After 14 days the per-band deletion scan revokes stored credentials, then deletes the artist so the existing cascade can run. Other bands stay untouched.

**Guardrail:** `apps/api/test/artist-deletion.test.mjs` covers request, cancel, due execution, credential revoke hooks, and isolation. Due deletion calls `IntegrationCredentialsService.disconnectAllForDeletion` so Round 4 provider disconnect runs before the cascade. Usage-event deletes during that cascade require the transaction-local `storyboard.allow_band_delete` flag so the append-only journal cannot block band deletion or be wiped by ordinary writes.

### New artist routes stay on the isolation inventory

Round 8 added membership-scoped artist export, deletion, contact import, and song CSV import routes.

**Guardrail:** `apps/api/test/route-artist-scope.test.mjs` and `apps/api/test/isolation-sweep.test.mjs` fail if a new route skips `MembershipService.resolveArtistId` or if an owner-only GET is missing from the owner GET set.

### SWC getter exports need default imports in API tests

Nest SWC compiles multi-export modules with a getter helper. Node cannot see those names as ESM named exports.

**Guardrail:** API tests import those modules with a default import and then destructure, matching `apps/api/test/band-assets.test.mjs`. Round 8 CSV, export-table, and deletion tests follow that pattern.

## Round 9

### Show-day Telegram reminders stay deduplicated across worker restarts

Show-day load-in, set time, settlement, and pre-show checks send through the existing Telegram urgent path. A restart must not send the same reminder twice.

**Guardrail:** `apps/api/test/show-day-reminders.test.mjs` claims persisted `TelegramUrgentDedupe` keys and asserts a simulated worker restart does not double-send. Alert copy is rejected if it contains dashes or contact details.

### Sentry tags a hashed band id and never band names or emails

Error reports need a stable band key without leaking PII.

**Guardrail:** `apps/api/test/observability.test.mjs` samples Sentry events and asserts the HMAC band tag is present while band names, emails, and raw artist ids are absent. `apps/api/test/round9-guardrails.test.mjs` allows only the known Sentry tag names.

### Stuck queues surface on health within the configured threshold

A stuck queue must be visible on `/health` and `/api/health` and alert once per episode.

**Guardrail:** `apps/api/test/stuck-queue-health.test.mjs` fires detection at the 5 minute threshold and asserts the alert stays quiet until recovery.

### One-band restore cannot copy another band

The extract-and-restore drill must keep exact row-count parity for one artist and zero rows from any other band, including artist-scoped credential tables such as `PersonalGoogleConnection`.

**Guardrail:** `scripts/test/band-extract-restore.test.mjs` restores one band into a scratch catalog and fails if another band's rows or operators appear.

### Typecheck rebuilds shared dist after a rebase

Web typecheck reads `@storyboard/shared` from `dist/`. After `origin/main` moved, a stale dist hid new exports and failed typecheck.

**Guardrail:** root `pnpm typecheck` rebuilds `@storyboard/shared` first. `scripts/test/shared-dist-current.test.mjs` fails if dist is missing a source re-export, including directory modules such as `social`.

### Public landing copy cannot name unlaunched platforms

The public leakage scan already forbids naming platforms that are not live. The landing automation showcase must stay inside that scan.

**Guardrail:** `apps/web/test/public-leakage-guard.test.mjs` asserts `automation-dial-showcase.tsx` is included and that public files do not name Facebook, Instagram, TikTok, YouTube, Metricool, or Gmail.

## Round 10

### Platform band console is admin-only and content-free

`GET /admin/bands` and kill-switch toggles are platform-admin routes. A band owner who is not the platform admin must receive 403. The payload may include band id, slug, name, plan, usage, failed jobs, connection health, and kill-switch flags. It must never include emails, pitches, messages, songs, notes, or venue contacts.

**Guardrail:** `apps/api/test/round10-pilot-readiness.test.mjs` asserts non-admins get 403 and that the list payload has none of those content keys. `GET /admin/bands` and `PATCH /admin/bands/:artistId/kill-switches` stay on the exact `publicOrPlatform` list in `apps/api/test/artist-routes.mjs`.

### Band console views and kill-switch toggles are audited

Opening `/admin/bands` and changing `aiDisabled`, `jobsPaused`, or `integrationsPaused` are operator actions. They must leave an audit row.

**Guardrail:** `apps/api/test/round10-pilot-readiness.test.mjs` asserts a successful list writes `admin.bands.viewed` and a toggle writes `admin.bands.kill_switch.updated`.

### Per-band kill switches stop AI, jobs, and outbound integrations

A paused band must not consume an AI call, must not retry skipped jobs, and must not dispatch outbound provider actions.

**Guardrail:** `apps/api/test/round10-pilot-readiness.test.mjs` turns each switch on and asserts AI reservation returns 403 with zero quota writes, paused jobs return a clean skip, and outbound adapter methods refuse to send. A missing `ArtistPlan` table during rollout reads as switches off so existing quota checks still run.

### Anonymized monthly proof stays a draft and strips identity

The monthly What Worked proof is a draft pending owner approval. It must not include band names, member names, venue names, or emails, and it must never auto-publish.

**Guardrail:** `apps/api/test/round10-pilot-readiness.test.mjs` builds a proof from numbers plus identity fixtures and asserts the snippet contains none of those strings, is marked draft, and is not published.

## Round 7

### Home Gmail banner still loads when the shell seed is missing

Round 7 seeded `ConnectGmailBanner` from `/auth/me?shell=1`. Making `initialStatus` required, and skipping the mount fetch, crashed tests that omitted the seed and left the banner blank when the shell snapshot had no Gmail status.

**Guardrail:** `apps/web/test/connect-gmail-banner.test.mjs` requires a seeded status to render immediately and a missing seed to wait for the client read. `apps/web/test/round7-home-guardrails.test.mjs` keeps the loading return and the seeded-skip fetch in source.

### Dashboard stats fixtures must expose `task.count`

Home metrics switched overdue work from `findMany` to `count`. Approval-lifecycle callers failed with `db.task.count is not a function`.

**Guardrail:** `apps/api/test/approval-lifecycle-callers.test.mjs` stubs `task.count` on the dashboard stats fixture.

### Allowlist is a valid `SIGNUP_MODE`

Env validation and signup-policy tests still treated `allowlist` as unknown after the mode was added.

**Guardrail:** `apps/api/test/signup-policy.test.mjs` accepts `invite_only`, `allowlist`, and `open`, and rejects unknown values such as `invite`. Allowlist eligibility may open the first-workspace form; creating that workspace still requires a valid code.

### Invite-only first-workspace creation still fails before any write

Removing the controller precheck made invite-only `POST /onboarding/artist` skip `ForbiddenException` until later.

**Guardrail:** `apps/api/src/memberships/onboarding.controller.ts` still calls `mayCreateFirstWorkspace` outside allowlist mode. `apps/api/test/allowlist-cohorts.test.mjs` asserts that source check, and allowlist requests without a code fail before `createFirstArtist`.

### Weekly summary helpers cannot hide the service constructor from ESM `import()`

Exporting `weeklyRecommendations` from `weekly-summary.service.ts` made SWC emit getter exports. Node ESM `import()` then saw `WeeklySummaryService` as not a constructor.

**Guardrail:** `apps/api/test/cjs-named-exports.test.mjs` requires `weekly-summary.service.ts` to export only the service class and requires `WeeklySummaryService` to be a function after `import()`. Shared recommendation copy lives in `weekly-recommendations.ts`.

### Onboarding analytics stubs must implement `SignupPolicyService.mode()`

`OnboardingController.createArtist` now branches on `signupPolicy.mode()`. The analytics stub omitted `mode`, so band-created analytics failed.

**Guardrail:** `apps/api/test/analytics.test.mjs` stubs `mode()` on the onboarding policy. `apps/api/test/allowlist-cohorts.test.mjs` asserts the controller reads `this.signupPolicy.mode()`.

### Cohort codes store hashes and cannot overspend under concurrent claims

Allowlist first-workspace creation spends a cohort invite. Plaintext storage, a missing usage check, or a non-atomic claim would let two operators share one use.

**Guardrail:** `prisma/migrations/20261220150000_waitlist_cohorts/migration.sql` is additive, stores `codeHash` only, and checks `maxUses > 0 AND usedCount BETWEEN 0 AND maxUses`. Claims increment with `usedCount < maxUses` inside a Serializable workspace transaction. `apps/api/test/allowlist-cohorts.test.mjs` and `apps/api/test/integration/waitlist-cohorts.test.mjs` cover hash bind, concurrent claims, hash-only persistence, admin-only issuance, missing codes, and additional workspaces that do not spend a code. Existing memberships skip the onboarding gate.

### Extracted Google connection status still honors the SecretBox keyring

Round 7 moved Gmail status into `google-connection-status.ts`. After rebasing onto Round 4, that helper still omitted `INTEGRATION_SECRETS_KEYS`, so a keyring-only deployment would look unconfigured.

**Guardrail:** `apps/api/test/google-connection-status.test.mjs` treats a keyring or the legacy encryption key as OAuth-configured, and asserts both the helper and booking-agent status pass `INTEGRATION_SECRETS_KEYS`.

### New Prisma migrations cannot reuse another folder's timestamp

Round 7 originally used `20261220120000`, which later collided with migrations already on `main`. After Round 10 landed `20261220140000_artist_plan_kill_switches`, the cohort folder reused that same timestamp.

**Guardrail:** `apps/api/test/prisma-migration-ids.test.mjs` requires the `waitlist_cohorts` migration timestamp to be unique among Prisma folders. The Round 7 migration is `20261220150000_waitlist_cohorts`.

## Clear Deals UX

### Seeded demo records must say Sample data, and every source card must open its source or say why not

"Hangar 9 Listening Room" was fictional demo data seeded inside a real band (venue notes "Fictional demo venue", an `.example.test` booking email, a reply with recipient `demo-rcpt-hangar-nine` and channel Instagram). Deals and Booking Inbox showed it with no Sample data label and no way to open the Instagram message, so it read as a real offer that could not be opened.

**Guardrail:** `packages/shared/src/provenance.ts` owns `isSampleRecord` and `resolveRecordProvenance`. A record is sample data when the workspace is Demo Band, or when it carries a seeded marker: a `demo-` recipient id, an `.example.test` or `@example.com` address, notes saying "Fictional demo venue" or "Sample data", or an explicit `isDemo` / `isSample` flag. Every deal, reply, pipeline, venue, pitch, post, and calendar card renders `ProvenanceBadge` or `SampleDataBadge` from `apps/web/src/components/provenance-badge.tsx`. That shows an amber Sample data badge with its reason, a plain-English Source label, and either a working link or an honest explanation. External links must be `http(s)` URLs with real hosts. They open with `target="_blank" rel="noopener noreferrer"`. `javascript:`, protocol-relative, and reserved test hosts are never linked. `/deal-flow` computes `provenance` on the server so buyer emails stay off the wire. `packages/shared/test/provenance.test.mjs` pins the Hangar 9 markers and the URL safety rules. `apps/web/test/provenance-clarity-guardrails.test.mjs` fails if Deals, Booking Inbox, Dashboard, Social, Calendar, or Venues drop the shared components, if external links lose `rel="noopener noreferrer"`, or if a card with no link stops explaining why.

## Round 11 — Guardrail platform and agentic QA

The Quality workflow runs ESLint, dependency-cruiser, the migration checker and Knip in `static`. The `unit` job runs `pnpm test`, which includes `pnpm test:guardrails-r11`. The fixture tests below live in `scripts/test/r11-guardrails.test.mjs` unless another file is named.

| Mistake | Enforcement | Regression evidence |
| --- | --- | --- |
| Introducing raw colors or inaccessible images | `bandduder/no-raw-palette` rejects hex and Tailwind palette literals. `eslint-rules/palette.json` limits legacy uses by file, color and count. Reduce counts when replacing colors with DESIGN.md tokens. JSX accessibility rules check alt text, ARIA attributes and roles. | A new TSX fixture fails on both raw colors and a missing alt attribute. |
| Coupling domain logic to provider SDKs or evaluating untrusted input | `bandduder/no-provider-sdk-in-domain` checks imports, re-exports, dynamic imports and require calls. Existing SDK users are scoped by file and provider. API security rules flag dynamic eval and unsafe Buffer patterns. | Domain fixtures import Stripe and OpenAI and call eval. |
| Delivering a draft outside its gate | `bandduder/drafts-stay-drafts` checks delivery calls. `pnpm lint:deps` restricts real and mock Gmail, system mail, social publishing and reply adapters to their registries, gates and automation. | Transport calls and an unauthorized social adapter import fail. `controlled-automation-guardrails.test.mjs` checks approval defaults and hard holds. |
| Crossing trust boundaries | `pnpm lint:deps` rejects web imports of API files and public route imports of the signed-in api-server. Shared test data belongs in the shared package. | A temporary project exercises both forbidden edges, including the web path alias. |
| Leaving unused files, dependencies or broken imports | `pnpm lint:knip` checks workspace entry points, with named legacy exclusions in knip.json. Playwright and Prisma configs are scanned without executing their database setup. | A Knip fixture contains an orphan module and unused dependency. |
| Dropping data or rewriting a column under lock | `pnpm lint:migrations` scans migration SQL for table/column drops, truncation, unguarded constraint drops and type changes. Only the exact historical SocialAnalyticsSource cast is grandfathered by hash. Squawk also runs per file when available on PATH or via SQUAWK_BIN. | DDL fixtures cover all five checks, comments and IF EXISTS. A stub verifies Squawk failures propagate. |
| Denied actions contacting providers | Wrap an awaited action in `assertZeroProviderCalls` from `scripts/test/helpers/nock-zero-call.mjs` in an isolated test process. | A swallowed network error still fails the assertion. |
| Adding incompatible licenses | `license-allowlist.test.mjs` checks direct workspace declarations and the installed pnpm tree. The pnpm override removes axe-core. Load individual JSX rules without the plugin entry point. | AGPL, MPL, GPL, LGPL, SSPL, unknown and mixed-license fixtures fail. |
| Persisting signed-in responses offline | `sw-cache-invariant.test.mjs` runs the worker online and offline with instrumented caches. Only the credential-free public reader and immutable assets are stored. Same-origin GET navigations to /show-day and /setlists/:id/stage can fall back to the reader. | The harness checks API, cookie-bearing, RSC, cross-origin and non-GET requests and rejects an API precache mutation. |

The existing build tree contains Lightning CSS 1.32.0 (MPL) and sharp-libvips 1.3.4 (LGPL). The license test reports those transitive versions separately. Direct use and version changes fail. It selects Apache-2.0 for dual-licensed DOMPurify, recognizes the license files for seq-queue and url-template, and records the existing nodemailer 10.5.0 MIT-0 exception. These exceptions do not authorize new dependencies.

## Controlled Automation UX & Reliability

### Automation receipts and settings must read in plain English, open their source, and recover from failures

The Controlled Automation card printed audit summaries like "Changed bookingEmailRepliesLevel." and raw risk codes like `financial_or_contractual`. Its banner said "Automation running inside your rules" even when every channel was on Approve first. A failed load left dead error text with no way to retry, and receipts gave no hint of where a reply or post lived or whether delivery was real.

**Guardrail:** `packages/shared/src/automation-policy.ts` owns `formatAutomationChangesSummary`, `formatAutomationRiskReason`, `describeAutomationChannelState`, and `describeAutomationState`. Channel state precedence matches `evaluateAutomationDecision`: Draft only, then Pause all, then Approve first, then the daily cap, then quiet hours. `AutomationService.update()` writes summaries through `formatAutomationChangesSummary`. `AutomationService.view()` adds `delivery`, a validated `reason`, and `provenance` to each receipt. Booking receipts open `/booking-inbox`, social post receipts open `/social`, and social reply receipts open `/social?tab=inbox`. Settings, pause, and resume receipts say "Band setting change. No message was sent." Simulated delivery shows a Simulated delivery badge. `ControlledAutomationCard` separates paused, auto-active, and human-approval-only banners. It shows a `role="progressbar"` daily quota meter per channel, renders receipts with `ProvenanceBadge`, offers Retry on load failure and Dismiss on save failure, and keeps unsaved limit edits when another change fails or saves. `packages/shared/test/automation-policy.test.mjs`, `apps/api/test/controlled-automation.test.mjs`, and `apps/web/test/controlled-automation-ux-guardrails.test.mjs` fail if any of this regresses.

## Round 12 — Pro billing

- Keep Stripe SDK access inside the billing adapter. Require all three Stripe settings before opening either session and verify the recurring USD price is $10 per month. Browser tests clear all Stripe credentials.
- Resolve membership and owner role on every session request. Read the customer from that band's plan and build redirects from WEB_URL. A return banner never grants access.
- Verify the raw signature on both webhook routes. Claim the event and change the plan in the same transaction. Ignore conflicting band, customer or subscription identities. Preserve the customer when a subscription ends.
- Run `apps/api/test/billing.test.mjs` with the API suite and `pnpm test:e2e:mobile-visual` for the 390px settings flow.

## PR 61 — Stripe entitlement integrity

- **Checkout returns and replay.** A success query cannot grant Pro. Require owner membership for sessions, verify raw signatures on both webhook routes and skip completed receipts before contacting Stripe. Keep all three Stripe settings empty in browser runs. See `apps/api/test/billing.test.mjs` and `apps/api/test/e2e-provider-isolation.test.mjs`.
- **Conflicting deliveries.** Event timestamps can tie. Read the authoritative subscription outside the transaction, then compare the band's PostgreSQL row version inside the serializable receipt transaction. Retry a stale lookup or provider outage without consuming the receipt. Emit the anonymous grant signal only after commit. See `apps/api/test/stripe-webhook-idempotency.test.mjs` and `apps/api/test/integration/plan-transition.test.mjs` for rollback, retry and equal-second races on both routes.
- **Foreign grants and replacements.** Correlate band, customer, subscription and the single licensed monthly Pro price. Ignore customer-only invoices and conflicting subscription references. Retain terminal IDs, verify the old subscription has ended before replacing it and ignore late deliveries for it. See the signed route matrix and SDK fixtures in `apps/api/test/billing.test.mjs`.
- **Expired access.** A failed renewal cannot extend the confirmed period. Check expiry whenever reading a Stripe grant, including at execution of deferred Pro work. The CSV and weekly-plan cases in `apps/api/test/integration/plan-transition.test.mjs` cover the period boundary.
- A Stripe price ID rotation must not freeze renewals. Only the exact stored price on the same customer and subscription can renew against the same product and monthly terms. Preserve the verified price. The adapter and both signed webhook paths are exercised by billing.test.mjs.
- Keep the item presence check at subscription projection even when price validation succeeded. The empty-items case in billing.test.mjs and strict typecheck protect this boundary.
- Remove fixture audit events before deleting billing test bands. The tenant-inventory.test.mjs teardown check covers plan-transition.test.mjs on both routes.

## Unified Home hub

### Inventory and samples inflated results

Count only verified band activity. Suppress sample workspaces, exclude simulations and manual receipts, and keep unsupported or failed measurements distinct from zero.

**Guardrail:** `apps/api/test/home-scorecard.test.mjs` checks provenance, deduplication and independent failures.

### Band changes retained private state or triggered extra reads

Home uses one selected band aggregate and the existing shell session. Reject foreign sections and reset questions, drafts and the replies chooser on band changes.

**Guardrail:** `apps/web/test/round7-home-guardrails.test.mjs` and `apps/web/test/home-hub.test.mjs` enforce scope and request count.

### Missing automation looked enabled

Show unknown status explicitly. Pause overrides every channel on Home. Only owners get management links.

**Guardrail:** `apps/web/test/home-hub.test.mjs` and `apps/web/e2e/home-hub.spec.ts` exercise failure, pause and roles.

### Phone actions fell below the fold or overflowed

Keep all four actions visible on a normal 390 × 844 phone. Controls must measure at least 44 × 44 pixels and content must wrap without horizontal scrolling.

**Guardrail:** Run `apps/web/e2e/home-hub.spec.ts` and inspect the mobile visual captures.

### Home hub added a second header landmark

The Home hub wrapped its title in a header element, so the header locator matched both the app banner and the hub. The band name then appeared twice inside header, and e2e/pilot-access.spec.ts failed with a strict mode violation after an invited member joined a band.

**Guardrail:** The hub title block is a plain div, and the app shell keeps the only page banner. apps/web/test/home-hub.test.mjs fails if home-hub.tsx or bandmate-quick-start.tsx contains a header element.

## Band preferences and Band Memory

- Resolve membership for every request. Only owners can write. Scope updates and deletes by both band and rule ID, serialize creates at 50 rules, and audit changes without free text. Covered by `apps/api/test/integration/band-preferences.test.mjs`, including concurrent creates.
- Only enabled, owner-authored rules enter drafting context. Treat them as quoted data. Suggested manager facts never become rules. Ask can read the active band's preferences without a provider. Keep citation checks and human approval in place. Covered by `apps/api/test/band-preferences.test.mjs` and the integration test.
- Preserve links, email addresses, ISO dates, line breaks and signature placement when formatting generated drafts. Apply a closing once, only to email. Preserve manually written replies. Covered by `packages/shared/test/band-voice.test.mjs` and the API drafter tests.
- Settings stays read-only for members and viewers. Failed saves retain edits for retry. Check 44px controls and page width at 390px with `apps/web/test/band-voice-memory.test.mjs` and `apps/web/e2e/band-voice-memory.spec.ts`.
- Cold review catches (Claude Sonnet, PR 16): dash stripping must keep hashtags, @handles and phone numbers exact, read a dash between numbers as a range ("7 to 10pm"), and turn a leading list dash into a bullet. Reply drafts keep their thread subject exactly (`preserveSubject`), so venue threading still matches. A custom default sign-off replaces the closing above the signature, even a custom closing like "Rock on,", and never lands after the signer name. Ask Duder applies the no dashes rule to model written answers only, because deterministic answers quote recorded labels such as Load-in that must stay exact, tolerates older clients without the new tables, and understands plain variations like "show our band rules". Blackout days are weekday buttons and a date picker, never 0 to 6 numbers. Covered by `packages/shared/test/band-voice.test.mjs`, `apps/api/test/band-preferences.test.mjs`, and `apps/web/test/band-voice-memory.test.mjs`.

## Approval execution

Approval content is revision- and hash-bound; execution runs only from the claimed snapshot.

### PR 22 review regressions

- **Gmail sender.** Freeze the actual mailbox identity at approval and compare the outgoing adapter before claim. Only an unattempted legacy approval may acquire that identity once, using the original approver's selection (`approval-revision-execution-race.test.mjs`).
- **Social review race.** Carry the transaction's reviewed binding through publishing and refuse a lost race without loading newer preconditions (`social-execution-safety.test.mjs`).
- **Selected pitches.** Keep each selected revision and hash, remove changed entries on refresh and tell the operator (`approvals-one-tap.test.mjs`).
- **Rollback writes.** Recompute live and frozen hashes before decisions and execution, and only reconstruct a missing snapshot from matching, unattempted content (`approval-revision-execution-race.test.mjs`).
- **Legacy initialization.** Leave SQL hashes null until canonical initialization, and discard a lost conditional write without mutating the caller's row (`approval-content-binding.test.mjs` and the migration upgrade test).
- **Interrupted send.** Only the same reviewed approve-and-send request can resume its unclaimed pending intent. Attempted work stays claimed (`approval-revision-execution-race.test.mjs`).
- **Uncertain receipt.** Replays must preserve the delivery warning and reconciliation guidance after a timeout (`approval-revision-execution-race.test.mjs`).
- **Execution keys.** Persist the band-scoped execute fingerprint with the claim and reject reuse across approvals, actors or bindings (`approval-revision-execution-race.test.mjs`).
- **Campaign promotion.** Record the reviewed revision and hash and return the new executable revision and frozen hash when delivery mode changes (`pitch-queue.test.mjs`).
- **Send retry.** Retry with the approved binding and withdraw retry on subsequent edits (`approvals-one-tap.test.mjs`).
- **Social media.** Publish from the claimed snapshot and verify a private copy of local bytes against the reviewed digest before uploading (`approval-content-binding.test.mjs` and `social-execution-safety.test.mjs`).
- **Content validation.** Validate the replacement message and social title before updating linked targets or saving an edit (`approval-revision-execution-race.test.mjs` and `social-execution-safety.test.mjs`).
- **Batch receipts.** Check role and binding before reporting an already-approved item and reject conflicting duplicate reviews (`approval-revision-execution-race.test.mjs`).
- **Lost web responses.** Keep a request key across retries of one action and rotate it for different actions, edited drafts or completed requests (`approvals-one-tap.test.mjs`).
- **Human edits.** A replacement social revision needs a fresh human decision even when automation previously approved the post (`social-execution-safety.test.mjs`).
- **Band isolation.** Include artist predicates on approval and recipient finalizations as well as the initial read (`isolation-sweep.test.mjs` and `pitch-queue.test.mjs`).
- **Viewer audit.** Record denied viewer mutations without creating a decision or storing message content (`approval-legacy-routes.test.mjs`).
- **Attribution.** Derive the decision surface from the trusted handler, including Quick Review, and ignore claimed automation or Telegram origins in HTTP bodies (`approval-legacy-routes.test.mjs`).
- **Delivery classification.** A known Gmail rejection and an uncertain response have different execution states. Preserve uncertainty in lifecycle projections (`pitch-send-retry.test.mjs` and `approval-lifecycle.test.mjs`).
- **Decision history scope.** GET /approvals/:id/decisions returns 404 unless the approval belongs to the caller's band, never an empty 200 for another band's approval (cross-band-isolation.test.mjs).
- **Identical social double click.** A second identical approve-and-post that loses the approval claim returns the stored binding and never reports a stale draft or posts twice (core-workflows.test.mjs).
- **Concurrent binding reads.** A lost canonical initialization reloads the stored row instead of failing queue or detail reads with 409 (approval-content-binding.test.mjs).
- **Legacy social approvals.** Social approve-and-post binds a migrated approval whose hash is still null before locking it, and compares hashes with IS NOT DISTINCT FROM (social-execution-safety.test.mjs).
- **Backfill binding.** The follow-up date repair clears contentHash so the application binds the canonical envelope, never a hash computed with a different mailbox rule.

### Rebase onto PR 22 (revision bound approvals)

- Guardrail enforcement runs inside the PR 22 decision transaction on the exact content being approved, after campaign payload validation, so approve, approve and send, Quick Review and batch decisions all pass through it. Execution checks the frozen approved snapshot before the claim and again inside the claim transaction.
- Reports store the approval revision they evaluated.
- Covered by `apps/api/test/integration/outreach-guardrail-execute.test.mjs`, which reviews each decision with the PR 22 revision and hash binding.

## PR 24 · Inline email approvals

Ask Duder and Approvals must show checks for the same band, approval and revision. Keep reply threads, source recipients and mailboxes bound. Use the atomic decision service for edits and decisions. A conflict preserves local text and requires review of the refreshed revision and hash. Block both approval actions on blocking findings. Only a confirmed real send with a provider receipt may read “Sent”. Clear local drafts on band change and keep message and contact data out of telemetry.

Covered by the inline approval card component tests, Pet Shop integration tests and `duder-inline-approval.spec.ts`.

### Cold review catches (Cursor Grok 4.7, PR 24)

- **Mailbox binding parity.** `GET /card`, `PATCH /card`, and the decision transaction must agree on one mailbox value. `card()`/`mutateCard()` resolve a single `resolveCardMailbox` (frozen snapshot mailbox, else the live adapter mailbox) and flag `mailboxChanged` when a follow-up's `scheduledMailboxId` or a quiet-venue nudge's verified reply mailbox no longer matches live. A scheduled follow-up or quiet nudge must never render an approvable card that then 409s on approve; reject stays available either way. Covered by the scheduled-follow-up-mailbox test and the Pet Shop card test in `outreach-guardrail-execute.test.mjs`.
- **Blocked UI gating is universal, not per-surface.** Every surface that can approve or carry out a guarded email (desktop Approvals' Carry out, Quick Review's Approve, the inline card, the mobile sheet) must disable on a blocked guardrail verdict or a mailbox change, the same way Approve only/Approve and send already did. The server still refuses underneath; this is a UI-contract guardrail, not the last line of defense. Covered by `inline-approval-card.test.mjs` and `quick-queue.test.mjs`.
- **Draft receipt honesty.** `delivery()` only reports `drafted` for an executed Gmail-draft batch when `executionResult.drafts` is non-empty and every entry carries a `draftId` or `id`. An executed row with no confirmed receipt reads `uncertain`, never a false `drafted`. Covered by `approval-card.test.mjs`.
- **Ask never attaches an unopenable card.** Before setting `approvalId`/`approvalCards` on an Ask answer, the cited approval's payload must parse with the same `outboundEmailBatchPayloadSchema` gate `cardSource` uses, with exactly one draft. Ask's citation lookup is a second, differently-scoped `approvalRequest.findMany` call from any band-specific lookup already running for that intent; test doubles must not assume only one shape of call. Covered by `approval-card.test.mjs` and `ask-social-status.test.mjs`.
- **Hook band-switch reset.** `useApprovalDecision` resets `card`, `draft`, `history`, `notice`, and `needsRefresh` synchronously when `artistId`/`approvalId` change, before the new card's fetch resolves — not only across a parent remount. A stale-revision reload (409) keeps `needsRefresh` true with an "Updated to revision N — review before approving" banner until the user explicitly acknowledges or starts an edit; unsaved draft text survives either way. A card update after a decision that reads `delivery: "uncertain"` announces "Delivery uncertain. Check Gmail before retrying.", never "Decision recorded." The mailbox line never prints a raw mailbox id; `mock`/`env`/a hashed id render as "Simulated mailbox"/"Configured mailbox"/"Connected Gmail". Covered by `inline-approval-card.test.mjs`.
## Tenant isolation inventory and sweep

A new model, route, worker job, or cross-band relationship is easy to add without a matching isolation test. PR 60 made the inventory itself a permanent, fail-closed CI invariant instead of relying on a reviewer to notice a gap.

**The invariant.** `apps/api/test/tenant-inventory.test.mjs` fails CI if:
- Any Prisma model is unclassified — every model in `prisma/schema.prisma` must be direct artist-scoped (its own `artistId` column, detected automatically from `schemaModels()`), indirect artist-scoped (listed in `INDIRECT_MODELS` with an explicit parent-relation chain), or a justified global exception (listed in `GLOBAL_EXCEPTIONS` with a reason). A stale entry — one that no longer matches its claimed classification — fails the same way as a missing one.
- Any controller route is uncovered or unclassified — every route in `apps/api/test/artist-routes.mjs` must resolve `MembershipService.resolveArtistId` or carry an exact-match, non-empty justification in `apps/api/test/route-exemption-reasons.mjs` (shared with `isolation-sweep.test.mjs`, never duplicated).
- Any indirect child model's declared parent does not actually resolve to a direct artist-scoped model.
- Any BullMQ worker job name dispatched by `workflow-job-processor.service.ts` (derived from its own `case` labels in `apps/api/test/worker-job-inventory.mjs`, not a hand-copied list) is missing from `JOB_SCOPE` or has a stale entry there.

- Worker dispatch accepts literal cases only. Unknown queue branches, booking constants and Worker sites fail discovery in `apps/api/test/tenant-inventory.test.mjs`.
- Both ends of a relation must resolve to the same band. `apps/api/test/integration/cross-band-isolation.test.mjs` seeds foreign live setlist items and social send targets.
- Social workspace and detail reads exclude foreign media, approvals, events, accounts and logs. See `apps/api/test/social-workspace-read.test.mjs`.
- Audit samples are capped at 50 rows. `apps/api/test/tenant-inventory.test.mjs` rejects wildcard, unaliased and disguised payload projections and unexpected result fields.
- Dual-member requests for foreign and missing records must return identical 404 responses and leave both bands and the queue unchanged. See `apps/api/test/integration/cross-band-isolation.test.mjs` and `apps/api/test/e2e-provider-isolation.test.mjs` for HTTP provider interception.
- Guardrail denials create no report. The owning band must receive a report for the same approval in `apps/api/test/integration/cross-band-isolation.test.mjs`. `apps/api/test/tenant-inventory.test.mjs` pins both PR 23 models and the route.
- Compiled Nest routes, including explicit HEAD handlers, must match AST discovery in `apps/api/test/isolation-sweep.test.mjs`. `apps/api/test/tenant-inventory.test.mjs` exercises inheritance, aliases and stacked decorators.
- An absent optional parent must never suppress sibling comparisons. `apps/api/test/tenant-inventory.test.mjs` verifies the declared ownership chain uses required foreign keys.
- Fixture cleanup deletes audit events by artist ID before removing bands. `apps/api/test/integration/cross-band-isolation.test.mjs` verifies that no fixture events survive.
- Every integration test that deletes fixture bands, including raw SQL deletes from the Artist table, must delete those bands' audit events first, because `AuditEvent.artistId` has no foreign key. `apps/api/test/tenant-inventory.test.mjs` (integration teardowns delete fixture audit events before deleting bands) fails CI on any integration file that deletes bands without cleaning audit events, so `pnpm db:audit-relationships` stays at 0 issues right after `pnpm test:integration`.
- `NetworkConnectionVenue` already has the `network_connection_venue_same_band` trigger. Its generated relationship audit provides defense in depth, with coverage in `apps/api/test/tenant-inventory.test.mjs`.

**Worker inputs that are not directly band-scoped stay justified and hardened.** `venue.enrich` carries only `venueId`, not `artistId`. `workflow-job-processor.service.ts`'s `venueEnrich()` now resolves that venue's owning `Venue.artistId` and stamps it onto the audit event before writing, matching every other job handler's pattern; `tenant-inventory.test.mjs` dispatches a job and checks the recorded owner.

**Exact test and audit commands:**
```bash
pnpm db:generate
node --test apps/api/test/tenant-inventory.test.mjs
node --test apps/api/test/isolation-sweep.test.mjs apps/api/test/route-artist-scope.test.mjs apps/api/test/e2e-provider-isolation.test.mjs
STORYBOARD_TEST_DATABASE_URL=... DATABASE_URL=... node --test --test-concurrency=1 apps/api/test/integration/cross-band-isolation.test.mjs
DATABASE_URL=... pnpm db:audit-relationships
```

- Inline draft conflicts must announce one review warning with a 44px acknowledgement. Failed verification hides stale decisions, and refresh or edit cannot bypass the hold. Covered by inline-approval-card.test.mjs and duder-inline-approval.spec.ts.

## Band AI provider keys (PR 26)

- Resolve membership for every read and require the current band's owner for Save, Test and Remove. Never expose a key or encrypted blob through responses, logs, diagnostics, analytics, jobs, audit metadata, receipts or the export ZIP. Keep the password field uncontrolled and clear it on submit and provider change.
- Seal the artist and provider with the key. Verify both before use and rotation. Removal deletes the local credential. Replacement invalidates the previous check. Never treat a check as permission to route or spend.
- Only explicit Test may issue a fixed-origin, allowlisted model metadata GET. Reject custom endpoints, redirects and unknown models. Limit each band/provider to one attempt per minute with a four-second timeout. Dev login cannot contact providers.
- Regression coverage lives in `apps/api/test/provider-probe.test.mjs`, `apps/api/test/integration/provider-keys.test.mjs`, `apps/api/test/integration/rotate-integration-secrets.test.mjs`, `apps/api/test/artist-export.test.mjs` and `apps/web/e2e/provider-keys.spec.ts`.
- **Provider test announcements.** The live status must identify the tested provider and report the returned access result. Missing results are unavailable. The preview denial is covered by `apps/web/e2e/provider-keys.spec.ts`.
- **Shared preview.** Shared owners could store keys. Reject Save, Test and Remove with 403 and hide all entry and mutation controls until a private session is confirmed. `isolation-sweep.test.mjs` and the provider HTTP tests enforce authorization. The phone spec signs in separate synthetic accounts on the isolated test database.
- **Deletion retry.** A failed cascade could leave a key readable. Wipe only the due band's credentials before other revocation and the deletion transaction. `artist-deletion.test.mjs` checks failure, retry, cancellation and preservation of the other band's ciphertext.
- **Read isolation.** A foreign-header denial alone cannot detect an unscoped query. `integration/provider-keys.test.mjs` saves two distinct suffixes, checks member reads and enforces private, no-store responses.
- **Phone failures.** `provider-keys.spec.ts` checks unavailable storage, failed loading, cleared input after invalid Save, cooldown feedback, replacement and removal at 390px. Never carry a previous access result onto a replacement.
- **Probe and rotation boundaries.** The provider HTTP fixture stubs both providers and checks unsigned requests, viewer denial, disabled storage, independent cooldowns and replacement during Test. A stale result must write neither status nor receipt. Rotation tests reject same-band provider swaps and check CLI counts without key text. `scripts/test/e2e-environment.test.mjs` requires the browser API to preload the no-egress fixture.

## PR 48 · Role clarity

### Team shows stored roles as Admin, Manager and Bandmate with the live approval, send and settings policy

Tapping a member role used to change it immediately from a select, and the labels did not say who can approve, send, or only view. Team now maps Admin to owner, Manager to member and Bandmate to viewer, and the capability copy is derived from the same Nest role ranks: viewers read, members approve and send after a person approves, and only owners change settings. A role change waits for an in-page confirmation whose heading is focused.

**Guardrail:** `apps/web/test/team-roles.test.mjs` taps a member role, reads the selected band and person, requires confirmation before `PATCH /memberships`, and paginates a long member list. Owner-only Team access stays in place.

### Role changes resolve both memberships in-band and keep the last owner

A membership lookup that ignored `artistId`, or a last-owner count outside a serializable transaction, could promote across bands or let two owners demote each other until nobody owned the band. Updates now load the actor and target on the requested band, re-check owner rank inside the transaction, and refuse a write that would leave zero owners. Gated promotions still call the existing `requireFeature(..., "multi_member_roles")` helper.

**Guardrail:** `apps/api/test/integration/role-change-race.test.mjs` rejects member promotions, cross-band targets and Free-plan promotions, records Pro promotion audit metadata without emails, and runs parallel last-owner demotions that must leave one owner.

### A revoked member cannot reuse an open approval

Approval decisions used to read the actor role before the transaction. After a demotion or removal, an already opened card could still look actionable until the next full reload. Decisions and sends now re-read the current membership, and Team confirmation is required before the write.

**Guardrail:** `apps/api/test/integration/role-change-race.test.mjs` opens a member card, demotes that member, retries the old approval, and then removes the membership. The stale approval stays pending and later retries return 403.

- A phone role change must name the band and account, focus confirmation and leave access unchanged on Cancel. The real 390px browser journey in apps/web/e2e/team-roles.spec.ts checks zero writes before confirmation and one afterwards.
- Team pagination omits absent cursor properties under strict types. Only a cursor in the selected band and an integer limit from 1 to 50 can page the list. Covered by role-change-race.test.mjs and typecheck.
- The viewer isolation sweep accepts only a scoped role_change_outcome denial with the requested role and no contact data. PATCH /memberships must still reject the write with 403.
- Managers can send approved email but only Admins can publish approved social posts. Team copy, single and batch decisions, and execution share canActOnApproval. team-approval-policy.test.mjs pins the matrix and team-roles.test.mjs checks the rendered exception.
- Confirming an old Team panel cannot overwrite a newer assignment. Include expectedRole, check the current membership inside the transaction and return 409 on mismatch. Covered in role-change-race.test.mjs and team-roles.test.mjs.
- Approval tests must exercise membership inside the decision transaction. The valid pending and proposed pitch cases in approval-follow-up-due.test.mjs include the transactional membership lookup.
- team-roles.spec.ts exercises keyboard confirmation, a stale 409 and access denial after revocation on a phone. Both must alert and leave the newer assignment intact.
- A revoked Admin saw "Owner only" in the phone confirmation. team-roles.spec.ts requires the same Admin label as the role picker on a real 403 and distinct recovery text on a stale 409.
- Use TEAM_ROLE_PRODUCT_NAMES.owner in the Manager approval, send and access denial descriptions. team-approval-policy.test.mjs checks both policy strings against the role label.

## PR 29 · Band routines compile and dry-run

- A sentence typed before the routine editor attached its handlers disappeared during startup, leaving Review routine disabled. Keep input unavailable until the current band’s editor is ready. The slow-start test in band-routines.spec.ts holds browser scripts, then holds the list separately so that typing always happens before list completion. Check the whole sentence and Review button, release both requests and restore the original test band even on failure.

- Compile only the allowlisted sentence grammar. Persist a preview bound to a real in-band campaign, the band timezone, the next occurrence and a daily cap. Ask one clarification when the campaign or DST hour is ambiguous. Activation stays unavailable and must not schedule work.
- A trial is side-effect-free: no outbound calls, queued jobs, approvals or sends. Bind the trial to the stored rule version, write `BandRoutineRun`, `BandRoutineDailyUsage` and artist-scoped `BandRoutineProcessedItem` receipts, and report an honest zero when nothing qualifies.
- Reject injected instructions before parse. Treat retrieved campaign names as labels, never as commands. Keep source sentences, emails and reply text out of audit metadata and analytics.
- Scope every routine model and route to the resolved band. Foreign IDs and missing IDs share the same 404. Recheck membership at trial. Viewers can read and cannot compile.
- Recheck the plan store at compile and trial. An unavailable store fails closed. Do not invent a Pro paywall for preview.
- Covered by `packages/shared/test/band-routine.test.mjs`, `packages/shared/test/band-routine-dst.test.mjs`, `apps/api/test/routine-activation.test.mjs`, `apps/api/test/routine-prompt-injection.test.mjs`, `apps/api/test/routine-isolation.test.mjs` and `apps/api/test/integration/band-routines.test.mjs`.

- band-routine.test.mjs requires explicit sending to be unsupported, clarification only for the draft grammar, a zero cap to stay zero and 12-hour times to be valid before conversion.
- routine-prompt-injection.test.mjs asserts the band row lock in the compile transaction while treating a retrieved campaign name solely as data.
- routine-activation.test.mjs requires a locked quota recheck and excludes opted-out aliases and declines. Only consider a reviewed latest reply, bound the suppression scan and skip when coverage is uncertain.
- Strict API typecheck requires optional schedule hints to match parsed optional input and capped records to become new skip entries, without mutating a qualified result.
- integration/band-routines.test.mjs verifies database rejection of cross-band campaign, routine and run keys, including a mismatched run inside one band. The nullable campaign pair clears together on deletion.
- routine-activation.test.mjs requires bounded replies and visible truncation at 51 rows. A pause, quiet window, zero budget or lowered plan changes the trial. Hash the rule, reply evidence and skip reasons without recording addresses in receipts.
- integration/band-routines.test.mjs requires the reviewed hash and version and spends the last trial exactly once across two racing phones.
- The web trial test compares all serialized request fields across the component harness boundary without comparing JavaScript realm prototypes.
- band-routines.test.mjs checks a zero count across adjacent rendered text nodes without relying on the exact amount of whitespace.
- A real Prisma recipient in integration/band-routines.test.mjs is eligible only until an alias opt-out, a venue hold or a declined reply. No draft or approval may result from a trial.

### Routine preview and phone checks

- **Market text is a label, never a command.** `packages/shared/test/band-routine.test.mjs` rejects `OKC; email everyone now` and `OKC: send now`, keeps the phone-check sentence parsed, and still requires send language to stay unsupported, a zero cap to stay zero, and 12-hour times to be valid before conversion.
- **Fall-back ambiguity is asked only while two future instants remain.** `packages/shared/test/band-routine-dst.test.mjs` covers Chicago noon on November 1, 2026 for Sunday 01:30, the still-ambiguous Saturday case, and the one remaining 01:30 instant at 01:45 CDT.
- **Trial input is version- and evidence-bound.** `packages/shared/test/band-routine.test.mjs` rejects a missing, short, or uppercase hash. `apps/web/test/band-routines.test.mjs` asserts the browser trial body includes both fields.
- **Saved previews are visible, and a failed list is not an empty band.** `apps/web/test/band-routines.test.mjs` opens a saved preview as a viewer, hides compile and trial, and requires a failed list to say the list is unavailable with Retry and without “No routines yet.”
- **Editing or a failed compile cannot leave an old preview actionable.** `apps/web/test/band-routines.test.mjs` compiles to a campaign question, edits to send language, and asserts Try it now and the old choices are gone. Cancel drops the question. A late list from the previous band is ignored after a band switch.
- **Truncation and stale evidence are visible.** `apps/web/test/band-routines.test.mjs` shows the truncated coverage line and the stale-review message after a 409.
- **Phone compile uses a real band and narrow API intercepts.** `apps/web/e2e/band-routines.spec.ts` and `apps/web/test/band-routines.test.mjs` require the dedicated band, campaign seed, evidence-hash trial body, API-only intercepts, 44px targets, and `routine-*.png` names. Activation stays unavailable.
- routine-activation.test.mjs exercises old previews. Recompute the next local occurrence when reopened and keep missing or ambiguous times nullable under strict typecheck.
- A late result cannot restore the wrong routine after typing or switching previews. band-routines.test.mjs delays both actions and checks that a confirmed campaign closes the question.
- routine-activation.test.mjs requires default quiet hours without a settings row. Never infer a unique campaign from a partial list or accept an unrelated ID.
- Seed a second-band routine in cross-band-isolation.test.mjs. A failed list retry after editing must track the band list independently from preview and trial requests in band-routines.test.mjs.
- prisma-migration-ids.test.mjs requires bounded transaction-local lock and statement timeouts for the campaign index and routine relationships. Roll back the whole migration on contention.
- band-routines.spec.ts requires a single no-send notice in the matched rule and scopes error assertions to main so framework announcements cannot mask failures.
- band-routines.test.mjs requires a new trial to clear previous counts even on 403, a single qualified total and the matched rule above saved history.
- routine-activation.test.mjs requires locked trial evidence and the current manager timezone when automation settings are missing. A changed zone consumes no quota.
- band-routines.test.mjs keeps just-saved previews first across a delayed list and disables trials after campaign removal.
- band-routines.spec.ts verifies the first Review button, choices, trial summary and retry controls are unobscured by sticky navigation at 390 by 844.
- routine-activation.test.mjs revokes a writer during lock acquisition. Lock the current membership on compile and trial. Deny a removed member or viewer before charging.
- band-routine.test.mjs never binds LA to Dallas by substring. band-routines.test.mjs preserves a new preview when delayed history fails.
- routine-activation.test.mjs requires grant, clock and normalized campaign lookup after the writer lock. Punctuation variants require a choice. Bind the presented occurrence to trial evidence and reject old hashes without charging.
- integration/band-routines.test.mjs and web band-routines.test.mjs show a reviewed decline as a decline in receipts and on screen.
- Build the quota race preview at the same fixed clock as the trial. integration/band-routines.test.mjs must exercise quota after the previous occurrence has expired.
- integration/band-routines.test.mjs exercises a search past 101 misleading campaign names. routine-activation.test.mjs rejects a renamed market and keeps refreshed occurrence fields aligned. band-routine.test.mjs rejects schedule overrides and allows campaign selection only.
- A two-band viewer sees only the newly saved second-band routine in integration/band-routines.test.mjs. routine-activation.test.mjs compares list and detail hashes and local occurrence refresh through both Chicago DST transitions.

## PR 46 · Bandmate mode

### Bandmate mode is a display preference, not a role

Home can switch between full view and a gig view. The preference is stored per operator and band. Toggling it must not change `canManage`, owner checks, Ask visibility, or approve/send authority.

**Guardrail:** `apps/web/test/home-hub.test.mjs` writes Bandmate mode for one operator and band, reads a second band and a second operator as full view, and asserts viewer and member authority stay the same after the toggle. `apps/web/e2e/bandmate-mode.spec.ts` opens Bandmate mode, returns to full view, and checks `/auth/me` still reports the same role.

### Load-in uses the recorded show zone and never the phone clock

A Tokyo handset viewing a Chicago gig must still see Chicago local load-in. Missing load-in stays unconfirmed. The start time is never substituted. A missing venue zone is labeled, never invented.

**Guardrail:** `apps/web/test/home-hub.test.mjs` formats `2030-06-16T00:30:00.000Z` in `America/Chicago` as 7:30 PM CDT with `TZ=Asia/Tokyo`, keeps June 15 on the date line, and requires “Load-in unconfirmed” when `loadInAt` is absent. `apps/web/e2e/bandmate-mode.spec.ts` runs at 390×844 with `timezoneId: "Asia/Tokyo"` and compares the gig view to Show Day.

### Home keeps one selected-band aggregate and omits private notes

Bandmate mode reads the existing `/dashboard/home` snapshot. Opening the gig view must not issue a second Home request or preload Show Day, settlement, advance, or band-week management payloads. The Home projection adds only load-in and the in-band setlist name. Private notes, lyrics, deal terms, and contacts stay off that summary. Basic show details stay available on Free.

**Guardrail:** `apps/web/test/home-hub.test.mjs` and `apps/web/test/round7-home-guardrails.test.mjs` keep a single Home fetch and forbid fetch helpers in the Bandmate files. The Home service source must select `loadInAt` and `setlistId` and must not select production, travel, hospitality notes, or lyrics. If `bandmateShow` is missing while a next show exists, Home treats the gig as unavailable and does not invent load-in from the week summary. The phone journey counts Home and management requests while Bandmate mode opens.

### Cached gig details cannot cross bands, and stale offline copies stay labeled

A last-good gig copy lives in memory for the current operator and band. Switching bands drops the other band’s copy. Offline or aged copies say they may be stale. A failed Home read is not an empty calendar. Persistent `storyboard:bandmate-gig:` keys are ignored and removed.

**Guardrail:** `apps/web/test/home-hub.test.mjs` writes two band copies, clears foreign keys, strips private notes from the saved copy, and refuses a snapshot whose `artistId` does not match the selected band. When the live snapshot is unavailable, Bandmate Home may show only that selected-band in-memory copy and must label it stale or offline. A leftover localStorage gig key cannot paint a foreign hall, including when the live aggregate is forced unavailable by the browser fixture and no in-memory copy exists. Empty, unavailable, missing, and stale states have distinct copy. `apps/web/e2e/bandmate-mode.spec.ts` captures success, empty, missing, error, and denied screens in `e2e-artifacts/mobile-390/bandmate-mode-*.png` from the untouched 390×844 viewport.

### Viewers cannot approve or send, and foreign show or setlist links stay denied

Bandmate mode and full Home both hide approve and send for viewers. Show and setlist links are emitted only for the selected band’s recorded ids. A deep link to another band’s show or setlist must not reveal that record.

**Guardrail:** `apps/web/e2e/bandmate-mode.spec.ts` demotes the operator to viewer, checks both views for approve/send controls, and opens a foreign show and setlist. `apps/web/test/home-hub.test.mjs` rejects foreign, malformed, and `javascript:` ids.

### Bandmate mode keeps one banner, four Home actions, and 44px phone controls

The app shell keeps the only banner. Full Home still shows the four quick actions. Gig controls stay at least 44px, wrap at 390px, and remain usable with large text and the keyboard.

**Guardrail:** `apps/web/test/home-hub.test.mjs` still fails if `home-hub.tsx` adds a header. `apps/web/e2e/bandmate-mode.spec.ts` checks one banner, four actions, overflow, large text, and keyboard open/return.

### Viewer Home does not load management payloads

A viewer opening Home must not trigger metrics, approval attention, band week, Manager, pitches, scorecard, automation, or Google connection reads. `/auth/me?shell=1` returns null approval attention and Gmail status for a viewer, and the layout does not deliver those fields or mount the Gmail banner. The Home JSON is the selected-band gig snapshot only. Returning to full Home must not show a dashboard load error, unavailable scorecard cards, or an unavailable automation summary. Ask plus approve/send stay closed.

**Guardrail:** `apps/api/test/dashboard-home-bandmate.test.mjs` spies a viewer session plus Home read, requires zero `approvalRequest.count` and Google connection lookups, and checks `GET /dashboard/home` JSON has no `stats`, `today`, `bandWeek`, or pitches. A shell lookup that has to resolve the viewer role still skips those management reads. `apps/web/test/round7-home-guardrails.test.mjs` keeps the viewer shell skip in source and requires the layout to withhold shell payloads and the Gmail banner from viewers. `apps/web/test/dashboard-partial-load.test.mjs` renders viewer Home without the unavailable dashboard alert. `apps/web/e2e/bandmate-mode.spec.ts` reads the viewer shell and Home JSON and checks both views for approve/send.

### Bandmate next show is the next confirmed dated gig, not the week hold

The gig view uses one tenant-filtered confirmed upcoming query ordered by `startsAt` then `id`, including dates after this week. A hold, cancelled show, undated row, or another band cannot hide that gig. A failed query stays unavailable and does not fall back to `bandWeek.nextShow`. Timezone stays the event's recorded zone.

**Guardrail:** `apps/api/test/dashboard-home-bandmate.test.mjs` covers a hold before the confirmed show, cancelled, no date, another band, next month, deterministic id order, and a failed query. `apps/web/test/home-hub.test.mjs` reads only the `readBandmateShow` projection and rejects a `bandWeek` fallback on the Home page.

### Permission errors hide cached gigs, and offline proof must keep the saved show on screen

A 401 or 403 Home read must not paint a saved gig, and it must drop that operator and band’s in-memory copy. Logout, operator change, and band change clear leftover gig keys without clearing the presentation preference. Offline mode keeps the selected-band in-memory copy visible and labels it offline and stale. Viewport captures are 390×844 with `fullPage: false` and no scripted scroll.

**Guardrail:** `apps/web/test/home-hub.test.mjs` requires the offline copy `You are offline` and `This copy may be stale` beside the saved venue and setlist, and a permission-denied Bandmate view must omit that cache, drop leftover gig keys, and keep the presentation preference. Logout and scope-loss events clear the in-memory copy. `apps/web/test/offline-show.test.mjs` clears leftover gig keys on logout cleanup, 401-driven `clearOfflineShows`, operator change, and band change, and keeps the mode preference. `apps/web/e2e/bandmate-mode.spec.ts` goes offline without treating a generic alert as success, then removes membership and asserts the cached hall is gone and `/dashboard/home` is 403.

### Home card order stays intact around the Bandmate wrapper

Full Home and the unavailable branch still render hub, setup, Needs you, next-show readiness, and Coming up in that order. Source tests read the rendered children, not a wrapper placeholder.

**Guardrail:** `apps/web/test/round7-home-guardrails.test.mjs` and `apps/web/test/today-workspaces.test.mjs` keep the loaded order and also check the unavailable branch.

- In home-hub.test.mjs, assert the BandmateHome child identity and render BandmateGigView with its actual props before checking offline and denied copy. A component placeholder cannot prove the presence or absence of cached details.

### Bandmate mode puts load-in and the setlist in the first viewport

Toggling Bandmate mode hides Ask, the four Home actions, the scorecard, and the automation summary so the gig is first. Full view restores those four actions and the existing card order. Viewers never receive unavailable scorecard or automation cards.

**Guardrail:** `apps/web/test/home-hub.test.mjs` renders Bandmate Home without the full-view management chrome and keeps viewer scorecard and automation sections off HomeHub. `apps/web/e2e/bandmate-mode.spec.ts` asserts load-in and Open setlist are in the untouched 390×844 viewport after the toggle, including at 200% text, then checks full view restores four actions.

### An open gig ages into its stale state without navigation

Freshness is recomputed when the 15-minute threshold passes and when a backgrounded tab becomes visible again. The warning does not wait for another click or a connectivity change.

**Guardrail:** `apps/web/test/home-hub.test.mjs` opens a fresh Bandmate gig, advances a controlled clock past 15 minutes, fires the scheduled timeout, and requires the stale warning without navigation or a connectivity change. The same test backgrounds the tab, resumes it, and requires the warning after `visibilitychange`.

### Blocked storage keeps Bandmate mode usable and reports the failed save

If `localStorage` throws or rejects a write, the per-operator per-band preference still applies in memory and the toggle reports that the browser could not save Bandmate mode.

**Guardrail:** `apps/web/test/home-hub.test.mjs` makes the storage getter throw and separately rejects writes, then reads the in-memory mode, requires `writeBandmateMode` to return false, and requires the complete Home wrapper to keep one mounted toggle, keep Bandmate mode usable, and still show `This browser could not save Bandmate mode.` after the switch.

### Stage Mode opened from Home returns to that band’s Home

Open setlist from Bandmate mode uses `?from=home`. Exit stage then goes to `/dashboard` for the current band. Other Stage Mode entries still return to Music & setlists. The phone journey uses the visible Exit stage control, then restores full view.

**Guardrail:** `apps/web/e2e/bandmate-mode.spec.ts` opens the authorized setlist with the keyboard, exits Stage Mode with the visible control, lands on Home, and restores full view. Foreign setlist access stays denied.

### Bandmate toggle announces the next action, not a pressed Full view

The control is an action button named Bandmate mode or Full view. It does not combine a changing name with `aria-pressed`. Home keeps one header and that same toggle mounted across full view and Bandmate mode. The full Home test id stays on the hub.

**Guardrail:** `apps/web/test/home-hub.test.mjs` requires the Bandmate source to omit `aria-pressed`, keep a single `BandmateModeToggle`, and leave `data-testid="home-hub"` on the hub. `apps/web/e2e/bandmate-mode.spec.ts` checks the accessible name before and after the toggle, keeps keyboard focus on the control, and asserts the toggle has no `aria-pressed` state.

### Recorded load-in uses the real formatter across Chicago DST edges

Bandmate load-in calls `formatRecordedShowTime`. Chicago spring-forward, both fall-back 1:30 AM instants, missing zones, and invalid zones stay labeled from the recorded IANA zone.

**Guardrail:** `apps/web/test/home-hub.test.mjs` compares Bandmate load-in to the shared formatter for `2026-03-08T07:30:00.000Z`, `2026-03-08T08:30:00.000Z`, `2026-11-01T06:30:00.000Z`, and `2026-11-01T07:30:00.000Z` on a Tokyo device clock.

### Home still performs one aggregate read when Bandmate mode opens

The dashboard page issues one `/dashboard/home` read. Toggling Bandmate mode does not fetch Home again. The API controller’s Home handler calls the aggregate once. Browser proof counts the real server aggregate, because Home is rendered on the server.

**Guardrail:** `apps/web/test/home-hub.test.mjs` and `apps/web/test/round7-home-guardrails.test.mjs` keep a single Home fetch. `apps/api/test/dashboard-home-bandmate.test.mjs` counts one `DashboardHomeService.read` per `GET /dashboard/home`. The Playwright API preload `apps/api/test/fixtures/home-automation-outage.cjs` appends one marker per safe band id under `apps/web/test-results/bandmate-home` and ignores every other path. `apps/web/e2e/bandmate-mode.spec.ts` requires that marker count to rise by one when Home opens, stay unchanged after the toggle, start the five-second lookup when Home opens, and keep the gig `generatedAt` unchanged after the toggle. Production Home code stays free of that instrumentation.

### Role checks compare the same membership before and after each toggle

Toggling Bandmate mode is a display preference. Owner, member, and viewer roles on the open band stay the same before and after each toggle.

**Guardrail:** `apps/web/test/home-hub.test.mjs` compares authority for owner, member, and viewer across both toggles. `apps/web/e2e/bandmate-mode.spec.ts` repeats that comparison on the same band membership for all three roles.

- Home publishes a stable stale flag to React rather than a ticking timestamp. The cache test in home-hub.test.mjs must also evict the previous operator and other bands from memory, including under the downlevel test loader.
- Viewer quick actions link to the setlist library. Tests in home-hub.spec.ts and mobile-visual.spec.ts reject the broken automation anchor and management summary while retaining the member and owner controls.

### Cross-tab sign-out hides gig details that arrived with the page

Logout in one tab clears the offline scope and leftover gig keys. Other tabs receive those storage events, drop the in-memory copy, and hide venue, setlist, and other gig fields even when the current page still holds them in props.

**Guardrail:** `apps/web/test/home-hub.test.mjs` opens Bandmate Home with a ready snapshot, ignores a mode-preference storage event, then fires an offline-scope storage event and requires the venue to disappear while the unavailable copy remains. `apps/web/e2e/bandmate-mode.spec.ts` opens the gig in one tab, signs out from the Menu drawer in another tab, and requires the first tab to hide the hall without a reload.

### Unavailable or offline Home without a saved copy does not claim saved details

Saved-copy and stale warnings appear only when Bandmate mode is showing a ready gig. An unavailable aggregate, including offline with no in-memory copy, says the show could not be loaded.

**Guardrail:** `apps/web/test/home-hub.test.mjs` renders unavailable Bandmate Home offline and rejects `Showing saved show details`. `apps/web/e2e/bandmate-mode.spec.ts` forces the Home aggregate unavailable through a fixture signal file named only from a safe band id, then checks foreign leftover storage cannot paint another hall and that offline unavailable Home does not claim a saved copy.

### Home fixture markers stay inside the ephemeral browser test directory

The synthetic Home outage preload may record aggregate calls and force a band unavailable. It must not accept a caller-supplied directory, and a failed marker write must not invent a successful Home read.

**Guardrail:** `apps/api/test/dashboard-home-bandmate.test.mjs` requires the preload to resolve `apps/web/test-results/bandmate-home`, accept only `[A-Za-z0-9_-]` band ids, and keep production Home source free of marker files. Marker write failures are swallowed only in that preload; the browser journey still fails if the count never appears.
- Expand the mounted toggle once per render in home-hub.test.mjs. Rendering it twice assigns two different state slots and conceals the blocked-storage notification.
- Wait for the hydrated Home preference before pressing the toggle. In the 200% phone check keep the Gmail setup banner in full Home only, and place the setlist action directly beside load-in. Covered by bandmate-mode.spec.ts.
- Removing an old gig key must not revoke the session. home-hub.test.mjs checks scope loss and restoration. The phone spec checks the rendered band on Stage return, the pre-toggle snapshot, and both hit points on the fully visible setlist link under 200% text.
- Stage return tests confirm the actual stage route and Home destination and press Enter on the exit link itself. Avoid a detached keyboard event during the offline status update.
- Exit stage from Home targets the stable mode toggle. Both owner and viewer journeys verify automatic keyboard focus. At double text size, verify all three secondary fields in full after scrolling, after checking the untouched load-in and setlist action.
- A fragment alone left focus on the body after Stage exit. Restore focus on hydration for that fragment only, preserving any focus already placed by the user. Both keyboard journeys assert the active control.
- Capture the error image during the forced outage with its visible alert. The later switch to a permitted band proves safe recovery, a distinct state.

## Festival radius discovery

- Rounded trip mileage admitted festivals outside the requested radius. Compare straight-line miles before display rounding and keep missing, invalid or conflicting points separate. Preserve rounded trip routing. Covered by `packages/shared/test/festival-fit.test.mjs`.
- A ticket listing can describe an ordinary concert. Require identifiable festival evidence, keep ticket links informational, show conflicting years and closed calls, and retain prior submissions across aliases. A performance alone never proves submission. Cover, original and hybrid explanations do not grant eligibility. Covered by both festival test suites.
- A URL parser cannot establish public DNS or redirect safety. Leave performer pages unverified. Only contact the fixed listing host with a checked socket address, no redirects and strict time and byte bounds. Recheck band access, explicit consent, plan and pause state before using provider data. Keep failed searches partial and free of fabricated leads. Covered by `apps/api/test/festival-discovery.test.mjs`.
- The legacy Prospects redirect drops search parameters. Route deterministic Ask reads to the active booking tab with the radius intact. Never invoke a model, provider, proposal or write through this read. Require an explicit search in Prospects. Covered by the API suite and `apps/web/e2e/festival-radius.spec.ts`, including keyboard navigation, overflow and five viewport captures.
- At 390x844 the Prospects anchor added a second header offset, leaving the evidence action behind fixed navigation. Keep the global header padding and check both edges of the entire 44px link with elementFromPoint on success and provider failure in apps/web/e2e/festival-radius.spec.ts.
- The checked date split across lines at phone width. Group its label and value, and assert one text rectangle in the synthetic festival browser journey.
- State names and codes split one festival into two cards, dropping the submission warning on one and sometimes hiding a mapped home venue. Compare canonical region and city keys in anchor selection, market counts, venue checks and source grouping. Both festival suites pin distinct markets and common aliases.
- A linked venue with only one recorded region can put a common city in the wrong state. Keep distance unknown for a missing counterpart or a contradictory state. The one-sided region case in apps/api/test/festival-discovery.test.mjs exercises both directions and an explicit mismatch.
- A key, user consent and Pro entitlement do not prove commercial rights to Ticketmaster Event Content. Keep TICKETMASTER_FESTIVAL_LICENSED unset unless usage rights, disclosures and removal procedures have been verified. The new provider must be unavailable by default in both web and API, including cached pages. The deployment authorization test in apps/api/test/festival-discovery.test.mjs covers revocation. The festival-radius browser journey checks local results and a stale consent request while unlicensed. See https://developer.ticketmaster.com/support/terms-of-use/
- The Prospects partial-load harness missed the nested FestivalSearch UI imports. Render the real child with its own UI and navigation stubs. The test now verifies radius and the deployment consent gate for both managers and viewers.
- Festival discovery initially capped provider requests but omitted local per-member limits. Ask and Prospects must share the same operator and artist budget before reading records. A denied query cannot load records or emit product telemetry.
- Search reporting accepts only start and finite outcomes. No user query, city, result, radius, error text or coordinates may reach analytics. A failed transport cannot change the result. The festival-discovery and analytics-events suites enforce the boundary.

## Booking reply hard bounces

### A hard bounce suppresses only the persisted sent destination

After a promoter address is corrected, a Gmail hard bounce on the original campaign thread must block the address that was actually sent, including follow-up batches. The live contact, DSN body, and postmaster are not evidence. Match the authenticated artist, sent delivery with a receipt, carried-out approval, campaign, unique recipient slot, thread, and payload address. Duplicate slots, several destinations on one thread, and missing, foreign, stale, or malformed evidence leave every address unblocked and write `booking_reply.bounce_held` without PII. Soft bounces and ordinary opt-outs stay unchanged. The booking stage stays where it is, and nothing is sent.

**Guardrail:** `apps/api/test/booking-replies.test.mjs` covers the corrected-contact regression with AI on and off, follow-up and multi-recipient batches, duplicate slots, corrupted or cross-artist payloads, and unproven destinations.
- Gmail drafts are editable and do not prove delivery. Require a sent receipt with a provider message ID. Hold draft-only records, unknown campaign ownership and mixed mailbox evidence. Verify the second slot in one real batch shape in the booking replies suite.
- Reject mismatched provider thread results before recording any replies or reporting a successful mailbox check. The mismatched Gmail thread fixture prevents blocking an unrelated recipient.
- AI-enabled inboxes must show ambiguous bounce holds on arrival. An explicit analysis cannot replace that hold with a model draft or advance the booking. Pin both steps in the AI-enabled booking replies test.
- Reanalyzing a resolved hard bounce advanced outreach to conversation. Use deterministic delivery-failure handling before any model or stage update. The resolved-bounce regression pins the unchanged stage and empty draft.

## Destination and purpose of booking pitches

- Naming local acts, mentioning a city in the subject, or offering a return show can leave the actual destination unclear. The booking planner names the destination before the ask and holds drafts without a target city. Venue and promoter pitches ask about an existing show. Local act requests put any future swap in a separate paragraph.
- A campaign draft can lack structured intent. Check recognizable booking requests against the saved destination even without intent, and require the destination directly after a travel or performance phrase. A thread ID alone does not prove this is a reply. The shared destination test covers a city named only in passing, wrong-way travel, different recipients, unrelated mail and corrected drafts.
- An approval can predate the check. The outreach execution integration test uses synthetic mail to prove both draft and send batches refuse unclear opening requests before approval and again before any adapter is called.
- Phone copy must keep the promotional link on its own line. Generated drafts are checked through the same evaluator as edited drafts, including curly apostrophes and existing-show wording.
- A saved OKC destination accepts Oklahoma City as well as the abbreviation. A shared market abbreviation cannot pick the first matching city. The destination tests also reject a support slot mixed with building a lineup in a draft without intent.
- A subject beginning with Opening at can also introduce a networking note. Check that phrase in the body. Keep the existing networking, greeting, entity and formatting regression cases passing.
- The booking agent uses a separate starter template. Test its rendered destination and existing-show ask, and hold older generic requests to talk about a show for clarification without rewriting saved templates.
- A follow-up can inherit an opening subject. Check the body even for Re: subjects. Preserve the casual networking starter, but block a new opening request attached to it.
- Being open to discussing room costs is not a second booking request. Hold-date and existing-show requests share one classifier so the two checks agree.
- Short-notice campaigns must name the destination and ask about an existing show without promising a booking. Test rendered text against the same rules used at approval and execution.
- Phone approval fixtures must distinguish an unclear first request from formatting-only warnings. Seed a disposable saved city and compare the passing, warning and missing-travel variants. The manual networking review also uses an explicit destination.
- Mixed bulk approvals require a valid saved venue on a real opening request. The isolation sweep uses a band-scoped room and an explicit city while retaining foreign, forbidden, duplicate and audit assertions.

## Changed booking recipients

- An approved draft-only campaign can retain a stale address after a contact edit. Recheck all reviewed addresses against the selected band's current campaign recipients inside the claim transaction. The pitch retry suite changes one address in a two-room batch and requires zero mock draft calls and no claim.
- Manual follow-ups could use an earlier address even after a CRM change. Check both draft and send modes before execution while preserving opt-out precedence and the scheduled original thread check. The cadence suite verifies no provider calls, no claim and no sequence advance.
- A scheduled draft must still identify a changed original pitch recipient. Keep that explanation covered by the scheduled replacement case alongside manual address changes.
- A contact edit could commit between the address check and the claim. Lock scoped recipient links in order and their contact rows through commit. A separate database connection verifies both locks, foreign-band access and release after commit.

### Social calendar evidence
- Pending targets can have a saved Metricool reference. Show it for verification without publishing the owner's note, external IDs, caption or any claim of live calendar access. Check Ask, Manager and the 390px Analytics view.
- Ignore blank identifiers and disabled schedule targets. Group matching references across posts, flag conflicting accounts and keep each historical success or failure independent. Never count another band's records.
- Read one extra post to detect truncation. Only the first 100 contribute to the answer. Mark partial results even when no schedule references are visible.
- Opening Social Analytics from Duder in an unconfigured band must never include pilot names, peer site codes or historical launch instructions. Check the serialized report, older response rendering and real phone flow.
- Missing and conflicting social account references both require verification. Do not claim that incomplete ownership data proves a conflict.
- A saved post reference survives disabling every target, with no platform coverage implied. Resync can leave an older target ID, so show a single mismatch for review instead of two apparent campaigns.

### Public automation and plan claims
- A simulated reply never reaches a venue or fan. Keep that limitation visible before signup, beside the interactive example and in the plan comparison. Verify all three settings and the public pricing section at 390px.
- Approval and scheduling cannot prove publication. Name the connection and live publishing requirements, direct people to receipts and exercise the example without a send, signup or purchase.
- Do not advertise an extra pilot roster check. Describe the actual connected account and live mode requirements on landing and pricing surfaces.
- An example post held under Auto within rules needs a reason. Show the daily limit and the required human review together.
- Keep the Terms and Privacy explanations of social publishing together. Test both pages on a phone for the default review step, standing owner approval and the live connection requirement.
- Settings must distinguish a configured Auto rule from a live delivery. Keep both reply channels labeled as simulated at every level, including pause, caps and quiet hours. Check the owner banner and actual phone screen.
- Check approval wording in the legal page test as well as the landing page test. Keep the phone capture below the sticky header so the automation label is visible.
- Count social Auto approvals under the existing daily cap even on failure. Never label an approval as publication. Test the audit record, missing proof, simulated accounts in live bands and mixed targets. Direct owners to Social for each result.
- Keep the Pro reply cell explicit about simulation even when read alone.
- Name disposable workspace creation in the browser proof. Only the settings refresh is stubbed. Keep genuine settings changes and provider calls out of the test.
- Simulated booking email can still lead to persistent hold changes. Disclose creation, confirmation and release on the demo, at the Settings pause control and before running or enabling Booking Agent. Never promise delivery in the autonomy menu.
- A channel pause and the agent kill switch cover different work. Verify both labels including the Home summary and the agent control. Neither may claim to stop all automation.
- Terms must distinguish actual pitch approval from a booking simulation. Test the explicit internal hold consequences and the notice that a change of Auto owner alone does not stop the independent agent.
- The deployment flag can disable a manual run. Never present that flag as live delivery while the booking agent is mock only. Exercise both flag values.
- A rule approval points to Social for results. A simulation on a real band does not turn it into sample data. Preserve demo labels and withhold public links for simulated, unknown, processing and private results.
- Check the approval notice alongside the individual Social receipts on a phone. Three simulated posts can all have IDs. The overall result must still describe a simulation, and mixed cases must direct the user to individual platform outcomes.
- Validate the actual Booking Agent mailbox with a ready sender, full compliance, Auto and the deployment flag on. A generic gate test using a different registry cannot prove the delivery claim.
- Preserve the TikTok inbox reminder only for enabled draft-only TikTok receipts with a processing or draft outcome and a nonblank ID. A private YouTube result also sets the draft flag. Exercise mixed, failed, disabled and simulated status combinations using the actual notice function.

## Outreach profiles
- A fit score reflects saved tags, contact fields, capacity defaults and preferences. Show the breakdown and partial credit for unknowns. Never present it as a booking probability or actual availability.
- Expand a lead without requesting a draft or leaving the wave. Keep profile reads separate from editor actions, show missing links and sample labels, and test phone and keyboard behavior.
- Keep saved links and possible public matches separate. Require exact name and city for a dated artist suggestion, respect the saved source, and omit ambiguous, stale or sample matches. No contact inference, profile write, pitch personalization or score change.
- Exclude unsafe profile URLs on output and again before rendering. Never embed third-party content or send the referring page. Retain the existing membership checks and reject unrelated venue details.
- Profile disclosures add nested details. Count all lead names once and check the original wave ordering separately from profile and ranking disclosures, including closed conversations.
- Keep venue staff distinct from rooms in a profile. A person does not have venue capacity. Preserve the sample label, kind and city in the accessible name.
- Profile history is display only. Scope introductions, venues and touches to the selected artist and relationship. Use the band calendar day for activity and separate drafts from manually marked sends. Verify one batched connection read for one and 100 rows.
- Remove links from sample profile responses before serialization, including records flagged on the attached venue. Reject localhost subdomains in the saved link check.
- Keep the shortlist useful when scores tie. Check one saved comparison clue, hide detailed ranking until requested, and never present a possible public match's style as a saved genre. See outreach-profile.spec.ts.
- Discovery aggregates room dates across artists. A suggested band or a saved discovery record does not prove a performance. Test the same source after acceptance and omit raw metadata and dates. Preserve festival, corporate and private event labels independently of pitch routing.
- The first-wave phone test captures the collapsed and expanded states once each. Reuse the same summary to close the disclosure and check that Review pitch draft stays available.
- Measure the enabled follow-up approval control after the draft appears. In booking-workspace.spec.ts allow the drawer to settle, retaining the exact 44px threshold and the no-send assertions on phone and desktop.
- At 390px keep each rank factor paired with its own points and space between rows. Explicitly identify the room default. Assert four visible terms, four values, separation and no horizontal overflow in outreach-profile.spec.ts.

## Metricool handoff caption integrity

- Export one shared payload only for exactly equal approved captions. Keep whitespace intact. Different captions receive separate manual copies with titles and no shared post. Verify both paths on a phone.
- Blank, oversized and duplicate targets require correction. Never use a private note as a caption or title. Preserve YouTube metadata or ask for an edit before export.
- Match the approved snapshot before preparing copy. Reject changed or missing target details before the audit write. Display only safe validation errors.
- Keep output bound to the owner, band, post and revision. A different post must discard the prior copy and ignore late responses.
- Keep YouTube private in the serialized Metricool payload and in per-network copies. Assert private visibility, unchanged title and exact tag order in shared and distinct-caption cases. Never put YouTube tags on other networks.
- Show the approved copy before technical details. The phone test supplies synthetic tags before approval and a local clipboard stub. Verify exact copying, the blocked clipboard fallback and the absence of a combined payload when captions differ.
- Keep Metricool handoff validation free of the publishing adapter. Use the same pure approved-payload parser for preview and execution. lint:deps enforces the send gate. social-band-metricool.test.mjs covers known execution metadata, unknown fields and input preservation.
- In social-hub.spec.ts tag only the intended synthetic draft POST. Pass other methods through. Verify one tagged response and its absence on the next draft before checking the oversize error.
- Show one labeled copy control only for exact shared captions. Keep each title, YouTube tags and visibility with its destination. Assert clipboard text, one vs three buttons, no shared action for divergent text and a disabled simulation-complete status in social-hub.spec.ts.
- Confirm the shared clipboard result in a complete status message. Assert both the announcement and exact clipboard text on a phone in social-hub.spec.ts.

## Booking reply eligibility
- Keep named dates as evidence. Only eligible invitations may supply a date for a hold. Recheck cancellations, revised times, fees, negation, quoted offers, opt-outs and automated replies in campaign-reply-read.test.mjs and logged-reply.test.mjs.
- A vacancy created by another act is actionable only with a clear invitation and one eligible date. Reject ambiguous or mixed changes, including unrelated requests to take photos.
- Preserve the active hold on schedule changes and inferred passes. Test sync, re-analysis, opt-outs, absence of drafts and direct hold refusal in booking-replies.test.mjs. Keep the model failure path covered with an actionable offer.
- A cancellation fee is not a performance guarantee. Check both the message and stored terms before coaching an offer. See offer-coach.test.mjs.
- In inbox-reader.test.mjs, an old subject cannot reinstate an offer, confirmation or hold when the body reports a disruption. Unrelated order cancellations stay out of Booking.
- Keep frozen reply-eval extraction floors unchanged for dollar mentions in a refusal or redirect. Only an offer may populate a tracked fee, currency or deal. Exercise both cases in booking-replies.test.mjs.
- Preserve a directly requested new date in a call note after an earlier show. Cover the positive shorthand, cancellation and uncertainty in logged-reply.test.mjs.
- Distinguish a proposed alternative date during negotiation from a change to a set, time, hold or confirmed night. Test an explicit single-date offer and unrelated management or lineup changes alongside conflicting dates in campaign-reply-read.test.mjs.
- Multiple disruption signals before or after a vacancy keep the reply in manual review. Never silently pick the invitation over the possible cancellation in campaign-reply-read.test.mjs.
- A pass with mixed money or ambiguous removal wording does not itself establish an existing show changed. Retain manual review while describing the conflict in campaign-reply-read.test.mjs.
- A date change followed by “let us know” can refer to an existing booking. Keep it in review until a direct question makes a new proposal clear. Test the pair with “could you play?” in campaign-reply-read.test.mjs.
- Recognizing a proposal must carry through to the date suggestion. Keep the invitation tied to one actual date and a direct ask. Preserve holds, cancellations and unrelated song requests as review cases, with explicit contrasts in campaign-reply-read.test.mjs.
- A review warning must also remove Apply and Confirm from the inbox and block those actions in the API. Require an interested or offer intent and re-read it inside confirmation execution. Exercise a stale approval against a decline, change, missing intent and auto-reply in approval-safety, booking-replies and booking-inbox-sync tests.
- A newer decline or unclear message on the same opportunity must stop an older reply from driving a hold, terms or confirmation. Recheck the selected band and opportunity at each action including approval execution. Test a second band and unrelated opportunities as controls.
- Keep a manually logged pass or schedule change in review without closing a hold. Store the same review guidance as inbox sync. Show the logged text once and keep the next action visible without Apply or Confirm. Check both the persisted hold and the 390px reply card.
- On a logged disruption show the original note once, its source and the review action first. Keep an empty reply editor and optional advice behind a 44px disclosure. Test keyboard open, close and retained text without any write in booking-workspace.spec.ts.
- On booking replies keep the source intact and offer low-confidence help for analyzed mail. A hand-entered phone note without a thread explains the missing link once and keeps help optional. In addition to source wiring tests, mount both paths in booking-inbox-sync.test.mjs and verify link, confidence threshold and zero requests.
- Load the compiled CommonJS venue-hold-review module through its default export in the Node tests. Adding a second named export changes the compiler wrapper. Invoke both guards in venue-hold-review.test.mjs and keep the missing timezone, deadline, same-time decline and other opportunity controls.
- A venue declining new acts can still mention a hold or payment. Check mixed replies manually, respect a specific invitation to return, and keep proposed and withdrawn holds out of the booking controls. Exercise tracked email and hand-entered replies with an invitation, opt-out and existing first hold as controls in booking-replies, logged-reply and campaign-hold-language tests.
- Test both orders of a venue withdrawing a hold, including dates between the hold and release wording. A question proposing a first hold still needs review. Exercise tracked and hand-entered replies and preserve genuine record-release invitations in campaign-hold-language.test.mjs.

- A show preview opens one useful step on the venue calendar. Never require an account or paid preview to read the show kit. Skip superseded tasks on late starts, distinguish task completion from publication, and require a completed show before offering a thank-you for export. Cover the time boundary, changed show, approval and no-account path in show-promotion tests and the 390px social-show-preview spec.
- A completed show is not proof that fans attended. The thank-you draft thanked “everyone who came out” with no attendance record. Thank the recorded venue and leave attendance unclaimed unless it is recorded. The shared show-promotion test checks every thank-you channel draft.
- A thank-you step was titled “Thank fans and the venue” while the draft thanks the venue only. Keep the title on the recorded venue and leave attendance unclaimed. The shared show-promotion and weekly-plan tests check that title.
- A day-of draft said “See you at the show today” with no attendance record. Keep that line on the recorded show only. The shared show-promotion test checks every day-of channel draft.
- Promote this show prepared announcement drafts without asking whether a public announcement is allowed. Keep a venue-permission check on the kit before sharing. The promotion copy test checks that line.
- A late start uses today for an overdue new reminder. Save the derived default separately so rescheduling can move it while preserving manual dates, dependencies and completed work. The integration test moves a late show and checks its new reminder.
- Keep the unrelated Gmail setup panel off the native show preview. The no-account 390×844 fixture must show its initial caption and full preparation control above the bottom navigation before scrolling. Leave mail setup on the rest of the app.
- Tell the band when an action requests approval for the full set of drafts. In social-show-preview.spec.ts verify the button, no writes on preview, one request on submit, the old and new venue times after a move, and expired reminders distinct from a pending thank-you. Check the prior time disappears on refresh in the promotion integration test.
- A future show marked completed is inconsistent. Keep every step on hold and direct the band to the show date. The promotion kit component test verifies no request form or past-step labels appear.
- Keep a saved venue handle visible in Customize even without a ticket link. After a move, explain that requesting approval replaces the pending review for this promotion. Keep copy and task completion unavailable in stale or held previews. Cover these states in promotion-kit.test.mjs and expiration on replacement in the show-promotion integration test.
- The Free Social fallback must reach a real promotion link on the confirmed gig card without a detour through day-of tools. Follow Open Shows with a keyboard in social-show-preview.spec.ts at 390 × 844, exclude rehearsals and holds, assert the event-specific link and a read-only preview.
- Isolate the mock Metricool brand in social-campaign-guide.spec.ts per test run. A rerun in the same disposable database must not reuse the previous band's brand. Assert that the second synthetic band cannot link the same ID, and that preview still names the first band's ID.
- Following Open Shows from Social must focus the upcoming list once it renders. A URL fragment alone left the member at the Gmail and calendar panels on a streamed page. Keep the heading fully visible below the phone header, retain explicit event focus, and verify the arrival before manually scrolling in social-show-preview.spec.ts.

- In Market pitch, never combine the qualification of one room with another lead’s mailbox. Show the name, date and link of one qualified contact record. Prefer a saved reference or actual dated evidence over alphabetical aliases, without claiming verification. Check conflicting contacts or cities before drafting, retain all suppression checks, and exercise both input orders and foreign records in the market-pitch-desk tests.
- When reopening a grouped room, use the record that owns the latest reply, confirmed booking or hold for the name, date and destination. Do not open a different alias when its link sorts first. Cover same-day replies in both orders, missing reply links and distinct opportunity links in market-pitch-desk.test.mjs.
- Use the same public URL fixture as outreachProfileLink for the grouped prospect test. Its query-bearing variant and a reserved .test hostname must both lose the tie-break. The market pitch read must expose no URL or query parameters.
- A grouped market pitch must open the prospect behind the blocker or approval even if its direct link is missing. A previous campaign's deadline must never make the latest attempt due. Pair the newest delivery or manual report with its own recipient, date and follow-up day in the API and shared market-pitch-desk tests, including reversed input order and a missing deadline.
- If a manual report and provider send share a local day, derive the displayed evidence kind and recipient from the same precise instant. Keep both evidence states and withhold the raw timestamp from the brief. Test each ordering in the API market pitch suite.
- Use the current Booking tabs for Market pitch links. The old prospect redirect lost the record fragment before the list rendered. Exercise a linked member with two aliases in market-pitch-source.spec.ts at 390 × 844. Require the right buyer in view, keyboard focus and a 44px intentional public reference link. Hide query-bearing references, never fetch a site on inspection, and keep contact review available with a disconnected sender.
- Check the city and region on every grouped venue before a fresh pitch. Even a well-documented alias cannot overrule a conflicting market. Test both orders and the higher-priority opt-out in market-pitch-desk.test.mjs.
- On a phone the recipient and reply were visible while keyboard focus stayed behind. Mount BookingRecordFocus with the tab list. Exercise the selected lead, its real campaign recipient and a synthetic inbound reply with focus and header bounds in market-pitch-source.spec.ts.
- Retain intentional access to a public HTTP venue website with an HTTP label. Do not upgrade it silently, use it as a ranking reference, or allow credentialed, private or query-bearing links. Test an older saved HTTP site and a blocked query-bearing alias in market-pitch-source.spec.ts.
- Recheck grouped market and address conflicts before presenting a saved pitch, approval or due follow-up, even when a valid draft predates the new alias. Preserve waiting, opt-out and reply states. Exercise all five actions in both orders in the shared market pitch tests. Reverse the public-reference and same-day campaign fixtures in the API and keep precise timestamps private.
- In Market pitch, review the most recent unresolved delivery before a known failure. Within each kind order by the provider attempt time, approval claim or original queue time, never the order of campaign edits or saved website. Verify the same recipient, local day and blocked state across multiple campaigns and same-day aliases in both input orders in the API market pitch suite.

### Booking Agent calendar authority
- A removed, demoted or missing owner could still let a simulated reply confirm or release an actual hold. Check the specific Booking Agent settings owner under a membership lock for the same band. Hold both the event and opportunity unchanged and create one review task on stale authority. Test both reply directions, concurrent workers and ownership of a second band in booking-hold-authority.test.mjs.
- A stale controller permission check allowed a member to release the kill switch. Recheck inside the settings transaction. Members can stop, only a current owner can resume or change settings. Keep channel pause separate, prevent replay of escalated replies on recovery, and keep actor identifiers out of the settings response.
- Between planning and dispatch, an owner can leave. Recheck before the simulated acceptance and calendar reservation. Verify no additional message, hold or opportunity change in booking-agent-tick.test.mjs.
- When an owner tab loses permission before negotiation, reject the request before it creates a review or audit entry. Use a real second operator whose membership was removed. An invented actor ID can instead fail an audit foreign key and hide the error. Verify the active membership remains locked until the event update on a second connection, without locking a sibling band.
- Two pending answers in the same booking thread could make a yes or no win by arrival order. Check for conflicting decisions under the band lock on each reply. Assert that simultaneous workers leave the existing opportunity and event on hold, retain both replies and cause no automatic booking change.
- A hold review must let a current owner inspect the saved venue excerpt without opening a mail provider. Restrict it to owner, conflict and conversation mismatch escalations, recheck the band and role in the same reply query, and strip snippets from other rows. Cover member, viewer, stale owner and removed membership in booking-hold-authority.test.mjs. Show the excerpt as plain text behind an intentional tap.
- At 390 × 844, the Booking Agent owner can expand the excerpt with Enter, see markup as text and Tab to the right review task. Reload as a viewer and verify the excerpt disappears. Guard the 44px targets and no booking or calendar writes on inspection in booking-hold-owner.spec.ts.
- Seed agent reply evidence with the actual BookingAgentReply fields. The earlier phone fixture incorrectly borrowed updatedAt from campaign replies. Run booking-hold-owner.spec.ts against a freshly migrated disposable database, restore the original selection and clean up only the synthetic artist.
- A browser fixture used database-local NOW() in a UTC timestamp column, shifting the apparent reply day. Fix the sample receipt at 04:15 UTC and verify the previous Central day and 11:15 PM in booking-hold-owner.spec.ts.
- An answer from a second thread with the same venue, address and date could settle the first thread's hold. In booking-hold-authority.test.mjs, require a matching nonempty source thread for both yes and no, keep the prospect intact and verify the owner sees the review task.
- A later yes could override two opposing replies already sent for review. Check for an opposite pending answer or a prior conflict with one matching ID per decision. Keep later decisions in that conversation manual. Test the third answer with two workers, one review task and an unchanged opportunity and event in booking-hold-authority.test.mjs.
- The isolation sweep lacked a membership relation and failed on the new reply read. Evaluate the actual nested some filter against two bands, including ownership of only the other band and losing membership between the controller and query. Verify the private projection and keep unsupported predicates failing loudly in isolation-sweep.test.mjs.

### One-time booking requests

- A typed opening request on Home or Duder fell through to general advice. Keep the one-time request separate from routines, show lookups, publishing and hold commands. Exercise both cities, a preset, scoped time, no provider, no approvals and an audit without question or answer text in apps/api/test/booking-request.test.mjs.
- The pitch omitted the requested nights and month. Test the actual city, weekday choices, opening or headline intent and explicit year together in the message body. Ambiguous cities, years, exclusions, specific dates and past months need clarification before a month-wide pitch. Cover these in packages/shared/test/booking-request.test.mjs.
- A draft that only offered copying forced musicians to edit in another app. In booking-request.spec.ts compare the actual Ask and preset drafts, cancel and apply corrections, retain prior edits, require an omitted year, clear private state on a band switch and verify no approval or delivery calls.
- In booking-request.spec.ts a populated textarea was visible in the accessibility tree while the exact nested label lookup missed it. Check the textbox or combobox by role and accessible name, then assert the actual draft value.
- A selected Thursday grew to 62px and broke the abbreviation across two lines on Duder at 390px. Use flexible columns and account for the selected check mark. In booking-request.spec.ts compare Thursday with Wednesday and reject horizontal clipping.
- Find our next show, Find average show pay and Find missing lyrics were stolen by the plan shortcut. Route known reads first, handle Need a show, and use the same band clock as other Ask answers. Test each phrase and a time close to midnight in apps/api/test/booking-request.test.mjs.
- Tulsa March 2027 became a city named Tulsa March. Keep the trailing month separate with or without a comma. A new weekday alone must never drop a specific date or exclusion. Require a deliberate switch to month-wide wording and test both cases in packages/shared/test/booking-request.test.mjs.
- This Friday and next Friday silently expanded to a month. Require confirmation for relative dates even after selecting a day. Check those limits and preserve generic Find shows in packages/shared/test/booking-request.test.mjs.
- Ask Manager dropped the private plan and offered a handoff. Route booking requests before generic venue commands. Pass the scoped band and plan to the same editor, outside chat and handoff actions. Test in manager-assistant.test.mjs and compare the drawer with the Home pitch at 390px in booking-request.spec.ts.
- The date exception repeated the original request and pushed Preview pitch 36.5px behind the fixed phone navigation. Show that request once while editing. Measure the button bottom against the tab bar in booking-request.spec.ts.
- Booking request preparation had no measured start or outcome. Record only prepared or failed for the private outline. Never pass the request, the draft or operator contact data into analytics. Exercise the closed catalog and a throwing analytics client in analytics-events.test.mjs and booking-request.test.mjs.
- Home could bypass the assistant rate limit on the same booking request. Use the same resolved artist and operator bucket after authorization. In booking-request.test.mjs deny a request before any plan work and assert both identities.
- Tulsa Thursday leaked into the city field. Separate trailing weekday lists from locations and do not treat Thursday Island as a second day preference. Check shorthand, plural days, regions, ambiguous cities and the rendered ask in packages/shared/test/booking-request.test.mjs.
- Find our shows and Find the show calendar opened private pitches. Preserve record searches and the research_booking_intel command in booking-request.test.mjs and manager-assistant.test.mjs.
- A partial month could ask for weekdays that already elapsed. Use the remaining nights on the band clock, name the exact last choice, and block an exhausted window. Cover all three in packages/shared/test/booking-request.test.mjs.
- The Home limit lacked the assistant retry delay. Return the shared Retry-After value and check it on the resolved bucket in apps/api/test/booking-request.test.mjs.
- The date exception checkbox icon is smaller than a tap target. Measure and activate the entire 44px label in booking-request.spec.ts and verify the explicit change.
- Canceling a show and booking a hotel opened an unrelated pitch. Accept only booking modifiers between the verb and object. Check both chat routing and parser decisions in manager-assistant.test.mjs and booking-request.test.mjs.
- Thursday to Saturday dropped Friday and any night but Friday chose the excluded day. Keep ranges, exclusions and relative dates behind the explicit whole-month choice even after a weekday edit. Exercise word and punctuation variants in packages/shared/test/booking-request.test.mjs.
- Reopening Ask Manager with another question could hide or overwrite that question behind the outline. Keep the unsent question visible, preserve the draft and restore the question after an explicit discard in booking-request.spec.ts.
- Opening, previewing and discarding replaced the focused control. Check heading focus and return to the originating input in booking-request.spec.ts.
- The controller integration fixture missed the private request path. Exercise scoped rate limiting, viewer, foreign band, revocation and private audit data in integration/ask-storyboard.test.mjs.
- Tomorrow before a second “in” was swallowed by the city parser. End place names at trailing date modifiers even at a clause boundary. Check restrictions against the full request, and assert both Tulsa and the active limit for today, tonight, tomorrow and relative Fridays.
- Repeating July in an exception like “July 2027 except July 2” asked for the month again. Count distinct month and year values and keep date restrictions active. Verify the exception and conflicting alternatives in packages/shared/test/booking-request.test.mjs.
- On a phone, the fixed navigation covered part of Close plan when reviewing a date exception. Pair it with Preview pitch on the initial form and check both button bottoms against the navigation in booking-request.spec.ts.
- “Please support a draft” chose an opening slot and “we can open or headline” chose headline. Require performance context for a slot and ask about mixed roles before drafting. Cover both word orders, poster headlines, support slots and explicit single roles in packages/shared/test/booking-request.test.mjs.
- A timing phrase could appear in a destination, and mid-month requests could become unrestricted. In packages/shared/test/booking-request.test.mjs keep casual timing separate from a place, preserve a geographic name with a month and require a deliberate correction for partial periods.
- The verb in “we may be free” could select May or erase a real month. Require date context for May and exercise both questions and genuine month alternatives in packages/shared/test/booking-request.test.mjs.
- “We cannot play Saturdays” added Saturday to a Friday pitch. Take preferred nights only from a simple booking clause. A later weekday or unrecognized restriction needs explicit review even after a manual day edit. Test contractions, busy dates, plans, rehearsals and follow-up timing in packages/shared/test/booking-request.test.mjs.
- Phone abbreviations could bypass booking or leak Mar into the city, and unrelated gig bags and recaps opened plans. Exercise Fri/Sat, abbreviated months, locations, trailing prose and non-booking objects in packages/shared/test/booking-request.test.mjs.
- A record release in another sentence could fill in a missing booking month. Use the request clause for city, month and year. Accept a clear role preference separately, leaving unrelated band history out. Test release dates, a hometown, a prior headline show and St. Louis in packages/shared/test/booking-request.test.mjs.
- “Tulsa March or April 2027” lost one month, while “Tulsa March 2027 Fridays” kept the month as part of the city. Peel contiguous date tokens before removing a place from the request. Test both word orders, conflicting months and abbreviations in packages/shared/test/booking-request.test.mjs.
- Keep polite endings out of the destination, explain the two-letter region format in the editor and leave show setlist requests on the existing route. Exercise these in packages/shared/test/booking-request.test.mjs.
- Asking for an opener could pitch the band in the opposite role. Require an explicit opening slot, show, gig or set. Keep searches for another act in chat. Test both directions in booking-request.test.mjs and manager-assistant.test.mjs.
- A growing exclusion list still captured gig insurance and show promoters. Check the words after the booking noun for booking context. Keep a spelled-out region editable for correction while blocking the preview. Exercise these cases in packages/shared/test/booking-request.test.mjs.
- “Find a gig on our calendar” could start an unrelated pitch. Keep references to existing schedules and records on the original route while allowing a later request to check conflicts. Test the shared parser, both Ask paths and the manager drawer in booking-request.test.mjs and manager-assistant.test.mjs.
- “At the end of March” could leave a stray “at” in Tulsa, and “that pays well” could become part of the place. Keep descriptive clauses separate. Require a band subject before treating “to open” or “to headline” as a performance preference. Test clauses and requests for another act in packages/shared/test/booking-request.test.mjs.
- Regenerating twice lost the earlier private edits. Keep each edited version available while the editor is mounted. Exercise two distinct changes and check both previous drafts in booking-request.spec.ts.
- “Need to book” missed a new show, a mixed weekend request silently narrowed to Friday and “near” could absorb another place. Use the existing booking object checks, ask for exact nights and separate proximity clauses. Keep original spelling outside known aliases. Cover these in packages/shared/test/booking-request.test.mjs.
- Unclassified prose and private reasons after a destination could enter a subject and body. Bound inferred names and ask for a city when trailing prose remains. Keep Friday nights in the day field and a second month open for a choice. Test real pitch copy and the clarification path in packages/shared/test/booking-request.test.mjs.
- Later choices for a market or year could silently disappear. Keep the decision open for a correction, preserve “reach out” without interpreting it as a blackout and leave past-show searches on their original route. Check each in packages/shared/test/booking-request.test.mjs.
- A secondary hold or social question could replace an explicit request for a show. Keep the private booking path ahead of those secondary reads and preserve direct reads and write guards. Test both in apps/api/test/booking-request.test.mjs.
- A hard reload hid whether both plans survived a change of band. Use the real switcher with an active page draft and a dismissed but retained drawer draft, then reopen and assert neither crosses bands in booking-request.spec.ts.
- Repeating the same month and year with an alternate city hid the second market. Check the choice itself before inferring one destination. Exercise repeated dates and alternate wording in packages/shared/test/booking-request.test.mjs.
- A later request to check the next show, rehearsal, lyrics or money could replace the booking request. Resolve an explicit first booking clause separately while keeping direct lookups intact. Keep “find a show from” on the original search path. Exercise Home and drawer routing in booking-request.test.mjs and manager-assistant.test.mjs.
- Treating every “or” as two cities erased Tulsa when the band could open or headline. Distinguish a market pair from a choice of roles or nights. Exercise both market and role alternatives in packages/shared/test/booking-request.test.mjs.
- A market after a date or in an unexpected additional sentence could disappear. Hold unclassified alternatives for the member to choose. Check inline and later choices in packages/shared/test/booking-request.test.mjs.
- A city preceding “from 2025” bypassed the history rule. A secondary conflict check using “and make sure” replaced the primary plan. Classify the first request independently of the exact follow-up verb and test both in apps/api/test/booking-request.test.mjs.
- Commas in a region and a period in St. Louis hid history filters. Use the same full booking clause for intent and history checks. Exercise abbreviated cities, regions and lookups in the API and drawer tests.
- Splitting every conjunction broke lists of nights, while a conflict qualifier could redirect the pitch to the next gig. Keep lists intact and isolate later instructions and conditions. Exercise both in apps/api/test/booking-request.test.mjs.
- A backup market in a note or comma suffix disappeared. Check unclassified alternatives even when prefixed by “our” and retain a sole market after a thank-you in packages/shared/test/booking-request.test.mjs.
- Regions like D.C. and Okla. truncated history filters. Check the full booking object before assigning an intent, and exercise chat and overview routing after abbreviated regions in both API suites.
- A different conjunction before a conflict check could replace the request. Resolve explicit booking objects before looking for secondary status words. Exercise varied connectors in apps/api/test/booking-request.test.mjs.
- “Check Austin” and “and Austin” after the window hid a second market. Require a city choice for unclassified alternatives, keep band size and contact checks separate, and exercise both in packages/shared/test/booking-request.test.mjs.
- A backup named inline without punctuation must still prevent a single-city preview. Check for alternate language across the full text and exercise inline fallbacks in packages/shared/test/booking-request.test.mjs.
- A hometown, past performance or schedule check attached to a request could turn it back into a lookup. Restrict filters to the booking object and exercise both the Home and drawer routes in the API tests.
- “4-piece”, “our next show” and a past performance could clear a night. Separate only complete background statements from field inference and keep conditions active. Compare the full request and pitch, including both apostrophe styles, in packages/shared/test/booking-request.test.mjs.
- A note about the last gig could erase the requested city. Verify a member can still preview without re-entering the destination, then append an exception or alternate and verify a choice is required in the same suite.
- “Check any holds” or drafting to a booking contact could divert a private plan into a different command. Check the primary object for deal and hold changes before secondary instructions. Assert Home, drawer and direct hold behavior in both API suites.
- A known prefix let a second destination through in a task, a date or a hometown note. Require the complete note to be understood before keeping a single city. Test the entire preview in packages/shared/test/booking-request.test.mjs.
- Stricter market detection must not erase the destination after “We cannot play Saturdays.” Preserve the city and require a date correction in the later-night constraint cases in packages/shared/test/booking-request.test.mjs.
- The frozen two-visit request lost OKC after asking for outreach, replies and promotion. Keep the exact full and missing-year prompts in the shared suite and compare the entire plan before and after filling the year.
- Bare “May or June” lost May as a possible verb. Check May against every other month in both orders and require a month choice in packages/shared/test/booking-request.test.mjs.
- “Maybe Austin” and “plus Austin” need no punctuation. Exercise connector variants without a comma and block the preview until a market is chosen in the shared suite.
- “Last summer” and “last March” searches opened a booking plan. Keep last-season and named calendar searches on their prior routes in both API suites.
- “Or May” in a separate note lost a date choice. Exercise all named months in later notes while keeping modal uses of “may” separate in packages/shared/test/booking-request.test.mjs.
- Unlisted connectors after a year could drop a market. Inspect all remaining words and test conjunctions, punctuation and uncommon phrases before allowing a preview.
- Completed actions such as “a show that we did” must stay in search. Assert Home and drawer behavior across past actions in both API routing suites.
- Checking unknown date suffixes must keep a known city for “but not Saturdays”, parenthesized availability and “if possible”. Keep the explicit date, unavailable night and polite ending tests in the shared suite.
- A missing year let a second city get dropped. Inspect the window beginning with the month or the year, whichever comes first. Exercise every connector with and without the year in packages/shared/test/booking-request.test.mjs.
- A trailing May separated by a comma could disappear. Match months consistently across commas, conjunctions and notes and test trailing May in the shared suite.
- A sold-out show lookup or missing lyric request could open a new pitch. Preserve record and lyric intents in the Home and drawer API tests.
- A show described by a previous payout opened a new booking plan. Treat a relative clause as a search description unless it signals a new opportunity. Test irregular verbs and the assistant drawer in both API suites.
- “Tulsa with Austin as well in March” lost the second place before the date. Check the entire suffix of a parsed destination, with and without a calendar window, and require an explicit city choice in packages/shared/test/booking-request.test.mjs.
- Full destination checks must keep the city for relative timing such as “the upcoming Friday” while requiring the person to resolve the date. Exercise both outcomes in the shared relative-date tests.
- A space between two markets could turn them into one invented name. Do not infer unfamiliar compound names by capitalization alone. Block adjacent recognized markets after manual edits too. Exercise alternative and genuine multiword locations in packages/shared/test/booking-request.test.mjs.
- A dotted postal code split the request in the middle of the city. Normalize the code before extracting dates and assert both the place and the actual preview for Washington, D.C. in the same suite.

## Audit export timestamps after Zod 4.6
- Zod 4.6 rejects offset timestamps without seconds, so audit export started returning 400 for a previously accepted `to` value such as `2030-06-02T00:00Z`. Keep accepting both minute and second precision on that filter. The isolation sweep case `audit export accepts inclusive UTC days and ISO timestamps and rejects invalid filters` covers the minute form, a full timestamp, and a timestamp with no timezone.

## Public sitemap
- `/sitemap.xml` returned 404 on the live site, so search engines had no list of the public pages. List only `/`, `/privacy` and `/terms`, and never a signed-in or invite route. `apps/web/test/public-sitemap.test.mjs` pins the list, and `apps/web/e2e/public-sitemap.spec.ts` checks the built site serves it and that each listed page opens signed out.

## Pitch drafts before a complete booking profile
- A new band could save a venue and still get a 400 on the first pitch draft until Band had a complete booking profile. Saving a campaign draft and adding a recipient no longer require those facts. Requesting draft review still does, because that is when the pitch is filled from the profile. Pitch campaigns asks for the missing facts on the same page, and a failed profile load does not show a blank form. `apps/api/test/integration/pitch-draft-profile.test.mjs` covers create, add recipient, blocked prepare, saved facts, kept press-kit and draw, another band, and a later prepare. `apps/api/test/integration/manager-today.test.mjs` keeps Today from offering Prepare until those facts are saved. The campaigns copy tests cover the facts form, the failed load, the hidden review button, and the prepare recovery line.
- A last-minute campaign saved its draft and each venue separately, and offered leads that could not be added. A refusal halfway left a half-made draft and a retry made another. Offer only qualified leads, save the draft, its venues and its history in one transaction, and return the same open draft when the same request is repeated. `apps/api/test/integration/short-notice.test.mjs` interrupts it, repeats it and taps twice.
- A booking profile that was not read is unknown, not empty. Never show a blank facts form or say to save facts that may already be saved: offer Retry loading. Everyone shown the form must be allowed to save it. `apps/web/test/booking-day-copy.test.mjs` submits the form, renders the page with a failed and an empty profile response, and checks a viewer; `apps/api/test/integration/pitch-draft-profile.test.mjs` checks each role on the save.

## Show promotion drafts
- A new gig stayed draft, hid Promote this show, and buried confirm and venue in Manage readiness details. After a confirmed gig has a venue, start and timezone, prepare one promotion review without sending. Keep the show saved if prepare cannot run. A booking-agent confirmation must also stay confirmed if the later promotion lookup cannot run. The show card asks to confirm and add the venue. `apps/api/test/integration/show-promotion-auto.test.mjs` covers draft, hold, cancelled, missing venue, ready confirm, replay, a later confirm, a past show and another band. `apps/api/test/booking-agent-tick.test.mjs` still confirms a hold when that lookup is unavailable. The Shows copy test checks the next-step card.

## Repeat show drafts
- Adding the same titled show at the same start made a second draft, and confirming one then treated the copy as a different date conflict. Keep one record for that band, type, title and start unless the person asks for another. A leftover copy is named as a copy when confirm checks the date. Two different shows on one day still save. `apps/api/test/integration/repeat-show.test.mjs` adds the same show twice, taps twice, and checks the copy wording. `apps/web/test/repeat-show.test.mjs` checks the already-on-the-list notice and the ask before a second copy. An overlap fixture that reused the same title and start now gets the existing show back, so `apps/web/e2e/social-campaign-guide.spec.ts` gives the second show its own title. Rehearsals default to the title Rehearsal, so the same guard must not drop a second room or notes at that start. The same test saves two rehearsals at one start with different locations.
- On a phone a repeated show opened its card and left the already-on-the-list notice and Add another about 1200px below, in the Add event form. A message about where the page just moved belongs where the page lands. Put it on the existing show and scroll to the notice, because a show card can be taller than the phone. Keep it in the form only when that show is not on the loaded list. Repeating the same show again must come back to it. Opening a tab or show on Shows changes the address with replaceState. A plain router refresh after that no longer matches the rendered page: it jumped to the top, or reloaded and dropped the notice and the form when two saves came close together. After an address change load that address in place with scroll off. `apps/web/e2e/repeat-show-notice.spec.ts` repeats a show at 390×844 with three shows, never scrolls, and checks that the notice, the show title and Add another are readable and not covered. `apps/web/test/repeat-show.test.mjs` checks both places, a failed second copy and the save after an address change.

## Create-band screen
- With Dev login on, the create-band screen told a new bandleader to run `pnpm db:seed`. Production never showed it, but every local and demo walk did. Setup commands belong in docs/developer-runbook.md, never on a screen a band sees. `apps/web/test/onboarding-gate.test.mjs` renders the real layout and screen with Dev login on, for each sign-up mode, and fails if a setup command appears.

## Empty lineup readiness
- After a new band added a show, readiness told them to add the performing lineup in Manager. A new band has no members recorded, and Manager is not where a bandleader adds people. When nobody is recorded, readiness and Shows say to open Band profile and add each person who plays, then come back to record availability. `apps/api/test/lineup-empty.test.mjs` fails if a band with zero members is told to add the lineup in Manager. `apps/web/test/lineup-empty.test.mjs` checks the Shows empty copy. `packages/shared/test/ops-next-action.test.mjs` sends that gap to `/band`.
- A band whose recorded people were all inactive was told nobody was recorded and to add each person, which invites duplicate people. Count the inactive ones when none is active and say to reactivate them on Band profile. Every caller of `deterministicShowReadiness` that shows gap text passes that count. `apps/api/test/integration/inactive-lineup.test.mjs` deactivates every member and fails on the add-people wording.
- Viewers saw instructions to tap Add member or Reactivate even though Band profile hides those controls for them. Shows and the day-of view ask viewers to get help from an owner or member. When access cannot be verified, ask the person to refresh. `apps/web/test/viewer-lineup-step.test.mjs` uses the API readiness and day-of builders to check both lineup states and verifies that owners and members keep their Band profile actions.
- The weekly report and show readiness disagreed on which facts were missing and how to name them. Use the same titles and rules in `packages/shared/src/show-advance-gaps.ts`. A venue or named place counts, an address alone does not, and either load-in or soundcheck covers arrival. A packet alone does not create checklist jobs. `apps/api/test/weekly-advance-readiness.test.mjs` compares both builders on the same shows. The shared weekly report tests cover every label and the weekly report integration test checks the saved fields on Postgres.

## What a new band does first
- Get started and Home told every new band to work through six booking steps, and a Gmail prompt sat above every screen, so a band that wanted to promote a show or keep its page active was pushed into pitching. Ask what they want first and link each answer to the screen where that work starts, with its form on the phone screen. Booking steps live at `/setup?goal=dates`, and every "Back to Get started" link inside booking setup goes there. Show Gmail setup only on screens that draft, read or set up band email, and on Approvals only while an email is waiting there, because a post or promotion review needs no Gmail. Home may still warn about a sender the band already set up. `apps/web/e2e/start-choice.spec.ts` takes each choice at 390×844 on an empty band, never scrolls, and fails if a booking step or the Gmail banner is on the other two paths. `apps/web/test/connect-gmail-banner.test.mjs` pins the screens and the Home warning. Link to a page itself, not to an older address that redirects: after a tap the redirect drops the fragment and the person lands at the top. A gig that is already over is not a show to promote, but it does mean the band has started, which `apps/api/test/setup-status.test.mjs` checks. `apps/api/test/booking-loop.test.mjs` now expects the booking steps address, because plain `/setup` no longer shows them.

## Show times on the band's clock
- Add event used the band's saved timezone, but a show added without a date lost it: its card and its details started on US Central and offered only US zones, so a London band saved 8 PM as 2 AM. Every form that sets a show's date starts on the show's recorded zone, then the band's, and offers the same list as Add event. An untouched zone on a show with no times stays unset. A start recorded without a zone is shown and saved on the band's clock, never the phone's.
- The card and Manage readiness details edit the same facts, and each kept its old copy after the other saved, so the next save erased the new date or put the old zone back. When two forms on one page edit the same field, each must follow what the other saved, and must not replace a value someone typed and has not saved. Moving a show to another zone from either form keeps the hour of every time those forms record, load-in and set time included. Saving stays off until the page shows the last save: a quick zone change from the card sent its old empty load-in and wiped the one just saved. The card leaves out a time it does not have, it never sends it as empty. `apps/web/test/repeat-show.test.mjs` checks both editors, and `apps/web/e2e/show-zone-editors.spec.ts` does it on a phone.
- When Shows was reached from another tab, a tab change right after a save dropped the reload: Next discards a pending `router.replace` when `replaceState` changes the address. The form came back with the old empty load-in, Save was on again, and a second save erased the stored one. A check from one way in had passed. Changing the address on Shows while a reload is on its way starts that reload again for the new address, and every save on the page goes through `reloadWorkspace`. `apps/web/e2e/show-zone-editors.spec.ts` opens the page on Shows, Deals and Music and holds the reload until both taps are done.
- The full timezone list is about 420 names. Do not render it twice per show. Load it when a picker comes near the screen.
- The no-send note was taken off the Booking card, but Shows still opened with it twice: in the header and in the "Do this next" card, which said "add this room" and named no room. When copy must come after the real record, check the whole rendered page for the first place it appears, not one card. A next step that comes from a booking starts with that booking's name.

## Pitches with no Gmail connected
- The first fix refused only pitches that belong to a campaign. A pitch prepared by asking Duder to draft venue outreach still ended executed and confirmed with a mock draft, and Duder's own review card replaced the reason with "Could not confirm the change". Before calling an approval rule done, list every place that creates that action type and every screen that can approve it. Check both outbound email actions before saving approval and before claiming execution. Filtering by `isVenuePitch` missed replies, advances, deals, network notes, quiet follow-ups and weekly reports. Use `GMAIL_NOT_CONNECTED` so the review screens show the reason. `apps/api/test/integration/other-mail-no-gmail.test.mjs` checks the saved state for all six. `apps/api/test/integration/pitch-queue.test.mjs` and `apps/web/test/inline-approval-card.test.mjs` cover both.

## Counting a band's first drafts
- `first_social_draft` was recorded only on the Social page and in a show campaign. Promote this show, the route the app gives Free bands, saves its drafts with an approval and was missed. So were venue emails Duder drafts when asked. An empty weekly plan counted as a campaign plan. Before adding an event for "the first X", list every place that saves an X, including the ones BandDuder prepares by itself, and check that an empty save does not count. `apps/api/test/integration/band-progress.test.mjs` runs each path on Postgres. The one count per band lives in `BandProgressEvent`; a new path also needs its older records marked by a migration.

## A booking refused because of another band
- When two bands saved within the same moment, Said yes and Booked it could answer that the booking had changed, although nobody had touched it, and save nothing. PostgreSQL aborts serializable writes that share no rows, and Booking replayed only once, at once. The fix for Shows did not reach it. Said yes, Booked it and show saves go through `saveShowOnce`, and the automatic promotion save that follows them queues behind show writers as well. A deadlock (40P01) reaches the code unmapped; it is a proven abort too, so it is replayed. Never tell a person that something changed when the database only aborted. `apps/api/test/integration/yes-to-show.test.mjs` has five bands book at the same moment, both ways, and expects no refusal and one promotion review per show.
- Replaying 40P01 still missed one way in. Two members of one band who confirmed the same yes at the same instant could get a server error, because the deadlock hit the `LOCK TABLE` in `queueBehindShowWriters`. A failed `$executeRaw` arrives as Prisma P2010, with the PostgreSQL code in `meta.driverAdapterError.cause.originalCode`. When you classify a database error, log it from every kind of call that can raise it, model and raw. A burst that ends without errors proves nothing unless deadlocks happened: compare `pg_stat_database.deadlocks` before and after. `apps/api/test/show-save-replay-policy.test.mjs` and `yes-to-show.test.mjs` cover it.
- When two bandmates accepted one deal, the second `SELECT FOR UPDATE` could return a 500. Prisma also wraps this serialization failure in P2010. Check for 40001 with `TransactionWriteConflict` in `meta.driverAdapterError.cause` just as for a direct adapter error. Starting and passing deals use a separate transaction and must also recognize these aborts on booking and deal locks. The races in `apps/api/test/integration/deal-flow.test.mjs` expect one committed action and one 409, with a single draft on acceptance.
- Two bandmates saving a hold on the same booking could get a 500 at the booking row lock. Use `isAbortedSerialization` to recognize a raw 40001 and return the booking's changed message. Replaying the hold could overwrite the winning date. The race in `apps/api/test/integration/booking-holds.test.mjs` checks the 409, saved date and single reminder.
- Booked it reported success when a bandmate submitted only the last line of the winning notes. Production notes can include earlier text and a generated set length. Compare the submitted fields against the digest saved with `booking.booked`. The suffix race in `apps/api/test/integration/booking-holds.test.mjs` checks that a shorter submission gets a 409 and an exact retry recovers the show.
- Moving a booking to Confirmed and accepting a deal had their own transactions and kept the old refusal after the other paths were fixed. Every path that confirms a show goes through `saveShowOnce`. A replay runs the whole callback again, so keep what it collects, such as created ids or "newly confirmed", inside the callback and return it; report it only after the commit. `apps/api/test/integration/deal-flow.test.mjs` and `apps/api/test/booking-opportunities.test.mjs` cover both.
- After-show facts are a show save too. They kept their own serializable transaction with one try, so another band's save could answer that the facts had changed, or give a server error. When you fix a kind of save, search the service for every other write to the same table. The race in `apps/api/test/integration/show-save-other-band.test.mjs` lets another band commit in the middle and expects one save; a bandmate's real change must still be refused.

## Said yes on a pitch
- Said yes always created a venue, so a band that had already saved the room got it twice. The first fix wanted state and country to match too, but Venues saves neither, so the usual room was still saved twice. Said yes matches name and city within the band and treats a blank state or country as unknown. A state or country that differs, on the room or on a pitch already linked to it, or several possible rooms, still saves a separate venue. When a match rule needs a field, check that the form people use fills it in. `apps/api/test/pitch-booking.test.mjs` and `apps/api/test/integration/yes-to-show.test.mjs` cover it.
- Said yes was a third way to confirm a booking and did not send `booking_confirmed`. When a new path reaches an outcome that is counted, send the same event from it, once, after the save commits. A repeated tap that finds the show already booked does not count.

## Shows in plain words after a gig
- The Shows redesign was proven with an empty calendar, a hold and an upcoming gig. A gig that had ended still opened with a paragraph about its "recorded show window" and what BandDuder will not do, and readiness asked for "a clear availability response from every active performer". When you rewrite a screen that leads with one next step, render it for every step it can show, including after the gig and for a viewer. `apps/web/test/shows-booking-copy.test.mjs` covers the after-show steps and `apps/api/test/lineup-empty.test.mjs` the readiness steps.
- The same step said "The settlement is final" for every settlement that was not a draft, also a ready one that still had to be finalized and a voided one. A ready settlement now leads to finalizing, as in Settle up, and only a finalized one is called final. When a message states a status, check that status itself, not that the others were ruled out. `apps/web/test/shows-booking-copy.test.mjs` and `packages/shared/test/ops-after-show.test.mjs` cover it.
- Shows had been reworded, but the shared next steps behind it still ended with what BandDuder will not do, and four old tests required those endings. So Replies, Duder and Settle up kept printing them. When you reword a step on one screen, reword the shared text it comes from and find every screen that prints it. The no-send line belongs where a stage is saved, in the stage review, not on every step. `packages/shared/test/next-step-plain-words.test.mjs` reads every next step in the three shared files and fails on a new code it does not read.

## The first line on Booking
- With only a Maybe later room saved, Booking opened with "No open bookings" and asked for a new title, because the shared open-work list leaves that stage out. Before showing an empty state, check every stage the board itself shows: open work leads, then the booked show, then a Maybe later room. A button names a place that has the record. An offer typed in by hand has nothing in Replies, a room without a saved venue has nothing in Venues, and a cancelled gig is not a booked show to check. `apps/web/test/booking-loop.test.mjs`, `deal-card-actions.test.mjs` and `shows-booking-copy.test.mjs` cover it.
- Shows had the same gap one tab over: its empty prompt said "No upcoming shows" and left out the Maybe later room that Booking led with. When one screen learns to show a stage, check the other screens that read the same bookings. `apps/web/test/shows-booking-copy.test.mjs` covers it.

## A count of nothing in the readiness headline
- A show with every step recorded but advance jobs still open, and no doors, curfew or soundcheck, scored under "ready" and said "is moving, but 0 readiness gaps remain". The status comes from the score and the count from the list of gaps, so they can disagree. When a sentence counts a list, write what it says when the list is empty and name what is really open. `apps/api/test/readiness-open-jobs.test.mjs` tries many mixes of finished, open and late jobs.
