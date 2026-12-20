import { Global, Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { ArtistDeletionService } from "./artist-deletion.service";
import { ArtistExportService } from "./artist-export.service";
import { ArtistsController } from "./artists.controller";
import { ArtistsService } from "./artists.service";

@Global()
@Module({
  imports: [AuthModule],
  controllers: [ArtistsController],
  providers: [ArtistsService, ArtistExportService, ArtistDeletionService],
  exports: [ArtistsService, ArtistExportService, ArtistDeletionService]
})
export class ArtistsModule {}
