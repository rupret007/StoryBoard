// Defense in depth for browser tests, even if the shared dev-session check regresses.
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (["api.openai.com", "api.anthropic.com"].includes(url.hostname)) {
    throw new Error("Provider network access disabled in browser tests");
  }
  return originalFetch(input, options);
};
