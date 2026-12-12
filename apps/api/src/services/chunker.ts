import type { ExtractedPage } from "./textExtractor";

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

export function chunkText(
  pages: ExtractedPage[],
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

  for (const page of pages) {
    const cleaned = page.content.replace(/\r\n/g, "\n").trim();
    if (!cleaned) continue;

    const headings = Array.from(
      cleaned.matchAll(/^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm),
      (match) => ({
        title: match[1].trim(),
        offset: match.index ?? 0,
      })
    );
    let headingIndex = 0;
    let sectionTitle: string | null = null;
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
          pageNumber: page.pageNumber,
          sectionTitle,
        });
      }

      if (end >= cleaned.length) break;
      start = Math.max(start + 1, end - overlap);
    }
  }

  return chunks;
}