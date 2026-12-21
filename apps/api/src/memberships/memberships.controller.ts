import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { FastifyReply } from "fastify";
import { MembershipService } from "../auth/membership.service";
import { CurrentOperator } from "../auth/current-operator.decorator";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { ArtistMembershipRole } from "../generated/prisma/enums";
import { AnalyticsService } from "../observability/analytics.service";
import { captureApiError } from "../observability/sentry";
import { InvitesService } from "./invites.service";
import { MembershipsAdminService } from "./memberships-admin.service";

const MEMBERSHIP_ROLES = new Set(["owner", "member", "viewer"]);

function requiredArtistId(body: { artistId?: unknown } | null | undefined) {
  if (typeof body?.artistId !== "string" || !body.artistId.trim()) {
    throw new BadRequestException("artistId required");
  }
  return body.artistId.trim();
}

@Controller("memberships")
@UseGuards(SessionAuthGuard)
export class MembershipsController {
  constructor(
    private readonly invites: InvitesService,
    private readonly admin: MembershipsAdminService,
    private readonly config: ConfigService,
    private readonly membership: MembershipService,
    @Optional() private readonly analytics?: AnalyticsService
  ) {}

  @Get()
  async listMembers(
    @CurrentOperator() operator: RequestOperator,
    @Query("artistId") artistId: string | undefined,
    @Query("limit") limitRaw?: string,
    @Query("cursor") cursor?: string
  ) {
    const id = artistId?.trim();
    if (!id) {
      throw new BadRequestException("artistId query required");
    }
    await this.membership.resolveArtistId(operator.id, null, id);
    if ((limitRaw !== undefined && (typeof limitRaw !== "string" || !/^(?:[1-9]|[1-4][0-9]|50)$/.test(limitRaw))) ||
        (cursor !== undefined && (!limitRaw || typeof cursor !== "string" || !cursor.trim()))) {
      throw new BadRequestException("Invalid membership list pagination");
    }
    return this.admin.listMembers(id, operator.id, limitRaw ? { limit: Number(limitRaw), ...(cursor ? { cursor: cursor.trim() } : {}) } : undefined);
  }

  @Post("invites")
  async createInvite(
    @Body()
    body: {
      artistId?: string;
      email?: string;
      role?: ArtistMembershipRole;
      sendViaSystemMail?: boolean;
    },
    @CurrentOperator() operator: RequestOperator
  ) {
    const artistId = body.artistId?.trim();
    const email = body.email ?? "";
    const role = body.role ?? ArtistMembershipRole.member;
    if (!artistId) {
      throw new BadRequestException("artistId required");
    }
    await this.membership.resolveArtistId(operator.id, null, artistId);
    const created = await this.invites.createInvite({
      artistId,
      email,
      role,
      actorOperatorId: operator.id,
      actorLabel: operator.email,
      sendViaSystemMail: body.sendViaSystemMail === true
    });
    const webUrl = this.config.getOrThrow<string>("WEB_URL");
    const acceptPath = `/onboarding?invite=${encodeURIComponent(created.token)}`;
    return {
      inviteId: created.inviteId,
      ...(created.deliveryChannel ? { deliveryChannel: created.deliveryChannel } : {}),
      token: created.token,
      expiresAt: created.expiresAt.toISOString(),
      acceptUrl: `${webUrl.replace(/\/$/, "")}${acceptPath}`
    };
  }

  @Get("invites")
  async listInvites(
    @CurrentOperator() operator: RequestOperator,
    @Query("artistId") artistId: string | undefined
  ) {
    const id = artistId?.trim();
    if (!id) {
      throw new BadRequestException("artistId query required");
    }
    await this.membership.resolveArtistId(operator.id, null, id);
    return this.invites.listPending(id, operator.id);
  }

  @Post("invites/preview")
  @HttpCode(HttpStatus.OK)
  async previewInvite(
    @Body() body: { token?: string } | undefined,
    @CurrentOperator() operator: RequestOperator
  ) {
    return this.invites.preview(body?.token, operator.email);
  }

