import { BadRequestException, Body, Controller, Delete, Get, Header, Headers, HttpCode, Optional, Param,Patch, Post, Put, Query, Req, Res, UseGuards } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { catalogImportRequestSchema, csvImportEnvelopeSchema, dealCreateSchema, dealPatchSchema, eventAfterShowPatchSchema, eventCreateSchema, eventLiveSetPositionSchema, eventParticipantSchema, eventPatchSchema, eventScheduleItemCreateSchema, eventScheduleItemPatchSchema, expenseCreateSchema, expensePatchSchema, invoiceCreateSchema, invoicePatchSchema, paymentRecordSchema, projectCreateSchema, projectPatchSchema, setlistCreateSchema, setlistPatchSchema, settlementCreateSchema, settlementPatchSchema, songCreateSchema, songPatchSchema } from "@storyboard/shared";
import { expandCsvImportBody, songCsvColumns } from "../common/csv-import";
import { SongCsvImportService } from "./song-csv-import.service";
import { analyticsNetOutcome, isPitchTemplateKind } from "@storyboard/shared";
import { AnalyticsService } from "../observability/analytics.service";
import { BAND_ASSET_KINDS } from "@storyboard/shared";
import { BandAssetsService } from "../assets/band-assets.service";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { eventCalendarQuerySchema } from "./event-calendar";
import { fanCreate, fanExport, fanImport, fanList, fanPatch, fanSummaryQuery, FansService } from "./fans.service";
import { merchItemCreate, merchItemPatch, merchSaleCreate, MerchService } from "./merch.service";
import { rehearsalCreate, rehearsalPreview, rehearsalQuery, rehearsalSuggestionQuery } from "./rehearsal-schedule";
import { timeOffCreate, timeOffQuery } from "./member-unavailability";
import { timeOffRuleCreate, timeOffRuleQuery } from "./time-off-rules";
import { documentTemplateKindSchema, OperationsService } from "./operations.service";

import { ledgerDate, ledgerEntry, ledgerQuery, LedgerService } from "./ledger.service";

abstract class ArtistController<Service = OperationsService> {
  constructor(protected readonly operations: Service, protected readonly membership: MembershipService, protected readonly roles: RolePolicyService) {}
  protected artistId(operatorId: string, req: FastifyRequest, header?: string) { return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, header); }
  protected parse<T>(schema: z.ZodType<T>, body: unknown): T { const parsed = schema.safeParse(body ?? {}); if (!parsed.success) throw new BadRequestException(parsed.error.flatten()); return parsed.data; }
  protected async mutable(op: RequestOperator, req: FastifyRequest, header?: string) { const artistId = await this.artistId(op.id, req, header); await this.roles.assertCanMutateWorkflow(op.id, artistId); return artistId; }
}

@Controller("members/unavailability") @UseGuards(SessionAuthGuard)
export class MemberUnavailabilityController extends ArtistController {
  constructor(operations: OperationsService, membership: MembershipService, roles: RolePolicyService) { super(operations, membership, roles); }

  @Get() async list(@Query() query: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.timeOff(await this.artistId(op.id, req, h), this.parse(timeOffQuery, query));
  }

  @Post() async add(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.mutable(op, req, h);
    return this.operations.addTimeOff(artistId, this.parse(timeOffCreate, body), op.email, op.id);
  }

  @Delete(":id") async remove(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.removeTimeOff(await this.mutable(op, req, h), id, op.email, op.id);
  }
}

@Controller("time-off/rules") @UseGuards(SessionAuthGuard)
export class TimeOffRulesController extends ArtistController {
  constructor(operations: OperationsService, membership: MembershipService, roles: RolePolicyService) { super(operations, membership, roles); }

  @Get() async list(@Query() query: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.timeOffRules(await this.artistId(op.id, req, h), this.parse(timeOffRuleQuery, query).bandMemberId);
  }

