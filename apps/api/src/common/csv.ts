export function csvCell(value: string | null): string {
  const text = value ?? "";
  const safe = /^[\t\r]|^\s*[-=+@]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function csvTable(headers: string[], rows: Array<Array<string | null>>): string {
  return [headers.map((header) => csvCell(header)).join(","), ...rows.map((row) => row.map(csvCell).join(",")), ""].join("\r\n");
}

/** Parse comma-separated records, including quoted commas, newlines and escaped quotes. */
export function parseCsv(source: string): string[][] {
  const text = source.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let state: "plain" | "quoted" | "closed" = "plain";

  function finishField() {
    row.push(field);
    field = "";
    state = "plain";
  }
  function finishRow() {
    finishField();
    if (row.some((value) => value.trim())) rows.push(row);
    row = [];
  }

  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    if (state === "quoted") {
      if (char !== '"') {
        field += char;
      } else if (text.charAt(i + 1) === '"') {
        field += '"';
        i++;
      } else {
        state = "closed";
      }
      continue;
    }
    if (char === ",") {
      finishField();
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && text.charAt(i + 1) === "\n") i++;
      finishRow();
    } else if (char === '"' && state === "plain" && !field) {
      state = "quoted";
    } else if (char === '"' || state === "closed") {
      throw new Error(`Unexpected character near quotes in CSV record ${rows.length + 1}.`);
    } else {
      field += char;
    }
  }
  if (state === "quoted") throw new Error(`Unclosed quoted field in CSV record ${rows.length + 1}.`);
  finishRow();
  return rows;
}

export function csvHeaderKey(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function csvObjects(source: string): { headers: string[]; rows: Record<string, string>[] } {
  const [header, ...records] = parseCsv(source);
  if (!header?.length) throw new Error("Include a header row and at least one data row.");
  if (records.some((row) => row.slice(header.length).some((value) => value.trim()))) {
    throw new Error("A CSV record has values beyond the header columns. Check for unquoted commas or add column headers.");
  }
  return {
    headers: header,
    rows: records.map((record) => Object.fromEntries(header.map((label, index) => [label, record[index] ?? ""])))
  };
}

export function csvColumnIndex(headers: string[], aliases: readonly string[]): number {
  const keys = headers.map(csvHeaderKey);
  for (const alias of aliases) {
    const index = keys.indexOf(csvHeaderKey(alias));
    if (index >= 0) return index;
  }
  return -1;
}
