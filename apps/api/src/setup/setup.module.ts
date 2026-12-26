import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { SetupController } from "./setup.controller";
import { SetupImportController } from "./setup-import.controller";
import { SetupImportService } from "./setup-import.service";
import { SetupService } from "./setup.service";

@Module({
  imports: [AuthModule],
  controllers: [SetupController, SetupImportController],
  providers: [SetupService, SetupImportService],
  exports: [SetupService]
})
export class SetupModule {}
