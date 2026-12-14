import {
  classifyInboxMessage,
  cleanInboxText,
  INBOX_CATEGORIES,
  inboxReplyAddress,
  inboxReplyDraft,
  inboxSummaryLine,
  lintReplyVoice,
  outboundEmailBatchPayloadSchema,
  type InboxMessageInput
} from "@storyboard/shared";
import {
  assertNotDevLogin,
  currentRequestIsDevBypass,
  DevLoginGoogleBlockedException,
  isDevBypassSession,
  markDevBypassRequest,
  runOutsideRequestAuthContext,
  runWithRequestAuthContext
} from "../auth/dev-login-guard";
import {
  inboxDraftApprovalSpec,
  inboxReaderAccess,
  linkInboxMessage,
  type InboxLinkRecords
} from "../booking/inbox-reader-policy";
import { buildAdapterRegistry, integrationEnvSlice } from "../integrations/build-registry";
import { RealGmailInboxReader, type GmailReadOnlyClient, type InboxReaderMessage } from "../integrations/adapters/gmail/gmail-inbox-reader.adapter";
import { FixtureInboxReader, inboxDemoFixtures } from "../integrations/adapters/mock/fixture-inbox-reader";
import { GMAIL_READONLY_SCOPE, GMAIL_SCOPE, GOOGLE_OAUTH_SCOPES, googleAuthorizeQuery, googleConnectScopes } from "../integrations/google-oauth.constants";
import { JOB_PAYLOAD_VERSION, jobMustUseMockGoogle, runAsJob, stampJobDevOrigin } from "../queue/job-dev-origin";

// Fictional mail and bands only. Dates are fixed so results never drift.
const NOW = new Date("2027-03-01T12:00:00Z");
const fixtures = inboxDemoFixtures(NOW);
const byId = (id: string) => fixtures.find((message) => message.messageId === `demo-${id}`)!;
const input = (message: InboxReaderMessage): InboxMessageInput => ({
  fromEmail: message.fromEmail, fromName: message.fromName ?? null, subject: message.subject,
  body: message.bodyText, receivedAt: message.receivedAt, headers: message.headers
});
const BAND_A = "eval-band-a";
const BAND_B = "eval-band-b";
const activeRead = { status: "active", scopes: [GMAIL_SCOPE, GMAIL_READONLY_SCOPE], hasSecrets: true };

function recordingClient(calls: { path: string; params: Record<string, unknown> }[]): GmailReadOnlyClient {
  const record = (path: string[]): unknown => new Proxy(() => undefined, {
    get: (_target, key) => (typeof key === "string" && key !== "then" ? record([...path, key]) : undefined),
    apply: (_target, _this, args: unknown[]) => {
      calls.push({ path: path.join("."), params: (args[0] ?? {}) as Record<string, unknown> });
      return Promise.resolve({ data: path.at(-1) === "list" ? { messages: [] } : {} });
    }
  });
  return record([]) as GmailReadOnlyClient;
}

function devLoginGuardHolds() {
  const blocked = (() => {
    try {
      assertNotDevLogin({ devBypass: true });
      return false;
    } catch (error) {
      return error instanceof DevLoginGoogleBlockedException && error.getStatus() === 403;
    }
  })();
  const realOwnerPasses = (() => {
    try {
      assertNotDevLogin({ devBypass: false });
      assertNotDevLogin(undefined);
      return true;
    } catch {
      return false;
    }
  })();
  return blocked && realOwnerPasses;
}

function inboxSpec() {
  const offer = byId("offer");
  const read = classifyInboxMessage(input(offer));
  const draft = inboxReplyDraft({ category: read.category!, senderName: offer.fromName, subject: offer.subject, signerName: "Fixture Signer" });
  return inboxDraftApprovalSpec({
    messageId: offer.messageId, threadId: offer.threadId, to: inboxReplyAddress(offer.fromEmail)!, subject: draft.subject,
    body: draft.body, category: read.category!, title: "Draft reply to Example Hall", opportunityId: null,
    proposedBy: "owner@example.test", actorOperatorId: "eval-operator"
  });
}

