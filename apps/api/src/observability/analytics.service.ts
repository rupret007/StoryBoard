import { Global, Inject, Injectable, Module, Optional, type OnApplicationShutdown } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ANALYTICS_EVENTS, BAND_PROGRESS_EVENTS, buildAnalyticsEvent, type AnalyticsEventName, type AnalyticsProps } from "@storyboard/shared";
import { withDeadline } from "../common/shutdown";
import { PrismaService } from "../prisma/prisma.service";

export const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";
/** The seeded demo workspace; see docs/demo-workspace.md. */
const DEMO_WORKSPACE_SLUG = "demo-band";
const SHUTDOWN_TIMEOUT_MS = 3000;
/** How long shutdown waits for demo-band lookups that are still running. */
const IN_FLIGHT_TIMEOUT_MS = 2000;

export type AnalyticsClient = {
  capture: (message: { distinctId: string; event: string; properties: Record<string, string | number | boolean> }) => void;
  shutdown: (timeoutMs?: number) => Promise<unknown> | unknown;
};
export type AnalyticsClientOptions = {
  host: string;
  flushAt: number;
  flushInterval: number;
  requestTimeout: number;
  disableGeoip: boolean;
};
export type AnalyticsClientFactory = (key: string, options: AnalyticsClientOptions) => AnalyticsClient;
export const ANALYTICS_CLIENT_FACTORY = Symbol("ANALYTICS_CLIENT_FACTORY");

export type AnalyticsActor = { id: string; devBypass?: boolean | undefined };

const posthogClient: AnalyticsClientFactory = (key, options) => {
  // Loaded only when a key is set.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PostHog } = require("posthog-node") as typeof import("posthog-node");
  return new PostHog(key, options);
};

/**
 * Server-side product analytics. Without POSTHOG_KEY there is no client, no
 * database lookup and no network. Capture is fire-and-forget: it never throws,
 * never makes a request wait, and never logs a payload. The only person data
 * sent is the internal operator id.
 */
@Injectable()
export class AnalyticsService implements OnApplicationShutdown {
  private readonly client: AnalyticsClient | null = null;
  private readonly demoBands = new Map<string, boolean>();
  private readonly inFlight = new Set<Promise<void>>();
  /** Set when shutdown starts: no new captures. */
  private stopping = false;
  /** Set when the client is being shut down: late lookups are dropped. */
  private closed = false;

  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
    @Optional() @Inject(ANALYTICS_CLIENT_FACTORY) factory?: AnalyticsClientFactory
  ) {
    const key = config.get<string>("POSTHOG_KEY")?.trim();
    if (!key) return;
    try {
      this.client = (factory ?? posthogClient)(key, {
        host: config.get<string>("POSTHOG_HOST")?.trim() || DEFAULT_POSTHOG_HOST,
        flushAt: 20,
        flushInterval: 10_000,
        requestTimeout: 5000,
        disableGeoip: true
      });
    } catch {
      this.client = null;
    }
  }

  /**
   * Records one catalog event for the operator or scheduled agent. `is_demo` is set from
   * the workspace and Dev login, and `band_id` from `artistId`.
   */
  captureFor<N extends AnalyticsEventName>(
    actor: AnalyticsActor,
    artistId: string | null,
    name: N,
    props: Omit<AnalyticsProps<N>, "is_demo" | "band_id">
  ): void {
    if (!this.client || this.stopping) return;
    const task: Promise<void> = this.send(actor, artistId, name, props)
      .catch(() => {})
      .finally(() => this.inFlight.delete(task));
    this.inFlight.add(task);
  }

  private async send(actor: AnalyticsActor, artistId: string | null, name: AnalyticsEventName, props: object) {
    const isDemo = actor.devBypass === true || (artistId ? await this.isDemoBand(artistId) : false);
    const built = buildAnalyticsEvent(name, {
      ...props,
      ...(artistId && ANALYTICS_EVENTS[name].band_id ? { band_id: artistId } : {}),
      is_demo: isDemo
    } as AnalyticsProps<AnalyticsEventName>);
    if (!built || this.closed) return;
    if (Object.hasOwn(BAND_PROGRESS_EVENTS, name)) {
      if (!artistId || built.properties.band_id !== artistId) return;
      // The composite key also handles two members saving at the same time.
      const claim = await this.prisma.client.bandProgressEvent.createMany({
        data: { artistId, event: name }, skipDuplicates: true
      });
      if (!claim.count || this.closed) return;
    }
    this.client?.capture({ distinctId: actor.id, event: built.event, properties: built.properties });
  }

  private async isDemoBand(artistId: string) {
    const known = this.demoBands.get(artistId);
    if (known !== undefined) return known;
    const artist = await this.prisma.client.artist.findUnique({ where: { id: artistId }, select: { slug: true } });
    const isDemo = artist?.slug === DEMO_WORKSPACE_SLUG;
    if (artist) this.demoBands.set(artistId, isDemo);
    return isDemo;
  }

  async onApplicationShutdown() {
    if (!this.client) return;
    this.stopping = true;
    try {
      await withDeadline(Promise.allSettled([...this.inFlight]), IN_FLIGHT_TIMEOUT_MS);
      this.closed = true;
      await this.client.shutdown(SHUTDOWN_TIMEOUT_MS);
    } catch {
      // Analytics must never hold up or break shutdown.
    }
  }
}

@Global()
@Module({
  providers: [AnalyticsService],
  exports: [AnalyticsService]
})
export class AnalyticsModule {}
