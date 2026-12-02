export function parseFanLines(text: string) {
  const rows: ({ email: string; name?: string | undefined; city?: string | undefined } | null)[] = [];
  const lineNumbers = [];
  for (const [index, line] of text.split(/\r\n|\n|\r/).entries()) {
    if (!line.trim()) continue;
    const [email = "", name, city, ...extra] = line.split(",").map((field) => field.trim());
    rows.push(extra.length ? null : { email, name: name || undefined, city: city || undefined });
    lineNumbers.push(index + 1);
  }
  return { rows, lineNumbers };
}
