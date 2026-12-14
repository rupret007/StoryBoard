import pg from "pg";

/**
 * Per-client node-postgres type parsers. OID 1114 (timestamp without time zone)
 * is read as the UTC instant it stores. Other OIDs use the default parser.
 * Does not change the process-wide `pg.types` parsers.
 */
export function pgUtcTimestampTypes(types = pg.types) {
  return {
    getTypeParser(oid, format) {
      if (oid === 1114 && (format === undefined || format === "text")) {
        return parseTimestampWithoutZoneAsUtc;
      }
      return types.getTypeParser(oid, format);
    }
  };
}

function parseTimestampWithoutZoneAsUtc(value) {
  return new Date(value.replace(" ", "T") + (/(Z|[+-]\d{2}(:?\d{2})?)$/.test(value) ? "" : "Z"));
}
