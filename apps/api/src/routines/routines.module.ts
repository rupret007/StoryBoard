import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { RoutineCompilerService } from "./routine-compiler.service";
import { RoutineExecutorService } from "./routine-executor.service";
import { RoutineRateLimiter } from "./routine-rate-limit";
import { RoutinesController } from "./routines.controller";

@Module({
  imports: [AuthModule],
  controllers: [RoutinesController],
  providers: [RoutineCompilerService, RoutineExecutorService, RoutineRateLimiter]
})
export class RoutinesModule {}
