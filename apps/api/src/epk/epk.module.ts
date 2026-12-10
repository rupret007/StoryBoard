import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { EpkController } from "./epk.controller";
import { EpkService } from "./epk.service";
import { SeoExportController } from "./seo-export.controller";
import { SeoExportService } from "./seo-export.service";

@Module({
  imports: [AuthModule],
  controllers: [EpkController, SeoExportController],
  providers: [EpkService, SeoExportService]
})
export class EpkModule {}
