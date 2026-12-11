import OpenAI from "openai";
import { env } from "../config/env";

const openai = new OpenAI({
  apiKey: env.openaiApiKey,
});

export async function createEmbedding(text: string): Promise<number[]> {
  const response = await openai.embeddings.create({
    model: env.embeddingModel,
    input: text,
  });
  return response.data[0].embedding;
}

export async function createEmbeddingsBatch(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const response = await openai.embeddings.create({
    model: env.embeddingModel,
    input: texts,
  });
  return response.data.map((item) => item.embedding);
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
          "You answer questions using the provided document excerpts. Keep answers clear and concise.",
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