  @Post() async add(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.mutable(op, req, h);
    return this.operations.addTimeOffRule(artistId, this.parse(timeOffRuleCreate, body), op.email, op.id);
  }

  @Delete(":id") async remove(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.removeTimeOffRule(await this.mutable(op, req, h), id, op.email, op.id);
  }
}

@Controller("rehearsals") @UseGuards(SessionAuthGuard)
export class RehearsalsController extends ArtistController {
  constructor(operations: OperationsService, membership: MembershipService, roles: RolePolicyService) { super(operations, membership, roles); }

  @Get() async list(@Query() query: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    return this.operations.rehearsals(artistId, this.parse(rehearsalQuery, query), op.id);
  }

  @Get("suggestions") async suggestions(@Query() query: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    return this.operations.rehearsalSuggestions(artistId, this.parse(rehearsalSuggestionQuery, query));
  }

  @Post("preview") @HttpCode(200) async preview(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.mutable(op, req, h);
    return this.operations.previewRehearsal(artistId, this.parse(rehearsalPreview, body));
  }

  @Post() async create(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.mutable(op, req, h);
    return this.operations.createRehearsal(artistId, this.parse(rehearsalCreate, body), op.email, op.id);
  }
}

@Controller("events") @UseGuards(SessionAuthGuard)
export class EventsController extends ArtistController {
  constructor(operations: OperationsService, membership: MembershipService, roles: RolePolicyService) { super(operations, membership, roles); }
  @Get() async list(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.operations.events(await this.artistId(op.id, req, h)); }
  @Get("calendar")
  async calendar(@Query() query: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    return this.operations.eventCalendar(artistId, this.parse(eventCalendarQuerySchema, query));
  }
  @Get("readiness") async readiness(@Query("days") value: string | undefined, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const parsed = z.coerce.number().int().min(1).max(365).default(90).safeParse(value); if (!parsed.success) throw new BadRequestException("Invalid readiness horizon"); return this.operations.eventReadinessList(await this.artistId(op.id, req, h), parsed.data); }
  @Get(":id/readiness") async eventReadiness(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.operations.eventReadiness(await this.artistId(op.id, req, h), id); }
  @Get(":id/conflicts") async conflicts(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.eventConflicts(await this.artistId(op.id, req, h), id);
  }
  @Get(":id/day-of") async dayOf(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.operations.eventDayOf(await this.artistId(op.id, req, h), id); }
  @Get(":id") async get(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.operations.event(await this.artistId(op.id, req, h), id); }
  @Post() async create(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.createEvent(artistId, this.parse(eventCreateSchema, body), op.email, op.id); }
  @Patch(":id") async patch(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.patchEvent(artistId, id, this.parse(eventPatchSchema, body), op.email, op.id); }
  @Post("from-opportunity/:opportunityId") async fromOpportunity(@Param("opportunityId") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.eventFromOpportunity(artistId, id, op.email, op.id); }
  @Post(":id/participants") async participant(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.participant(artistId, id, this.parse(eventParticipantSchema, body), op.email, op.id); }
  @Post(":id/my-availability") async myAvailability(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.participant(artistId, id, this.parse(eventParticipantSchema.pick({ bandMemberId: true, response: true }), body), op.email, op.id, true); }
  @Patch(":id/participants") async patchParticipant(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.participant(id, body, op, req, h); }
  @Post(":id/live-set-position") async liveSetPosition(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.setLiveSetPosition(artistId, id, this.parse(eventLiveSetPositionSchema, body), op.email, op.id); }
  @Post(":id/after-show") async afterShow(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.recordAfterShow(artistId, id, this.parse(eventAfterShowPatchSchema, body), op.email, op.id); }
  @Post(":id/schedule") async createScheduleItem(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.createEventScheduleItem(artistId, id, this.parse(eventScheduleItemCreateSchema, body), op.email, op.id); }
  @Patch(":id/schedule/:itemId") async patchScheduleItem(@Param("id") id: string, @Param("itemId") itemId: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.patchEventScheduleItem(artistId, id, itemId, this.parse(eventScheduleItemPatchSchema, body), op.email, op.id); }
  @Delete(":id/schedule/:itemId") async removeScheduleItem(@Param("id") id: string, @Param("itemId") itemId: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.removeEventScheduleItem(artistId, id, itemId, op.email, op.id); }
  @Post(":id/generate-advance") async advance(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.generateAdvance(artistId, id, op.email, op.id); }
  @Post(":id/prepare-logistics-approvals") async logistics(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.prepareLogistics(artistId, id, op.email, op.id); }
}

