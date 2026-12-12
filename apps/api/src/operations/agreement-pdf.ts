import { pdfAttachmentDisposition, renderMultipageTextPdf, type PdfTextStyle } from "./simple-pdf";

export type AgreementPdfSource = {
  title: string;
  status: string;
  renderedText: string;
  bandName: string;
  venueName: string | null;
  performanceDate: string | null;
  buyerName: string | null;
  legalDisclaimer?: string | null;
};

function line(value: string | null | undefined, fallback: string) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : fallback;
}

const SECTION_HEADING = /^(terms|cancellation terms)$/i;

function bodyLines(text: string): Array<string | PdfTextStyle> {
  return text.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n").map((part) => {
    if (!SECTION_HEADING.test(part.trim())) return part;
    return { text: part.trim(), bold: true, size: 13, leading: 18, keepWithNext: true };
  });
}

/** Builds a downloadable agreement PDF. It does not send, sign, or store a new snapshot. */
export function buildAgreementPdf(source: AgreementPdfSource): { bytes: Buffer; disposition: string } {
  const bandName = line(source.bandName, "Not recorded");
  const lines: Array<string | PdfTextStyle> = [
    { text: bandName, bold: true, size: 18, leading: 24 },
    line(source.title, "Agreement"),
    "",
    `Band: ${bandName}`,
    `Venue: ${line(source.venueName, "Not recorded")}`,
    `Date: ${line(source.performanceDate, "Not recorded")}`,
    `Buyer: ${line(source.buyerName, "Not recorded")}`,
    `Status: ${line(source.status, "draft")}`,
    "",
    { text: "Terms", bold: true, size: 13, leading: 18, keepWithNext: true },
    ...bodyLines(line(source.renderedText, "No terms recorded."))
  ];
  const disclaimer = source.legalDisclaimer?.trim();
  if (disclaimer) lines.push("", disclaimer);
  return {
    bytes: renderMultipageTextPdf(lines),
    disposition: pdfAttachmentDisposition(source.title)
  };
}
