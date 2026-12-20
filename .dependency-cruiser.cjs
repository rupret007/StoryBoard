const api = "^apps/api/src/";
function sendBoundary(name, targets, gates) {
  return {
    name, severity: "error",
    from: { path: api, pathNot: api + "(automation/|(" + gates + ")\\.ts$)" },
    to: { path: api + "(" + targets + ")\\.ts$" }
  };
}

module.exports = {
  forbidden: [
    { name: "web-no-api", severity: "error", from: { path: "^apps/web/" }, to: { path: "^apps/api/" } },
    { name: "public-no-session", severity: "error", from: { path: "^apps/web/src/app/\\(public\\)/" },
      to: { path: "(^|/)api-server(\\.[jt]s)?$" } },
    sendBoundary("send-adapters-only-at-gates", "social/(social-adapters|social-publisher)",
      "approvals/approvals\\.service|social/(social-publisher|social-execution\\.service)"),
    sendBoundary("social-reply-gate", "automation/social-reply-sender", "manager/social-inbox\\.service"),
    sendBoundary("system-mail-gate", "system-mail/(http|mock)-system-mail\\.adapter", "system-mail/system-mail\\.service"),
    sendBoundary("gmail-registry", "integrations/adapters/gmail/real-gmail\\.adapter",
      "integrations/(build-registry|adapter-registry\\.resolver)"),
    sendBoundary("mock-registry", "integrations/adapters/mock/mock-adapters",
      "integrations/build-registry|booking-agent/(agent-send-gate|booking-agent\\.(service|module))")
  ],
  options: {
    tsConfig: { fileName: "apps/web/tsconfig.json" },
    tsPreCompilationDeps: true,
    exclude: { path: "(^|/)(node_modules|dist|generated|coverage|\\.next|e2e-artifacts|test-results|playwright-report)/" }
  }
};