@Controller("songs") @UseGuards(SessionAuthGuard)
export class SongsController extends ArtistController {
  constructor(operations: OperationsService, membership: MembershipService, roles: RolePolicyService, private readonly songCsv: SongCsvImportService) { super(operations, membership, roles); }
  @Get() async list(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.operations.songs(await this.artistId(op.id, req, h)); }
  @Get("status") async status(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.operations.catalogStatus(await this.artistId(op.id, req, h)); }
  @Post() async create(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.createSong(artistId, this.parse(songCreateSchema, body), op.email, op.id); }
  @Post("import") async importCatalog(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.importCatalog(artistId, this.parse(catalogImportRequestSchema, body), op.email, op.id); }
  @Post("import-csv") async importCsv(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.mutable(op, req, h);
    return this.songCsv.importRows(artistId, this.parse(csvImportEnvelopeSchema, expandCsvImportBody(body, songCsvColumns)), op);
  }
  @Patch(":id") async patch(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.patchSong(artistId, id, this.parse(songPatchSchema, body), op.email, op.id); }
}

@Controller("setlists") @UseGuards(SessionAuthGuard)
export class SetlistsController extends ArtistController {
  constructor(operations: OperationsService, membership: MembershipService, roles: RolePolicyService) { super(operations, membership, roles); }
  @Get() async list(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.operations.setlists(await this.artistId(op.id, req, h)); }
  @Get(":id/stage")
  async stage(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.setlistStage(await this.artistId(op.id, req, h), id);
  }
  @Post() async create(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.createSetlist(artistId, this.parse(setlistCreateSchema, body), op.email, op.id); }
  @Patch(":id") async patch(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.patchSetlist(artistId, id, this.parse(setlistPatchSchema, body), op.email, op.id); }
}

@Controller("projects") @UseGuards(SessionAuthGuard)
export class ProjectsController extends ArtistController {
  constructor(operations: OperationsService, membership: MembershipService, roles: RolePolicyService) { super(operations, membership, roles); }
  @Get() async list(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.operations.projects(await this.artistId(op.id, req, h)); }
  @Get("readiness") async readiness(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.operations.projectReadinessList(await this.artistId(op.id, req, h)); }
  @Get(":id/readiness") async projectReadiness(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.operations.projectReadiness(await this.artistId(op.id, req, h), id); }
  @Get(":id") async get(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.operations.project(await this.artistId(op.id, req, h), id); }
  @Post() async create(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.createProject(artistId, this.parse(projectCreateSchema, body), op.email, op.id); }
  @Post(":id/generate-plan") async generatePlan(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.generateProjectPlan(artistId, id, op.email, op.id); }
  @Patch(":id") async patch(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.patchProject(artistId, id, this.parse(projectPatchSchema, body), op.email, op.id); }
}

