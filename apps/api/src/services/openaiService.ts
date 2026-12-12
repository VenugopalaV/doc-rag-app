import OpenAI from "openai";
import { EMBEDDING_DIMENSIONS, env } from "../config/env";

const openai = new OpenAI({
  apiKey: env.openaiApiKey,
});

export const ABSTENTION_ANSWER =
  "I couldn't find that in your uploaded documents.";

function embeddingRequest(input: string | string[]) {
  const supportsCustomDimensions =
    env.embeddingModel.startsWith("text-embedding-3-") ||
    env.embeddingModel.startsWith("gemini-embedding-");

  return {
    model: env.embeddingModel,
    input,
    ...(supportsCustomDimensions
      ? { dimensions: EMBEDDING_DIMENSIONS }
      : {}),
  };
}

function validateEmbeddingDimensions(embedding: number[]): number[] {
  if (embedding.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Embedding model returned ${embedding.length} dimensions; expected ${EMBEDDING_DIMENSIONS}`
    );
  }
  return embedding;
}

export async function createEmbedding(text: string): Promise<number[]> {
  const response = await openai.embeddings.create(embeddingRequest(text));
  return validateEmbeddingDimensions(response.data[0].embedding);
}

export async function createEmbeddingsBatch(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const response = await openai.embeddings.create(embeddingRequest(texts));
  return response.data.map((item) =>
    validateEmbeddingDimensions(item.embedding)
  );
}

export async function generateChatAnswer(
  question: string,
  contextChunks: string[]
): Promise<string> {
  if (contextChunks.length === 0) return ABSTENTION_ANSWER;

  const contextBlock = contextChunks
    .map((chunk, idx) => `--- Source ${idx + 1} ---\n${chunk}`)
    .join("\n\n");

  const response = await openai.chat.completions.create({
    model: env.chatModel,
    temperature: 0.2,
    messages: [
      {
        role: "system",
        content:
          `Answer only using the provided document excerpts. Do not use outside knowledge or make unsupported inferences. Cite factual claims inline as [Source 1] using only the supplied source labels. If the excerpts do not contain the answer, reply exactly: "${ABSTENTION_ANSWER}"`,
      },
      {
        role: "user",
        content: `Document excerpts:\n${contextBlock}\n\nQuestion: ${question}`,
      },
    ],
  });

  return (
    response.choices[0]?.message?.content?.trim() ||
    ABSTENTION_ANSWER
  );
}
