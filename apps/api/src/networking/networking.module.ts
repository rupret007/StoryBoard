import { Module } from "@nestjs/common";
import { ApprovalsModule } from "../approvals/approvals.module";
import { AuthModule } from "../auth/auth.module";
import { NetworkingController } from "./networking.controller";
import { NetworkingService } from "./networking.service";

@Module({
  imports: [AuthModule, ApprovalsModule],
  controllers: [NetworkingController],
  providers: [NetworkingService],
  exports: [NetworkingService]
})
export class NetworkingModule {}
