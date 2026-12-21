import { requireFeature } from "../plan/entitlements";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import { AuditService } from "../audit/audit.service";
import { RolePolicyService } from "../auth/role-policy.service";
import { ArtistMembershipRole } from "../generated/prisma/enums";
import { isAbortedSerialization } from "../lib/aborted-serialization";
import { PrismaService } from "../prisma/prisma.service";

const ROLES = new Set<string>([
  ArtistMembershipRole.owner,
  ArtistMembershipRole.member,
  ArtistMembershipRole.viewer
]);
const RANK: Record<ArtistMembershipRole, number> = {
  [ArtistMembershipRole.viewer]: 0,
  [ArtistMembershipRole.member]: 1,
  [ArtistMembershipRole.owner]: 2
};
const LAST_OWNER = "Cannot demote the only owner for this artist";
const ROLE_CONFLICT = "Role change conflicted. Refresh and try again.";

@Injectable()
export class MembershipsAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly roles: RolePolicyService
  ) {}

  async listMembers(
    artistId: string,
    actorOperatorId: string,
    page?: { limit?: number; cursor?: string }
  ) {
    await this.roles.assertOwner(actorOperatorId, artistId);
    const include = {
      operator: { select: { id: true, email: true, name: true } }
    } as const;
    if (!page?.limit) {
      return this.prisma.client.artistMembership.findMany({
        where: { artistId },
        include,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }]
      });
    }
    const limit = Math.min(50, Math.max(1, Math.trunc(page.limit)));
    if (page.cursor && !await this.prisma.client.artistMembership.findFirst({
      where: { id: page.cursor, artistId }, select: { id: true }
    })) throw new BadRequestException("Invalid membership list pagination");
    const rows = await this.prisma.client.artistMembership.findMany({
      where: { artistId },
      include,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: limit + 1,
      ...(page.cursor ? { cursor: { id: page.cursor, artistId }, skip: 1 } : {})
    });
    const extra = rows.length > limit;
    const items = extra ? rows.slice(0, limit) : rows;
    return {
      items,
      nextCursor: extra ? items[items.length - 1]?.id ?? null : null
    };
  }

  async updateRole(input: {
    artistId: string;
    targetOperatorId: string;
    role: ArtistMembershipRole;
    expectedRole?: ArtistMembershipRole;
    actorOperatorId: string;
    actorLabel: string;
  }): Promise<{ previousRole: ArtistMembershipRole; nextRole: ArtistMembershipRole }> {
    const { artistId, targetOperatorId, role, actorOperatorId, actorLabel } =
      input;
    if (!ROLES.has(role)) {
      throw new BadRequestException("Unknown membership role");
    }
    await this.roles.assertOwner(actorOperatorId, artistId);

    return this.serializable(async (tx) => {
      const actor = await tx.artistMembership.findFirst({
        where: { artistId, operatorId: actorOperatorId }
      });
      if (!actor || actor.role !== ArtistMembershipRole.owner) {
        throw new ForbiddenException("Owner only");
      }

      const row = await tx.artistMembership.findFirst({
        where: { artistId, operatorId: targetOperatorId }
      });
      if (!row) {
        throw new NotFoundException("Membership not found");
      }

      if (input.expectedRole !== undefined && input.expectedRole !== row.role) {
        throw new ConflictException("Access changed. Refresh and review the current role.");
      }
      if (row.role === role) {
        return { previousRole: row.role, nextRole: role };
      }

      if (
        targetOperatorId === actorOperatorId &&
        role !== ArtistMembershipRole.owner
      ) {
        const ownerCount = await tx.artistMembership.count({
          where: { artistId, role: ArtistMembershipRole.owner }
        });
        if (ownerCount <= 1) {
          throw new BadRequestException(
            "Cannot change role: you are the only owner for this artist"
          );
        }
      }

      if (
        row.role === ArtistMembershipRole.owner &&
        role !== ArtistMembershipRole.owner
      ) {
        const ownerCount = await tx.artistMembership.count({
          where: { artistId, role: ArtistMembershipRole.owner }
        });
        if (ownerCount <= 1) {
          throw new BadRequestException(LAST_OWNER);
        }
      }

      if (RANK[role] > RANK[row.role]) {
        await requireFeature(tx, artistId, "multi_member_roles");
      }

      await tx.artistMembership.update({
        where: { id: row.id },
        data: { role }
      });

      await this.audit.log({
        artistId,
        aggregateType: "artist_membership",
        aggregateId: row.id,
        action: "artist_membership.role_changed",
        actorLabel,
        actorOperatorId,
        metadata: {
          targetOperatorId,
          previousRole: row.role,
          nextRole: role
        }
      }, tx);

      return { previousRole: row.role, nextRole: role };
    });
  }

  async removeMember(input: {
    artistId: string;
    targetOperatorId: string;
    actorOperatorId: string;
    actorLabel: string;
  }): Promise<void> {
    const { artistId, targetOperatorId, actorOperatorId, actorLabel } = input;
    await this.roles.assertOwner(actorOperatorId, artistId);

    if (targetOperatorId === actorOperatorId) {
      throw new BadRequestException("Cannot remove yourself via this action");
    }

    await this.serializable(async (tx) => {
      const actor = await tx.artistMembership.findFirst({
        where: { artistId, operatorId: actorOperatorId }
      });
      if (!actor || actor.role !== ArtistMembershipRole.owner) {
        throw new ForbiddenException("Owner only");
      }

      const row = await tx.artistMembership.findFirst({
        where: { artistId, operatorId: targetOperatorId }
      });
      if (!row) {
        throw new NotFoundException("Membership not found");
      }

      if (row.role === ArtistMembershipRole.owner) {
        const ownerCount = await tx.artistMembership.count({
          where: { artistId, role: ArtistMembershipRole.owner }
        });
        if (ownerCount <= 1) {
          throw new BadRequestException("Cannot remove the only owner");
        }
      }

      await tx.artistMembership.delete({
        where: { id: row.id }
      });

      await this.audit.log({
        artistId,
        aggregateType: "artist_membership",
        aggregateId: row.id,
        action: "artist_membership.removed",
        actorLabel,
        actorOperatorId,
        metadata: { targetOperatorId, previousRole: row.role }
      }, tx);
    });
  }

  private async serializable<T>(
    work: (tx: PrismaService["client"]) => Promise<T>
  ): Promise<T> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.prisma.client.$transaction(
          (tx) => work(tx as unknown as PrismaService["client"]),
          { isolationLevel: "Serializable" }
        );
      } catch (error) {
        if (!isAbortedSerialization(error)) throw error;
        if (attempt === 2) throw new ConflictException(ROLE_CONFLICT);
      }
    }
    throw new ConflictException(ROLE_CONFLICT);
  }
}
