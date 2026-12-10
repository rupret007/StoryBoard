import { AdvancePacketController } from "./advance-packet.controller";
import { AdvancePacketService } from "./advance-packet.service";
import { Module } from "@nestjs/common";
import { BandAssetsService } from "../assets/band-assets.service";
import { ApprovalsModule } from "../approvals/approvals.module";
import { AuthModule } from "../auth/auth.module";
import { BandAssetsController, DealsController, DocumentTemplatesController, EventsController, ExpensesController, FansController, InvoicesController, LedgerController, MemberUnavailabilityController, MerchController, ProjectsController, RehearsalsController, SetlistsController, SettlementsController, SongsController, TimeOffRulesController } from "./operations.controller";
import { FansService } from "./fans.service";
import { LedgerService } from "./ledger.service";
import { MerchService } from "./merch.service";
import { OperationsService } from "./operations.service";
import { SettlementSheetController } from "./settlement-sheet.controller";
import { SettlementSheetService } from "./settlement-sheet.service";
import { ShowPromotionController } from "./show-promotion.controller";
import { ShowPromotionService } from "./show-promotion.service";

@Module({ imports: [AuthModule, ApprovalsModule], controllers: [BandAssetsController, EventsController, MemberUnavailabilityController, TimeOffRulesController, RehearsalsController, SongsController, SetlistsController, ProjectsController, DealsController, DocumentTemplatesController, InvoicesController, ExpensesController, SettlementsController, FansController, LedgerController, MerchController, SettlementSheetController, AdvancePacketController, ShowPromotionController], providers: [BandAssetsService, OperationsService, FansService, LedgerService, MerchService, SettlementSheetService, AdvancePacketService, ShowPromotionService], exports: [OperationsService] })
export class OperationsModule {}
