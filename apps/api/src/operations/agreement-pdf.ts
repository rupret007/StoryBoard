import { pdfAttachmentDisposition, renderMultipageTextPdf } from "./simple-pdf";

export type AgreementPdfSource = {
  title: string;
  status: string;
  renderedText: string;
  bandName: string;
  venueName: string | null;
  performanceDate: string | null;
  buyerName: string | null;
};

function line(value: string | null | undefined, fallback: string) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : fallback;
}

/** Builds a downloadable agreement PDF. It does not send, sign, or store a new snapshot. */
export function buildAgreementPdf(source: AgreementPdfSource): { bytes: Buffer; disposition: string } {
  const lines = [
    line(source.title, "Agreement"),
    "",
    `Band: ${line(source.bandName, "Not recorded")}`,
    `Venue: ${line(source.venueName, "Not recorded")}`,
    `Date: ${line(source.performanceDate, "Not recorded")}`,
    `Buyer: ${line(source.buyerName, "Not recorded")}`,
    `Status: ${line(source.status, "draft")}`,
    "",
    "Terms",
    line(source.renderedText, "No terms recorded.")
  ];
  return {
    bytes: renderMultipageTextPdf(lines),
    disposition: pdfAttachmentDisposition(source.title)
  };
}
