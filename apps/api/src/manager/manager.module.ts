import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { ApprovalsModule } from "../approvals/approvals.module";
import { BookingModule } from "../booking/booking.module";
import { AskStoryBoardController } from "./ask-storyboard.controller";
import { AskStoryBoardService } from "./ask-storyboard.service";
import { ManagerController } from "./manager.controller";
import { ManagerService } from "./manager.service";

@Module({
  imports: [AuthModule, ApprovalsModule, BookingModule],
  controllers: [ManagerController, AskStoryBoardController],
  providers: [ManagerService, AskStoryBoardService],
  exports: [ManagerService]
})
export class ManagerModule {}
