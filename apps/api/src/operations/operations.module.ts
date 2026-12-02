import { Module } from "@nestjs/common";
import { BandAssetsService } from "../assets/band-assets.service";
import { ApprovalsModule } from "../approvals/approvals.module";
import { AuthModule } from "../auth/auth.module";
import { BandAssetsController, DealsController, DocumentTemplatesController, EventsController, ExpensesController, FansController, InvoicesController, LedgerController, MemberUnavailabilityController, MerchController, ProjectsController, RehearsalsController, SetlistsController, SettlementsController, SongsController, TimeOffRulesController } from "./operations.controller";
import { FansService } from "./fans.service";
import { LedgerService } from "./ledger.service";
import { MerchService } from "./merch.service";
import { OperationsService } from "./operations.service";

@Module({ imports: [AuthModule, ApprovalsModule], controllers: [BandAssetsController, EventsController, MemberUnavailabilityController, TimeOffRulesController, RehearsalsController, SongsController, SetlistsController, ProjectsController, DealsController, DocumentTemplatesController, InvoicesController, ExpensesController, SettlementsController, FansController, LedgerController, MerchController], providers: [BandAssetsService, OperationsService, FansService, LedgerService, MerchService], exports: [OperationsService] })
export class OperationsModule {}
