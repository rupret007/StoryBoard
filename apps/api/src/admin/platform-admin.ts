import { ForbiddenException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import type { RequestOperator } from "../auth/request-operator";

export function platformAdminEmail(config: ConfigService): string | undefined {
  return config.get<string>("PLATFORM_ADMIN_EMAIL") || config.get<string>("BOOTSTRAP_OWNER_EMAIL") || undefined;
}

export function assertPlatformAdmin(config: ConfigService, operator: RequestOperator): void {
  const admin = platformAdminEmail(config);
  if (!admin || operator.email !== admin) {
    throw new ForbiddenException("Platform admin access required");
  }
}
