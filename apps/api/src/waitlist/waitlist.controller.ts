import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Res,
  UseGuards,
  ForbiddenException
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { FastifyReply } from "fastify";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { CurrentOperator } from "../auth/current-operator.decorator";
import type { RequestOperator } from "../auth/request-operator";
import { WaitlistService } from "./waitlist.service";

@Controller()
export class WaitlistController {
  constructor(
    private readonly waitlist: WaitlistService,
    private readonly config: ConfigService
  ) {}

  @Post("public/waitlist")
  @HttpCode(HttpStatus.ACCEPTED)
  async signup(@Body() body: Record<string, unknown>) {
    return this.waitlist.signup(body);
  }

  @Patch("public/waitlist/answers")
  @HttpCode(HttpStatus.NO_CONTENT)
  async submitAnswers(@Body() body: Record<string, unknown>) {
    await this.waitlist.submitAnswers(body);
  }

  @Get("admin/waitlist")
  @UseGuards(SessionAuthGuard)
  async listSignups(@CurrentOperator() operator: RequestOperator) {
    this.assertPlatformAdmin(operator);
    return this.waitlist.listSignups();
  }

  @Post("admin/waitlist/cohorts")
  @UseGuards(SessionAuthGuard)
  @Header("Cache-Control", "private, no-store")
  async createCohort(@Body() body: unknown, @CurrentOperator() operator: RequestOperator) {
    this.assertPlatformAdmin(operator);
    return this.waitlist.createCohort(body, operator.id);
  }

  @Get("admin/waitlist.csv")
  @UseGuards(SessionAuthGuard)
  async exportCsv(
    @CurrentOperator() operator: RequestOperator,
    @Res({ passthrough: false }) reply: FastifyReply
  ) {
    this.assertPlatformAdmin(operator);
    const csv = await this.waitlist.exportCsv();
    return reply
      .header("Content-Type", "text/csv; charset=utf-8")
      .header("Content-Disposition", "attachment; filename=waitlist.csv")
      .send(csv);
  }

  private assertPlatformAdmin(operator: RequestOperator) {
    const adminEmail = this.config.get<string>("PLATFORM_ADMIN_EMAIL")
      || this.config.get<string>("BOOTSTRAP_OWNER_EMAIL");
    if (!adminEmail || operator.email !== adminEmail) {
      throw new ForbiddenException("Platform admin access required");
    }
  }
}
