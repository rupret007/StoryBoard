import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { AuthModule } from "../auth/auth.module";
import { PrismaModule } from "../prisma/prisma.module";
import { NotificationPreferencesController, PublicUnsubscribeController } from "./notification-preferences.controller";
import { NotificationPreferenceService } from "./notification-preference.service";
import { SystemMailService } from "./system-mail.service";

@Module({
  imports: [PrismaModule, AuthModule, ConfigModule],
  controllers: [NotificationPreferencesController, PublicUnsubscribeController],
  providers: [NotificationPreferenceService, SystemMailService],
  exports: [SystemMailService, NotificationPreferenceService]
})
export class SystemMailModule {}
