import type { ExtractedBlock } from "./textExtractor";

export interface DocumentChunk {
  chunkIndex: number;
  content: string;
  pageNumber: number | null;
  sectionTitle: string | null;
}

function findChunkEnd(
  text: string,
  start: number,
  target: number,
  chunkSize: number
): number {
  if (target >= text.length) return text.length;

  const minimumEnd = Math.min(target, start + Math.floor(chunkSize / 2));
  const candidatePatterns = [
    /\n[ \t]*\n+/g,
    /[.!?](?:["')\]]*)[ \t]+/g,
    /\n/g,
  ];

  for (const pattern of candidatePatterns) {
    let candidate: number | null = null;
    for (const match of text.slice(start, target).matchAll(pattern)) {
      const end = start + (match.index ?? 0) + match[0].length;
      if (end >= minimumEnd) candidate = end;
    }
    if (candidate !== null) return candidate;
  }

  return target;
}

function addTextChunks(
  block: ExtractedBlock,
  chunkSize: number,
  overlap: number,
  chunks: DocumentChunk[],
  activeSectionTitle: string | null
): string | null {
  const cleaned = block.content.replace(/\r\n/g, "\n").trim();
  if (!cleaned) return activeSectionTitle;

  const headings = Array.from(
    cleaned.matchAll(/^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm),
    (match) => ({
      title: match[1].trim(),
      offset: match.index ?? 0,
    })
  );
  let headingIndex = 0;
  let sectionTitle = activeSectionTitle;
  let start = 0;

  while (start < cleaned.length) {
    while (
      headingIndex < headings.length &&
      headings[headingIndex].offset <= start
    ) {
      sectionTitle = headings[headingIndex].title;
      headingIndex += 1;
    }

    const end = findChunkEnd(
      cleaned,
      start,
      Math.min(start + chunkSize, cleaned.length),
      chunkSize
    );
    const content = cleaned.slice(start, end).trim();
    if (content) {
      chunks.push({
        chunkIndex: chunks.length,
        content,
        pageNumber: block.pageNumber,
        sectionTitle,
      });
    }

    if (end >= cleaned.length) break;
    start = Math.max(start + 1, end - overlap);
  }

  return sectionTitle;
}

function isMarkdownTableRow(line: string): boolean {
  return line.includes("|");
}

function isMarkdownTableSeparator(line: string): boolean {
  const cells = line.trim().replace(/^\||\|$/g, "").split("|");
  return (
    cells.length > 1 &&
    cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()))
  );
}

function addTableChunks(
  block: ExtractedBlock,
  chunkSize: number,
  chunks: DocumentChunk[],
  sectionTitle: string | null
): void {
  const lines = block.content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 3) {
    if (block.content.trim()) {
      chunks.push({
        chunkIndex: chunks.length,
        content: block.content.trim(),
        pageNumber: block.pageNumber,
        sectionTitle,
      });
    }
    return;
  }

  const header = lines.slice(0, 2);
  let rows: string[] = [];

  const flushRows = () => {
    const content = [...header, ...rows].join("\n");
    chunks.push({
      chunkIndex: chunks.length,
      content,
      pageNumber: block.pageNumber,
      sectionTitle,
    });
    rows = [];
  };

  for (const row of lines.slice(2)) {
    const candidate = [...header, ...rows, row].join("\n");
    if (rows.length > 0 && candidate.length > chunkSize) flushRows();
    rows.push(row);
  }
  if (rows.length > 0) flushRows();
}

function addTextBlockChunks(
  block: ExtractedBlock,
  chunkSize: number,
  overlap: number,
  chunks: DocumentChunk[],
  activeSectionTitle: string | null
): string | null {
  const lines = block.content.replace(/\r\n/g, "\n").split("\n");
  let textLines: string[] = [];
  let index = 0;
  let sectionTitle = activeSectionTitle;

  const flushText = () => {
    if (textLines.length > 0) {
      sectionTitle = addTextChunks(
        { ...block, content: textLines.join("\n"), kind: "text" },
        chunkSize,
        overlap,
        chunks,
        sectionTitle
      );
      textLines = [];
    }
  };

  while (index < lines.length) {
    if (
      isMarkdownTableRow(lines[index]) &&
      lines[index + 1] &&
      isMarkdownTableSeparator(lines[index + 1])
    ) {
      flushText();
      const tableLines = [lines[index], lines[index + 1]];
      index += 2;
      while (index < lines.length && isMarkdownTableRow(lines[index])) {
        tableLines.push(lines[index]);
        index += 1;
      }
      addTableChunks(
        { ...block, content: tableLines.join("\n"), kind: "table" },
        chunkSize,
        chunks,
        sectionTitle
      );
      continue;
    }

    textLines.push(lines[index]);
    index += 1;
  }
  flushText();
  return sectionTitle;
}

export function chunkText(
  blocks: ExtractedBlock[],
  chunkSize = 700,
  overlap = 100
): DocumentChunk[] {
  if (!Number.isInteger(chunkSize) || chunkSize < 1) {
    throw new RangeError("chunkSize must be a positive integer");
  }
  if (!Number.isInteger(overlap) || overlap < 0 || overlap >= chunkSize) {
    throw new RangeError("overlap must be an integer from 0 to chunkSize - 1");
  }

  const chunks: DocumentChunk[] = [];
  let pageNumber: number | null = null;
  let sectionTitle: string | null = null;

  for (const block of blocks) {
    if (block.pageNumber !== pageNumber) {
      pageNumber = block.pageNumber;
      sectionTitle = null;
    }

    if (block.kind === "table") {
      addTableChunks(block, chunkSize, chunks, sectionTitle);
    } else {
      sectionTitle = addTextBlockChunks(
        block,
        chunkSize,
        overlap,
        chunks,
        sectionTitle
      );
    }
  }

  return chunks;
}