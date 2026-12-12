import OpenAI from "openai";
import { EMBEDDING_DIMENSIONS, env } from "../config/env";

const openai = new OpenAI({
  apiKey: env.openaiApiKey,
});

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
  const contextBlock =
    contextChunks.length > 0
      ? contextChunks.map((c, idx) => `--- Chunk ${idx + 1} ---\n${c}`).join("\n\n")
      : "No document chunks retrieved.";

  const response = await openai.chat.completions.create({
    model: env.chatModel,
    temperature: 0.2,
    messages: [
      {
        role: "system",
        content:
          "Answer using only the provided document excerpts. Give a detailed, direct answer when the excerpts support it, and identify the source document when useful. If the excerpts do not contain the requested information, say so plainly instead of guessing.",
      },
      {
        role: "user",
        content: `Document excerpts:\n${contextBlock}\n\nQuestion: ${question}`,
      },
    ],
  });

  return (
    response.choices[0]?.message?.content?.trim() ||
    "No answer could be generated."
  );
}
