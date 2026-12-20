import {
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  Post,
  Query,
  Req,
  Res,
  UseGuards
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { ArtistDeletionService } from "./artist-deletion.service";
import { ArtistExportService } from "./artist-export.service";
import { ArtistsService } from "./artists.service";

@Controller("artists")
@UseGuards(SessionAuthGuard)
export class ArtistsController {
  constructor(
    private readonly artists: ArtistsService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly artistExport: ArtistExportService,
    private readonly deletion: ArtistDeletionService
  ) {}

  private artistId(operator: RequestOperator, req: FastifyRequest, header?: string, queryArtistId?: string) {
    return this.membership.resolveArtistId(
      operator.id,
      req.storyboardSession ?? null,
      header,
      queryArtistId
    );
  }

  @Get("default")
  async defaultArtist(@CurrentOperator() operator: RequestOperator, @Headers("x-artist-id") header?: string) {
    const artist = await this.artists.findDefaultArtist();
    // A missing default band answers like a band the operator does not belong to.
    if (!artist || (header?.trim() && header.trim() !== artist.id)) throw new ForbiddenException("Not a member of this artist");
    await this.membership.resolveArtistId(operator.id, null, artist.id);
    return artist;
  }

  @Get("export.zip")
  async exportZip(
    @Query("artistId") queryArtistId: string | undefined,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.artistId(operator, req, header, queryArtistId);
    await this.roles.assertOwner(operator.id, artistId);
    const zip = await this.artistExport.exportZip(artistId, operator);
    reply.headers({
      "cache-control": "no-store",
      "content-disposition": `attachment; filename="band-${artistId}-export.zip"`
    });
    reply.type("application/zip");
    return zip;
  }

  @Get("deletion")
  @Header("Cache-Control", "no-store")
  async deletionStatus(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.artistId(operator, req, header);
    await this.roles.assertOwner(operator.id, artistId);
    return this.deletion.status(artistId);
  }

  @Post("deletion")
  async requestDeletion(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.artistId(operator, req, header);
    await this.roles.assertOwner(operator.id, artistId);
    return this.deletion.request(artistId, operator);
  }

  @Post("deletion/cancel")
  async cancelDeletion(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.artistId(operator, req, header);
    await this.roles.assertOwner(operator.id, artistId);
    return this.deletion.cancel(artistId, operator);
  }
}
