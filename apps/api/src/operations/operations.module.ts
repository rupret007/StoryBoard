import { Module } from "@nestjs/common";
import { ApprovalsModule } from "../approvals/approvals.module";
import { AuthModule } from "../auth/auth.module";
import { DealsController, DocumentTemplatesController, EventsController, ExpensesController, FansController, InvoicesController, MerchController, ProjectsController, SetlistsController, SettlementsController, SongsController } from "./operations.controller";
import { FansService } from "./fans.service";
import { MerchService } from "./merch.service";
import { OperationsService } from "./operations.service";

@Module({ imports: [AuthModule, ApprovalsModule], controllers: [EventsController, SongsController, SetlistsController, ProjectsController, DealsController, DocumentTemplatesController, InvoicesController, ExpensesController, SettlementsController, MerchController, FansController], providers: [OperationsService, MerchService, FansService], exports: [OperationsService] })
export class OperationsModule {}
