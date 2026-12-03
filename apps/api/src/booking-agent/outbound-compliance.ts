import { z } from "zod";

export type ComplianceConfig = { mailto?: string | undefined; url?: string | undefined; postalAddress?: string | undefined };

export function unsubscribeLinks({ mailto, url }: ComplianceConfig) {
  const email = mailto?.trim().replace(/^mailto:/i, "");
  const https = url?.trim();
  const parsed = https && !/[^!-~]|[<>]/.test(https) && /^https:\/\//i.test(https) ? URL.parse(https) : null;
  return {
    mailto: email && z.email().safeParse(email).success ? `mailto:${email}` : undefined,
    url: parsed && !parsed.username && !parsed.password ? parsed.href : undefined
  };
}

export const optOutSentence = "Reply 'unsubscribe' and we won't contact you again.";
const postalLine = "Postal address: ";

export function withComplianceHooks<T extends { subject: string; body: string; headers?: Record<string, string> }>(
  message: T, config: ComplianceConfig = {}
): T & { complianceComplete: boolean; headers?: Record<string, string> } {
  const { mailto, url } = unsubscribeLinks(config);
  const address = config.postalAddress?.trim().replace(/\s+/g, " ");
  const links = [mailto, url].filter(Boolean).map((link) => `<${link}>`);
  const complianceComplete = Boolean(address && links.length);
  if (!address && !links.length) return { ...message, complianceComplete };

  const footer = address ? `${optOutSentence}\n${postalLine}${address}` : optOutSentence;
  const text = message.body.trimEnd();
  const headers = Object.fromEntries(Object.entries(message.headers ?? {}).filter(([key]) =>
    !/^list-unsubscribe(?:-post)?$/i.test(key)
  ));
  if (links.length) headers["List-Unsubscribe"] = links.join(", ");
  if (url) headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  return {
    ...message,
    body: text.endsWith(footer) ? message.body : `${text}\n\n${footer}`,
    ...(Object.keys(headers).length || message.headers ? { headers } : {}),
    complianceComplete
  };
}
