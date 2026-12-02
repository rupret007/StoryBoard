import { Module } from "@nestjs/common";
import { ApprovalsModule } from "../approvals/approvals.module";
import { AuthModule } from "../auth/auth.module";
import { DealsController, DocumentTemplatesController, EventsController, ExpensesController, FansController, InvoicesController, LedgerController, MemberUnavailabilityController, MerchController, ProjectsController, RehearsalsController, SetlistsController, SettlementsController, SongsController } from "./operations.controller";
import { FansService } from "./fans.service";
import { LedgerService } from "./ledger.service";
import { MerchService } from "./merch.service";
import { OperationsService } from "./operations.service";

@Module({ imports: [AuthModule, ApprovalsModule], controllers: [EventsController, MemberUnavailabilityController, RehearsalsController, SongsController, SetlistsController, ProjectsController, DealsController, DocumentTemplatesController, InvoicesController, ExpensesController, SettlementsController, FansController, LedgerController, MerchController], providers: [OperationsService, FansService, LedgerService, MerchService], exports: [OperationsService] })
export class OperationsModule {}
