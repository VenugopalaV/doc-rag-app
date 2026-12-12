import { Router, Response } from "express";
import { PoolClient } from "pg";
import { pool } from "../db/pool";
import { AuthRequest, requireAuth } from "../middleware/auth";
import {
  createIpRateLimiter,
  createUserRateLimiter,
} from "../middleware/rateLimit";
import {
  ABSTENTION_ANSWER,
  ChatTurn,
  createEmbedding,
  rewriteSearchQuery,
  streamChatAnswer,
} from "../services/geminiService";
import { env } from "../config/env";

const router = Router();
const MAX_VECTOR_DISTANCE = env.maxVectorDistance;
const RETRIEVAL_TOP_K = 5;
const limitChatRequestsByUser = createUserRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  message: "Too many chat requests. Please try again in a minute.",
});
const limitChatRequestsByIp = createIpRateLimiter({
  windowMs: 60_000,
  maxRequests: 30,
  message: "Too many chat requests from this network. Please try again shortly.",
});
const limitSessionRequestsByUser = createUserRateLimiter({
  windowMs: 60_000,
  maxRequests: 120,
  message: "Too many chat-session requests. Please try again shortly.",
});
const limitSessionRequestsByIp = createIpRateLimiter({
  windowMs: 60_000,
  maxRequests: 300,
  message: "Too many chat-session requests from this network. Please try again shortly.",
});

interface ChatMatch {
  documentId: number;
  fileName: string;
  chunkIndex: number;
  pageNumber: number | null;
  sectionTitle: string | null;
  content: string;
  score: number;
  distance: number;
}

interface ChatSession {
  id: number;
  title: string;
  updatedAt: Date;
}

interface ChatHistoryRow extends ChatTurn {
  id: number;
}

interface ChatMessageRow {
  id: number;
  role: "user" | "assistant";
  content: string;
  sources: unknown;
  createdAt: Date;
}

interface ChatRequestContext {
  sessionId: number;
  history: ChatTurn[];
}

function requestId(res: Response): string | null {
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

function getProviderStatus(error: unknown): number | null {
  return typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number"
    ? error.status
    : null;
}

function getErrorContext(error: unknown): {
  errorName?: string;
  errorCode?: string;
  providerStatus?: number;
  providerType?: string;
  causeName?: string;
} {
  const context: {
    errorName?: string;
    errorCode?: string;
    providerStatus?: number;
    providerType?: string;
    causeName?: string;
  } = {};
  if (error instanceof Error) {
    context.errorName = error.name;
    if ("cause" in error && error.cause instanceof Error) {
      context.causeName = error.cause.name;
    }
  }
  if (typeof error !== "object" || error === null) return context;
  if ("code" in error && typeof error.code === "string") {
    context.errorCode = error.code;
  }
  if ("status" in error && typeof error.status === "number") {
    context.providerStatus = error.status;
  }
  if ("type" in error && typeof error.type === "string") {
    context.providerType = error.type;
  }
  return context;
}

async function createChatSession(userId: number): Promise<ChatSession> {
  const result = await pool.query<ChatSession>(
    `INSERT INTO chat_sessions (user_id)
     VALUES ($1)
     RETURNING id, title, updated_at AS "updatedAt"`,
    [userId]
  );
  return result.rows[0];
}

async function saveUserTurn(
  userId: number,
  question: string,
  requestedSessionId: number | null
): Promise<ChatRequestContext | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    let session: ChatSession | undefined;
    if (requestedSessionId === null) {
      const created = await client.query<ChatSession>(
        `INSERT INTO chat_sessions (user_id, title)
         VALUES ($1, LEFT($2, 100))
         RETURNING id, title, updated_at AS "updatedAt"`,
        [userId, question]
      );
      session = created.rows[0];
    } else {
      const existing = await client.query<ChatSession>(
        `SELECT id, title, updated_at AS "updatedAt"
         FROM chat_sessions
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [requestedSessionId, userId]
      );
      session = existing.rows[0];
      if (!session) {
        await client.query("ROLLBACK");
        return null;
      }
    }

    const previousTurns = await client.query<ChatHistoryRow>(
      `SELECT id, role, content
       FROM chat_messages
       WHERE session_id = $1 AND user_id = $2
       ORDER BY id DESC
       LIMIT 6`,
      [session.id, userId]
    );
    const history = previousTurns.rows.reverse().map(({ role, content }) => ({
      role,
      content,
    }));

    await client.query(
      `INSERT INTO chat_messages (session_id, user_id, role, content)
       VALUES ($1, $2, 'user', $3)`,
      [session.id, userId, question]
    );
    await client.query(
      `UPDATE chat_sessions
       SET title = CASE WHEN title = 'New chat' THEN LEFT($3, 100) ELSE title END,
           updated_at = NOW()
       WHERE id = $1 AND user_id = $2
      `,
      [session.id, userId, question]
    );
    await client.query("COMMIT");

    return {
      sessionId: session.id,
      history,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function saveAssistantTurn(
  userId: number,
  sessionId: number,
  content: string,
  sources: unknown[]
): Promise<void> {
  const client: PoolClient = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO chat_messages (session_id, user_id, role, content, sources)
       VALUES ($1, $2, 'assistant', $3, $4::jsonb)`,
      [sessionId, userId, content, JSON.stringify(sources)]
    );
    await client.query(
      `UPDATE chat_sessions
       SET updated_at = NOW()
       WHERE id = $1 AND user_id = $2`,
      [sessionId, userId]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

router.get(
  "/sessions",
  limitSessionRequestsByIp,
  requireAuth,
  limitSessionRequestsByUser,
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const result = await pool.query<ChatSession>(
        `SELECT id, title, updated_at AS "updatedAt"
         FROM chat_sessions
         WHERE user_id = $1
         ORDER BY updated_at DESC
         LIMIT 100`,
        [req.userId]
      );
      res.json({ sessions: result.rows });
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "chat.sessions.list",
          requestId: requestId(res),
          userId: req.userId,
          status: "error",
          errorCode: getErrorCode(error),
        })
      );
      res.status(500).json({ error: "Failed to fetch chat sessions" });
    }
  }
);

