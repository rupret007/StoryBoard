import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { ApprovalsModule } from "../approvals/approvals.module";
import { BookingModule } from "../booking/booking.module";
import { CommandsModule } from "../commands/commands.module";
import { AskStoryBoardController } from "./ask-storyboard.controller";
import { AskStoryBoardService } from "./ask-storyboard.service";
import { MarketPitchDeskController } from "./market-pitch-desk.controller";
import { MarketPitchDeskService } from "./market-pitch-desk.service";
import { ManagerAssistantController } from "./manager-assistant.controller";
import { ManagerAssistantRateLimiter } from "./manager-assistant-rate-limit";
import { ManagerAssistantService } from "./manager-assistant.service";
import { ManagerController } from "./manager.controller";
import { ManagerService } from "./manager.service";

@Module({
  imports: [AuthModule, ApprovalsModule, BookingModule, CommandsModule],
  controllers: [ManagerController, AskStoryBoardController, ManagerAssistantController, MarketPitchDeskController],
  providers: [ManagerService, AskStoryBoardService, MarketPitchDeskService, ManagerAssistantService, ManagerAssistantRateLimiter],
  exports: [ManagerService]
})
export class ManagerModule {}
