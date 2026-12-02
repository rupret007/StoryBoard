export function csvCell(value: string | null): string {
  const text = value ?? "";
  const safe = /^[\t\r]|^\s*[-=+@]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}
