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

      // Retrieve relevant chunks only from this user's documents.
      const matches = await pool.query(
        `SELECT dc.content, d.title, d.file_name AS "fileName"
         FROM document_chunks dc
         JOIN documents d
           ON d.id = dc.document_id
          AND d.user_id = $1
         WHERE dc.user_id = $1
           AND d.user_id = $1
         ORDER BY dc.embedding <=> $2::vector
         LIMIT 8`,
        [req.userId, vectorLiteral]
      );

      const contextChunks = matches.rows.map(
        (row) => `Source: ${row.title || row.fileName}\n${row.content as string}`
      );
      const answer = await generateChatAnswer(question.trim(), contextChunks);

      res.json({ answer });
    } catch (err) {
      console.error("Chat error:", err);
      res.status(500).json({ error: "Failed to generate answer" });
    }
  }
);

export default router;