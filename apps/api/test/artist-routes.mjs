import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import ts from "typescript";

// Exact method and path. Never exempt a controller or a prefix.
export const publicOrPlatform = new Set([
  "GET /health", "GET /api/health", "GET /ready", "GET /meta",
  "POST /public/waitlist", "PATCH /public/waitlist/answers",
  "GET /admin/waitlist", "POST /admin/waitlist/cohorts", "GET /admin/waitlist.csv",
  // Platform admin only (PLATFORM_ADMIN_EMAIL); band labels, no payloads.
  "GET /admin/jobs",
  "GET /admin/bands",
  "PATCH /admin/bands/:artistId/kill-switches",
  "GET /auth/operator/google/start", "GET /auth/operator/google/callback",
  "GET /auth/dev/login", "GET /auth/me", "POST /auth/logout",
  "GET /onboarding/eligibility", "POST /onboarding/artist",
  // Invitees do not have a membership until they accept the email-bound token.
  "POST /memberships/invites/preview", "POST /memberships/invites/accept",
  // Operator-level (not band-level) email preferences, and the public one-click
  // unsubscribe whose opaque token is the credential. Neither reads band data.
  "GET /notification-preferences", "PATCH /notification-preferences",
  "GET /public/unsubscribe", "POST /public/unsubscribe",
  // Bearer links, provider callbacks and signed webhooks.
  "GET /calendar-feed/:token.ics", "GET /social/media/:id/public/:token",
  "GET /auth/google/callback", "GET /auth/meta/callback",
  "GET /auth/youtube-publish/callback", "GET /auth/tiktok/callback",
  "POST /integrations/stripe/webhook", "POST /billing/webhook", "POST /integrations/telegram/webhook",
  "POST /integrations/grokbot/callback"
]);

const verbs = new Set(["Get", "Post", "Patch", "Put", "Delete", "Options", "Head", "All", "Search"]);
const src = fileURLToPath(new URL("../src/", import.meta.url));
export function discoverRoutes(sources) {
  const classes = new Map();
  const controllers = [];
  for (const [file, source] of sources) {
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    assert.equal(tree.parseDiagnostics.length, 0, file);
    for (const statement of tree.statements.filter(ts.isImportDeclaration)) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) for (const spec of bindings.elements) {
        const original = spec.propertyName?.text;
        assert(!original || (!verbs.has(original) && original !== "Controller"), "Aliased route decorator");
      }
    }
    for (const node of tree.statements.filter(ts.isClassDeclaration)) {
      const name = node.name.text;
      assert(!classes.has(name), name);
      classes.set(name, node);
      const controller = decorators(node).find(([kind]) => kind === "Controller");
      if (controller) controllers.push([node, controller[1]]);
    }
  }

  function decorators(node) {
    return (ts.getDecorators(node) ?? []).map(({ expression }) => {
      const kind = expression.expression.getText();
      const path = expression.arguments[0];
      if (kind === "Controller" || verbs.has(kind)) {
        assert(!path || ts.isStringLiteral(path), `Handle dynamic route in ${node.getSourceFile().fileName}`);
      }
      return [kind, path?.text ?? ""];
    });
  }

  function resolves(node, method, seen = new Set()) {
    if (!node || seen.has(method)) return false;
    const member = node.members.find((m) => ts.isMethodDeclaration(m) && m.name.getText() === method);
    if (!member) {
      const base = node.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword);
      return resolves(classes.get(base?.types[0].expression.getText()), method, seen);
    }
    seen.add(method);
    function visit(child) {
      if (ts.isCallExpression(child) && ts.isPropertyAccessExpression(child.expression)) {
        const target = child.expression.expression.getText();
        const name = child.expression.name.text;
        if (target === "this.membership" && name === "resolveArtistId") {
          return node.members.some((m) => ts.isConstructorDeclaration(m) &&
            m.parameters.some((p) => p.name.getText() === "membership" && p.type?.getText() === "MembershipService"));
        }
        if (target === "this" && resolves(node, name, seen)) return true;
      }
      return ts.forEachChild(child, visit);
    }
    return Boolean(visit(member.body));
  }

  function handlers(node) {
    const methods = new Map();
    while (node) {
      for (const method of node.members.filter(ts.isMethodDeclaration)) {
        const name = method.name.getText();
        if (!methods.has(name)) methods.set(name, method);
      }
      const base = node.heritageClauses?.find(c => c.token === ts.SyntaxKind.ExtendsKeyword);
      if (!base) break;
      node = classes.get(base.types[0].expression.getText());
      assert(node, "Unresolved controller base");
    }
    return [...methods.values()];
  }

  return controllers.flatMap(([node, prefix]) =>
    handlers(node).flatMap((method) => {
      const annotations = decorators(method);
      for (const [kind] of annotations) {
        assert(verbs.has(kind) || ["Header", "HttpCode", "UseFilters", "UseGuards"].includes(kind), "Unknown route decorator " + kind);
      }
      const endpoints = annotations.filter(([kind]) => verbs.has(kind));
      assert(endpoints.length <= 1, "Multiple route decorators");
      return endpoints.map(([kind, suffix]) => {
        const path = "/" + [prefix, suffix].filter(Boolean).join("/");
        const verb = kind.toUpperCase();
        const key = verb + " " + path;
        return { key, verb, path, scoped: resolves(node, method.name.getText()), exempt: publicOrPlatform.has(key) };
      });
    })
  ).sort((a, b) => a.key.localeCompare(b.key));
}

export const routes = discoverRoutes(readdirSync(src, { recursive: true })
  .filter(file => file.endsWith(".ts") && !file.startsWith("generated/"))
  .map(file => [file, readFileSync(join(src, file), "utf8")])
  .filter(([file, source]) => file.endsWith(".controller.ts") || source.includes("@Controller")));
