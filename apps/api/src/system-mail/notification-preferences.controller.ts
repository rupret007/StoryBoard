import { BadRequestException, Body, Controller, Get, HttpCode, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { NotificationPreferenceService } from "./notification-preference.service";

const preferencePatchSchema = z.object({
  productUpdates: z.boolean().optional(),
  weeklyDigest: z.boolean().optional()
}).strict().refine((value) => Object.keys(value).length > 0, { message: "At least one preference is required" });

/** Operator-level (not band-level) preferences: classified in the route scope test as platform routes. */
@Controller("notification-preferences")
@UseGuards(SessionAuthGuard)
export class NotificationPreferencesController {
  constructor(private readonly preferences: NotificationPreferenceService) {}

  @Get()
  get(@CurrentOperator() operator: RequestOperator) {
    return this.preferences.get(operator.id);
  }

  @Patch()
  update(@Body() body: unknown, @CurrentOperator() operator: RequestOperator) {
    const parsed = preferencePatchSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.preferences.update(operator.id, parsed.data);
  }
}

/** Public: the opaque token is the credential. Answers identically for unknown tokens. */
@Controller("public/unsubscribe")
export class PublicUnsubscribeController {
  constructor(private readonly preferences: NotificationPreferenceService) {}

  /** Mail clients open List-Unsubscribe as GET. Same generic answer as the one-click POST. */
  @Get()
  @HttpCode(200)
  unsubscribeFromLink(@Query("token") queryToken: string | undefined) {
    return this.unsubscribe(queryToken, undefined);
  }

  @Post()
  @HttpCode(200)
  async unsubscribe(@Query("token") queryToken: string | undefined, @Body() body: unknown) {
    const bodyToken = body && typeof body === "object" && typeof (body as { token?: unknown }).token === "string" ? (body as { token: string }).token : undefined;
    const token = typeof queryToken === "string" && queryToken ? queryToken : bodyToken;
    if (!token) throw new BadRequestException("token required");
    await this.preferences.unsubscribeByToken(token);
    return { ok: true };
  }
}
