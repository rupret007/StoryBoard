import { CredentialsController } from "./llm/credentials.controller";
import { BandPreferencesModule } from "./band-preferences/band-preferences.module";
import { RoutinesModule } from "./routines/routines.module";
import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { AppController } from "./app.controller";
import { UsageController } from "./usage.controller";
import { ApprovalsModule } from "./approvals/approvals.module";
import { ArtistsModule } from "./artists/artists.module";
import { AuditEventsModule } from "./audit-events/audit-events.module";
import { AuditModule } from "./audit/audit.module";
import { AutomationModule } from "./automation/automation.module";
import { BookingAgentModule } from "./booking-agent/booking-agent.module";
import { BookingModule } from "./booking/booking.module";
import { CommandsModule } from "./commands/commands.module";
import { CalendarFeedModule } from "./calendar-feed/calendar-feed.module";
import { ContactsModule } from "./contacts/contacts.module";
import { DashboardModule } from "./dashboard/dashboard.module";
import { ManagerTodayModule } from "./manager-today/manager-today.module";
import { GoogleOAuthCallbackModule } from "./integrations/google-oauth-callback.module";
import { IntegrationsModule } from "./integrations/integrations.module";
import { BillingModule } from "./billing/billing.module";
import { PlanModule } from "./plan/plan.module";
import { PrismaModule } from "./prisma/prisma.module";
import { TasksModule } from "./tasks/tasks.module";
import { VenuesModule } from "./venues/venues.module";
import { WeeklySummaryModule } from "./summary/weekly-summary.module";
import { validateEnv } from "./config/env.validation";
import { QueueModule } from "./queue/queue.module";
import { AuthModule } from "./auth/auth.module";
import { CsrfOriginGuard } from "./auth/csrf-origin.guard";
import { MembershipsModule } from "./memberships/memberships.module";
import { BookingAdvisorModule } from "./advisor/booking-advisor.module";
import { ManagerModule } from "./manager/manager.module";
import { MemberPayoutsModule } from "./member-payouts/member-payouts.module";
import { OperationsModule } from "./operations/operations.module";
import { SocialModule } from "./social/social.module";
import { SetupModule } from "./setup/setup.module";
import { EpkModule } from "./epk/epk.module";
import { GrokBotModule } from "./grokbot/grokbot.module";
import { NetworkingModule } from "./networking/networking.module";
import { AnalyticsModule } from "./observability/analytics.service";
import { WaitlistModule } from "./waitlist/waitlist.module";
import { SystemMailModule } from "./system-mail/system-mail.module";
import { AdminModule } from "./admin/admin.module";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ["../../.env", ".env"],
      validate: validateEnv
    }),
    PrismaModule,
    PlanModule,
    BillingModule,
    AnalyticsModule,
    AuthModule,
    MembershipsModule,
    SystemMailModule,
    AuditModule,
    AutomationModule,
    IntegrationsModule,
    ArtistsModule,
    VenuesModule,
    ContactsModule,
    CalendarFeedModule,
    BookingAgentModule,
    BookingModule,
    BandPreferencesModule,
    RoutinesModule,
    TasksModule,
    ApprovalsModule,
    AuditEventsModule,
    CommandsModule,
    WeeklySummaryModule,
    DashboardModule,
    ManagerTodayModule,
    QueueModule,
    GoogleOAuthCallbackModule,
    BookingAdvisorModule,
    ManagerModule,
    OperationsModule,
    MemberPayoutsModule,
    SocialModule,
    SetupModule,
    EpkModule,
    GrokBotModule,
    NetworkingModule,
    WaitlistModule,
    AdminModule
  ],
  controllers: [CredentialsController, AppController, UsageController],
  providers: [{ provide: APP_GUARD, useClass: CsrfOriginGuard }]
})
export class AppModule {}
