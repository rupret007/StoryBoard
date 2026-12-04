import { BadRequestException, Injectable } from "@nestjs/common";
import {
  humanReplyDraft,
  lintReplyVoice,
  replySignerNameAllowed,
  type ReplyVoiceFlag,
  type ReplyVoiceSettingsInput,
  type ReplyVoiceSignOff,
  type ReplyVoiceTone,
  REPLY_VOICE_SIGN_OFFS,
  REPLY_VOICE_TONES
} from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";

type VoiceDb = Pick<Prisma.TransactionClient, "bandReplyVoice" | "artistMembership" | "managerSettings">;

export type ReplyVoice = { signerOperatorId: string; signerName: string; signOff: ReplyVoiceSignOff; tone: ReplyVoiceTone; timeZone: string | null };

const asSignOff = (value: string): ReplyVoiceSignOff => (REPLY_VOICE_SIGN_OFFS as readonly string[]).includes(value) ? value as ReplyVoiceSignOff : "vary";
const asTone = (value: string): ReplyVoiceTone => (REPLY_VOICE_TONES as readonly string[]).includes(value) ? value as ReplyVoiceTone : "casual";

/**
 * The band's reply voice, only while the signer is still a member signing as
 * themselves. A signer who left the band or renamed their profile turns it off.
 */
export async function loadReplyVoice(db: VoiceDb, artistId: string): Promise<ReplyVoice | null> {
  const row = await db.bandReplyVoice.findUnique({ where: { artistId } });
  if (!row) return null;
  const member = await db.artistMembership.findFirst({
    where: { artistId, operatorId: row.signerOperatorId },
    select: { operator: { select: { name: true } } }
  });
  if (!member || !replySignerNameAllowed(row.signerName, member.operator.name)) return null;
  const settings = await db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
  return { signerOperatorId: row.signerOperatorId, signerName: row.signerName, signOff: asSignOff(row.signOff), tone: asTone(row.tone), timeZone: settings?.timezone ?? null };
}

/** Refuses a reply body that reads machine written. The person edits and tries again. */
export function assertReplyVoice(body: string) {
  const flags = lintReplyVoice(body);
  if (flags.length) {
    throw new BadRequestException({
      message: `This reply reads machine written. Fix it before it goes to Approvals: ${flags.map((flag) => flag.message).join(" ")}`,
      flags
    });
  }
}

export { humanReplyDraft };
export type { ReplyVoiceFlag };

@Injectable()
export class ReplyVoiceService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  /** Settings plus the members who may sign. Names only; no contact details. */
  async get(artistId: string) {
    const db = this.prisma.client;
    const [row, members, active] = await Promise.all([
      db.bandReplyVoice.findUnique({ where: { artistId } }),
      db.artistMembership.findMany({ where: { artistId }, select: { operatorId: true, operator: { select: { name: true } } }, orderBy: { createdAt: "asc" } }),
      loadReplyVoice(db, artistId)
    ]);
    return {
      settings: row ? { signerOperatorId: row.signerOperatorId, signerName: row.signerName, signOff: asSignOff(row.signOff), tone: asTone(row.tone), updatedAt: row.updatedAt.toISOString() } : null,
      active: active !== null,
      members: members.map((member) => ({ operatorId: member.operatorId, name: member.operator.name?.trim() || null }))
    };
  }

  async save(artistId: string, input: ReplyVoiceSettingsInput, actor: { actorLabel: string; actorOperatorId: string }) {
    const db = this.prisma.client;
    const member = await db.artistMembership.findFirst({ where: { artistId, operatorId: input.signerOperatorId }, select: { operator: { select: { name: true } } } });
    if (!member) throw new BadRequestException("Only a member of this band can sign replies.");
    if (!member.operator.name?.trim()) throw new BadRequestException("That member has no name on their profile yet. Add it first.");
    if (!replySignerNameAllowed(input.signerName, member.operator.name)) {
      throw new BadRequestException("Replies sign with the member's own name or first name.");
    }
    const data = { signerOperatorId: input.signerOperatorId, signerName: input.signerName.trim(), signOff: input.signOff, tone: input.tone, updatedByOperatorId: actor.actorOperatorId };
    await db.bandReplyVoice.upsert({ where: { artistId }, create: { artistId, ...data }, update: data });
    await this.audit.log({
      artistId, aggregateType: "Artist", aggregateId: artistId, action: "reply_voice.saved",
      actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
      metadata: { signerOperatorId: input.signerOperatorId, signOff: input.signOff, tone: input.tone }
    });
    return this.get(artistId);
  }

  check(body: string) {
    return { flags: lintReplyVoice(body) };
  }
}
