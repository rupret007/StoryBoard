import { Resolver } from "node:dns/promises";
import { isIP } from "node:net";
import { spf, type SPFOptions } from "mailauth/lib/spf";
import { unsubscribeLinks, type ComplianceConfig } from "./outbound-compliance";

type SendingConfig = ComplianceConfig & { domain?: string | undefined; selector?: string | undefined; ip?: string | undefined };
type DnsResolver = NonNullable<SPFOptions["resolver"]>;
type Check = {
  id: "spf" | "dkim" | "dmarc" | "unsubscribe" | "postal_address" | "domain_configured";
  status: "pass" | "warn" | "fail" | "skipped";
  message: string;
  fix?: string;
};

function dnsResolver(): DnsResolver {
  const dns = new Resolver({ timeout: 2_000, tries: 2 });
  return (name, type) => dns.resolve(name, type) as ReturnType<DnsResolver>;
}

async function txt(resolver: DnsResolver, name: string, version: RegExp) {
  try {
    return (await resolver(name, "TXT")).map((row) => Array.isArray(row) ? row.join("") : row)
      .map((row) => row.trim()).filter((row) => version.test(row));
  } catch {
    return [];
  }
}

async function checkSpf(domain: string, resolver: DnsResolver, ip?: string): Promise<Check> {
  const id = "spf";
  const [record, ...extra] = await txt(resolver, domain, /^v=spf1(?:\s|$)/i);
  const fix = "Publish one SPF TXT record with a restricted all mechanism or a valid redirect.";
  if (!record || extra.length) return { id, status: "fail", message: "Exactly one SPF TXT record must be available.", fix };
  const terms = record.split(/\s+/).slice(1);
  if (terms.some((term) => /^(?:\+)?all$/i.test(term)) || !terms.length) {
    return { id, status: "fail", message: "SPF must restrict which servers can send.", fix };
  }
  if (terms.filter((term) => /^(?:[+?~-]?(?:a|mx|include|ptr|exists)(?=[:/]|$)|redirect=)/i.test(term)).length > 10) {
    return { id, status: "fail", message: "SPF exceeds the ten-lookup limit.", fix: "Reduce SPF DNS lookup mechanisms and redirects." };
  }
  if (!ip) return { id, status: "warn", message: "SPF record found. We can't verify your sending IP.",
    fix: "Set BOOKING_SENDING_IP to your mail server's egress IP." };
  const resolveSpf: DnsResolver = (name, type) =>
    type === "TXT" && name.toLowerCase() === domain ? Promise.resolve([[record]]) : resolver(name, type);
  const verdict = isIP(ip) ? await spf({
    ip, sender: `postmaster@${domain}`, resolver: resolveSpf, strict: true, maxResolveCount: 10, maxElapsedTime: 10_000
  }).then((result) => result.status.result, () => undefined) : undefined;
  return verdict === "pass" ? { id, status: "pass", message: "SPF authorizes the configured sending IP." } :
    { id, status: "fail", message: "SPF could not authorize the configured sending IP.",
      fix: "Check your sending IP, SPF mechanisms and included records against the ten-lookup limit." };
}

function policyValues(record: string) {
  return record.split(";").flatMap((part) => {
    const match = /^\s*p\s*=\s*(.*?)\s*$/i.exec(part);
    return match ? [match[1] ?? ""] : [];
  });
}

async function checkDkim(domain: string, resolver: DnsResolver, selector?: string): Promise<Check> {
  const id = "dkim";
  if (!selector || !dnsName.test(selector)) return { id, status: "fail", message: "A valid DKIM selector is required.",
    fix: "Set BOOKING_SENDING_DKIM_SELECTOR to the selector from your mail provider." };
  const records = await txt(resolver, `${selector}._domainkey.${domain}`, /^v\s*=\s*DKIM1\s*(?:;|$)/i);
  const values = records.length === 1 ? policyValues(records[0]!) : [];
  return values.length === 1 && values[0]
    ? { id, status: "pass", message: "A DKIM public key is published for the selector." }
    : { id, status: "fail", message: "A single DKIM record with an active public key is required.",
      fix: "Publish the DKIM TXT record provided by your mail provider." };
}

async function checkDmarc(domain: string, resolver: DnsResolver): Promise<Check> {
  const id = "dmarc";
  const records = await txt(resolver, `_dmarc.${domain}`, /^v\s*=\s*DMARC1\s*(?:;|$)/i);
  const values = records.length === 1 ? policyValues(records[0]!) : [];
  const policy = values.length === 1 ? values[0]?.toLowerCase() : undefined;
  const fix = "Publish a DMARC TXT record with p=quarantine or p=reject.";
  if (policy === "none") return { id, status: "warn", message: "DMARC is in monitoring mode.", fix };
  if (policy === "quarantine" || policy === "reject") return { id, status: "pass", message: "DMARC enforcement is configured." };
  return { id, status: "fail", message: "A single DMARC TXT record with a valid policy is required.", fix };
}

const dnsName = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;

export async function checkSendingHealth(config: SendingConfig, { resolver = dnsResolver() }: { resolver?: DnsResolver } = {}) {
  const domain = config.domain?.trim().toLowerCase().replace(/\.$/, "");
  const validDomain = domain && domain.length <= 253 && domain.includes(".") && dnsName.test(domain) && !isIP(domain);
  const checks: Check[] = validDomain ? [
    { id: "domain_configured", status: "pass", message: `Sending domain ${domain} is configured.` },
    ...await Promise.all([checkSpf(domain, resolver, config.ip?.trim()), checkDkim(domain, resolver, config.selector?.trim()),
      checkDmarc(domain, resolver)])
  ] : [
    { id: "domain_configured", status: "fail", message: "A valid sending domain is required.",
      fix: "Set BOOKING_SENDING_DOMAIN to the domain used to send booking email." },
    ...(["spf", "dkim", "dmarc"] as const).map((id): Check =>
      ({ id, status: "skipped", message: "Configure the sending domain first." }))
  ];
  const { mailto, url } = unsubscribeLinks(config);
  checks.push(mailto || url ? { id: "unsubscribe", status: "pass", message: "An opt-out link is configured." } :
    { id: "unsubscribe", status: "fail", message: "An opt-out link is required.",
      fix: "Set BOOKING_UNSUBSCRIBE_MAILTO or BOOKING_UNSUBSCRIBE_URL." });
  checks.push(config.postalAddress?.trim() ? { id: "postal_address", status: "pass", message: "A postal address is configured." } :
    { id: "postal_address", status: "fail", message: "A physical postal address is required.",
      fix: "Set BOOKING_POSTAL_ADDRESS to the sender's physical mailing address." });
  return {
    ready: checks.every(({ status }) => status !== "fail"),
    checks: checks.map(({ fix, ...check }) => ({ ...check, fix: fix ?? null })),
    checkedAt: new Date().toISOString()
  };
}