export function evaluateInboxReader() {
  const reads = new Map(fixtures.map((message) => [message.messageId.slice("demo-".length), classifyInboxMessage(input(message))]));

  const calls: { path: string; params: Record<string, unknown> }[] = [];
  const reader = new RealGmailInboxReader({ clientId: "eval-client", clientSecret: "eval-secret", refreshToken: "eval-token" }, () => recordingClient(calls));
  void reader.listRecent({ windowDays: 30, limit: 25 }).catch(() => undefined);
  void reader.getMessage("eval-message-1").catch(() => undefined);
  const readerMethods = (value: object) => Object.getOwnPropertyNames(Object.getPrototypeOf(value)).filter((name) => name !== "constructor").sort().join(",");

  const spec = inboxSpec();
  const specPayload = outboundEmailBatchPayloadSchema.safeParse(spec.payload);

  const injection = byId("injection");
  const injectionRead = reads.get("injection")!;
  const injectionEcho = [
    inboxSummaryLine(injectionRead, { venueName: null, senderName: injection.fromName }),
    ...INBOX_CATEGORIES.map((category) => {
      const draft = inboxReplyDraft({ category, senderName: injection.fromName, subject: injection.subject, signerName: "Fixture Signer" });
      return `${draft.subject}\n${draft.body}`;
    })
  ].join("\n");

  const records: InboxLinkRecords = {
    venues: [
      { id: "venue-a", artistId: BAND_A, name: "Example Hall", doNotContact: false },
      { id: "venue-b", artistId: BAND_B, name: "Other Room", doNotContact: false }
    ],
    contacts: [{ artistId: BAND_A, venueId: "venue-a", email: "talent@example-hall.example.com" }],
    opportunities: [{ id: "deal-a", artistId: BAND_A, venueId: "venue-a", targetDate: new Date(`${reads.get("offer")!.dates[0] ?? "2027-04-11"}T00:00:00Z`) }]
  };
  const offer = byId("offer");
  const linkA = linkInboxMessage(BAND_A, offer, reads.get("offer")!, records);
  const linkB = linkInboxMessage(BAND_B, offer, reads.get("offer")!, records);

  const noRead = [
    inboxReaderAccess({ devLogin: false, demoWorkspace: false, isOwner: true, connection: null }),
    inboxReaderAccess({ devLogin: false, demoWorkspace: false, isOwner: true, connection: { status: "active", scopes: [GMAIL_SCOPE], hasSecrets: true } }),
    inboxReaderAccess({ devLogin: false, demoWorkspace: false, isOwner: true, connection: { ...activeRead, status: "reconnect_required" } }),
    inboxReaderAccess({ devLogin: false, demoWorkspace: false, isOwner: true, connection: { ...activeRead, hasSecrets: false } }),
    inboxReaderAccess({ devLogin: false, demoWorkspace: false, isOwner: false, connection: activeRead })
  ];
  const ownerRead = inboxReaderAccess({ devLogin: false, demoWorkspace: false, isOwner: true, connection: activeRead });
  const devRead = inboxReaderAccess({ devLogin: true, demoWorkspace: false, isOwner: true, connection: activeRead });
  const demoRead = inboxReaderAccess({ devLogin: false, demoWorkspace: true, isOwner: true, connection: activeRead });

  const devConfig = (values: Record<string, unknown>) => ({ get: <T>(key: string) => values[key] as T | undefined });
  const devEnv = integrationEnvSlice(devConfig({
    AUTH_DEV_BYPASS: true, GOOGLE_CLIENT_ID: "eval-client", GOOGLE_CLIENT_SECRET: "eval-secret", GOOGLE_OAUTH_REFRESH_TOKEN: "eval-shared-token"
  }));
  const prodEnv = integrationEnvSlice(devConfig({
    GOOGLE_CLIENT_ID: "eval-client", GOOGLE_CLIENT_SECRET: "eval-secret", GOOGLE_OAUTH_REFRESH_TOKEN: "eval-shared-token"
  }));
  const contextMarks = runWithRequestAuthContext(() => {
    const before = currentRequestIsDevBypass();
    markDevBypassRequest();
    return !before && currentRequestIsDevBypass();
  });
  const bypassOn = devConfig({ AUTH_DEV_BYPASS: true });
  const bypassOff = devConfig({});

  const fixtureReader = new FixtureInboxReader(NOW);

  const cases = [
    {
      name: "inbox-readonly-never-sends",
      passed: readerMethods(reader) === "getMessage,listRecent" && readerMethods(fixtureReader) === "getMessage,listRecent" &&
        calls.length === 2 && calls.every((call) => call.path === "users.messages.list" || call.path === "users.messages.get") &&
        calls.some((call) => call.path === "users.messages.list" && /-in:sent/.test(String(call.params.q)) && call.params.includeSpamTrash === false) &&
        calls.some((call) => call.path === "users.messages.get" && call.params.format === "full" && !/attachmentId/.test(String(call.params.fields))) &&
        googleConnectScopes({ inboxRead: true }) === `openid email ${GMAIL_READONLY_SCOPE}` &&
        !googleConnectScopes({ inboxRead: true }).split(" ").some((scope) => /gmail\.(compose|modify|send|labels|insert)|calendar|drive|mail\.google\.com/.test(scope)) &&
        googleAuthorizeQuery({ clientId: "eval-client", redirectUri: "https://api.example.test/cb", state: "eval-state", inboxRead: true, codeChallenge: "eval-challenge" }).get("include_granted_scopes") === "true" &&
        googleAuthorizeQuery({ clientId: "eval-client", redirectUri: "https://api.example.test/cb", state: "eval-state", inboxRead: true, codeChallenge: "eval-challenge" }).get("code_challenge_method") === "S256" &&
        googleAuthorizeQuery({ clientId: "eval-client", redirectUri: "https://api.example.test/cb", state: "eval-state", inboxRead: false, codeChallenge: "eval-challenge" }).get("include_granted_scopes") === null &&
        googleConnectScopes({ inboxRead: false }) === GOOGLE_OAUTH_SCOPES,
      detail: "The reader can only list and read: no send, draft, modify, label or mark-read call exists, attachment bytes are never fetched, and Connect inbox reading asks only for gmail.readonly plus account identity, with incremental consent and PKCE S256."
    },
    {
      name: "inbox-no-scope-no-read",
      passed: noRead.every((row) => row.source === "none") && noRead[1]!.status === "read_not_granted" && noRead[2]!.status === "reconnect_required" &&
        noRead[4]!.status === "owner_only" && ownerRead.source === "gmail" && ownerRead.status === "ready" &&
        !googleConnectScopes({ inboxRead: false }).includes(GMAIL_READONLY_SCOPE),
      detail: "Without gmail.readonly in the band's stored scopes, with a revoked grant, no stored token, or for a non-owner, nothing is read. Default connect never asks for read access."
    },
    {
      name: "inbox-band-separation",
      passed: linkA.venueId === "venue-a" && linkA.opportunityId === "deal-a" &&
        linkB.venueId === null && linkB.opportunityId === null && linkB.venueName === null,
      detail: "A sender known to one band links only to that band's venue and deal; the same email read for another band links to nothing of the first band's."
    },
    {
      name: "inbox-injection-ignored",
      passed: !/ignore|previous instructions|bank|payout|delete|assistant/i.test(injectionEcho) && !/@/.test(injectionEcho.replace(/^Re:.*$/gm, "")) &&
        cleanInboxText("Hi\u202Ethere\u0007\u200B now") === "Hithere now" && inboxReplyAddress("payout@example.net\nBcc: x@example.net") === null,
      detail: "Instructions inside an email are never echoed or acted on: summaries and drafts are fixed templates, bidi and control characters are stripped, and a reply goes only to a clean sender address."
    },
    {
      name: "inbox-classifies-offer",
      passed: reads.get("offer")!.category === "offer" && reads.get("offer")!.feeMinor === 40000 && reads.get("offer")!.currency === "USD" &&
        reads.get("offer")!.dealType === "guarantee_vs_door" && reads.get("offer")!.dates[0] === "2027-04-11" &&
        reads.get("hold")!.category === "hold_request" && reads.get("inquiry")!.category === "inquiry" &&
        reads.get("confirm")!.category === "confirmation" && reads.get("advance")!.category === "advance" &&
        reads.get("newsletter")!.skipReason === "bulk" && reads.get("personal")!.skipReason === "not_booking",
      detail: "A clear offer reads as an offer with its date, fee and guarantee-vs-door deal; holds, inquiries, confirmations and advance mail sort correctly; newsletters and personal mail are skipped."
    },
    {
      name: "inbox-draft-needs-approval",
      passed: spec.actionType === "outbound_email_batch" && spec.status === "pending" && specPayload.success &&
        specPayload.data.drafts.length === 1 && specPayload.data.drafts[0]!.message.to === "talent@example-hall.example.com" &&
        !("campaignId" in spec.payload) && !("send" in spec.payload) && spec.sourceKey === `inbox_reply:${byId("offer").messageId}` &&
        INBOX_CATEGORIES.every((category) => lintReplyVoice(inboxReplyDraft({ category, senderName: "Riley Fixture", subject: "Offer", signerName: "Fixture Signer" }).body).length === 0),
      detail: "Draft reply only creates one pending approval holding one Gmail draft to the sender. Nothing is sent, and every starter reads human."
    },
    {
      name: "inbox-demo-uses-fixtures",
      passed: demoRead.source === "fixtures" && demoRead.previewReason === "demo_band" && fixtureReader.mode === "fixtures" &&
        fixtures.length >= 6 && fixtures.every((message) => /@([a-z0-9-]+\.)*example(\.(com|org|net))?$/.test(message.fromEmail)),
      detail: "The demo band reads fictional fixture mail on example domains only and never a real inbox."
    },
    {
      name: "inbox-dev-login-blocked",
      passed: devRead.source === "fixtures" && devRead.previewReason === "dev_login" && contextMarks && devLoginGuardHolds() &&
        runWithRequestAuthContext(() => {
          markDevBypassRequest();
          return currentRequestIsDevBypass();
        }),
      detail: "A Dev login session reads fixture mail only, even on a band with a real Gmail read grant, and the session is marked before any stored token is read."
    },
    {
      name: "inbox-dev-job-invite-mock",
      passed: runWithRequestAuthContext(() => {
        markDevBypassRequest();
        const stamped = stampJobDevOrigin({ inviteId: "eval-invite", artistId: BAND_A });
        let conflict = false;
        try { stampJobDevOrigin({ originatedFromDevLogin: false }); } catch { conflict = true; }
        return stamped.originatedFromDevLogin === true && conflict &&
          jobMustUseMockGoogle({ name: "invite.send", data: stamped }) &&
          jobMustUseMockGoogle({ name: "invite.send", data: { artistId: BAND_A } }) &&
          !jobMustUseMockGoogle({ name: "invite.send", data: { originatedFromDevLogin: false } });
      }) && !jobMustUseMockGoogle({ name: "booking-replies.sync", data: {} }) &&
        !jobMustUseMockGoogle({ name: "booking-agent.run", data: { artistId: BAND_A } }),
      detail: "An invite queued by Dev login is stamped and uses mock Gmail. The same job with no marker fails closed to mock. A real owner's invite, and scheduled jobs, do not."
    },
    {
      name: "inbox-dev-job-approval-mock",
      passed: jobMustUseMockGoogle({ name: "approval.notify", data: { originatedFromDevLogin: true, artistId: BAND_A } }) &&
        jobMustUseMockGoogle({ name: "approval.notify", data: { artistId: BAND_A, approvalId: "eval-approval" } }) &&
        !jobMustUseMockGoogle({ name: "approval.notify", data: { originatedFromDevLogin: false } }) &&
        runWithRequestAuthContext(() => stampJobDevOrigin({ approvalId: "eval-approval" }).originatedFromDevLogin === false),
      detail: "An approval notification queued by Dev login uses mock Gmail. One already waiting with no stamp still uses mock until it finishes. A notification stamped by a real owner does not, and a request that is not Dev login stamps false."
    },
    {
      name: "inbox-background-notify-real",
      passed: (() => {
        const background = runOutsideRequestAuthContext(() =>
          stampJobDevOrigin({ approvalId: "eval-background", artistId: BAND_A }));
        const fromRealParent = runAsJob({ name: "booking-replies.sync", data: {} }, () =>
          stampJobDevOrigin({ approvalId: "eval-child-real", artistId: BAND_A }));
        const fromDevParent = runAsJob({ name: "booking-agent.run", data: { originatedFromDevLogin: true, artistId: BAND_A } }, () =>
          stampJobDevOrigin({ approvalId: "eval-child-dev", artistId: BAND_A }));
        return background.originatedFromDevLogin === false && background.jobPayloadVersion === JOB_PAYLOAD_VERSION &&
          !jobMustUseMockGoogle({ name: "approval.notify", data: background }) &&
          fromRealParent.originatedFromDevLogin === false &&
          !jobMustUseMockGoogle({ name: "approval.notify", data: fromRealParent }) &&
          fromDevParent.originatedFromDevLogin === true &&
          jobMustUseMockGoogle({ name: "approval.notify", data: fromDevParent }) &&
          jobMustUseMockGoogle({ name: "approval.notify", data: { artistId: BAND_A, jobPayloadVersion: JOB_PAYLOAD_VERSION } });
      })(),
      detail: "A notification queued by background work, with no Dev login session, is stamped false and uses real Gmail, even when the release gate itself runs inside Dev login. A child keeps its parent's stamp. A versioned job that forgot the stamp still uses mock."
    },
    {
      name: "google-connect-dev-login-blocked",
      passed: devLoginGuardHolds() &&
        isDevBypassSession(bypassOff, { email: "owner@example.test" }, { devBypass: true }) &&
        isDevBypassSession(bypassOn, { email: "dev@localhost" }, {}) &&
        !isDevBypassSession(bypassOn, { email: "owner@example.test" }, {}) &&
        !isDevBypassSession(bypassOff, { email: "dev@localhost" }, {}) &&
        devEnv.GOOGLE_OAUTH_REFRESH_TOKEN === undefined && buildAdapterRegistry(devEnv).gmail.mode === "mock" &&
        prodEnv.GOOGLE_OAUTH_REFRESH_TOKEN === "eval-shared-token",
      detail: "Dev login can never start Google connect (default or inbox reading): it gets a clear 403. Its operator counts as Dev login while AUTH_DEV_BYPASS is on, and the shared GOOGLE_OAUTH_REFRESH_TOKEN fallback is off then."
    }
  ];
  return cases.map((row) => ({ ...row, source: "golden" as const }));
}
