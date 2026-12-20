import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { randomBytes } from "crypto";
import type { FastifyReply } from "fastify";
import { AuditService } from "../audit/audit.service";
import { hashOpaqueToken } from "../auth/opaque-token";
import { AuthService } from "../auth/auth.service";
import { RolePolicyService } from "../auth/role-policy.service";
import {
  ArtistMembershipRole,
  InviteDeliveryChannel,
  MembershipInviteStatus
} from "../generated/prisma/enums";
import { SystemMailService } from "../system-mail/system-mail.service";
import { PrismaService } from "../prisma/prisma.service";
import { StoryboardQueueService } from "../queue/storyboard-queue.service";
import { readBandKillSwitches } from "../common/band-kill-switches";

export function normalizeInviteEmail(email: string): string {
  return email.trim().toLowerCase();
}

@Injectable()
export class InvitesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly roles: RolePolicyService,
    private readonly auth: AuthService,
    private readonly config: ConfigService,
    private readonly queue: StoryboardQueueService,
    private readonly systemMail: SystemMailService
  ) {}

  private expiryMs(): number {
    const days = this.config.get<number>("INVITE_EXPIRY_DAYS") ?? 14;
    return days * 24 * 60 * 60 * 1000;
  }

  async createInvite(input: {
    artistId: string;
    email: string;
    role: ArtistMembershipRole;
    actorOperatorId: string;
    actorLabel: string;
    /** Explicit owner opt-in. A system mail request never uses band Gmail. */
    sendViaSystemMail?: boolean;
  }): Promise<{ inviteId: string; token: string; expiresAt: Date; deliveryChannel?: InviteDeliveryChannel }> {
    const { artistId, actorOperatorId, actorLabel } = input;
    await this.roles.assertOwner(actorOperatorId, artistId);

    const email = normalizeInviteEmail(input.email);
    if (!email.includes("@")) {
      throw new BadRequestException("Invalid email");
    }

    const pendingOther = await this.prisma.client.artistMembershipInvite.findFirst({
      where: {
        artistId,
        email,
        status: MembershipInviteStatus.pending
      }
    });
    if (pendingOther) {
      throw new ConflictException(
        "A pending invite already exists for this email on this artist"
      );
    }

    const rawToken = randomBytes(32).toString("base64url");
    const tokenHash = hashOpaqueToken(rawToken);
    const expiresAt = new Date(Date.now() + this.expiryMs());

    const invite = await this.prisma.client.artistMembershipInvite.create({
      data: {
        artistId,
        email,
        role: input.role,
        tokenHash,
        expiresAt,
        createdByOperatorId: actorOperatorId
      }
    });

    await this.audit.log({
      artistId,
      aggregateType: "membership_invite",
      aggregateId: invite.id,
      action: "membership_invite.created",
      actorLabel,
      actorOperatorId: actorOperatorId,
      metadata: {
        email,
        role: input.role,
        expiresAt: expiresAt.toISOString()
      }
    });

    const artist = await this.prisma.client.artist.findUnique({
      where: { id: artistId },
      select: { name: true }
    });
    const webUrl = this.config.getOrThrow<string>("WEB_URL");
    const acceptPath = `/onboarding?invite=${encodeURIComponent(rawToken)}`;
    const acceptUrl = `${webUrl.replace(/\/$/, "")}${acceptPath}`;
    if (input.sendViaSystemMail) {
      const deliveryChannel = await this.sendInviteThroughSystemMail({
        inviteId: invite.id,
        artistId,
        email,
        artistName: artist?.name ?? "BandDuder",
        role: input.role,
        acceptUrl,
        expiresAt,
        actorLabel,
        actorOperatorId
      });
      return { inviteId: invite.id, token: rawToken, expiresAt, deliveryChannel };
    }
    try {
      await this.queue.enqueueInviteSend({
        inviteId: invite.id,
        artistId,
        acceptUrl,
        inviteeEmail: email,
        artistName: artist?.name ?? "BandDuder",
        role: input.role
      });
    } catch {
      /* best-effort; invite still valid for manual share */
    }

    return { inviteId: invite.id, token: rawToken, expiresAt };
  }

  private async sendInviteThroughSystemMail(input: {
    inviteId: string;
    artistId: string;
    email: string;
    artistName: string;
    role: ArtistMembershipRole;
    acceptUrl: string;
    expiresAt: Date;
    actorLabel: string;
    actorOperatorId: string;
  }): Promise<InviteDeliveryChannel> {
    if ((await readBandKillSwitches(this.prisma, input.artistId)).integrationsPaused) {
      try {
        await this.prisma.client.artistMembershipInvite.update({
          where: { id: input.inviteId, artistId: input.artistId },
          data: {
            deliveryChannel: InviteDeliveryChannel.skipped,
            deliveredAt: null,
            deliveryLastError: "integrationsPaused"
          }
        });
      } catch {
        /* The invite is already valid for manual sharing. */
      }
      return InviteDeliveryChannel.skipped;
    }
    const result = await this.systemMail.send({
      to: input.email,
      category: "invite",
      subject: `You are invited to join ${input.artistName} on BandDuder`,
      text: [
        `You have been invited to join ${input.artistName} on BandDuder as ${input.role}.`,
        "",
        `Accept the invitation: ${input.acceptUrl}`,
        "",
        `This link expires on ${input.expiresAt.toISOString().slice(0, 10)}. Sign in with this email address to accept it.`,
        "If you were not expecting this, you can ignore this message."
      ].join("\n")
    });
    const channel = result.status === "sent"
      ? result.adapter === "mock" ? InviteDeliveryChannel.mock : InviteDeliveryChannel.system_mail
      : result.status === "failed" ? InviteDeliveryChannel.failed : InviteDeliveryChannel.skipped;
    const action = channel === "system_mail" ? "system_mail_sent" : channel === "mock" ? "system_mail_mock" : "system_mail_unavailable";
    try {
      await this.prisma.client.artistMembershipInvite.update({
        where: { id: input.inviteId, artistId: input.artistId },
        data: {
          deliveryChannel: channel,
          deliveredAt: channel === "system_mail" ? new Date() : null,
          deliveryLastError: result.status === "sent" ? null : result.reason
        }
      });
      await this.audit.log({
        artistId: input.artistId,
        aggregateType: "membership_invite",
        aggregateId: input.inviteId,
        action: `membership_invite.${action}`,
        actorLabel: input.actorLabel,
        actorOperatorId: input.actorOperatorId,
        metadata: { channel, outcome: result.status }
      });
    } catch {
      /* The invite is already valid. Never retry a potentially delivered email. */
    }
    return channel;
  }

  async listPending(artistId: string, actorOperatorId: string) {
    await this.roles.assertOwner(actorOperatorId, artistId);
    return this.prisma.client.artistMembershipInvite.findMany({
      where: {
        artistId,
        status: MembershipInviteStatus.pending
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        email: true,
        role: true,
        expiresAt: true,
        createdAt: true,
        createdByOperatorId: true,
        deliveredAt: true,
        deliveryChannel: true,
        deliveryLastError: true
      }
    });
  }

  async preview(token: string | undefined, operatorEmail: string) {
    const t = typeof token === "string" ? token.trim() : "";
    const invite = t ? await this.prisma.client.artistMembershipInvite.findUnique({
      where: {
        tokenHash: hashOpaqueToken(t),
        email: normalizeInviteEmail(operatorEmail),
        status: MembershipInviteStatus.pending,
        revokedAt: null,
        acceptedAt: null,
        acceptedOperatorId: null,
        expiresAt: { gt: new Date() }
      },
      select: {
        artist: { select: { name: true } },
        role: true,
        expiresAt: true
      }
    }) : null;

    if (!invite) {
      throw new NotFoundException("This invitation link is not valid for this account.");
    }
    return {
      artistName: invite.artist.name,
      role: invite.role,
      expiresAt: invite.expiresAt.toISOString()
    };
  }

  async revoke(
    inviteId: string,
    artistId: string,
    actorOperatorId: string,
    actorLabel: string
  ): Promise<void> {
    await this.roles.assertOwner(actorOperatorId, artistId);

    const invite = await this.prisma.client.artistMembershipInvite.findFirst({
      where: { id: inviteId, artistId }
    });
    if (!invite) {
      throw new NotFoundException("Invite not found");
    }
    if (invite.status !== MembershipInviteStatus.pending) {
      throw new BadRequestException("Invite is not pending");
    }

    await this.prisma.client.$transaction(async (tx) => {
      const claimed = await tx.artistMembershipInvite.updateMany({
        where: { id: inviteId, artistId, status: MembershipInviteStatus.pending },
        data: {
          status: MembershipInviteStatus.revoked,
          revokedAt: new Date()
        }
      });
      if (claimed.count !== 1) {
        throw new ConflictException("Invite is no longer pending");
      }

    await this.audit.log({
      artistId,
      aggregateType: "membership_invite",
      aggregateId: inviteId,
      action: "membership_invite.revoked",
      actorLabel,
      actorOperatorId,
      metadata: { email: invite.email }
    }, tx);
    });
  }

  /**
   * Rotates a pending invite token and refreshes expiry. The previous token
   * stops working. Nothing is emailed; the caller copies the new link.
   */
  async reissue(
    inviteId: string,
    artistId: string,
    actorOperatorId: string,
    actorLabel: string
  ): Promise<{ inviteId: string; acceptUrl: string; expiresAt: Date }> {
    await this.roles.assertOwner(actorOperatorId, artistId);
    const invite = await this.prisma.client.artistMembershipInvite.findFirst({
      where: { id: inviteId, artistId }
    });
    if (!invite) throw new NotFoundException("Invite not found");
    if (invite.status !== MembershipInviteStatus.pending) {
      throw new BadRequestException("Invite is not pending");
    }
    const webUrl = this.config.getOrThrow<string>("WEB_URL");
    const rawToken = randomBytes(32).toString("base64url");
    const tokenHash = hashOpaqueToken(rawToken);
    const expiresAt = new Date(Date.now() + this.expiryMs());
    const previousHash = invite.tokenHash;

    await this.prisma.client.$transaction(async (tx) => {
      const claimed = await tx.artistMembershipInvite.updateMany({
        where: { id: inviteId, artistId, status: MembershipInviteStatus.pending, tokenHash: previousHash },
        data: { tokenHash, expiresAt }
      });
      if (claimed.count !== 1) throw new ConflictException("Invite is no longer pending");
      await this.audit.log({
        artistId,
        aggregateType: "membership_invite",
        aggregateId: inviteId,
        action: "membership_invite.reissued",
        actorLabel,
        actorOperatorId,
        metadata: { email: invite.email, expiresAt: expiresAt.toISOString() }
      }, tx);
    });

    const acceptUrl = `${webUrl.replace(/\/$/, "")}/onboarding?invite=${encodeURIComponent(rawToken)}`;
    return { inviteId, acceptUrl, expiresAt };
  }

  async accept(
    token: string,
    operatorId: string,
    operatorEmail: string,
    actorLabel: string,
    setCookieReply: FastifyReply
  ): Promise<{ artistId: string; role: ArtistMembershipRole }> {
    const t = token?.trim();
    if (!t) {
      throw new BadRequestException("token required");
    }
    const tokenHash = hashOpaqueToken(t);
    const invite = await this.prisma.client.artistMembershipInvite.findUnique({
      where: { tokenHash }
    });

    if (!invite) {
      throw new NotFoundException("Invalid or expired invite");
    }
    if (invite.status !== MembershipInviteStatus.pending) {
      throw new BadRequestException("Invite is no longer valid");
    }
    const checkedAt = new Date();
    if (invite.expiresAt <= checkedAt) {
      await this.prisma.client.artistMembershipInvite.updateMany({
        where: {
          id: invite.id,
          status: MembershipInviteStatus.pending,
          expiresAt: { lte: checkedAt }
        },
        data: { status: MembershipInviteStatus.expired }
      });
      throw new BadRequestException("Invite has expired");
    }

    const opEmail = normalizeInviteEmail(operatorEmail);
    if (opEmail !== invite.email) {
      throw new BadRequestException(
        "Signed-in account email does not match this invite"
      );
    }

    const result = await this.prisma.client.$transaction(async (tx) => {
      // Claim before granting access: a competing terminal transition must win
      // or lose on this row, and the claim rolls back with membership/audits.
      const acceptedAt = new Date();
      const claimed = await tx.artistMembershipInvite.updateMany({
        where: {
          id: invite.id,
          status: MembershipInviteStatus.pending,
          expiresAt: { gt: acceptedAt }
        },
        data: {
          status: MembershipInviteStatus.accepted,
          acceptedAt,
          acceptedOperatorId: operatorId
        }
      });
      if (claimed.count !== 1) {
        throw new ConflictException("Invite is no longer pending or has expired");
      }

      const membership = await tx.artistMembership.upsert({
        where: {
          operatorId_artistId: { operatorId, artistId: invite.artistId }
        },
        create: {
          operatorId,
          artistId: invite.artistId,
          role: invite.role
        },
        // An invitation grants initial access. Existing roles must be changed
        // through Team's guarded role-change path, including last-owner checks.
        update: {}
      });

      await this.audit.log({
        artistId: invite.artistId,
        aggregateType: "membership_invite",
        aggregateId: invite.id,
        action: "membership_invite.accepted",
        actorLabel,
        actorOperatorId: operatorId,
        metadata: {
          email: invite.email,
          role: membership.role,
          invitedRole: invite.role
        }
      }, tx);

      await this.audit.log({
        artistId: invite.artistId,
        aggregateType: "artist_membership",
        aggregateId: membership.id,
        action: "artist_membership.upsert_via_invite",
        actorLabel,
        actorOperatorId: operatorId,
        metadata: { role: membership.role }
      }, tx);

      return membership;
    });

    try {
      await this.queue.enqueueMembershipInviteAccepted({
        artistId: invite.artistId,
        inviteeEmail: invite.email,
        role: result.role
      });
    } catch {
      /* best-effort */
    }

    this.auth.applySessionCookie(
      setCookieReply,
      this.auth.newSessionPayload(operatorId, invite.artistId)
    );

    return { artistId: invite.artistId, role: result.role };
  }
}
