import assert from "node:assert/strict";
import { test } from "node:test";
import { chunkText } from "./chunker";
import {
  extractTextFromFile,
  PdfExtractionError,
} from "./textExtractor";

function createPdf(content: string): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ];

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }

  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(pdf);
}

test("extracts positioned PDF rows as a page-numbered Markdown table", async () => {
  const content = [
    "BT",
    "/F1 12 Tf",
    "1 0 0 1 50 700 Tm (Name) Tj",
    "1 0 0 1 200 700 Tm (Value) Tj",
    "1 0 0 1 50 680 Tm (Port) Tj",
    "1 0 0 1 200 680 Tm (8080) Tj",
    "ET",
  ].join("\n");
  const blocks = await extractTextFromFile(
    createPdf(content),
    "table.pdf",
    "application/pdf"
  );

  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].kind, "table");
  assert.equal(blocks[0].pageNumber, 1);
  assert.match(blocks[0].content, /\| Name \| Value \|/);
  assert.match(blocks[0].content, /\| Port \| 8080 \|/);
});

test("splits long tables and repeats their headers in every chunk", () => {
  const blocks = [
    {
      kind: "table" as const,
      pageNumber: 4,
      content: [
        "| Name | Value |",
        "| --- | --- |",
        "| Service | first-value |",
        "| Other | second-value |",
      ].join("\n"),
    },
  ];

  const chunks = chunkText(blocks, 50, 10);
  assert.equal(chunks.length, 2);
  for (const chunk of chunks) {
    assert.match(chunk.content, /\| Name \| Value \|/);
    assert.match(chunk.content, /\| --- \| --- \|/);
    assert.equal(chunk.pageNumber, 4);
  }
});

test("keeps a small Markdown table intact in one chunk", () => {
  const chunks = chunkText(
    [
      {
        kind: "text",
        pageNumber: null,
        content: [
          "Summary before the table.",
          "",
          "| Name | Value |",
          "| --- | --- |",
          "| Port | 8080 |",
          "",
          "Summary after the table.",
        ].join("\n"),
      },
    ],
    100,
    10
  );

  const tableChunk = chunks.find((chunk) => chunk.content.includes("| Port |"));
  assert.ok(tableChunk);
  assert.match(tableChunk.content, /\| Name \| Value \|\n\| --- \| --- \|\n\| Port \| 8080 \|/);
});

test("retains a section heading across a table block", () => {
  const chunks = chunkText(
    [
      {
        kind: "text",
        pageNumber: 2,
        content: [
          "## Configuration",
          "Details before the table.",
          "| Name | Value |",
          "| --- | --- |",
          "| Port | 8080 |",
          "Details after the table.",
        ].join("\n"),
      },
    ],
    200,
    20
  );

  assert.ok(chunks.length >= 3);
  assert.ok(chunks.every((chunk) => chunk.sectionTitle === "Configuration"));
});

test("rejects malformed PDFs with a descriptive extraction error", async () => {
  await assert.rejects(
    extractTextFromFile(Buffer.from("not a PDF"), "broken.pdf", "application/pdf"),
    (error: unknown) =>
      error instanceof PdfExtractionError &&
      error.message.includes("valid, uncorrupted PDF")
  );
});
