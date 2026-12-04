import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { BookingModule } from "../booking/booking.module";
import { TasksModule } from "../tasks/tasks.module";
import { VenueBookingService } from "./venue-booking.service";
import { VenueRelationshipController } from "./venue-relationship.controller";
import { VenueRelationshipService } from "./venue-relationship.service";
import { VenueTargetsController } from "./venue-targets.controller";
import { VenueTargetsService } from "./venue-targets.service";
import { VenuesController } from "./venues.controller";
import { VenuesService } from "./venues.service";

@Module({
  imports: [AuthModule, BookingModule, TasksModule],
  controllers: [VenuesController, VenueRelationshipController, VenueTargetsController],
  providers: [VenuesService, VenueBookingService, VenueRelationshipService, VenueTargetsService]
})
export class VenuesModule {}
