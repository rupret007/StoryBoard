import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { ApprovalsModule } from "../approvals/approvals.module";
import { BookingCampaignsController } from "./booking-campaigns.controller";
import { BookingCampaignsService } from "./booking-campaigns.service";
import { BookingFollowUpsService } from "./booking-follow-ups.service";
import { BookingLoopController } from "./booking-loop.controller";
import { BookingLoopService } from "./booking-loop.service";
import { BookingMarketSprintsController } from "./booking-market-sprints.controller";
import { BookingMarketSprintsService } from "./booking-market-sprints.service";
import { BookingOpportunitiesController } from "./booking-opportunities.controller";
import { BookingOpportunitiesService } from "./booking-opportunities.service";
import { BookingProfilesController } from "./booking-profiles.controller";
import { BookingProfilesService } from "./booking-profiles.service";
import { BookingProspectsController } from "./booking-prospects.controller";
import { BookingProspectsService } from "./booking-prospects.service";
import { BookingRepliesController } from "./booking-replies.controller";
import { BookingRepliesService } from "./booking-replies.service";
import { BOOKING_REPLIES_SYNC } from "./booking-replies.tokens";
import { BookingHoldsController } from "./booking-holds.controller";
import { BookingHoldsService } from "./booking-holds.service";
import { DealFlowController } from "./deal-flow.controller";
import { DealFlowService } from "./deal-flow.service";
import { ReplyTriageController } from "./reply-triage.controller";
import { ReplyTriageService } from "./reply-triage.service";

@Module({
  imports: [AuthModule, ApprovalsModule],
  controllers: [
    BookingOpportunitiesController,
    BookingProfilesController,
    BookingProspectsController,
    BookingCampaignsController,
    BookingLoopController,
    BookingMarketSprintsController,
    BookingRepliesController,
    ReplyTriageController,
    BookingHoldsController,
    DealFlowController
  ],
  providers: [
    BookingOpportunitiesService,
    BookingProfilesService,
    BookingProspectsService,
    BookingCampaignsService,
    BookingFollowUpsService,
    BookingLoopService,
    BookingMarketSprintsService,
    BookingRepliesService,
    ReplyTriageService,
    BookingHoldsService,
    DealFlowService,
    { provide: BOOKING_REPLIES_SYNC, useExisting: BookingRepliesService }
  ],
  exports: [BookingProfilesService, BookingProspectsService, BookingCampaignsService, BookingFollowUpsService, BookingRepliesService, BOOKING_REPLIES_SYNC]
})
export class BookingModule {}
