import { loadBandVoiceContext } from "../band-preferences/band-preferences.service";
import { applyBandVoiceToDraft } from "@storyboard/shared";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException
} from "@nestjs/common";
import {
  classifyInboxMessage,
  cleanInboxText,
  INBOX_CATEGORY_LABELS,
  INBOX_NEXT_ACTIONS,
  INBOX_READER_MAX_MESSAGES,
  INBOX_READER_VERSION,
  INBOX_READER_WINDOW_DAYS,
  inboxReplyAddress,
  inboxReplyDraft,
  inboxSummaryLine,
  type InboxCategory,
  type InboxDealType,
  type InboxNextAction,
  type InboxSkipReason
} from "@storyboard/shared";
import { Prisma } from "../generated/prisma/client";
import { ApprovalsService } from "../approvals/approvals.service";
import { AuditService } from "../audit/audit.service";
import { DevLoginGoogleBlockedException } from "../auth/dev-login-guard";
import { AdapterRegistryResolver } from "../integrations/adapter-registry.resolver";
import type { InboxReaderAdapter, InboxReaderMessage } from "../integrations/adapters/gmail/gmail-inbox-reader.adapter";
import { FixtureInboxReader } from "../integrations/adapters/mock/fixture-inbox-reader";
import { GMAIL_READONLY_SCOPE, GOOGLE_CONNECTION_PROVIDER } from "../integrations/google-oauth.constants";
import { GOOGLE_RECONNECT_REQUIRED_STATUS, isGoogleGrantRevoked } from "../integrations/google-auth-health";
import { PrismaService } from "../prisma/prisma.service";
import {
  INBOX_MESSAGE_ID,
  INBOX_OPEN_OPPORTUNITY_STAGES,
  inboxDraftApprovalSpec,
  inboxDraftTitle,
  inboxReaderAccess,
  inboxReplySourceKey,
  linkInboxMessage,
  type InboxLinkRecords,
  type InboxPreviewReason,
  type InboxReaderSource,
  type InboxReaderStatus
} from "./inbox-reader-policy";
import { assertReplyVoice, loadReplyVoice } from "./reply-voice.service";
import { assertNotOptedOut, assertVenuesContactable } from "./venue-do-not-contact";

/** Gmail 404 means this mailbox has no such message (unknown id, or another band's). */
function gmailHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const record = error as { code?: unknown; status?: unknown; response?: { status?: unknown } };
  for (const value of [record.response?.status, record.status, record.code]) {
    if (typeof value === "number") return value;
    if (value === "404") return 404;
  }
  return undefined;
}

export const DEMO_WORKSPACE_SLUG = "demo-band";
const CACHE_TTL_MS = 5 * 60 * 1000;
const DRAFT_SUBJECT_CHARS = 200;
const DRAFT_BODY_CHARS = 4000;

export type InboxActor = { operatorId: string; actorLabel: string; isOwner: boolean; devLogin: boolean };

export type InboxDraftStatus = "none" | "waiting" | "done" | "declined";

export type InboxItem = {
  messageId: string;
  threadId: string;
  category: InboxCategory;
  categoryLabel: string;
  summary: string;
  nextAction: InboxNextAction;
  sender: string;
  subject: string;
  receivedAt: string;
  dates: string[];
  feeMinor: number | null;
  currency: string | null;
  feeNeedsReview: boolean;
  dealType: InboxDealType | null;
  venueId: string | null;
  venueName: string | null;
  opportunityId: string | null;
  doNotContact: boolean;
  draft: { status: InboxDraftStatus; approvalId: string | null };
};

export type InboxReaderView = {
  version: typeof INBOX_READER_VERSION;
  status: InboxReaderStatus;
  source: InboxReaderSource;
  previewReason: InboxPreviewReason | null;
  windowDays: number;
  items: InboxItem[];
  skipped: Record<InboxSkipReason, number>;
  readAt: string | null;
  canConnect: boolean;
  canTurnOff: boolean;
  error: "read_failed" | null;
};

type CachedRead = { at: number; items: Omit<InboxItem, "draft">[]; skipped: Record<InboxSkipReason, number> };

type LinkDb = Pick<Prisma.TransactionClient, "venue" | "contact" | "bookingOpportunity">;

/** This band's venues, venue contacts and open deals, for linking inbox mail. */
export async function loadInboxLinkRecords(db: LinkDb, artistId: string): Promise<InboxLinkRecords> {
  const [venues, contacts, opportunities] = await Promise.all([
    db.venue.findMany({ where: { artistId }, select: { id: true, artistId: true, name: true, doNotContact: true }, take: 500 }),
    db.contact.findMany({
      where: { artistId, venueId: { not: null }, email: { not: null } },
      select: { artistId: true, venueId: true, email: true },
      take: 1000
    }),
    db.bookingOpportunity.findMany({
      where: { artistId, stage: { in: [...INBOX_OPEN_OPPORTUNITY_STAGES] } },
      select: { id: true, artistId: true, venueId: true, targetDate: true },
      orderBy: { updatedAt: "desc" },
      take: 500
    })
  ]);
  return { venues, contacts, opportunities };
}

