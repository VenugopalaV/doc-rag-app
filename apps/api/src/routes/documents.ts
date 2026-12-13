import { NextFunction, Router, Response } from "express";
import { createHash } from "crypto";
import multer from "multer";
import type { PoolClient } from "pg";
import { pool } from "../db/pool";
import { AuthRequest, requireAuth } from "../middleware/auth";
import {
  createIpRateLimiter,
  createUserRateLimiter,
} from "../middleware/rateLimit";
import {
  extractTextFromFile,
  PdfExtractionError,
} from "../services/textExtractor";
import { chunkText } from "../services/chunker";
import {
  createEmbeddingsBatch,
  EmbeddingBatchError,
} from "../services/geminiService";
import {
  generateDocumentSummary,
  DocumentSummaryGenerationError,
} from "../services/documentSummaryService";

const router = Router();
const MAX_FILE_SIZE = 15 * 1024 * 1024;
const MAX_FILE_SIZE_MB = MAX_FILE_SIZE / (1024 * 1024);
const limitDocumentListByUser = createUserRateLimiter({
  windowMs: 60_000,
  maxRequests: 60,
  message: "Too many document requests. Please try again shortly.",
});
const limitDocumentListByIp = createIpRateLimiter({
  windowMs: 60_000,
  maxRequests: 120,
  message: "Too many document requests from this network. Please try again shortly.",
});
const limitDocumentUploadsByUser = createUserRateLimiter({
  windowMs: 60_000,
  maxRequests: 5,
  message: "Upload limit reached. Please try again in a minute.",
});
const limitDocumentUploadsByIp = createIpRateLimiter({
  windowMs: 60_000,
  maxRequests: 15,
  message: "Too many uploads from this network. Please try again shortly.",
});
const DELETED_DOCUMENT_MESSAGE =
  "This response referenced a deleted document and is no longer available.";

class UnsupportedFileTypeError extends Error {
  constructor() {
    super("Unsupported file type. Please upload a .txt, .md, or .pdf file.");
    this.name = "UnsupportedFileTypeError";
  }
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE },
  fileFilter: (_req, file, callback) => {
    const extension = file.originalname.toLowerCase().split(".").pop();
    const acceptedMimeTypes: Record<string, string[]> = {
      txt: ["", "application/octet-stream", "text/plain"],
      md: [
        "",
        "application/octet-stream",
        "text/markdown",
        "text/plain",
        "text/x-markdown",
      ],
      pdf: [
        "",
        "application/octet-stream",
        "application/pdf",
        "application/x-pdf",
      ],
    };

    if (
      !extension ||
      !acceptedMimeTypes[extension]?.includes(file.mimetype.toLowerCase())
    ) {
      callback(new UnsupportedFileTypeError());
      return;
    }

    callback(null, true);
  },
});

interface UploadedDocument {
  id: number;
  title: string;
  fileName: string;
  version: number;
  createdAt: Date;
  summary: string;
  suggestedQuestions: string[];
}

function getRequestId(res: Response): string | null {
  const value = res.getHeader("X-Request-Id");
  return typeof value === "string" ? value : null;
}

function getErrorCode(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }
  return error instanceof Error ? error.name : "UNKNOWN";
}

function getEmbeddingBatchContext(error: unknown) {
  return error instanceof EmbeddingBatchError
    ? {
        batchNumber: error.batchNumber,
        chunkStart: error.chunkStart,
        chunkEnd: error.chunkEnd,
      }
    : undefined;
}

function handleSingleFileUpload(
  req: AuthRequest,
  res: Response,
  next: NextFunction
): void {
  upload.single("file")(req, res, (error: unknown) => {
    if (!error) {
      next();
      return;
    }
    console.warn(
      JSON.stringify({
        event: "document.upload",
        requestId: getRequestId(res),
        userId: req.userId,
        documentId: null,
        chunkCount: 0,
        status: "rejected",
        errorCode: getErrorCode(error),
      })
    );
    if (error instanceof multer.MulterError) {
      if (error.code === "LIMIT_FILE_SIZE") {
        res.status(413).json({
          error: `File is too large. Maximum size is ${MAX_FILE_SIZE_MB} MB.`,
        });
        return;
      }
      res.status(400).json({ error: "Invalid file upload." });
      return;
    }
    if (error instanceof UnsupportedFileTypeError) {
      res.status(400).json({ error: error.message });
      return;
    }
    next(error);
  });
}

