/**
 * Ask Sentry for issues first seen in the deployed release. The auth token is
 * only ever placed in the request header: never in a URL, a log line, a thrown
 * message or the returned result.
 */
const SLUG = /^[A-Za-z0-9_.-]+$/;
const BAD_RELEASE = /[\s"'\\\u0000-\u001f\u007f]/;

export function buildSentryIssuesRequest({ baseUrl = "https://sentry.io", org, project, release, token }) {
  if (!SLUG.test(org ?? "") || !SLUG.test(project ?? "")) throw new Error("invalid SENTRY_ORG or SENTRY_PROJECT");
  if (!release || release.length > 200 || BAD_RELEASE.test(release)) throw new Error("invalid release name");
  let base;
  try {
    base = new URL(baseUrl);
  } catch {
    throw new Error("invalid SENTRY_BASE_URL");
  }
  // The token travels in a header, so only https is allowed.
  if (base.protocol !== "https:") throw new Error("invalid SENTRY_BASE_URL (https required)");
  const query = new URLSearchParams({ query: `is:unresolved firstRelease:"${release}"`, statsPeriod: "14d", limit: "25" });
  return {
    url: `${baseUrl.replace(/\/+$/, "")}/api/0/projects/${encodeURIComponent(org)}/${encodeURIComponent(project)}/issues/?${query}`,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }
  };
}

export function interpretSentryResponse(status, body) {
  // The error body is never echoed: it can carry account details.
  if (status !== 200) return { ok: false, error: `HTTP ${status}` };
  if (!Array.isArray(body)) return { ok: false, error: "unexpected response" };
  return {
    ok: true,
    issues: body.map(({ id, shortId, title, count, permalink }) => ({ id, shortId, title, count, permalink }))
  };
}

export async function runSentryCheck({ env, release, fetchImpl = fetch }) {
  const done = (status, line, issues = []) => ({ status, line: `sentry: ${line}`, issues });
  const token = env.SENTRY_AUTH_TOKEN;
  if (!token) return done("skipped", "skipped (no token)");
  // A token means the deploy wants the Sentry gate: missing settings fail closed.
  const missing = [!env.SENTRY_ORG && "SENTRY_ORG", !env.SENTRY_PROJECT && "SENTRY_PROJECT", !release && "a release (SMOKE_RELEASE or /api/health release)"].filter(Boolean);
  if (missing.length) return done("config", `config error (token set but missing ${missing.join(", ")})`);
  if (!SLUG.test(env.SENTRY_ORG) || !SLUG.test(env.SENTRY_PROJECT)) return done("config", "config error (invalid SENTRY_ORG or SENTRY_PROJECT)");
  if (release.length > 200 || BAD_RELEASE.test(release)) return done("config", "config error (invalid release name)");

  let request;
  try {
    request = buildSentryIssuesRequest({
      baseUrl: env.SENTRY_BASE_URL || undefined,
      org: env.SENTRY_ORG,
      project: env.SENTRY_PROJECT,
      release,
      token
    });
  } catch (error) {
    return done("config", `config error (${error.message})`);
  }

  let result;
  try {
    const response = await fetchImpl(request.url, {
      headers: request.headers,
      redirect: "error",
      signal: AbortSignal.timeout(20_000)
    });
    result = interpretSentryResponse(response.status, response.status === 200 ? await response.json() : null);
  } catch {
    // Transport errors can quote request details, so they are not forwarded.
    return done("error", "query failed (network)");
  }
  if (!result.ok) return done("error", `query failed (${result.error})`);
  const { issues } = result;
  return issues.length === 0
    ? done("pass", `0 new issues in ${release}`)
    : done("fail", `${issues.length} new issue(s) in ${release}`, issues);
}
