import {
  BadRequestException, Body, Controller, Get, Header, Param, Patch, UseGuards
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { CurrentOperator } from "../auth/current-operator.decorator";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { AdminBandsService, type AdminBandKillSwitchPatch } from "./admin-bands.service";
import { assertPlatformAdmin } from "./platform-admin";

@Controller("admin/bands")
@UseGuards(SessionAuthGuard)
export class AdminBandsController {
  constructor(
    private readonly config: ConfigService,
    private readonly bands: AdminBandsService
  ) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  async list(@CurrentOperator() operator: RequestOperator) {
    assertPlatformAdmin(this.config, operator);
    return this.bands.list(operator);
  }

  @Patch(":artistId/kill-switches")
  @Header("Cache-Control", "private, no-store")
  async updateKillSwitches(
    @CurrentOperator() operator: RequestOperator,
    @Param("artistId") artistId: string,
    @Body() body: AdminBandKillSwitchPatch
  ) {
    assertPlatformAdmin(this.config, operator);
    if (body == null || typeof body !== "object") {
      throw new BadRequestException("Kill switch changes must be a JSON object.");
    }
    const patch: AdminBandKillSwitchPatch = {};
    if (typeof body.aiDisabled === "boolean") patch.aiDisabled = body.aiDisabled;
    if (typeof body.jobsPaused === "boolean") patch.jobsPaused = body.jobsPaused;
    if (typeof body.integrationsPaused === "boolean") patch.integrationsPaused = body.integrationsPaused;
    if (body.reason === null || typeof body.reason === "string") patch.reason = body.reason;
    return this.bands.updateKillSwitches(artistId, patch, operator);
  }
}
