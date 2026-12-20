import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { reserveAiUsage } from "../common/artist-ai-usage";
import { PrismaService } from "../prisma/prisma.service";

export {
  AI_LIMIT_UNAVAILABLE as SOCIAL_CAPTION_BUDGET_UNAVAILABLE,
  AI_LIMIT_REACHED as SOCIAL_CAPTION_BUDGET_EXHAUSTED
} from "../common/artist-ai-usage";

@Injectable()
export class SocialCaptionBudgetService {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService
  ) {}

  reserve(artistId: string) {
    return reserveAiUsage(this.prisma, this.config, artistId, "social_caption");
  }
}
