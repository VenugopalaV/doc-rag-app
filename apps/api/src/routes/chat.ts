import { Router, Response } from "express";
import { pool } from "../db/pool";
import { AuthRequest, requireAuth } from "../middleware/auth";
import {
  ABSTENTION_ANSWER,
  createEmbedding,
  generateChatAnswer,
} from "../services/openaiService";

const router = Router();
const MAX_COSINE_DISTANCE = 0.5;

interface ChatMatch {
  documentId: number;
  fileName: string;
  chunkIndex: number;
  pageNumber: number | null;
  sectionTitle: string | null;
  content: string;
  score: number;
}

router.post(
  "/",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const body = (req.body && typeof req.body === "object"
      ? req.body
      : {}) as {
      question?: unknown;
      documentId?: unknown;
    };
    if (typeof body.question !== "string" || !body.question.trim()) {
      res.status(400).json({ error: "Question is required" });
      return;
    }

    let documentId: number | null = null;
    if (body.documentId !== undefined && body.documentId !== null) {
      if (
        typeof body.documentId !== "number" ||
        !Number.isSafeInteger(body.documentId) ||
        body.documentId < 1
      ) {
        res.status(400).json({ error: "Invalid document ID" });
        return;
      }
      documentId = body.documentId;
    }

    const question = body.question.trim();

    try {
      const qEmbedding = await createEmbedding(question);
      const vectorLiteral = `[${qEmbedding.join(",")}]`;

      const matches = await pool.query<ChatMatch>(
        `WITH scoped_chunks AS NOT MATERIALIZED (
           SELECT dc.id, dc.document_id, d.file_name, dc.chunk_index,
                  dc.page_number, dc.section_title, dc.content, dc.embedding
           FROM document_chunks dc
           JOIN documents d
             ON d.id = dc.document_id
            AND d.user_id = $1
           WHERE dc.user_id = $1
             AND ($4::integer IS NULL OR dc.document_id = $4)
         ),
         keyword_query AS (
           SELECT plainto_tsquery('english', $2) AS terms
         ),
         vector_ranked AS (
           SELECT id,
                  ROW_NUMBER() OVER (
                    ORDER BY embedding <=> $3::vector
                  ) AS vector_rank
           FROM scoped_chunks
           WHERE embedding IS NOT NULL
           ORDER BY embedding <=> $3::vector
           LIMIT 50
         ),
         keyword_ranked AS (
           SELECT id,
                  ROW_NUMBER() OVER (
                    ORDER BY keyword_score DESC, id
                  ) AS keyword_rank
           FROM (
             SELECT sc.id,
                    ts_rank_cd(
                      to_tsvector('english', sc.content),
                      keyword_query.terms
                    ) AS keyword_score
             FROM scoped_chunks sc
             CROSS JOIN keyword_query
             WHERE to_tsvector('english', sc.content) @@ keyword_query.terms
           ) keyword_matches
           ORDER BY keyword_score DESC, id
           LIMIT 50
         ),
         fused_ranks AS (
           SELECT id,
                  MIN(vector_rank) AS vector_rank,
                  MIN(keyword_rank) AS keyword_rank
           FROM (
             SELECT id, vector_rank, NULL::bigint AS keyword_rank
             FROM vector_ranked
             UNION ALL
             SELECT id, NULL::bigint, keyword_rank
             FROM keyword_ranked
           ) ranks
           GROUP BY id
         ),
         fused_chunks AS (
           SELECT sc.*,
                  sc.embedding <=> $3::vector AS distance,
                  (
                    COALESCE(1.0 / (60 + fused_ranks.vector_rank), 0.0) +
                    COALESCE(1.0 / (60 + fused_ranks.keyword_rank), 0.0)
                  )::double precision AS score,
                  fused_ranks.keyword_rank
           FROM fused_ranks
           JOIN scoped_chunks sc ON sc.id = fused_ranks.id
         )
         SELECT document_id AS "documentId",
                file_name AS "fileName",
                chunk_index AS "chunkIndex",
                page_number AS "pageNumber",
                section_title AS "sectionTitle",
                content,
                score
         FROM fused_chunks
         WHERE distance <= $5
         ORDER BY score DESC, distance ASC
         LIMIT 8`,
        [
          req.userId,
          question,
          vectorLiteral,
          documentId,
          MAX_COSINE_DISTANCE,
        ]
      );

      if (matches.rows.length === 0) {
        res.json({ answer: ABSTENTION_ANSWER, sources: [] });
        return;
      }

      const contextChunks = matches.rows.map((match, index) => {
        const locator = match.pageNumber
          ? `page ${match.pageNumber}`
          : match.sectionTitle || `chunk ${match.chunkIndex + 1}`;
        return `Source ${index + 1}: ${match.fileName}, ${locator}, chunk ${
          match.chunkIndex + 1
        }\n${match.content}`;
      });
      const answer = await generateChatAnswer(question, contextChunks);
      const sources = matches.rows.map((match) => ({
        documentId: match.documentId,
        filename: match.fileName,
        chunkIndex: match.chunkIndex,
        pageNumber: match.pageNumber,
        sectionTitle: match.sectionTitle,
        snippet:
          match.content.length > 240
            ? `${match.content.slice(0, 240).trimEnd()}...`
            : match.content,
        score: match.score,
      }));

      res.json({ answer, sources });
    } catch (err) {
      console.error("Chat error:", err);
      res.status(500).json({ error: "Failed to generate answer" });
    }
  }
);

export default router;
