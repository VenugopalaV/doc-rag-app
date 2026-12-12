import express from "express";
import cors from "cors";
import { env } from "./config/env";
import { initDb } from "./db/pool";
import { assignRequestId } from "./middleware/requestId";
import authRoutes from "./routes/auth";
import documentRoutes from "./routes/documents";
import chatRoutes from "./routes/chat";

const app = express();

app.use(assignRequestId);
app.use(cors({ origin: env.frontendUrl, credentials: true }));
app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.use("/api/auth", authRoutes);
app.use("/api/documents", documentRoutes);
app.use("/api/chat", chatRoutes);

async function start(): Promise<void> {
  if (!env.openaiApiKey) {
    console.warn("Warning: OPENAI_API_KEY is not set in environment.");
  }
  if (!env.geminiApiKey) {
    console.warn("Warning: GEMINI_API_KEY is not set; document summaries will fail.");
  }
  await initDb();
  app.listen(env.port, () => {
    console.log(`API running on http://localhost:${env.port}`);
  });
}

start().catch((err) => {
  console.error("Failed to start API:", err);
  process.exit(1);
});