const emptySkipped = (): Record<InboxSkipReason, number> => ({ automated: 0, bulk: 0, not_booking: 0 });

/** Edited draft text: no control or bidi characters, line breaks kept, capped. */
function cleanDraftBody(value: string) {
  return value
    .split(/\r?\n/)
    .map((line) => cleanInboxText(line, DRAFT_BODY_CHARS))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, DRAFT_BODY_CHARS);
}

@Injectable()
export class InboxReaderService {
  private readonly log = new Logger(InboxReaderService.name);
  private readonly cache = new Map<string, CachedRead>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly registry: AdapterRegistryResolver
  ) {}

  private async access(artistId: string, actor: InboxActor) {
    const [artist, connection] = await Promise.all([
      this.prisma.client.artist.findUnique({ where: { id: artistId }, select: { slug: true, name: true } }),
      this.prisma.client.integrationConnection.findUnique({
        where: { artistId_provider: { artistId, provider: GOOGLE_CONNECTION_PROVIDER } },
        select: { status: true, scopes: true, encryptedSecrets: true, updatedAt: true }
      })
    ]);
    if (!artist) throw new NotFoundException("Band not found");
    const facts = inboxReaderAccess({
      devLogin: actor.devLogin,
      demoWorkspace: artist.slug === DEMO_WORKSPACE_SLUG,
      isOwner: actor.isOwner,
      connection: connection
        ? { status: connection.status, scopes: connection.scopes ?? [], hasSecrets: Boolean(connection.encryptedSecrets) }
        : null
    });
    return { facts, artist, connection };
  }

  private async reader(artistId: string, source: InboxReaderSource, now: Date): Promise<InboxReaderAdapter | null> {
    if (source === "fixtures") return new FixtureInboxReader(now);
    if (source !== "gmail") return null;
    return this.registry.inboxReaderForArtist(artistId);
  }

  async view(artistId: string, actor: InboxActor, now = new Date()): Promise<InboxReaderView> {
    const { facts, connection } = await this.access(artistId, actor);
    const readGranted = Boolean(connection?.scopes?.includes(GMAIL_READONLY_SCOPE));
    const base: InboxReaderView = {
      version: INBOX_READER_VERSION,
      status: facts.status,
      source: facts.source,
      previewReason: facts.previewReason,
      windowDays: INBOX_READER_WINDOW_DAYS,
      items: [],
      skipped: emptySkipped(),
      readAt: null,
      canConnect: actor.isOwner && !actor.devLogin && facts.source !== "fixtures",
      canTurnOff: actor.isOwner && !actor.devLogin && facts.source !== "fixtures" && readGranted && Boolean(connection?.encryptedSecrets),
      error: null
    };
    if (facts.source === "none") return base;

    const key = `${artistId}:${facts.source}:${connection?.updatedAt?.getTime() ?? 0}`;
    let cached = facts.source === "gmail" ? this.cache.get(key) : undefined;
    if (!cached || now.getTime() - cached.at > CACHE_TTL_MS) {
      try {
        cached = await this.read(artistId, facts.source, now);
      } catch (error) {
        if (error instanceof DevLoginGoogleBlockedException) throw error;
        if (isGoogleGrantRevoked(error)) {
          return { ...base, status: "reconnect_required", canTurnOff: false };
        }
        this.log.warn(`inbox read failed for artist ${artistId}`);
        return { ...base, error: "read_failed" };
      }
      if (facts.source === "gmail") {
        this.clearCache(artistId);
        this.cache.set(key, cached);
      }
    }
    const drafts = await this.draftStatuses(artistId, cached.items.map((item) => item.messageId));
    return {
      ...base,
      items: cached.items.map((item) => ({ ...item, draft: drafts.get(item.messageId) ?? { status: "none", approvalId: null } })),
      skipped: cached.skipped,
      readAt: new Date(cached.at).toISOString()
    };
  }

  private async read(artistId: string, source: InboxReaderSource, now: Date): Promise<CachedRead> {
    const reader = await this.reader(artistId, source, now);
    if (!reader) throw new Error("inbox_reader_unavailable");
    const messages = await reader.listRecent({ windowDays: INBOX_READER_WINDOW_DAYS, limit: INBOX_READER_MAX_MESSAGES });
    const records = await loadInboxLinkRecords(this.prisma.client, artistId);
    const skipped = emptySkipped();
    const seenThreads = new Set<string>();
    const items: Omit<InboxItem, "draft">[] = [];
    const newestFirst = [...messages].sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt));
    for (const message of newestFirst) {
      if (message.fromUser || seenThreads.has(message.threadId)) continue;
      seenThreads.add(message.threadId);
      const read = classifyInboxMessage(this.toInput(message));
      if (!read.bookingRelated || !read.category) {
        skipped[read.skipReason ?? "not_booking"] += 1;
        continue;
      }
      const link = linkInboxMessage(artistId, message, read, records);
      const sender = cleanInboxText(message.fromName, 60) || cleanInboxText(message.fromEmail, 80);
      items.push({
        messageId: message.messageId,
        threadId: message.threadId,
        category: read.category,
        categoryLabel: INBOX_CATEGORY_LABELS[read.category],
        summary: inboxSummaryLine(read, { venueName: link.venueName, senderName: sender }),
        nextAction: INBOX_NEXT_ACTIONS[read.category],
        sender,
        subject: cleanInboxText(message.subject, 140),
        receivedAt: message.receivedAt,
        dates: read.dates,
        feeMinor: read.feeMinor,
        currency: read.currency,
        feeNeedsReview: read.feeNeedsReview,
        dealType: read.dealType,
        venueId: link.venueId,
        venueName: link.venueName,
        opportunityId: link.opportunityId,
        doNotContact: link.doNotContact
      });
    }
    return { at: now.getTime(), items, skipped };
  }

  private toInput(message: InboxReaderMessage) {
    return {
      fromEmail: message.fromEmail,
      fromName: message.fromName ?? null,
      subject: message.subject,
      body: message.bodyText,
      receivedAt: message.receivedAt,
      headers: message.headers
    };
  }

  private async draftStatuses(artistId: string, messageIds: string[]) {
    const result = new Map<string, InboxItem["draft"]>();
    if (!messageIds.length) return result;
    const rows = await this.prisma.client.approvalRequest.findMany({
      where: { artistId, sourceKey: { in: messageIds.map(inboxReplySourceKey) } },
      select: { id: true, status: true, sourceKey: true }
    });
    for (const row of rows) {
      const messageId = row.sourceKey?.slice("inbox_reply:".length);
      if (!messageId) continue;
      const status: InboxDraftStatus =
        row.status === "executed" ? "done" : row.status === "rejected" || row.status === "expired" ? "declined" : "waiting";
      result.set(messageId, { status, approvalId: row.id });
    }
    return result;
  }

  /**
   * "Draft reply": a pending approval holding one Gmail draft to the sender.
   * Nothing is sent and nothing in Gmail changes here. Dev login and the demo
   * band get a preview only.
   */
  async prepareDraft(
    artistId: string,
    messageId: string,
    actor: InboxActor,
    input: { subject?: string | undefined; body?: string | undefined },
    now = new Date()
  ) {
    if (!INBOX_MESSAGE_ID.test(messageId)) throw new BadRequestException("Unknown email. Nothing was prepared.");
    const { facts, artist } = await this.access(artistId, actor);
    if (facts.source === "none") {
      throw new ConflictException("Inbox reading is off for this band. Nothing was prepared.");
    }
    const reader = await this.reader(artistId, facts.source, now);
    if (!reader) throw new ConflictException("Inbox reading is off for this band. Nothing was prepared.");
    let message: InboxReaderMessage | null;
    try {
      message = await reader.getMessage(messageId);
    } catch (error) {
      if (error instanceof DevLoginGoogleBlockedException) throw error;
      if (error instanceof NotFoundException) throw error;
      if (isGoogleGrantRevoked(error)) {
        throw new ConflictException("Gmail needs to be reconnected. Nothing was prepared.");
      }
      if (gmailHttpStatus(error) === 404) {
        throw new NotFoundException("That email is not in this inbox. Nothing was prepared.");
      }
      this.log.warn(`inbox message read failed for artist ${artistId}`);
      throw new ServiceUnavailableException("Gmail could not be read right now. Nothing was prepared.");
    }
    if (!message || message.fromUser) throw new NotFoundException("That email is not in this inbox. Nothing was prepared.");
    const read = classifyInboxMessage(this.toInput(message));
    if (!read.bookingRelated || !read.category) {
      throw new BadRequestException("That email doesn't look like booking mail. Nothing was prepared.");
    }
    const to = inboxReplyAddress(message.fromEmail);
    if (!to) throw new BadRequestException("That email has no address to answer. Nothing was prepared.");

    const db = this.prisma.client;
    const link = linkInboxMessage(artistId, message, read, await loadInboxLinkRecords(db, artistId));
    const voice = await loadReplyVoice(db, artistId);
    const senderName = cleanInboxText(message.fromName, 60) || null;
    const starter = applyBandVoiceToDraft(inboxReplyDraft({ category: read.category, senderName, subject: message.subject, signerName: voice?.signerName ?? artist.name }), await loadBandVoiceContext(db, artistId), { preserveSubject: true });
    const subject = input.subject?.trim() ? cleanInboxText(input.subject, DRAFT_SUBJECT_CHARS) : starter.subject;
    const body = input.body?.trim() ? cleanDraftBody(input.body) : starter.body;
    if (!subject || !body) throw new BadRequestException("Write a subject and a reply first. Nothing was prepared.");
    assertReplyVoice(body);

    if (facts.source === "fixtures") {
      return { mode: "preview" as const, approval: null, preview: { subject, body }, category: read.category };
    }

    if (link.venueId) await assertVenuesContactable(db as unknown as Prisma.TransactionClient, artistId, [link.venueId]);
    await assertNotOptedOut(db as unknown as Prisma.TransactionClient, artistId, [to], "Nothing was prepared.");

    const sourceKey = inboxReplySourceKey(message.messageId);
    const already = await db.approvalRequest.findFirst({ where: { artistId, sourceKey }, select: { id: true } });
    if (already) {
      throw new ConflictException("A reply to this email is already in Approvals. Nothing new was prepared.");
    }

    const createdIds: string[] = [];
    let approval;
    try {
      approval = await db.$transaction(async (tx) => {
        const [row] = await this.approvals.createMany(artistId, [inboxDraftApprovalSpec({
          messageId: message!.messageId,
          threadId: message!.threadId || null,
          to,
          subject,
          body,
          category: read.category!,
          title: inboxDraftTitle(link.venueName, senderName),
          opportunityId: link.opportunityId,
          proposedBy: actor.actorLabel,
          actorOperatorId: actor.operatorId
        })], { tx, collectCreatedIds: createdIds });
        if (!row || !createdIds.includes(row.id)) {
          throw new ConflictException("A reply to this email is already in Approvals. Nothing new was prepared.");
        }
        await this.audit.log({
          artistId,
          aggregateType: "InboxReader",
          aggregateId: row.id,
          action: "inbox_reader.reply_prepared",
          actorLabel: actor.actorLabel,
          actorOperatorId: actor.operatorId,
          metadata: { approvalId: row.id, category: read.category, linked: Boolean(link.venueId) }
        }, tx);
        return row;
      });
    } catch (error) {
      if (error instanceof BadRequestException && /already used for different work/.test(error.message)) {
        throw new ConflictException("A reply to this email is already in Approvals. Nothing new was prepared.");
      }
      throw error;
    }
    this.approvals.notifyCreatedApprovals(artistId, createdIds);
    return {
      mode: "approval" as const,
      approval: { id: approval.id, status: approval.status, title: approval.title },
      preview: { subject, body },
      category: read.category
    };
  }

  /**
   * Turns inbox reading off: revokes the band's Google grant (Google cannot
   * drop a single scope), deletes the stored tokens, drops gmail.readonly from
   * the stored scopes and clears cached reads. The owner reconnects Gmail
   * without read access to keep drafting.
   */
  async turnOff(artistId: string, actor: InboxActor) {
    const connection = await this.prisma.client.integrationConnection.findUnique({
      where: { artistId_provider: { artistId, provider: GOOGLE_CONNECTION_PROVIDER } },
      select: { id: true, scopes: true }
    });
    this.clearCache(artistId);
    if (!connection || !(connection.scopes ?? []).includes(GMAIL_READONLY_SCOPE)) {
      return { ok: true as const, revoked: false, wasOn: false };
    }
    const revoked = await this.registry.revokeGoogleGrantForArtist(artistId);
    await this.prisma.client.integrationConnection.update({
      where: { id: connection.id },
      data: {
        status: GOOGLE_RECONNECT_REQUIRED_STATUS,
        encryptedSecrets: Prisma.DbNull,
        scopes: (connection.scopes ?? []).filter((scope) => scope !== GMAIL_READONLY_SCOPE)
      }
    });
    await this.audit.log({
      artistId,
      aggregateType: "InboxReader",
      aggregateId: connection.id,
      action: "inbox_reader.turned_off",
      actorLabel: actor.actorLabel,
      actorOperatorId: actor.operatorId,
      metadata: { revoked }
    });
    return { ok: true as const, revoked, wasOn: true };
  }

  clearCache(artistId: string) {
    for (const key of this.cache.keys()) {
      if (key.startsWith(`${artistId}:`)) this.cache.delete(key);
    }
  }
}
