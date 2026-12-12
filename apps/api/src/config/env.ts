import dotenv from "dotenv";
import path from "path";

export const EMBEDDING_DIMENSIONS = 1536;

dotenv.config({ path: path.resolve(__dirname, "../../../../.env") });
dotenv.config();

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

const port = Number(process.env.PORT || 4000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}

export const env = {
  port,
  frontendUrl: process.env.FRONTEND_URL || "http://localhost:3000",
  jwtSecret: required("JWT_SECRET"),
  databaseUrl: required("DATABASE_URL"),
  openaiApiKey: process.env.OPENAI_API_KEY || "",
  embeddingModel: process.env.EMBEDDING_MODEL || "text-embedding-3-small",
  chatModel: process.env.CHAT_MODEL || "gpt-4o-mini",
};