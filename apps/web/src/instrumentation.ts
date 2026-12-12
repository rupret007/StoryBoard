import type { Instrumentation } from "next";

export const onRequestError: Instrumentation.onRequestError = async (...args) => {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN?.trim();
    if (!dsn) return;
    const { reportRequestError } = await import("./lib/observability/server");
    await reportRequestError(dsn, args);
  }
};