const generateDocumentSchema = z.object({ templateId: z.string().trim().min(1).optional() }).strict();
@Controller("deals") @UseGuards(SessionAuthGuard)
export class DealsController extends ArtistController {
  constructor(operations: OperationsService, membership: MembershipService, roles: RolePolicyService) { super(operations, membership, roles); }
  @Get() async list(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.operations.deals(await this.artistId(op.id, req, h)); }
  @Post() async create(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.createDeal(artistId, this.parse(dealCreateSchema, body), op.email, op.id); }
  @Patch(":id") async patch(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.patchDeal(artistId, id, this.parse(dealPatchSchema, body), op.email, op.id); }
  @Get(":id/agreements/:agreementId/pdf")
  async agreementPdf(@Param("id") id: string, @Param("agreementId") agreementId: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Res() reply: FastifyReply, @Headers("x-artist-id") h?: string) {
    const pdf = await this.operations.agreementPdf(await this.artistId(op.id, req, h), id, agreementId);
    return reply.header("Cache-Control", "private, no-store").header("X-Content-Type-Options", "nosniff").header("Content-Disposition", pdf.disposition).type("application/pdf").send(pdf.bytes);
  }
  @Post(":id/generate-document") async generate(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); const input = this.parse(generateDocumentSchema, body); return this.operations.generateDealDocument(artistId, id, input.templateId, op.email, op.id); }
  @Post(":id/prepare-delivery") async delivery(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.prepareDealDelivery(artistId, id, op.email, op.id); }
}

@Controller("document-templates") @UseGuards(SessionAuthGuard)
export class DocumentTemplatesController extends ArtistController {
  constructor(operations: OperationsService, membership: MembershipService, roles: RolePolicyService) { super(operations, membership, roles); }
  @Get() async list(
    @CurrentOperator() op: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") h?: string,
    @Query("kind") rawKind?: string
  ) {
    const artistId = await this.artistId(op.id, req, h);
    const kind = rawKind === undefined ? undefined : this.parse(documentTemplateKindSchema, rawKind);
    if (kind && isPitchTemplateKind(kind)) await this.roles.assertMinRole(op.id, artistId, "member");
    return this.operations.templates(artistId, kind);
  }
  @Get("latest-pitch") async latestPitch(
    @CurrentOperator() op: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") h?: string
  ) {
    const artistId = await this.artistId(op.id, req, h);
    await this.roles.assertMinRole(op.id, artistId, "member");
    return this.operations.latestPitchTemplate(artistId);
  }
  @Post("starter-pitches") async addStarterPitches(
    @CurrentOperator() op: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") h?: string
  ) {
    return this.operations.addStarterPitchTemplates(await this.mutable(op, req, h), op.email, op.id);
  }
  @Post() async create(
    @Body() body: unknown,
    @CurrentOperator() op: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") h?: string
  ) {
    const artistId = await this.artistId(op.id, req, h);
    await this.roles.assertOwner(op.id, artistId);
    return this.operations.createTemplate(artistId, body, op.email, op.id);
  }
  @Put(":id/activate") async activate(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.artistId(op.id, req, h); await this.roles.assertOwner(op.id, artistId); return this.operations.activateTemplate(artistId, id, op.email, op.id); }
}

@Controller("invoices") @UseGuards(SessionAuthGuard)
export class InvoicesController extends ArtistController {
  constructor(operations: OperationsService, membership: MembershipService, roles: RolePolicyService) { super(operations, membership, roles); }
  @Get() async list(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.operations.invoices(await this.artistId(op.id, req, h)); }
  @Post() async create(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.createInvoice(artistId, this.parse(invoiceCreateSchema, body), op.email, op.id); }
  @Patch(":id") async patch(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.patchInvoice(artistId, id, this.parse(invoicePatchSchema, body), op.email, op.id); }
  @Post(":id/record-payment") async payment(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.recordPayment(artistId, id, this.parse(paymentRecordSchema, body), op.email, op.id); }
}

@Controller("expenses") @UseGuards(SessionAuthGuard)
export class ExpensesController extends ArtistController {
  constructor(operations: OperationsService, membership: MembershipService, roles: RolePolicyService) { super(operations, membership, roles); }
  @Get() async list(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.operations.expenses(await this.artistId(op.id, req, h)); }
  @Post() async create(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.createExpense(artistId, this.parse(expenseCreateSchema, body), op.email, op.id); }
  @Patch(":id") async patch(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.patchExpense(artistId, id, this.parse(expensePatchSchema, body), op.email, op.id); }
}

