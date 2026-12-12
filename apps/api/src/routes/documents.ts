import { Router, Response } from "express";
import multer from "multer";
import { pool } from "../db/pool";
import { AuthRequest, requireAuth } from "../middleware/auth";
import { extractTextFromFile } from "../services/textExtractor";
import { chunkText } from "../services/chunker";
import { createEmbeddingsBatch } from "../services/openaiService";

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 }, // 15 MB
});

interface UploadedDocument {
  id: number;
  title: string;
  fileName: string;
  createdAt: Date;
}

router.get(
  "/",
  requireAuth,
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const result = await pool.query(
        `SELECT id, title, file_name AS "fileName", created_at AS "createdAt"
         FROM documents
         WHERE user_id = $1
         ORDER BY created_at DESC`,
        [req.userId]
      );
      res.json({ documents: result.rows });
    } catch (err) {
      console.error("List documents error:", err);
      res.status(500).json({ error: "Failed to fetch documents" });
    }
  }
);

router.post(
  "/",
  requireAuth,
  upload.single("file"),
  async (req: AuthRequest, res: Response): Promise<void> => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: "No file uploaded" });
      return;
    }

    try {
      const text = await extractTextFromFile(
        file.buffer,
        file.originalname,
        file.mimetype
      );
      const chunks = chunkText(text);

      if (chunks.length === 0) {
        res
          .status(400)
          .json({ error: "Could not extract readable text from the file" });
        return;
      }

      const embeddings = await createEmbeddingsBatch(chunks);
      const client = await pool.connect();

      let doc: UploadedDocument;
      try {
        await client.query("BEGIN");
        const docInsert = await client.query<UploadedDocument>(
          `INSERT INTO documents (user_id, title, file_name)
           VALUES ($1, $2, $3)
           RETURNING id, title, file_name AS "fileName", created_at AS "createdAt"`,
          [req.userId, file.originalname, file.originalname]
        );
        doc = docInsert.rows[0];

        for (let i = 0; i < chunks.length; i++) {
          const vectorLiteral = `[${embeddings[i].join(",")}]`;
          await client.query(
            `INSERT INTO document_chunks (document_id, user_id, chunk_index, content, embedding)
             VALUES ($1, $2, $3, $4, $5::vector)`,
            [doc.id, req.userId, i, chunks[i], vectorLiteral]
          );
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      res.status(201).json({
        document: doc,
        chunksCreated: chunks.length,
      });
    } catch (err) {
      console.error("Upload error:", err);
      res.status(500).json({ error: "Failed to process and index document" });
    }
  }
);

export default router;