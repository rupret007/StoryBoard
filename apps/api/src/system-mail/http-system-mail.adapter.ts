import type { SystemMailAdapter, SystemMailEnvelope } from "./system-mail.types";

export class SystemMailHttpError extends Error {
  constructor(readonly statusCode: number | null, message: string) {
    super(message);
    this.name = "SystemMailHttpError";
  }
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Plain fetch delivery to a transactional email API. The bearer token is only
 * placed in the Authorization header and is never logged or put in errors.
 */
export class HttpSystemMailAdapter implements SystemMailAdapter {
  readonly kind = "http" as const;

  constructor(
    private readonly options: { url: string; token: string; timeoutMs?: number },
    private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init)
  ) {}

  async send(envelope: SystemMailEnvelope) {
    let response: Response;
    try {
      response = await this.fetchImpl(this.options.url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
        headers: { "content-type": "application/json", authorization: `Bearer ${this.options.token}` },
        body: JSON.stringify(envelope)
      });
    } catch {
      throw new SystemMailHttpError(null, "System mail provider was unreachable");
    }
    if (!response.ok) throw new SystemMailHttpError(response.status, `System mail provider returned ${response.status}`);
    let providerMessageId: string | undefined;
    try {
      const body = await response.json() as { id?: unknown };
      if (typeof body?.id === "string") providerMessageId = body.id.slice(0, 200);
    } catch { /* an empty success body is fine */ }
    return providerMessageId ? { providerMessageId } : {};
  }
}
