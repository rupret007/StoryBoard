// Pattern adapted from AgentSDR (MIT, Kandid) — reimplemented, no code copied. Source: sendErrors.ts.
export const MAX_SEND_ATTEMPTS = 3;

type Failure = {
  cause?: unknown;
  code?: string;
  message?: string;
  status?: number;
  statusCode?: number;
  response?: { status?: number; data?: unknown };
};

export function classifySendFailure(err: unknown): { kind: "not_sent" | "mailbox" | "uncertain" } {
  const chain = new Set<Failure>();
  while (err && typeof err === "object" && !chain.has(err) && chain.size < 8) {
    const failure = err as Failure;
    chain.add(failure);
    err = failure.cause;
  }
  for (const { status, statusCode, response, message } of chain) {
    const httpStatus = response?.status ?? status ?? statusCode;
    if (typeof httpStatus !== "number" || !Number.isInteger(httpStatus) || httpStatus < 400 || httpStatus > 599) continue;
    let details = message ?? "";
    try {
      details += " " + (JSON.stringify(response?.data) ?? "");
    } catch {
      // The HTTP status still describes the outcome when response data is opaque.
    }
    const quota = /quota|rate.?limit/i.test(details);
    return { kind: httpStatus === 401 || (httpStatus === 403 && !quota) ? "mailbox" : "not_sent" };
  }
  if ([...chain].some(({ code }) => /^(EAI_AGAIN|ENOTFOUND|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH)$/.test(code ?? ""))) {
    return { kind: "not_sent" };
  }
  return { kind: "uncertain" };
}
