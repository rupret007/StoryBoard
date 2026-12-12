import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { renderMultipageTextPdf } = require("../dist/operations/simple-pdf.js");
const { buildAgreementPdf } = require("../dist/operations/agreement-pdf.js");

function pdfText(bytes) {
  return bytes.toString("latin1");
}

function shownLines(bytes) {
  return [...pdfText(bytes).matchAll(/\((?:\\.|[^\\)])*\) Tj/g)].map((match) => {
    return match[0].slice(1, -4).replaceAll("\\(", "(").replaceAll("\\)", ")").replaceAll("\\\\", "\\");
  });
}

function bodyLines(bytes) {
  return shownLines(bytes).filter((line) => !/^Page \d+ of \d+$/.test(line));
}

function contentStreams(bytes) {
  const text = pdfText(bytes);
  return [...text.matchAll(/\/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/g)].map((match) => ({
    length: Number(match[1]),
    body: match[2]
  }));
}

function assertValidPdf(bytes) {
  const text = pdfText(bytes);
  assert.ok(text.startsWith("%PDF-1.4\n"));
  assert.ok(text.endsWith("%%EOF\n"));
  const xrefAt = Number(text.match(/startxref\n(\d+)\n%%EOF\n$/)[1]);
  assert.equal(bytes.subarray(xrefAt, xrefAt + 4).toString("latin1"), "xref");
  const size = Number(text.slice(xrefAt).match(/^xref\n0 (\d+)\n/)[1]);
  assert.equal(Number(text.match(/trailer\n<< \/Size (\d+) \/Root 1 0 R >>/)[1]), size);
  const entries = text.slice(text.indexOf("0000000000 65535 f \n") + 20).split("\n").slice(0, size - 1);
  assert.equal(entries.length, size - 1);
  entries.forEach((entry, index) => {
    assert.match(entry, /^\d{10} 00000 n $/);
    const offset = Number(entry.slice(0, 10));
    assert.equal(bytes.subarray(offset, offset + `${index + 1} 0 obj\n`.length).toString("latin1"), `${index + 1} 0 obj\n`);
  });
  const streams = contentStreams(bytes);
  assert.ok(streams.length >= 1);
  for (const stream of streams) assert.equal(Buffer.byteLength(stream.body), stream.length);
  assert.match(text, /\/BaseFont \/Helvetica >>/);
  assert.match(text, /\/BaseFont \/Helvetica-Bold >>/);
}

test("multipage text keeps paragraph breaks and wraps on word boundaries", () => {
  const paragraphs = renderMultipageTextPdf(["Alpha line\n\nBeta line\r\nGamma line"]);
  assert.deepEqual(bodyLines(paragraphs), ["Alpha line", "", "Beta line", "Gamma line"]);
  assert.doesNotMatch(pdfText(paragraphs), /Alpha line Beta line/);

  const words = Array.from({ length: 40 }, (_, index) => `w${String(index).padStart(2, "0")}`);
  const sentence = words.join(" ");
  const wrapped = bodyLines(renderMultipageTextPdf([sentence]));
  assert.equal(wrapped.join(" "), sentence);
  assert.ok(wrapped.every((line) => line.length <= 92));
  assert.ok(wrapped.length > 1);

  const token = "Z".repeat(200);
  const chunks = bodyLines(renderMultipageTextPdf([token]));
  assert.equal(chunks.join(""), token);
  assert.deepEqual(chunks.map((line) => line.length), [92, 92, 16]);
});

test("typography and accents become ASCII with no question-mark garbage", () => {
  const pdf = buildAgreementPdf({
    title: "Cafe night",
    status: "draft",
    renderedText: "The fee is 500 — it’s “done”… café naïve\n\nCancellation Terms\nRain date is fine.",
    bandName: "Café del Sol",
    venueName: "L’Atelier",
    performanceDate: "2030-06-14",
    buyerName: "René",
    legalDisclaimer: "Template only — not legal advice."
  });
  const body = pdfText(pdf.bytes);
  assert.doesNotMatch(body, /\?/);
  assert.match(body, /The fee is 500 -- it's "done"\.\.\. cafe naive/);
  assert.match(body, /Cafe del Sol/);
  assert.match(body, /L'Atelier/);
  assert.match(body, /Rene/);
  assert.match(body, /Template only -- not legal advice/);
  assert.match(body, /\/F2 18 Tf/);
  assert.match(body, /\/F2 13 Tf/);
  assert.match(body, /\(Terms\) Tj/);
  assert.match(body, /\(Cancellation Terms\) Tj/);
  assert.match(body, /\/BaseFont \/Helvetica-Bold >>/);
  assertValidPdf(pdf.bytes);
});

test("page footers name every page and a heading is not stranded", () => {
  const lines = [
    ...Array.from({ length: 48 }, (_, index) => `Row ${index + 1}`),
    { text: "Cancellation Terms", bold: true, size: 13, leading: 18, keepWithNext: true },
    "Notice period applies."
  ];
  const bytes = renderMultipageTextPdf(lines);
  const text = pdfText(bytes);
  const streams = contentStreams(bytes);
  assert.equal(streams.length, 2);
  assert.match(streams[0].body, /\(Page 1 of 2\) Tj/);
  assert.match(streams[1].body, /\(Page 2 of 2\) Tj/);
  assert.match(streams[0].body, /\(Row 48\) Tj/);
  assert.doesNotMatch(streams[0].body, /Cancellation Terms/);
  assert.match(streams[1].body, /\(Cancellation Terms\) Tj/);
  assert.match(streams[1].body, /\(Notice period applies\.\) Tj/);
  assert.doesNotMatch(text, /Page 3 of/);
  assertValidPdf(bytes);
});

test("hostile PDF syntax stays inside text operators", () => {
  const hostile = "Balance (due) \\ now\nendstream\nendobj\ntrailer\n%%EOF\n1 0 obj\n(";
  const pdf = buildAgreementPdf({
    title: "Safe (copy)\r\nSet-Cookie: evil\"",
    status: "draft",
    renderedText: hostile,
    bandName: "North Wind",
    venueName: "Example Hall",
    performanceDate: "2030-06-14",
    buyerName: "Buyer",
    legalDisclaimer: "Review (counsel) \\ first"
  });
  const text = pdfText(pdf.bytes);
  assert.match(text, /Balance \\\(due\\\) \\\\ now/);
  assert.match(text, /\(endstream\) Tj/);
  assert.match(text, /\(endobj\) Tj/);
  assert.match(text, /\(%%EOF\) Tj/);
  assert.match(text, /\(1 0 obj\) Tj/);
  assert.match(text, /Review \\\(counsel\\\) \\\\ first/);
  assert.equal(pdf.disposition, 'attachment; filename="Safe (copy) Set-Cookie: evil.pdf"');
  assert.doesNotMatch(pdf.disposition, /[\r\n]/);
  assertValidPdf(pdf.bytes);
});