router.post(
  "/sessions",
  limitSessionRequestsByIp,
  requireAuth,
  limitSessionRequestsByUser,
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const userId = req.userId;
      if (userId === undefined) {
        res.status(401).json({ error: "Authentication is required" });
        return;
      }
      const session = await createChatSession(userId);
      console.info(
        JSON.stringify({
          event: "chat.session.create",
          requestId: requestId(res),
          userId: req.userId,
          sessionId: session.id,
          status: "success",
        })
      );
      res.status(201).json({ session });
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "chat.session.create",
          requestId: requestId(res),
          userId: req.userId,
          status: "error",
          errorCode: getErrorCode(error),
        })
      );
      res.status(500).json({ error: "Failed to create chat session" });
    }
  }
);

router.get(
  "/sessions/:sessionId",
  limitSessionRequestsByIp,
  requireAuth,
  limitSessionRequestsByUser,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const sessionId = Number(req.params.sessionId);
    if (!Number.isSafeInteger(sessionId) || sessionId < 1) {
      res.status(400).json({ error: "Invalid chat session ID" });
      return;
    }

    try {
      const sessionResult = await pool.query<ChatSession>(
        `SELECT id, title, updated_at AS "updatedAt"
         FROM chat_sessions
         WHERE id = $1 AND user_id = $2`,
        [sessionId, req.userId]
      );
      const session = sessionResult.rows[0];
      if (!session) {
        res.status(404).json({ error: "Chat session not found" });
        return;
      }

      const messageResult = await pool.query<ChatMessageRow>(
        `SELECT id, role, content, sources, created_at AS "createdAt"
         FROM chat_messages
         WHERE session_id = $1 AND user_id = $2
         ORDER BY id ASC`,
        [sessionId, req.userId]
      );
      res.json({ session, messages: messageResult.rows });
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "chat.session.read",
          requestId: requestId(res),
          userId: req.userId,
          sessionId,
          status: "error",
          errorCode: getErrorCode(error),
        })
      );
      res.status(500).json({ error: "Failed to fetch chat session" });
    }
  }
);

