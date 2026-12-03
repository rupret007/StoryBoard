import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { BookingModule } from "../booking/booking.module";
import { GrokBotCallbackController } from "./grokbot-callback.controller";
import { GrokBotEscalationsController } from "./grokbot-escalations.controller";
import { GrokBotEscalationsService } from "./grokbot-escalations.service";

@Module({
  imports: [AuthModule, BookingModule],
  controllers: [GrokBotEscalationsController, GrokBotCallbackController],
  providers: [GrokBotEscalationsService]
})
export class GrokBotModule {}
