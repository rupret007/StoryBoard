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

const PDF_PAGE_TOP = 750;
const PDF_PAGE_BOTTOM = 64;

export type PdfTextStyle = {
  text: string;
  bold?: boolean;
  size?: number;
  leading?: number;
  keepWithNext?: boolean;
};

type LaidOutLine = {
  text: string;
  bold: boolean;
  size: number;
  leading: number;
  keepWithNext: boolean;
};

/**
 * WinAnsi cannot draw typography or accents. Map the common ones to ASCII
 * before escaping so a buyer PDF never shows "?" in their place.
 * Newlines stay intact so callers can keep paragraph breaks.
 */
function toPdfAscii(value: string): string {
  const mapped = value
    .replaceAll("\u2014", "--")
    .replaceAll("\u2015", "--")
    .replaceAll("\u2013", "-")
    .replaceAll("\u2212", "-")
    .replaceAll("\u2010", "-")
    .replaceAll("\u2011", "-")
    .replaceAll("\u2018", "'")
    .replaceAll("\u2019", "'")
    .replaceAll("\u201A", "'")
    .replaceAll("\u201B", "'")
    .replaceAll("\u2032", "'")
    .replaceAll("\u201C", "\"")
    .replaceAll("\u201D", "\"")
    .replaceAll("\u201E", "\"")
    .replaceAll("\u201F", "\"")
    .replaceAll("\u00AB", "\"")
    .replaceAll("\u00BB", "\"")
    .replaceAll("\u2026", "...")
    .replaceAll("\u00A0", " ")
    .replaceAll("\u202F", " ")
    .replaceAll("\u2007", " ")
    .replaceAll("\u2009", " ")
    .replaceAll("\u200B", "")
    .replaceAll("\uFEFF", "")
    .replaceAll("\u2022", "-")
    .replaceAll("\u00B7", "-")
    .replaceAll("\u00DF", "ss")
    .replaceAll("\u00E6", "ae")
    .replaceAll("\u00C6", "AE")
    .replaceAll("\u0153", "oe")
    .replaceAll("\u0152", "OE")
    .replaceAll("\u00F8", "o")
    .replaceAll("\u00D8", "O")
    .replaceAll("\u0142", "l")
    .replaceAll("\u0141", "L")
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
  let safe = "";
  for (const char of mapped) {
    if (char === "\n" || char === "\r") {
      safe += char;
      continue;
    }
    if (char === "\t") {
      safe += " ";
      continue;
    }
    const code = char.codePointAt(0) ?? 0;
    if (code >= 32 && code <= 126) safe += char;
  }
  return safe;
}

function wrapWidth(size: number): number {
  if (size >= 16) return 56;
  if (size >= 13) return 74;
  return PDF_LINE_WIDTH;
}

/** Wrap at word boundaries. An unbroken token is split only after it exceeds the width. */
function wrapWords(text: string, width: number): string[] {
  if (text.length <= width) return [text];
  const lines: string[] = [];
  let current = "";
  for (const word of text.split(" ")) {
    if (!word) {
      if (current.length > 0 && current.length + 1 <= width) current += " ";
      continue;
    }
    if (word.length > width) {
      if (current) {
        lines.push(current.trimEnd());
        current = "";
      }
      let rest = word;
      while (rest.length > width) {
        lines.push(rest.slice(0, width));
        rest = rest.slice(width);
      }
      current = rest;
      continue;
    }
    const next = current ? `${current} ${word}` : word;
    if (next.length <= width) current = next;
    else {
      if (current) lines.push(current.trimEnd());
      current = word;
    }
  }
  if (current) lines.push(current.trimEnd());
  else if (lines.length === 0) lines.push("");
  return lines;
}

function lineLeading(style: PdfTextStyle): number {
  if (style.leading !== undefined) return style.leading;
  const size = style.size ?? 11;
  if (size >= 16) return 24;
  if (style.bold) return 18;
  return 14;
}

function expandPdfLine(input: string | PdfTextStyle): LaidOutLine[] {
  const style: PdfTextStyle = typeof input === "string" ? { text: input } : input;
  const size = style.size ?? 11;
  const bold = style.bold === true;
  const leading = lineLeading({ ...style, size, bold });
  const paragraphs = toPdfAscii(style.text).replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  const laid: LaidOutLine[] = [];
  paragraphs.forEach((paragraph, paragraphIndex) => {
    const pieces = wrapWords(paragraph, wrapWidth(size));
    pieces.forEach((piece, pieceIndex) => {
      const lastOfInput = paragraphIndex === paragraphs.length - 1 && pieceIndex === pieces.length - 1;
      laid.push({
        text: piece,
        bold,
        size,
        leading: pieceIndex === 0 ? leading : Math.max(size + 3, 12),
        keepWithNext: style.keepWithNext === true && lastOfInput
      });
    });
  });
  return laid;
}

function paginatePdfLines(lines: LaidOutLine[]): LaidOutLine[][] {
  const pages: LaidOutLine[][] = [];
  let page: LaidOutLine[] = [];
  let y = PDF_PAGE_TOP;
  for (const line of lines) {
    if (page.length > 0 && y - line.leading < PDF_PAGE_BOTTOM) {
      const last = page.at(-1);
      const carry = last?.keepWithNext && page.length > 1 ? page.pop() : undefined;
      pages.push(page);
      page = [];
      y = PDF_PAGE_TOP;
      if (carry) page.push(carry);
    }
    if (page.length > 0) y -= line.leading;
    page.push(line);
  }
  if (page.length === 0) page.push({ text: "", bold: false, size: 11, leading: 14, keepWithNext: false });
  pages.push(page);
  return pages;
}

function pageCommands(lines: LaidOutLine[], pageNumber: number, pageCount: number): string {
  const ops = ["BT"];
  lines.forEach((line, index) => {
    const font = line.bold ? "/F2" : "/F1";
    if (index === 0) {
      ops.push(`${font} ${line.size} Tf`, "54 750 Td");
    } else {
      ops.push(`${font} ${line.size} Tf`, `0 -${line.leading} Td`);
    }
    ops.push(`(${escapePdfText(line.text)}) Tj`);
  });
  ops.push("ET", "BT", "/F1 9 Tf", "54 36 Td", `(${escapePdfText(`Page ${pageNumber} of ${pageCount}`)}) Tj`, "ET");
  return ops.join("\n");
}

/** Multi-page text PDF. Kept separate from renderTextPdf so one-page snapshots stay byte-stable. */
export function renderMultipageTextPdf(lines: ReadonlyArray<string | PdfTextStyle>): Buffer {
  const laid = lines.flatMap((line) => expandPdfLine(line));
  const pages = paginatePdfLines(laid.length ? laid : [{ text: "", bold: false, size: 11, leading: 14, keepWithNext: false }]);
  const contents = pages.map((pageLines, index) => pageCommands(pageLines, index + 1, pages.length));
  const regularFontId = 3 + pages.length * 2;
  const boldFontId = regularFontId + 1;
  const pageIds = pages.map((_, index) => 3 + index * 2);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`
  ];
  contents.forEach((commands, index) => {
    const contentId = 4 + index * 2;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${regularFontId} 0 R /F2 ${boldFontId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(commands)} >>\nstream\n${commands}\nendstream`);
  });
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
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
