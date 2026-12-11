import { Router, Response } from "express";
import { pool } from "../db/pool";
import { AuthRequest, requireAuth } from "../middleware/auth";
import { createEmbedding, generateChatAnswer } from "../services/openaiService";

const router = Router();

router.post(
  "/",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const { question } = req.body as { question?: string };
    if (!question || !question.trim()) {
      res.status(400).json({ error: "Question is required" });
      return;
    }

    try {
      const qEmbedding = await createEmbedding(question.trim());
      const vectorLiteral = `[${qEmbedding.join(",")}]`;

      // Milestone 0 baseline: top 5 similar chunks for this user
      const matches = await pool.query(
        `SELECT content
         FROM document_chunks
         WHERE user_id = $1
         ORDER BY embedding <=> $2::vector
         LIMIT 5`,
        [req.userId, vectorLiteral]
      );

      const contextChunks = matches.rows.map((r) => r.content as string);
      const answer = await generateChatAnswer(question.trim(), contextChunks);

      res.json({ answer });
    } catch (err) {
      console.error("Chat error:", err);
      res.status(500).json({ error: "Failed to generate answer" });
    }
  }
);

export default router;