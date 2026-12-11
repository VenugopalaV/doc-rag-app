import dotenv from "dotenv";
import path from "path";

// Load root .env if present (works both from root and apps/api)
dotenv.config({ path: path.resolve(process.cwd(), "../../.env") });
dotenv.config();

export const env = {
  port: Number(process.env.PORT || 4000),
  frontendUrl: process.env.FRONTEND_URL || "http://localhost:3000",
  jwtSecret: process.env.JWT_SECRET || "dev-secret-change-in-production",
  databaseUrl:
    process.env.DATABASE_URL ||
    "postgresql://raguser:ragpassword@localhost:5432/docrag",
  openaiApiKey: process.env.OPENAI_API_KEY || "",
  embeddingModel: process.env.EMBEDDING_MODEL || "text-embedding-3-small",
  chatModel: process.env.CHAT_MODEL || "gpt-4o-mini",
};