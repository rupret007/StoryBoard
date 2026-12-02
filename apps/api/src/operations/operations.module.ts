import { Module } from "@nestjs/common";
import { ApprovalsModule } from "../approvals/approvals.module";
import { AuthModule } from "../auth/auth.module";
import { DealsController, DocumentTemplatesController, EventsController, ExpensesController, InvoicesController, LedgerController, ProjectsController, SetlistsController, SettlementsController, SongsController } from "./operations.controller";
import { LedgerService } from "./ledger.service";
import { OperationsService } from "./operations.service";

@Module({ imports: [AuthModule, ApprovalsModule], controllers: [EventsController, SongsController, SetlistsController, ProjectsController, DealsController, DocumentTemplatesController, InvoicesController, ExpensesController, SettlementsController, LedgerController], providers: [OperationsService, LedgerService], exports: [OperationsService] })
export class OperationsModule {}
