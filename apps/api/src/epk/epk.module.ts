import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { EpkController } from "./epk.controller";
import { EpkService } from "./epk.service";

@Module({
  imports: [AuthModule],
  controllers: [EpkController],
  providers: [EpkService]
})
export class EpkModule {}
