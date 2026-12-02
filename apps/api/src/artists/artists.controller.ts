import { Controller, ForbiddenException, Get, UseGuards } from "@nestjs/common";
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
  async defaultArtist(@CurrentOperator() operator: RequestOperator) {
    const artist = await this.artists.findDefaultArtist();
    // A missing default band answers like a band the operator does not belong to.
    if (!artist) throw new ForbiddenException("Not a member of this artist");
    await this.membership.assertMembership(operator.id, artist.id);
    return artist;
  }
}
