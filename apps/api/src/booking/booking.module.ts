import { FestivalDiscoveryController } from "./festival-discovery.controller";
import { FestivalDiscoveryService, FestivalSearchLimit } from "./festival-discovery.service";
import { OutreachIntelligenceController } from "./outreach-intelligence.controller";
import { OutreachIntelligenceService } from "./outreach-intelligence.service";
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
import { BOOKING_FOLLOW_UPS_SCHEDULED, BOOKING_REPLIES_SYNC } from "./booking-replies.tokens";
import { BandRulesController } from "./band-rules.controller";
import { BandRulesService } from "./band-rules.service";
import { ReplyVoiceController } from "./reply-voice.controller";
import { ReplyVoiceService } from "./reply-voice.service";
import { BookingHoldsController } from "./booking-holds.controller";
import { BookingHoldsService } from "./booking-holds.service";
import { DealFlowController } from "./deal-flow.controller";
import { DealFlowService } from "./deal-flow.service";
import { OfferCoachController } from "./offer-coach.controller";
import { OfferCoachService } from "./offer-coach.service";
import { QuietVenuesController } from "./quiet-venues.controller";
import { QuietVenuesService } from "./quiet-venues.service";
import { ReplyTriageController } from "./reply-triage.controller";
import { ReplyTriageService } from "./reply-triage.service";
import { LoggedRepliesController } from "./logged-replies.controller";
import { LoggedRepliesService } from "./logged-replies.service";
import { ShortNoticeController } from "./short-notice.controller";
import { ShortNoticeService } from "./short-notice.service";
import { WeekendBoardController } from "./weekend-board.controller";
import { TripRoutesController } from "./trip-routes.controller";
import { TripRoutesService } from "./trip-routes.service";
import { BookingNextActionsController } from "./booking-next-actions.controller";
import { OutcomeLearningController } from "./outcome-learning.controller";
import { OutcomeLearningService } from "./outcome-learning.service";
import { WeekendBoardService } from "./weekend-board.service";
import { BookingNextActionsService } from "./booking-next-actions.service";
import { DateSlateController } from "./date-slate.controller";
import { DateSlateService } from "./date-slate.service";
import { InboxReaderController } from "./inbox-reader.controller";
import { InboxReaderService } from "./inbox-reader.service";

@Module({
  imports: [AuthModule, ApprovalsModule],
  controllers: [
    FestivalDiscoveryController,
    QuietVenuesController,
    LoggedRepliesController,
    ShortNoticeController,
    WeekendBoardController, TripRoutesController,
    BookingNextActionsController,
    OutcomeLearningController,
    BookingOpportunitiesController,
    OutreachIntelligenceController,
    BookingProfilesController,
    BookingProspectsController,
    BookingCampaignsController,
    BookingLoopController,
    BookingMarketSprintsController,
    BookingRepliesController,
    ReplyTriageController,
    BandRulesController,
    ReplyVoiceController,
    BookingHoldsController,
    DealFlowController,
    OfferCoachController,
    DateSlateController,
    InboxReaderController
  ],
  providers: [
    FestivalDiscoveryService, FestivalSearchLimit,
    QuietVenuesService,
    LoggedRepliesService,
    ShortNoticeService,
    WeekendBoardService,
    TripRoutesService,
    BookingNextActionsService,
    OutcomeLearningService,
    BookingOpportunitiesService,
    OutreachIntelligenceService,
    BookingProfilesService,
    BookingProspectsService,
    BookingCampaignsService,
    BookingFollowUpsService,
    BookingLoopService,
    BookingMarketSprintsService,
    BookingRepliesService,
    ReplyTriageService,
    BandRulesService,
    ReplyVoiceService,
    OfferCoachService,
    BookingHoldsService,
    DealFlowService,
    DateSlateService,
    InboxReaderService,
    { provide: BOOKING_REPLIES_SYNC, useExisting: BookingRepliesService },
    { provide: BOOKING_FOLLOW_UPS_SCHEDULED, useExisting: BookingFollowUpsService }
  ],
  exports: [FestivalDiscoveryService, ReplyTriageService, BookingNextActionsService, BandRulesService, BookingProfilesService, BookingProspectsService, BookingCampaignsService, BookingFollowUpsService, BookingRepliesService, QuietVenuesService, BOOKING_REPLIES_SYNC, BOOKING_FOLLOW_UPS_SCHEDULED]
})
export class BookingModule {}
