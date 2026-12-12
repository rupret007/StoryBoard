// The API resolves modules the CommonJS way, which ignores package `exports`; Node still loads this subpath at runtime.
declare module "@sentry/core/server" {
  export { ServerRuntimeClient, nodeStackLineParser } from "@sentry/core/build/types/server";
  export type { ServerRuntimeClientOptions } from "@sentry/core/build/types/server";
}
