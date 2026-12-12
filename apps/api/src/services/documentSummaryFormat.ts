export interface DocumentSummary {
  summary: string;
  suggestedQuestions: string[];
}

function isNonEmptyStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === "string" && item.trim().length > 0)
  );
}

export function parseDocumentSummary(content: string): DocumentSummary {
  const parsed: unknown = JSON.parse(content);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Summary response must be an object");
  }

  const record = parsed as Record<string, unknown>;
  const bullets = record.summary;
  const suggestedQuestions = record.suggestedQuestions;
  if (
    !isNonEmptyStringArray(bullets) ||
    bullets.length < 3 ||
    bullets.length > 5 ||
    !isNonEmptyStringArray(suggestedQuestions) ||
    suggestedQuestions.length !== 3
  ) {
    throw new Error("Summary response has an invalid shape");
  }

  return {
    summary: bullets.map((bullet) => `- ${bullet.trim()}`).join("\n"),
    suggestedQuestions: suggestedQuestions.map((question) => question.trim()),
  };
}
