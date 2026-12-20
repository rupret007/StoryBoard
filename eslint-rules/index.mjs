import path from "node:path";
import baseline from "./palette.json" with { type: "json" };

const root = path.resolve(import.meta.dirname, "..");
const palette = /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3})\b|\b(?:text|bg|border(?:-[xytrblse])?|ring(?:-offset)?|outline|shadow|divide|from|via|to|fill|stroke|accent|caret|decoration|placeholder)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+\b/gi;
const sdk = /^(?:openai|googleapis|stripe|@anthropic-ai\/sdk|resend|nodemailer)(?:\/|$)/;
const legacyProviders = new Map([
  ["auth/auth.service.ts", "googleapis"],
  ...["advisor/booking-advisor", "booking/booking-replies", "social/social-caption", "manager/manager", "manager-today/manager-digest"]
    .map(name => [name + ".service.ts", "openai"])
]);
const gates = new Set([
  "approvals/approvals.service.ts", "booking-agent/booking-agent.service.ts",
  "social/social-publisher.ts", "social/social-execution.service.ts",
  "manager/social-inbox.service.ts", "system-mail/system-mail.service.ts",
  "memberships/invites.service.ts", "integrations/adapters/gmail/real-gmail.adapter.ts"
]);

function rule(message, visitors) {
  return {
    meta: { type: "problem", schema: [] },
    create(context) {
      const file = path.relative(root, context.filename).split(path.sep).join("/");
      return visitors(file.replace(/^apps\/api\/src\//, ""), (node, detail = "") =>
        context.report({ node, message: message + detail }));
    }
  };
}

export default { rules: {
  "no-raw-palette": rule("Use a DESIGN.md semantic token instead of ", (file, report) => {
    const remaining = { ...baseline[file] };
    function inspect(node) {
      const value = node.type === "TemplateElement" ? node.value.cooked : node.value;
      if (typeof value !== "string") return;
      for (const [color] of value.matchAll(palette)) {
        if (remaining[color] > 0) remaining[color]--;
        else report(node, color);
      }
    }
    return { Literal: inspect, TemplateElement: inspect, JSXText: inspect };
  }),
  "no-provider-sdk-in-domain": rule("Use a provider adapter for ", (file, report) => {
    if (/(^|\/)(adapters?|integrations?|providers?)\//.test(file)) return {};
    function inspect(node) {
      const source = node.source ?? node.arguments?.[0];
      const name = source?.value;
      if (typeof name === "string" && sdk.test(name) && name.split("/")[0] !== legacyProviders.get(file))
        report(source, name);
    }
    return { ImportDeclaration: inspect, ImportExpression: inspect, ExportNamedDeclaration: inspect,
      ExportAllDeclaration: inspect, "CallExpression[callee.name='require']": inspect };
  }),
  "drafts-stay-drafts": rule("Route delivery through Controlled Automation or an approved send gate.", (file, report) => {
    if (file.startsWith("automation/") || gates.has(file)) return {};
    return { CallExpression(node) {
      const { callee } = node;
      const name = callee.property?.name ?? callee.property?.value ?? callee.name;
      if (name === "send") {
        let target = callee.object;
        while (target?.type === "CallExpression") target = target.callee.object;
        if (target?.name === "reply" || (file === "observability/analytics.service.ts" && target?.type === "ThisExpression")) return;
      }
      if (/^(send|sendMail|sendEmail|sendMessage|sendSocialTarget|sendReply|publish|publishPost|postReply|autoSend|autoPost|deliver)$/.test(name)) report(node);
    } };
  })
} };
