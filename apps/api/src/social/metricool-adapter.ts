import { metricoolCreateScheduledPostSchema } from "@storyboard/shared";

const PAID_API = "https://app.metricool.com/api";

/**
 * Skeleton for Metricool's paid REST API. Off unless METRICOOL_ENABLED=true.
 * The free path is the MCP handoff, which never calls this class.
 */
export class MetricoolAdapter {
  constructor(private readonly options: {
    enabled: boolean;
    token?: string | undefined;
    fetchImpl?: typeof fetch;
    baseUrl?: string;
  }) {}

  async createScheduledPost(body: unknown): Promise<
    | { enabled: false; sent: false; reason: string }
    | { enabled: true; sent: boolean; status: number; id: string | null }
  > {
    if (!this.options.enabled) {
      return { enabled: false, sent: false, reason: "Metricool paid API is off. Nothing was sent. Use the MCP handoff." };
    }
    const parsed = metricoolCreateScheduledPostSchema.parse(body);
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const response = await fetchImpl(`${this.options.baseUrl ?? PAID_API}/v2/scheduler/posts`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.options.token ?? ""}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(parsed),
      signal: AbortSignal.timeout(10_000)
    });
    const data = await response.json().catch(() => ({})) as { id?: unknown };
    return {
      enabled: true,
      sent: response.ok,
      status: response.status,
      id: typeof data.id === "string" || typeof data.id === "number" ? String(data.id) : null
    };
  }
}

export function metricoolAdapterFromEnv(env: {
  METRICOOL_ENABLED?: boolean | string | undefined;
  METRICOOL_TOKEN?: string | undefined;
}, fetchImpl?: typeof fetch): MetricoolAdapter {
  return new MetricoolAdapter({
    enabled: env.METRICOOL_ENABLED === true || env.METRICOOL_ENABLED === "true",
    ...(env.METRICOOL_TOKEN ? { token: env.METRICOOL_TOKEN } : {}),
    ...(fetchImpl ? { fetchImpl } : {})
  });
}