router.post(
  "/",
  limitChatRequestsByIp,
  requireAuth,
  limitChatRequestsByUser,
  async (req: AuthRequest, res: Response): Promise<void> => {
    const body = (req.body && typeof req.body === "object"
      ? req.body
      : {}) as {
      question?: unknown;
      documentId?: unknown;
      sessionId?: unknown;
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

    let requestedSessionId: number | null = null;
    if (body.sessionId !== undefined && body.sessionId !== null) {
      if (
        typeof body.sessionId !== "number" ||
        !Number.isSafeInteger(body.sessionId) ||
        body.sessionId < 1
      ) {
        res.status(400).json({ error: "Invalid chat session ID" });
        return;
      }
      requestedSessionId = body.sessionId;
    }

    const userId = req.userId;
    if (userId === undefined) {
      res.status(401).json({ error: "Authentication is required" });
      return;
    }

    const question = body.question.trim();
    const requestStartedAt = Date.now();
    let retrievalMs: number | null = null;
    let rewriteLatencyMs: number | null = null;
    let llmLatencyMs: number | null = null;
    let promptTokens: number | null = null;
    let completionTokens: number | null = null;
    let failureStage = "save_user_turn";
    let retrievedChunkCount = 0;
    let cosineDistances: Array<{
      documentId: number;
      chunkIndex: number;
      distance: number;
    }> = [];
    let retrievalCandidateCount = 0;
    let retrievalCompleted = false;
    let responseStarted = false;
    let activeSessionId: number | null = null;

    const getTokenStatus = (): string => {
      if (!retrievalCompleted) return "unavailable";
      if (retrievedChunkCount === 0) return "not_applicable";
      return promptTokens === null || completionTokens === null
        ? "unavailable"
        : "reported";
    };

    const sendEvent = (event: Record<string, unknown>) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    try {
      const context = await saveUserTurn(
        userId,
        question,
        requestedSessionId
      );
      if (!context) {
        res.status(404).json({ error: "Chat session not found" });
        return;
      }
      activeSessionId = context.sessionId;

      failureStage = "query_rewrite";
      const rewriteStartedAt = Date.now();
      const retrievalQuery = await rewriteSearchQuery(question, context.history);
      rewriteLatencyMs = Date.now() - rewriteStartedAt;

      failureStage = "query_embedding";
      const qEmbedding = await createEmbedding(retrievalQuery);
      const vectorLiteral = `[${qEmbedding.join(",")}]`;

      failureStage = "chunk_retrieval";
      const matches = await (async () => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await client.query("SET LOCAL hnsw.ef_search = 80");
          const result = await client.query<ChatMatch>(
        `WITH scoped_chunks AS NOT MATERIALIZED (
           SELECT dc.id, dc.document_id, d.file_name, dc.chunk_index,
                  dc.page_number, dc.section_title, dc.content, dc.embedding
           FROM document_chunks dc
           JOIN documents d
             ON d.id = dc.document_id
            AND d.user_id = $1
            AND d.is_active = TRUE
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
                score,
                distance
         FROM fused_chunks
         WHERE distance IS NOT NULL
         ORDER BY score DESC, distance ASC`,
            [
              userId,
              retrievalQuery,
              vectorLiteral,
              documentId,
            ]
          );
          await client.query("COMMIT");
          return result;
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      })();
      retrievalMs = Date.now() - requestStartedAt;
      const retrievedMatches = matches.rows
        .filter((match) => match.distance <= MAX_VECTOR_DISTANCE)
        .slice(0, RETRIEVAL_TOP_K);
      retrievalCandidateCount = matches.rows.length;
      retrievedChunkCount = retrievedMatches.length;
      retrievalCompleted = true;
      cosineDistances = matches.rows.slice(0, 20).map((match) => ({
        documentId: match.documentId,
        chunkIndex: match.chunkIndex,
        distance: match.distance,
      }));

      const sources = retrievedMatches.map((match) => ({
        documentId: match.documentId,
        filename: match.fileName,
        chunkIndex: match.chunkIndex,
        pageNumber: match.pageNumber,
        sectionTitle: match.sectionTitle,
        snippet:
          match.content.length > 240
            ? `${match.content.slice(0, 240).trimEnd()}...`
            : match.content,
        score: 1 - match.distance,
        similarity: 1 - match.distance,
        distance: match.distance,
      }));

      res.status(200).set({
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      responseStarted = true;
      res.flushHeaders();
      sendEvent({
        type: "sources",
        sessionId: activeSessionId,
        sources,
      });

      let answer = "";
      if (retrievedMatches.length === 0) {
        answer = ABSTENTION_ANSWER;
        sendEvent({ type: "token", content: answer });
      } else {
        failureStage = "answer_generation";
        const contextChunks = retrievedMatches.map((match, index) => {
          const locator = match.pageNumber
            ? `page ${match.pageNumber}`
            : match.sectionTitle || `chunk ${match.chunkIndex + 1}`;
          return `Source ${index + 1}: ${match.fileName}, ${locator}, chunk ${
            match.chunkIndex + 1
          }\n${match.content}`;
        });
        let receivedToken = false;
        const llmStartedAt = Date.now();

        for await (const update of streamChatAnswer(question, contextChunks)) {
          if (res.destroyed) break;
          if (update.type === "token") {
            receivedToken = true;
            answer += update.content;
            sendEvent(update);
          } else {
            promptTokens = update.promptTokens;
            completionTokens = update.completionTokens;
          }
        }
        llmLatencyMs = Date.now() - llmStartedAt;

        if (res.destroyed) {
          console.info(
            JSON.stringify({
              event: "chat.request",
              requestId: requestId(res),
              userId,
              documentId,
              sessionId: activeSessionId,
              retrievedChunkCount,
              retrievalCandidateCount,
              cosineDistances,
              cosineDistanceThreshold: MAX_VECTOR_DISTANCE,
              retrievalTopK: RETRIEVAL_TOP_K,
              retrievalMs,
              rewriteLatencyMs,
              llmLatencyMs,
              durationMs: Date.now() - requestStartedAt,
              status: "disconnected",
            })
          );
          return;
        }
        if (!receivedToken) {
          answer = ABSTENTION_ANSWER;
          sendEvent({ type: "token", content: answer });
        }
      }

      failureStage = "assistant_turn_save";
      await saveAssistantTurn(userId, activeSessionId, answer, sources);
      sendEvent({ type: "done" });
      console.info(
        JSON.stringify({
          event: "chat.request",
          requestId: requestId(res),
          userId,
          documentId,
          sessionId: activeSessionId,
          retrievedChunkCount,
          retrievalCandidateCount,
          cosineDistances,
          cosineDistanceThreshold: MAX_VECTOR_DISTANCE,
          retrievalTopK: RETRIEVAL_TOP_K,
          retrievalMs,
          rewriteLatencyMs,
          llmLatencyMs,
          durationMs: Date.now() - requestStartedAt,
          tokenStatus: getTokenStatus(),
          promptTokens,
          completionTokens,
          status: res.destroyed ? "disconnected" : "success",
        })
      );
      if (!res.destroyed) res.end();
    } catch (err) {
      const rateLimited = getProviderStatus(err) === 429;
      const errorMessage = rateLimited
        ? "Gemini rate limit reached. Check your API quota or wait before retrying."
        : "Failed to generate answer";
      console.error(
        JSON.stringify({
          event: "chat.request",
          requestId: requestId(res),
          userId,
          documentId,
          sessionId: activeSessionId,
          retrievedChunkCount,
          retrievalCandidateCount,
          cosineDistances,
          cosineDistanceThreshold: MAX_VECTOR_DISTANCE,
          retrievalTopK: RETRIEVAL_TOP_K,
          retrievalMs,
          rewriteLatencyMs,
          llmLatencyMs,
          durationMs: Date.now() - requestStartedAt,
          tokenStatus: getTokenStatus(),
          promptTokens,
          completionTokens,
          status: "error",
          errorCode: getErrorCode(err),
          failureStage,
          errorContext: getErrorContext(err),
        })
      );
      if (responseStarted) {
        if (!res.destroyed) {
          sendEvent({ type: "error", error: errorMessage });
          res.end();
        }
      } else {
        res
          .status(rateLimited ? 429 : 500)
          .json({ error: errorMessage });
      }
    }
  }
);

export default router;
