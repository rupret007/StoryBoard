import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { checkSendingHealth } from "./sending-health";

type Health = Awaited<ReturnType<typeof checkSendingHealth>>;
const freshnessMs = 24 * 60 * 60 * 1_000;

@Injectable()
export class SendingHealthService {
  private readonly latest = new Map<string, Health>();

  constructor(private readonly config: ConfigService) {}

  complianceConfig() {
    return {
      mailto: this.config.get<string>("BOOKING_UNSUBSCRIBE_MAILTO"),
      url: this.config.get<string>("BOOKING_UNSUBSCRIBE_URL"),
      postalAddress: this.config.get<string>("BOOKING_POSTAL_ADDRESS")
    };
  }

  async refresh(artistId: string, options?: Parameters<typeof checkSendingHealth>[1]) {
    const config = this.complianceConfig();
    const result = await checkSendingHealth({
      ...config,
      domain: this.config.get<string>("BOOKING_SENDING_DOMAIN"),
      selector: this.config.get<string>("BOOKING_SENDING_DKIM_SELECTOR"),
      ip: this.config.get<string>("BOOKING_SENDING_IP")
    }, options);
    this.latest.set(artistId, result);
    return { ...result, postalAddress: config.postalAddress?.trim() || undefined };
  }

  isReady(artistId: string) {
    const result = this.latest.get(artistId);
    if (!result?.ready) return false;
    const age = Date.now() - Date.parse(result.checkedAt);
    return age >= 0 && age <= freshnessMs;
  }
}
