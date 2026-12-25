import { BadRequestException } from "@nestjs/common";
import { z } from "zod";
import { csvCell } from "../common/csv";
import { maskEmail } from "../audit/mask-email";
import type { Prisma } from "../generated/prisma/client";
import { projectAuditEventForRead, type AuditEventForRead } from "./audit-event-projection";

export const AUDIT_EXPORT_LIMIT = 10_000;

const isoDay = z.iso.date();
// Zod 4.6 requires seconds on offset timestamps. Keep the older minute form
// that audit export already accepted, such as 2030-06-02T00:00Z.
const isoInstant = z.union([
  z.iso.datetime({ offset: true }),
  z.iso.datetime({ offset: true, precision: -1 })
]);

function filterDate(input: unknown, name: "from" | "to"): Date | undefined {
  if (input === undefined) return undefined;
  const day = isoDay.safeParse(input);
  if (day.success) {
    return new Date(`${day.data}T${name === "from" ? "00:00:00.000" : "23:59:59.999"}Z`);
  }
  const instant = isoInstant.safeParse(input);
  if (!instant.success) throw new BadRequestException(`${name} must be an ISO date or timestamp with a timezone`);
  return new Date(instant.data);
}

export function auditExportFilters(query: { format?: string; from?: string; to?: string }) {
  const format = query.format ?? "csv";
  if (format !== "csv" && format !== "json") throw new BadRequestException("format must be csv or json");
  const from = filterDate(query.from, "from");
  const to = filterDate(query.to, "to");
  if (from && to && from > to) throw new BadRequestException("From date must be on or before To date");
  return { format, from, to };
}

const exportEmail = /(?:"(?:[^"\\\r\n]|\\.)*"|[^\s<>"(),;:@]+)@([\p{L}\p{M}\p{N}.-]+|\[[^\]\s]+\])/giu;
const phone = /(?:\+\s*\(?|\()?\p{Nd}(?:[\p{Zs}\t()./_\u2010-\u2015-]*\p{Nd}){6,}\)?(?:[ \t]*(?:ext\.?|x|#|;ext=)[ \t]*\p{Nd}+)?/giu;
const secretField = /token|secret|password|authorization|apikey|accesskey|cookie/;

function maskContact(text: string): string {
  return maskEmail(text, exportEmail).replace(phone, (match) => {
    if (isoDay.safeParse(match).success) return match;
    const closesWrapper = match.endsWith(")") && match.split(")").length > match.split("(").length;
    return closesWrapper ? "•••)" : "•••";
  });
}

function redactMetadata(value: Prisma.JsonValue): Prisma.JsonValue {
  if (typeof value === "string") return maskContact(value);
  if (typeof value === "number" && Number.isInteger(value) && value >= 1_000_000 && value < 1e15) return "•••";
  if (Array.isArray(value)) return value.map(redactMetadata);
  if (!value || typeof value !== "object") return value;

  const entries = new Map<string, Prisma.JsonValue>();
  for (const [key, child] of Object.entries(value)) {
    const masked = maskContact(key);
    // Multiple contact keys can mask to the same text. Keep each entry.
    let unique = masked;
    for (let i = 2; entries.has(unique); i++) unique = `${masked} (${i})`;
    entries.set(unique, secretField.test(key.toLowerCase().replace(/[^a-z0-9]/g, ""))
      ? "[redacted]" : redactMetadata(child ?? null));
  }
  return Object.fromEntries(entries);
}

export function projectAuditEventForExport(event: AuditEventForRead): AuditEventForRead {
  const row = projectAuditEventForRead(event);
  return {
    ...row,
    actorLabel: row.actorLabel === null ? null : maskContact(row.actorLabel),
    metadata: redactMetadata(row.metadata)
  };
}

const csvColumns = [
  "id", "artistId", "createdAt", "severity", "aggregateType", "aggregateId", "action", "actorLabel", "actorOperatorId", "metadata"
] as const;

export function auditExportCsv(events: AuditEventForRead[]): string {
  const rows = events.map((event) => {
    const row = { ...event, createdAt: event.createdAt.toISOString(), metadata: JSON.stringify(event.metadata) };
    return csvColumns.map((column) => csvCell(row[column])).join(",");
  });
  return [csvColumns.join(","), ...rows, ""].join("\r\n");
}