  @Post("invites/accept")
  async acceptInvite(
    @Body() body: { token?: string },
    @CurrentOperator() operator: RequestOperator,
    @Res({ passthrough: true }) reply: FastifyReply
  ) {
    const joined = await this.invites.accept(
      body.token ?? "",
      operator.id,
      operator.email,
      operator.email,
      reply
    );
    this.analytics?.captureFor(operator, joined.artistId, "band_joined", { role: joined.role });
    return joined;
  }

  @Post("invites/:id/revoke")
  async revokeInvite(
    @Param("id") inviteId: string,
    @Body() body: { artistId?: unknown } | null | undefined,
    @CurrentOperator() operator: RequestOperator
  ) {
    const artistId = requiredArtistId(body);
    await this.membership.resolveArtistId(operator.id, null, artistId);
    await this.invites.revoke(
      inviteId,
      artistId,
      operator.id,
      operator.email
    );
    return { ok: true as const };
  }

  @Post("invites/:id/reissue")
  async reissueInvite(
    @Param("id") inviteId: string,
    @Body() body: { artistId?: unknown } | null | undefined,
    @CurrentOperator() operator: RequestOperator
  ) {
    const artistId = requiredArtistId(body);
    await this.membership.resolveArtistId(operator.id, null, artistId);
    const reissued = await this.invites.reissue(
      inviteId,
      artistId,
      operator.id,
      operator.email
    );
    return {
      inviteId: reissued.inviteId,
      acceptUrl: reissued.acceptUrl,
      expiresAt: reissued.expiresAt.toISOString()
    };
  }

  @Patch()
  async patchMembership(
    @Body()
    body: {
      artistId?: string;
      operatorId?: string;
      role?: ArtistMembershipRole;
      expectedRole?: ArtistMembershipRole;
    },
    @CurrentOperator() operator: RequestOperator
  ) {
    const artistId = body.artistId?.trim();
    const targetOperatorId = body.operatorId?.trim();
    const role = body.role;
    if (!artistId || !targetOperatorId || !role) {
      throw new BadRequestException("artistId, operatorId, and role required");
    }
    if (!MEMBERSHIP_ROLES.has(role) || (body.expectedRole !== undefined && !MEMBERSHIP_ROLES.has(body.expectedRole))) {
      throw new BadRequestException("Unknown membership role");
    }
    await this.membership.resolveArtistId(operator.id, null, artistId);
    try {
      const changed = await this.admin.updateRole({
        artistId,
        targetOperatorId,
        role,
        ...(body.expectedRole ? { expectedRole: body.expectedRole } : {}),
        actorOperatorId: operator.id,
        actorLabel: operator.email
      });
      this.analytics?.captureFor(operator, artistId, "role_change_outcome", {
        previous_role: changed.previousRole,
        next_role: changed.nextRole,
        outcome: "applied"
      });
      return { ok: true as const };
    } catch (error) {
      const status = typeof error === "object" && error && "getStatus" in error && typeof error.getStatus === "function"
        ? error.getStatus()
        : 500;
      const outcome = status === 402 ? "gated" : status === 409 ? "conflict" : "denied";
      this.analytics?.captureFor(operator, artistId, "role_change_outcome", {
        next_role: role,
        outcome
      });
      if (status === 403 || status === 402) {
        captureApiError(new Error("Role change denied"), {
          kind: "request",
          artistId,
          method: "PATCH",
          route: "memberships/role-change"
        });
      }
      throw error;
    }
  }

  @Delete()
  async removeMembership(
    @Query("artistId") artistId: string | undefined,
    @Query("operatorId") targetOperatorId: string | undefined,
    @CurrentOperator() operator: RequestOperator
  ) {
    const id = artistId?.trim();
    const target = targetOperatorId?.trim();
    if (!id || !target) {
      throw new BadRequestException("artistId and operatorId query required");
    }
    await this.membership.resolveArtistId(operator.id, null, id);
    await this.admin.removeMember({
      artistId: id,
      targetOperatorId: target,
      actorOperatorId: operator.id,
      actorLabel: operator.email
    });
    return { ok: true as const };
  }
}