@Controller("settlements") @UseGuards(SessionAuthGuard)
export class SettlementsController extends ArtistController {
  constructor(operations: OperationsService, membership: MembershipService, roles: RolePolicyService, @Optional() private readonly analytics?: AnalyticsService) { super(operations, membership, roles); }
  @Get() async list(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.operations.settlements(await this.artistId(op.id, req, h)); }
  @Post() async create(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.createSettlement(artistId, this.parse(settlementCreateSchema, body), op.email, op.id); }
  @Patch(":id") async patch(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.patchSettlement(artistId, id, this.parse(settlementPatchSchema, body), op.email, op.id); }
  @Post(":id/merch") @HttpCode(200) async applyMerch(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.mutable(op, req, h); return this.operations.patchSettlement(artistId, id, {}, op.email, op.id, { applyMerch: true }); }
  @Post(":id/finalize")
  async finalize(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string, @Body() body?: unknown) {
    const artistId = await this.artistId(op.id, req, h);
    await this.roles.assertOwner(op.id, artistId);
    const input = this.parse(z.object({ expectedUpdatedAt: z.iso.datetime({ offset: true }).optional() }).strict(), body);
    const settled = await this.operations.finalizeSettlement(artistId, id, op.email, op.id, input.expectedUpdatedAt);
    // Only the sign of the net is recorded, never the amount.
    this.analytics?.captureFor(op, artistId, "show_settled", { status: "finalized", outcome: analyticsNetOutcome(settled.netMinor) });
    return settled;
  }
}

@Controller("ledger") @UseGuards(SessionAuthGuard)
export class LedgerController extends ArtistController {
  constructor(operations: OperationsService, membership: MembershipService, roles: RolePolicyService, private readonly ledger: LedgerService) { super(operations, membership, roles); }

  @Get("currencies")
  async currencies(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.ledger.currencies(await this.artistId(op.id, req, h));
  }

  @Get("members")
  async summary(@Query() query: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    return this.ledger.summary(artistId, this.parse(ledgerQuery, query).currency);
  }

  @Get("members/:bandMemberId")
  async detail(@Param("bandMemberId") id: string, @Query() query: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    return this.ledger.detail(artistId, id, this.parse(ledgerQuery, query).currency);
  }

  @Post("entries")
  async create(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.mutable(op, req, h);
    return this.ledger.create(artistId, this.parse(ledgerEntry, body), op);
  }

  @Delete("entries/:id")
  async remove(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.ledger.remove(await this.mutable(op, req, h), id, op);
  }

  @Get("export.csv")
  async export(@Query() query: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply, @Headers("x-artist-id") h?: string) {
    const { currency, artistId: linkedArtistId } = this.parse(ledgerQuery.extend({ artistId: z.string().trim().min(1).optional() }), query);
    const artistId = await this.membership.resolveArtistId(op.id, req.storyboardSession ?? null, h, linkedArtistId);
    const csv = await this.ledger.csv(artistId, currency);
    reply.headers({
      "cache-control": "no-store",
      "access-control-expose-headers": "content-disposition",
      "content-disposition": `attachment; filename="ledger-${ledgerDate(new Date())}.csv"`
    });
    reply.type("text/csv; charset=utf-8");
    return csv;
  }
}

@Controller("merch") @UseGuards(SessionAuthGuard)
export class MerchController extends ArtistController<MerchService> {
  constructor(merch: MerchService, membership: MembershipService, roles: RolePolicyService) { super(merch, membership, roles); }

