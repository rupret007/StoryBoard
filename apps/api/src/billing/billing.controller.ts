import { BadRequestException, Controller, Get, Header, Headers, HttpCode, PayloadTooLargeException, Post, Req, ServiceUnavailableException, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { isStripeWebhookInFlightError, StripeWebhookIdempotencyService } from "../integrations/stripe-webhook-idempotency.service";
import { isStripeWebhookPayloadTooLargeError, readStripeRawBody } from "../integrations/stripe-webhook-raw-body";
import { stripeEventId } from "../integrations/stripe-webhook-signature";
import { StripeAdapter } from "./adapters/stripe.adapter";
import { BillingService } from "./billing.service";

@Controller("billing")
export class BillingController {
  constructor(private readonly membership: MembershipService, private readonly roles: RolePolicyService,
    private readonly billing: BillingService, private readonly stripe: StripeAdapter,
    private readonly idempotency: StripeWebhookIdempotencyService) {}

  private async band(op: RequestOperator, req: FastifyRequest, header?: string, owner = false) {
    const artistId = await this.membership.resolveArtistId(op.id, req.storyboardSession ?? null, header);
    if (owner) await this.roles.assertOwner(op.id, artistId);
    return artistId;
  }

  @Get("status")
  @Header("Cache-Control", "private, no-store")
  @UseGuards(SessionAuthGuard)
  async status(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    return this.billing.getStatus(await this.band(op, req, header));
  }

  @Post("checkout")
  @UseGuards(SessionAuthGuard)
  async checkout(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    return this.billing.createCheckoutSession(await this.band(op, req, header, true));
  }

  @Post("portal")
  @UseGuards(SessionAuthGuard)
  async portal(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    return this.billing.createPortalSession(await this.band(op, req, header, true));
  }

  @Post("webhook")
  @HttpCode(200)
  async webhook(@Req() req: FastifyRequest, @Headers("stripe-signature") signature?: string) {
    if (!this.stripe.isWebhookConfigured()) throw new ServiceUnavailableException("Stripe webhook secret is not configured");
    let body;
    try {
      body = readStripeRawBody(req);
    } catch (error) {
      if (isStripeWebhookPayloadTooLargeError(error)) throw new PayloadTooLargeException();
      throw error;
    }
    if (!body || !signature) throw new BadRequestException("Missing Stripe signature or body");
    let event;
    try {
      event = this.stripe.constructWebhookEvent(body, signature);
    } catch {
      throw new BadRequestException("Invalid Stripe webhook signature");
    }
    const eventId = stripeEventId(event);
    if (!eventId || eventId !== event.id) throw new BadRequestException("Stripe event id required");
    try {
      const outcome = await this.idempotency.runVerified(event, (prepared, tx) => this.billing.handleWebhookEvent(prepared, tx));
      return { ok: true, duplicate: outcome.duplicate };
    } catch (error) {
      if (isStripeWebhookInFlightError(error)) throw new ServiceUnavailableException("Stripe event is being processed.");
      throw error;
    }
  }
}
