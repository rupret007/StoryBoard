import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { MemberPayoutsController } from "./member-payouts.controller";
import { MemberPayoutsService } from "./member-payouts.service";

@Module({ imports: [AuthModule], controllers: [MemberPayoutsController], providers: [MemberPayoutsService] })
export class MemberPayoutsModule {}
