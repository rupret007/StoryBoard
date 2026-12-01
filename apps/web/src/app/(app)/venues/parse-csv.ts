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