  @Get("items") async items(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.items(await this.artistId(op.id, req, h));
  }
  @Get("low-stock") async lowStock(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.lowStockItems(await this.artistId(op.id, req, h));
  }
  @Post("items") async create(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.createItem(await this.mutable(op, req, h), this.parse(merchItemCreate, body), op);
  }
  @Patch("items/:id") async patch(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.patchItem(await this.mutable(op, req, h), id, this.parse(merchItemPatch, body), op);
  }
  @Get("sales") async sales(@Query("eventId") eventId: string | undefined, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.sales(await this.artistId(op.id, req, h), eventId === undefined ? undefined : this.parse(z.string().min(1), eventId));
  }
  @Post("sales") async record(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.recordSale(await this.mutable(op, req, h), this.parse(merchSaleCreate, body), op);
  }
  @Delete("sales/:id") async undo(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.undoSale(await this.mutable(op, req, h), id, op);
  }
  @Get("summary") async summary(@Query("eventId") eventId: string | undefined, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.summary(await this.artistId(op.id, req, h), eventId === undefined ? undefined : this.parse(z.string().min(1), eventId));
  }
}

@Controller("fans") @UseGuards(SessionAuthGuard)
export class FansController extends ArtistController<FansService> {
  constructor(fans: FansService, membership: MembershipService, roles: RolePolicyService) { super(fans, membership, roles); }

  @Get() @Header("Cache-Control", "no-store")
  async list(@Query() query: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.list(await this.artistId(op.id, req, h), this.parse(fanList, query));
  }
  @Post() async create(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.create(await this.mutable(op, req, h), this.parse(fanCreate, body), op);
  }
  @Post("import") async import(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.import(await this.mutable(op, req, h), this.parse(fanImport, body), op);
  }
  @Patch(":id") async patch(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.patch(await this.mutable(op, req, h), id, this.parse(fanPatch, body), op);
  }
  @Delete(":id") async remove(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.remove(await this.mutable(op, req, h), id, op);
  }
  @Get("export.csv") async exportCsv(@Query() query: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply, @Headers("x-artist-id") h?: string) {
    const csv = await this.operations.exportCsv(await this.artistId(op.id, req, h), this.parse(fanExport, query), op);
    reply.headers({
      "cache-control": "no-store",
      "content-disposition": `attachment; filename="fans-${new Date().toISOString().slice(0, 10)}.csv"`
    });
    reply.type("text/csv; charset=utf-8");
    return csv;
  }
  @Get("summary") @Header("Cache-Control", "no-store")
  async summary(@Query() query: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.summary(await this.artistId(op.id, req, h), this.parse(fanSummaryQuery, query).eventId);
  }
}

const assetKind = z.enum(BAND_ASSET_KINDS);
const assetTitle = z.string().trim().min(1).max(120).regex(/^[^\p{Cc}\p{Cs}]+$/u, "Use a valid file title.");
const assetUpload = z.object({ kind: assetKind, title: assetTitle, filename: z.string().min(1).max(500) }).strict();
const assetPatch = z.object({ kind: assetKind.optional(), title: assetTitle.optional() }).strict()
  .refine((input) => input.kind !== undefined || input.title !== undefined, "Provide a title or kind.");

@Controller("assets") @UseGuards(SessionAuthGuard)
export class BandAssetsController extends ArtistController<BandAssetsService> {
  constructor(assets: BandAssetsService, membership: MembershipService, roles: RolePolicyService) { super(assets, membership, roles); }

  @Post() async upload(@Query() query: unknown, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.mutable(op, req, h);
    return this.operations.upload(artistId, this.parse(assetUpload, query), body, req.headers["content-type"], op);
  }
  @Get() @Header("Cache-Control", "private, no-store")
  async list(@Query() query: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.list(await this.artistId(op.id, req, h), this.parse(z.object({ kind: assetKind.optional() }), query).kind);
  }
  @Get(":id/download") async download(@Param("id") id: string, @Query("inline") inline: string | undefined, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Res() reply: FastifyReply, @Headers("x-artist-id") h?: string) {
    const file = await this.operations.download(await this.artistId(op.id, req, h), id, inline === "1");
    reply.headers(file.headers).send(file.stream);
  }
  @Patch(":id") async patch(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.patch(await this.mutable(op, req, h), id, this.parse(assetPatch, body), op);
  }
  @Delete(":id") async remove(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.operations.remove(await this.mutable(op, req, h), id, op);
  }
}
