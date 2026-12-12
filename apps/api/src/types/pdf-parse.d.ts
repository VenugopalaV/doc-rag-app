declare module "pdf-parse" {
  interface PdfTextItem {
    str?: string;
    transform?: number[];
  }

  interface PdfPageData {
    getTextContent(options?: {
      normalizeWhitespace?: boolean;
      disableCombineTextItems?: boolean;
    }): Promise<{ items: PdfTextItem[] }>;
  }

  interface PdfParseOptions {
    pagerender?: (pageData: PdfPageData) => Promise<string>;
  }

  interface PdfParseResult {
    numpages: number;
    text: string;
  }

  function pdfParse(
    buffer: Buffer,
    options?: PdfParseOptions
  ): Promise<PdfParseResult>;

  export default pdfParse;
}
