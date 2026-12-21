import { Module } from "@nestjs/common";
import { OutreachGuardrailService } from "./outreach-guardrail.service";

@Module({ providers: [OutreachGuardrailService], exports: [OutreachGuardrailService] })
export class OutreachGuardrailsModule {}
