// Milestone 0 baseline: simple character/word-friendly sliding window chunker
export function chunkText(
  rawText: string,
  chunkSize = 700,
  overlap = 100
): string[] {
  const cleaned = rawText.replace(/\r\n/g, "\n").trim();
  if (!cleaned) return [];

  const chunks: string[] = [];
  const step = Math.max(1, chunkSize - overlap);

  for (let start = 0; start < cleaned.length; start += step) {
    const slice = cleaned.slice(start, start + chunkSize).trim();
    if (slice) {
      chunks.push(slice);
    }
    if (start + chunkSize >= cleaned.length) break;
  }

  return chunks;
}