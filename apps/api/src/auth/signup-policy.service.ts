import { ForbiddenException, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { StoryboardEnv } from "../config/env.validation";
import type { Prisma } from "../generated/prisma/client";
import { hashOpaqueToken } from "./opaque-token";
import { MembershipInviteStatus } from "../generated/prisma/enums";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class SignupPolicyService {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService
  ) {}

  mode(): StoryboardEnv["SIGNUP_MODE"] {
    return this.config.getOrThrow<StoryboardEnv["SIGNUP_MODE"]>("SIGNUP_MODE");
  }

  normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  async mayCreateOperator({ email, emailVerified }: {
    email: string;
    emailVerified: boolean | undefined;
  }): Promise<boolean> {
    if (emailVerified !== true) return false;
    // A verified account can reach the code form without receiving any band access.
    if (this.mode() === "open" || this.mode() === "allowlist") return true;

    const invite = await this.prisma.client.artistMembershipInvite.findFirst({
      where: {
        email: this.normalizeEmail(email),
        status: MembershipInviteStatus.pending,
        revokedAt: null,
        acceptedAt: null,
        expiresAt: { gt: new Date() }
      },
      select: { id: true }
    });
    return invite !== null || this.mayBootstrap(email);
  }

  async mayCreateFirstWorkspace({ email, cohortCode }: { email: string; cohortCode?: string }) {
    if (this.mode() === "open") return true;
    if (this.mode() !== "allowlist") return this.mayBootstrap(email);
    const db = this.prisma.client;
    if (!cohortCode?.trim()) return false;
    return Boolean(await db.cohortInviteCode.findFirst({
      where: this.validCode(db, email, cohortCode),
      select: { id: true }
    }));
  }

  // The eligibility read is advisory. Claim again inside the workspace transaction,
  // including on every serialization retry, so a failed creation never spends a use.
  async claimFirstWorkspace(tx: Prisma.TransactionClient, email: string, cohortCode?: string) {
    if (this.mode() === "open") return;
    if (this.mode() === "invite_only") {
      if (await this.mayBootstrap(email, tx)) return;
      throw new ForbiddenException("BandDuder is invite-only. Ask a band owner to send you an invitation link.");
    }
    if (cohortCode?.trim()) {
      const { count } = await tx.cohortInviteCode.updateMany({
        where: this.validCode(tx, email, cohortCode),
        data: { usedCount: { increment: 1 } }
      });
      if (count === 1) return;
    }
    throw new ForbiddenException("Enter a valid, unexpired cohort code for your account.");
  }

  private validCode(db: Prisma.TransactionClient, email: string, code: string): Prisma.CohortInviteCodeWhereInput {
    return {
      codeHash: hashOpaqueToken(code.trim()),
      expiresAt: { gt: new Date() },
      usedCount: { lt: db.cohortInviteCode.fields.maxUses },
      OR: [{ waitlistSignupId: null }, { waitlistSignup: { email: this.normalizeEmail(email) } }]
    };
  }

  private async mayBootstrap(email: string, db: Prisma.TransactionClient = this.prisma.client): Promise<boolean> {
    const ownerEmail = this.config.get<string>("BOOTSTRAP_OWNER_EMAIL");
    if (!ownerEmail || this.normalizeEmail(ownerEmail) !== this.normalizeEmail(email)) return false;
    return await db.artist.count() === 0;
  }
}
