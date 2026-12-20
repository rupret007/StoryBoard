import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { BandPreferencesController } from "./band-preferences.controller";
import { BandPreferencesService } from "./band-preferences.service";

@Module({
  imports: [AuthModule],
  controllers: [BandPreferencesController],
  providers: [BandPreferencesService]
})
export class BandPreferencesModule {}
