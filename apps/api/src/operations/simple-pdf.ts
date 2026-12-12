import { createHash } from "node:crypto";
import { BadRequestException } from "@nestjs/common";

const PDF_LINE_WIDTH = 92;
const PDF_MAX_LINES = 58;

function escapePdfText(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

/** A small, single-page PDF writer: reviewed text must fit in full or be rejected. */
export function renderTextPdf(title: string, body: string): { bytes: Buffer; sha256: string } {
  const lines = [title, "", ...body.replaceAll("\r", "").split("\n")].flatMap((line) => {
    if (line.length <= PDF_LINE_WIDTH) return [line];
    const chunks: string[] = [];
    for (let offset = 0; offset < line.length; offset += PDF_LINE_WIDTH) chunks.push(line.slice(offset, offset + PDF_LINE_WIDTH));
    return chunks;
  });
  // Count the complete title, wrapped text, blank rows, and appended disclaimer
  // before returning bytes that callers can persist as an immutable snapshot.
  if (lines.length > PDF_MAX_LINES) {
    throw new BadRequestException(
      "This document is too long for a one-page PDF. Shorten the title or reviewed text, or remove extra blank lines, then try again. Keep all required terms and disclaimers."
    );
  }
  const commands = ["BT", "/F1 11 Tf", "54 750 Td", ...lines.flatMap((line, index) => index === 0 ? [`(${escapePdfText(line)}) Tj`] : ["0 -12 Td", `(${escapePdfText(line)}) Tj`]), "ET"].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${Buffer.byteLength(commands)} >>\nstream\n${commands}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
  ];
  let output = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(output)); output += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(output);
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n `).join("\n")}\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = Buffer.from(output);
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

const PDF_PAGE_LINES = 46;

function pdfSafeLine(value: string): string {
  let safe = "";
  for (const char of value.replaceAll("\r", "").replaceAll("\n", " ")) {
    const code = char.codePointAt(0) ?? 0;
    safe += code >= 32 && code <= 126 ? char : "?";
  }
  return safe;
}

function wrapPdfLines(lines: string[]): string[] {
  return lines.flatMap((line) => {
    const safe = pdfSafeLine(line);
    if (safe.length <= PDF_LINE_WIDTH) return [safe];
    const chunks: string[] = [];
    for (let offset = 0; offset < safe.length; offset += PDF_LINE_WIDTH) chunks.push(safe.slice(offset, offset + PDF_LINE_WIDTH));
    return chunks;
  });
}

/** Multi-page text PDF. Kept separate from renderTextPdf so one-page snapshots stay byte-stable. */
export function renderMultipageTextPdf(lines: string[]): Buffer {
  const wrapped = wrapPdfLines(lines);
  const pages: string[][] = [];
  for (let offset = 0; offset < Math.max(wrapped.length, 1); offset += PDF_PAGE_LINES) {
    pages.push(wrapped.slice(offset, offset + PDF_PAGE_LINES));
  }
  if (!pages[0]?.length) pages[0] = [""];
  const fontId = 3 + pages.length * 2;
  const contents = pages.map((pageLines) => ["BT", "/F1 11 Tf", "54 750 Td", ...pageLines.flatMap((line, index) => index === 0 ? [`(${escapePdfText(line)}) Tj`] : ["0 -14 Td", `(${escapePdfText(line)}) Tj`]), "ET"].join("\n"));
  const pageIds = pages.map((_, index) => 3 + index * 2);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`
  ];
  contents.forEach((commands, index) => {
    const contentId = 4 + index * 2;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(commands)} >>\nstream\n${commands}\nendstream`);
  });
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  let output = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(output)); output += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(output);
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n `).join("\n")}\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(output);
}

/** Quoted ASCII filename only. Strips header breaks and quotes so the disposition cannot be split. */
export function pdfAttachmentDisposition(title: string): string {
  let cleaned = "";
  for (const char of title) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127 || char === "\"" || char === "\\") cleaned += " ";
    else if (code <= 126) cleaned += char;
  }
  const compact = cleaned.replace(/\s+/g, " ").trim().slice(0, 80);
  const filename = `${compact || "agreement"}.pdf`.replace(/\.pdf\.pdf$/i, ".pdf");
  return `attachment; filename="${filename}"`;
}
