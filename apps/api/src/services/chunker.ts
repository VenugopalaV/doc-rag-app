import type { ExtractedPage } from "./textExtractor";

export interface DocumentChunk {
  chunkIndex: number;
  content: string;
  pageNumber: number | null;
  sectionTitle: string | null;
}

export function chunkText(
  pages: ExtractedPage[],
  chunkSize = 700,
  overlap = 100
): DocumentChunk[] {
  const chunks: DocumentChunk[] = [];
  const step = Math.max(1, chunkSize - overlap);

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

    for (let start = 0; start < cleaned.length; start += step) {
      while (
        headingIndex < headings.length &&
        headings[headingIndex].offset <= start
      ) {
        sectionTitle = headings[headingIndex].title;
        headingIndex += 1;
      }

      const content = cleaned.slice(start, start + chunkSize).trim();
      if (content) {
        chunks.push({
          chunkIndex: chunks.length,
          content,
          pageNumber: page.pageNumber,
          sectionTitle,
        });
      }
      if (start + chunkSize >= cleaned.length) break;
    }
  }

  return chunks;
}