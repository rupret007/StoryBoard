/**
 * A non-secret Sentry release name shared with the API. Blank values are
 * omitted. Spaces, control characters, URLs, embedded `user:pass@`
 * credentials, `/` paths, `..` traversal, and bidi or zero-width characters
 * are omitted so a mistaken env var never blocks the page and never tags an
 * event. `package@version` and a git SHA stay valid.
 */
export { sentryReleaseName } from "@storyboard/shared";
