import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { PrismaModule } from "../prisma/prisma.module";
import { CalendarFeedController, CalendarFeedPublicController } from "./calendar-feed.controller";
import { CalendarFeedService } from "./calendar-feed.service";

@Module({
  imports: [AuditModule, AuthModule, PrismaModule],
  controllers: [CalendarFeedController, CalendarFeedPublicController],
  providers: [CalendarFeedService]
})
export class CalendarFeedModule {}
