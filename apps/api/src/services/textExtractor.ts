import pdfParse from "pdf-parse";

export interface ExtractedPage {
  content: string;
  pageNumber: number | null;
}

export class PdfExtractionError extends Error {
  constructor() {
    super("Could not read the PDF. Please upload a valid, uncorrupted PDF.");
    this.name = "PdfExtractionError";
  }
}

export async function extractTextFromFile(
  buffer: Buffer,
  fileName: string,
  mimeType: string
): Promise<ExtractedPage[]> {
  const lowerName = fileName.toLowerCase();

  if (mimeType === "application/pdf" || lowerName.endsWith(".pdf")) {
    const pages: ExtractedPage[] = [];
    try {
      const parsed = await pdfParse(buffer, {
        pagerender: async (pageData) => {
          const textContent = await pageData.getTextContent({
            normalizeWhitespace: true,
          });
          let previousY: number | undefined;
          let content = "";

          for (const item of textContent.items) {
            if (typeof item.str !== "string") continue;
            const y = item.transform?.[5];
            if (
              typeof y === "number" &&
              previousY !== undefined &&
              y !== previousY
            ) {
              content += "\n";
            }
            content += item.str;
            if (typeof y === "number") previousY = y;
          }

          pages.push({
            content: content.trim(),
            pageNumber: pages.length + 1,
          });
          return content;
        },
      });

      return pages.length > 0
        ? pages
        : parsed.text
          ? [{ content: parsed.text, pageNumber: 1 }]
          : [];
    } catch {
      throw new PdfExtractionError();
    }
  }

  return [{ content: buffer.toString("utf-8"), pageNumber: null }];
}