function isDuplicateContentHashError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505" &&
    "constraint" in error &&
    error.constraint === "idx_documents_user_active_content_hash"
  );
}

function isActiveVersionConflictError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505" &&
    "constraint" in error &&
    error.constraint === "idx_documents_user_logical_active"
  );
}

function getDocumentSummaryFailureContext(
  error: DocumentSummaryGenerationError
): {
  stage: string;
  causeName?: string;
  providerStatus?: number;
  providerCode?: string;
  providerType?: string;
} {
  const details: {
    stage: string;
    causeName?: string;
    providerStatus?: number;
    providerCode?: string;
    providerType?: string;
  } = { stage: error.failureStage };
  const cause = error.cause;
  if (cause instanceof Error) details.causeName = cause.name;
  if (typeof cause !== "object" || cause === null) return details;
  if ("status" in cause && typeof cause.status === "number") {
    details.providerStatus = cause.status;
  }
  if ("code" in cause && typeof cause.code === "string") {
    details.providerCode = cause.code;
  }
  if ("type" in cause && typeof cause.type === "string") {
    details.providerType = cause.type;
  }
  return details;
}

router.get(
  "/",
  limitDocumentListByIp,
  requireAuth,
  limitDocumentListByUser,
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const result = await pool.query(
        `SELECT id, title, file_name AS "fileName", version, summary,
                suggested_questions AS "suggestedQuestions",
                created_at AS "createdAt"
         FROM documents
         WHERE user_id = $1 AND is_active = TRUE
         ORDER BY created_at DESC`,
        [req.userId]
      );
      res.json({ documents: result.rows });
    } catch (err) {
      console.error(
        JSON.stringify({
          event: "document.list",
          requestId: getRequestId(res),
          userId: req.userId,
          status: "error",
          errorCode: getErrorCode(err),
        })
      );
      res.status(500).json({ error: "Failed to fetch documents" });
    }
  }
);

