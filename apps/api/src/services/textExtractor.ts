export interface ExtractedBlock {
  content: string;
  pageNumber: number | null;
  kind: "text" | "table";
}

interface PositionedPdfTextItem {
  str: string;
  x: number;
  y: number;
  right: number;
  fontSize: number;
}

interface PdfTextItem {
  str: string;
  transform: number[];
  width?: number;
  height?: number;
}

interface PdfLine {
  y: number;
  fontSize: number;
  cells: Array<{ x: number; right: number; text: string }>;
}

const INVALID_PDF_MESSAGE =
  "Could not read the PDF. Please upload a valid, uncorrupted PDF.";
const PASSWORD_PROTECTED_MESSAGE =
  "This PDF is password-protected. Please upload an unlocked PDF.";

export class PdfExtractionError extends Error {
  constructor(message = INVALID_PDF_MESSAGE) {
    super(message);
    this.name = "PdfExtractionError";
  }
}

function isPasswordError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === "PasswordException" ||
    /password|encrypted/i.test(error.message)
  );
}

function isPdfTextItem(item: unknown): item is PdfTextItem {
  if (typeof item !== "object" || item === null || !("str" in item)) {
    return false;
  }
  return (
    typeof item.str === "string" &&
    "transform" in item &&
    Array.isArray(item.transform) &&
    item.transform.length >= 6 &&
    item.transform.every((value) => typeof value === "number")
  );
}

function getPdfLines(items: unknown[]): PdfLine[] {
  const positioned: PositionedPdfTextItem[] = items.flatMap((item) => {
    if (!isPdfTextItem(item) || !item.str.trim()) return [];
    const transform = item.transform;
    const x = transform?.[4];
    const y = transform?.[5];
    if (typeof x !== "number" || typeof y !== "number") return [];

    const fontSize = Math.max(
      Math.abs(item.height ?? 0),
      Math.abs(transform?.[3] ?? 0),
      1
    );
    return [
      {
        str: item.str.replace(/\s+/g, " "),
        x,
        y,
        right: x + Math.abs(item.width ?? item.str.length * fontSize * 0.5),
        fontSize,
      },
    ];
  });

  positioned.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: PdfLine[] = [];

  for (const item of positioned) {
    let line: PdfLine | undefined;
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const candidate = lines[index];
      const distance = Math.abs(candidate.y - item.y);
      if (distance > Math.max(candidate.fontSize, item.fontSize) * 0.6 + 2) {
        break;
      }
      if (
        distance <=
        Math.max(2, Math.min(candidate.fontSize, item.fontSize) * 0.3)
      ) {
        line = candidate;
        break;
      }
    }
    if (!line) {
      line = { y: item.y, fontSize: item.fontSize, cells: [] };
      lines.push(line);
    }

    line.fontSize = Math.max(line.fontSize, item.fontSize);
    const previousCell = line.cells.at(-1);
    const gap = previousCell ? item.x - previousCell.right : 0;
    const columnGap = Math.max(14, item.fontSize * 1.6);

    if (!previousCell || gap >= columnGap) {
      line.cells.push({ x: item.x, right: item.right, text: item.str });
      continue;
    }

    const separator =
      previousCell.text.endsWith(" ") ||
      item.str.startsWith(" ") ||
      gap < Math.max(1.5, item.fontSize * 0.12)
        ? ""
        : " ";
    previousCell.text += `${separator}${item.str}`;
    previousCell.right = item.right;
  }

  return lines;
}

function rowsShareColumns(first: PdfLine, second: PdfLine): boolean {
  const sharedCellCount = Math.min(first.cells.length, second.cells.length);
  if (sharedCellCount < 2) return false;

  const tolerance = Math.max(
    8,
    Math.min(20, Math.max(first.fontSize, second.fontSize) * 1.5)
  );
  let alignedColumns = 0;
  for (let index = 0; index < sharedCellCount; index += 1) {
    if (Math.abs(first.cells[index].x - second.cells[index].x) <= tolerance) {
      alignedColumns += 1;
    }
  }

  return (
    alignedColumns >= 2 &&
    alignedColumns >= Math.ceil(sharedCellCount * 0.6)
  );
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
}

function renderMarkdownTable(rows: PdfLine[]): string {
  const columnCount = Math.max(...rows.map((row) => row.cells.length));
  const markdownRows = rows.map((row) => {
    const cells = Array.from({ length: columnCount }, (_, index) =>
      escapeMarkdownCell(row.cells[index]?.text ?? "")
    );
    return `| ${cells.join(" | ")} |`;
  });
  const separator = `| ${Array.from({ length: columnCount }, () => "---").join(" | ")} |`;
  return [markdownRows[0], separator, ...markdownRows.slice(1)].join("\n");
}

function pageBlocks(lines: PdfLine[], pageNumber: number): ExtractedBlock[] {
  const blocks: ExtractedBlock[] = [];
  let textLines: string[] = [];

  const flushText = () => {
    const content = textLines.join("\n").trim();
    if (content) blocks.push({ content, pageNumber, kind: "text" });
    textLines = [];
  };

  for (let index = 0; index < lines.length; ) {
    const tableRows = [lines[index]];
    let nextIndex = index + 1;
    while (
      nextIndex < lines.length &&
      rowsShareColumns(tableRows[tableRows.length - 1], lines[nextIndex])
    ) {
      tableRows.push(lines[nextIndex]);
      nextIndex += 1;
    }

    if (tableRows.length >= 2) {
      flushText();
      blocks.push({
        content: renderMarkdownTable(tableRows),
        pageNumber,
        kind: "table",
      });
      index = nextIndex;
      continue;
    }

    textLines.push(lines[index].cells.map((cell) => cell.text).join(" "));
    index += 1;
  }

  flushText();
  return blocks;
}

async function extractPdfBlocks(buffer: Buffer): Promise<ExtractedBlock[]> {
  if (!buffer.subarray(0, 1024).includes(Buffer.from("%PDF-"))) {
    throw new PdfExtractionError();
  }

  try {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const pdf = await getDocument({
      data: new Uint8Array(buffer),
      isEvalSupported: false,
      useSystemFonts: true,
    }).promise;

    try {
      const blocks: ExtractedBlock[] = [];
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const textContent = await page.getTextContent({
          includeMarkedContent: false,
        });
        const lines = getPdfLines(textContent.items);
        blocks.push(...pageBlocks(lines, pageNumber));
        page.cleanup();
      }
      return blocks;
    } finally {
      await pdf.destroy();
    }
  } catch (error) {
    if (error instanceof PdfExtractionError) throw error;
    throw new PdfExtractionError(
      isPasswordError(error) ? PASSWORD_PROTECTED_MESSAGE : INVALID_PDF_MESSAGE
    );
  }
}

export async function extractTextFromFile(
  buffer: Buffer,
  fileName: string,
  mimeType: string
): Promise<ExtractedBlock[]> {
  const lowerName = fileName.toLowerCase();

  if (mimeType === "application/pdf" || lowerName.endsWith(".pdf")) {
    return extractPdfBlocks(buffer);
  }

  return [
    {
      content: buffer.toString("utf-8"),
      pageNumber: null,
      kind: "text",
    },
  ];
}
