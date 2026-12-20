import { Controller, ForbiddenException, Get, Headers, UseGuards } from "@nestjs/common";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { ArtistsService } from "./artists.service";

@Controller("artists")
@UseGuards(SessionAuthGuard)
export class ArtistsController {
  constructor(
    private readonly artists: ArtistsService,
    private readonly membership: MembershipService
  ) {}

  @Get("default")
  async defaultArtist(@CurrentOperator() operator: RequestOperator, @Headers("x-artist-id") header?: string) {
    const artist = await this.artists.findDefaultArtist();
    // A missing default band answers like a band the operator does not belong to.
    if (!artist || (header?.trim() && header.trim() !== artist.id)) throw new ForbiddenException("Not a member of this artist");
    await this.membership.resolveArtistId(operator.id, null, artist.id);
    return artist;
  }
}
