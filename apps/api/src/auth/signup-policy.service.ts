import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { StoryboardEnv } from "../config/env.validation";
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
    if (this.mode() === "open") return true;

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

  async mayCreateFirstWorkspace({ email }: { email: string }): Promise<boolean> {
    return this.mode() === "open" || this.mayBootstrap(email);
  }

  private async mayBootstrap(email: string): Promise<boolean> {
    const ownerEmail = this.config.get<string>("BOOTSTRAP_OWNER_EMAIL");
    if (!ownerEmail || this.normalizeEmail(ownerEmail) !== this.normalizeEmail(email)) return false;
    return await this.prisma.client.artist.count() === 0;
  }
}