router.delete(
  "/:id",
  limitDocumentListByIp,
  requireAuth,
  limitDocumentListByUser,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const documentId = Number(req.params.id);
    if (!Number.isSafeInteger(documentId) || documentId < 1) {
      res.status(400).json({ error: "Invalid document ID" });
      return;
    }

    let client: PoolClient | null = null;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const document = await client.query<{ id: number }>(
        `SELECT id
         FROM documents
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [documentId, req.userId]
      );
      if (document.rows.length === 0) {
        await client.query("ROLLBACK");
        console.info(
          JSON.stringify({
            event: "document.delete",
            requestId: getRequestId(res),
            userId: req.userId,
            documentId,
            status: "not_found",
          })
        );
        res.status(404).json({ error: "Document not found" });
        return;
      }

      await client.query(
        `UPDATE chat_messages AS message
         SET sources = COALESCE(
               (
                 SELECT jsonb_agg(source_entry.ref ORDER BY source_entry.ordinality)
                 FROM jsonb_array_elements(message.sources)
                   WITH ORDINALITY AS source_entry(ref, ordinality)
                 WHERE source_entry.ref->>'documentId' <> $1::text
               ),
               '[]'::jsonb
             ),
             content = CASE
               WHEN message.role = 'assistant' THEN $3
               ELSE message.content
             END
         WHERE message.user_id = $2
           AND message.sources @> jsonb_build_array(
             jsonb_build_object('documentId', $1::integer)
           )`,
        [documentId, req.userId, DELETED_DOCUMENT_MESSAGE]
      );

      const deleted = await client.query<{ id: number }>(
        `DELETE FROM documents
         WHERE id = $1 AND user_id = $2
         RETURNING id`,
        [documentId, req.userId]
      );
      if (deleted.rows.length !== 1) {
        throw new Error("Document disappeared during deletion");
      }

      await client.query("COMMIT");
      console.info(
        JSON.stringify({
          event: "document.delete",
          requestId: getRequestId(res),
          userId: req.userId,
          documentId,
          status: "success",
        })
      );
      res.status(204).end();
    } catch (error) {
      if (client) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error(
            JSON.stringify({
              event: "document.delete.rollback",
              requestId: getRequestId(res),
              userId: req.userId,
              documentId,
              status: "error",
              errorCode: getErrorCode(rollbackError),
            })
          );
        }
      }
      console.error(
        JSON.stringify({
          event: "document.delete",
          requestId: getRequestId(res),
          userId: req.userId,
          documentId,
          status: "error",
          errorCode: getErrorCode(error),
        })
      );
      res.status(500).json({ error: "Failed to delete document" });
    } finally {
      client?.release();
    }
  }
);

router.post(
  "/",
  limitDocumentUploadsByIp,
  requireAuth,
  limitDocumentUploadsByUser,
  handleSingleFileUpload,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const file = req.file;
    if (!file) {
      console.warn(
        JSON.stringify({
          event: "document.upload",
          requestId: getRequestId(res),
          userId: req.userId,
          documentId: null,
          chunkCount: 0,
          status: "rejected",
          error: "No file uploaded",
        })
      );
      res.status(400).json({ error: "No file uploaded" });
      return;
    }

    if (file.buffer.length === 0) {
      console.warn(
        JSON.stringify({
          event: "document.upload",
          requestId: getRequestId(res),
          userId: req.userId,
          documentId: null,
          chunkCount: 0,
          status: "rejected",
          errorCode: "EMPTY_FILE",
        })
      );
      res.status(400).json({ error: "The uploaded file is empty." });
      return;
    }

    const contentHash = createHash("sha256").update(file.buffer).digest("hex");
    const logicalName = file.originalname.trim().toLowerCase();
    let documentId: number | null = null;
    let supersededDocumentId: number | null = null;
    let chunkCount = 0;

    try {
      const duplicate = await pool.query(
        `SELECT id
         FROM documents
         WHERE user_id = $1
           AND content_hash = $2
           AND is_active = TRUE`,
        [req.userId, contentHash]
      );
      if (duplicate.rows.length > 0) {
        console.info(
          JSON.stringify({
            event: "document.upload",
            requestId: getRequestId(res),
            userId: req.userId,
            documentId: duplicate.rows[0].id,
            chunkCount: 0,
            status: "duplicate",
          })
        );
        res.status(409).json({ error: "This file has already been uploaded" });
        return;
      }

      const pages = await extractTextFromFile(
        file.buffer,
        file.originalname,
        file.mimetype
      );
      const chunks = chunkText(pages);
      chunkCount = chunks.length;

      if (chunks.length === 0) {
        res
          .status(400)
          .json({ error: "Could not extract readable text from the file" });
        return;
      }

      const documentSummary = await generateDocumentSummary(chunks);
      const embeddings = await createEmbeddingsBatch(
        chunks.map((chunk) => chunk.content)
      );
      const client = await pool.connect();

      let doc: UploadedDocument;
      try {
        await client.query("BEGIN");
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
          [String(req.userId), logicalName]
        );

        const duplicateAfterLock = await client.query(
          `SELECT id
           FROM documents
           WHERE user_id = $1
             AND content_hash = $2
             AND is_active = TRUE`,
          [req.userId, contentHash]
        );
        if (duplicateAfterLock.rows.length > 0) {
          await client.query("ROLLBACK");
          console.info(
            JSON.stringify({
              event: "document.upload",
              requestId: getRequestId(res),
              userId: req.userId,
              documentId: duplicateAfterLock.rows[0].id,
              chunkCount: 0,
              status: "duplicate",
            })
          );
          res.status(409).json({ error: "This file has already been uploaded" });
          return;
        }

        const previousVersions = await client.query<{ maxVersion: number }>(
          `SELECT COALESCE(MAX(version), 0)::integer AS "maxVersion"
           FROM documents
           WHERE user_id = $1 AND logical_name = $2`,
          [req.userId, logicalName]
        );
        const version = previousVersions.rows[0].maxVersion + 1;
        const superseded = await client.query<{ id: number }>(
          `UPDATE documents
           SET is_active = FALSE, superseded_at = NOW()
           WHERE user_id = $1 AND logical_name = $2 AND is_active = TRUE
           RETURNING id`,
          [req.userId, logicalName]
        );
        supersededDocumentId = superseded.rows[0]?.id ?? null;

        const docInsert = await client.query<UploadedDocument>(
          `INSERT INTO documents
             (user_id, title, file_name, content_hash, logical_name, version,
              is_active, summary, suggested_questions)
           VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7, $8::jsonb)
           RETURNING id, title, file_name AS "fileName", version,
                     summary, suggested_questions AS "suggestedQuestions",
                     created_at AS "createdAt"`,
          [
            req.userId,
            file.originalname,
            file.originalname,
            contentHash,
            logicalName,
            version,
            documentSummary.summary,
            JSON.stringify(documentSummary.suggestedQuestions),
          ]
        );
        doc = docInsert.rows[0];
        documentId = doc.id;

        for (let i = 0; i < chunks.length; i++) {
          const vectorLiteral = `[${embeddings[i].join(",")}]`;
          await client.query(
            `INSERT INTO document_chunks
              (document_id, user_id, chunk_index, content, embedding, page_number, section_title)
             VALUES ($1, $2, $3, $4, $5::vector, $6, $7)`,
            [
              doc.id,
              req.userId,
              chunks[i].chunkIndex,
              chunks[i].content,
              vectorLiteral,
              chunks[i].pageNumber,
              chunks[i].sectionTitle,
            ]
          );
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }

      console.info(
        JSON.stringify({
          event: "document.upload",
          requestId: getRequestId(res),
          userId: req.userId,
          documentId: doc.id,
          version: doc.version,
          supersededDocumentId,
          chunkCount,
          status: "success",
        })
      );
      res.status(201).json({
        document: doc,
        chunksCreated: chunks.length,
      });
    } catch (err) {
      if (err instanceof PdfExtractionError) {
        console.error(
          JSON.stringify({
            event: "document.upload",
            requestId: getRequestId(res),
            userId: req.userId,
            documentId,
            chunkCount,
            status: "error",
            errorCode: getErrorCode(err),
          })
        );
        res.status(400).json({ error: err.message });
        return;
      }
      if (err instanceof DocumentSummaryGenerationError) {
        console.error(
          JSON.stringify({
            event: "document.upload",
            requestId: getRequestId(res),
            userId: req.userId,
            documentId,
            chunkCount,
            status: "error",
            errorCode: getErrorCode(err),
            summaryFailure: getDocumentSummaryFailureContext(err),
          })
        );
        res.status(502).json({
          error: "Could not generate the document summary. Please try again.",
        });
        return;
      }
      if (isDuplicateContentHashError(err)) {
        console.info(
          JSON.stringify({
            event: "document.upload",
            requestId: getRequestId(res),
            userId: req.userId,
            documentId,
            chunkCount,
            status: "duplicate",
          })
        );
        res.status(409).json({ error: "This file has already been uploaded" });
        return;
      }
      if (isActiveVersionConflictError(err)) {
        console.info(
          JSON.stringify({
            event: "document.upload",
            requestId: getRequestId(res),
            userId: req.userId,
            documentId,
            supersededDocumentId,
            chunkCount,
            status: "version_conflict",
          })
        );
        res.status(409).json({
          error: "This document was updated concurrently. Please retry the upload.",
        });
        return;
      }
      console.error(
        JSON.stringify({
          event: "document.upload",
          requestId: getRequestId(res),
          userId: req.userId,
          documentId,
          supersededDocumentId,
          chunkCount,
          status: "error",
          errorCode: getErrorCode(err),
          embeddingBatch: getEmbeddingBatchContext(err),
        })
      );
      res.status(500).json({ error: "Failed to process and index document" });
    }
  }
);

export default router;