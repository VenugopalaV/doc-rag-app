import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { env } from "../src/config/env";

const apiBaseUrl = "http://localhost:4000";
const createdEmails: string[] = [];
const database = new Pool({ connectionString: env.databaseUrl });

interface TestUser {
  email: string;
  token: string;
}

interface StreamEvent {
  type: string;
  content?: string;
  sessionId?: number;
  sources?: Array<{ documentId: number }>;
}

async function apiRequest(
  path: string,
  token?: string,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return fetch(new URL(path, apiBaseUrl), { ...init, headers });
}

async function expectStatus(
  response: Response,
  expected: number,
  operation: string
): Promise<void> {
  assert.equal(response.status, expected, `${operation} returned ${response.status}`);
}

async function createTestUser(): Promise<TestUser> {
  const email = `smoke-${randomUUID()}@example.test`;
  createdEmails.push(email);
  const response = await apiRequest("/api/auth/signup", undefined, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: randomUUID() }),
  });
  await expectStatus(response, 201, "Signup");
  const data = (await response.json()) as { token: string };
  assert.ok(data.token);
  return { email, token: data.token };
}

async function parseChatEvents(response: Response): Promise<StreamEvent[]> {
  await expectStatus(response, 200, "Chat request");
  assert.match(response.headers.get("content-type") || "", /text\/event-stream/);
  const body = await response.text();
  return body
    .split(/\r?\n\r?\n/)
    .flatMap((eventText) => {
      const dataLine = eventText
        .split(/\r?\n/)
        .find((line) => line.startsWith("data:"));
      return dataLine
        ? [JSON.parse(dataLine.slice("data:".length).trim()) as StreamEvent]
        : [];
    });
}

async function runSmokeTest(): Promise<void> {
  const unauthenticated = await apiRequest("/api/documents");
  await expectStatus(unauthenticated, 401, "Unauthenticated document request");
  assert.ok(unauthenticated.headers.get("x-request-id"));

  const userA = await createTestUser();
  const userB = await createTestUser();
  const marker = `RAG_SMOKE_${randomUUID().replace(/-/g, "")}`;
  const documentText =
    `The Quasar relay service uses port 6387. Its private marker is ${marker}.`;

  const form = new FormData();
  form.append(
    "file",
    new Blob([documentText], { type: "text/plain" }),
    "smoke.txt"
  );
  const uploadResponse = await apiRequest("/api/documents", userA.token, {
    method: "POST",
    body: form,
  });
  await expectStatus(uploadResponse, 201, "Document upload");
  const upload = (await uploadResponse.json()) as {
    document: { id: number };
    chunksCreated: number;
  };
  assert.ok(upload.document.id > 0);
  assert.ok(upload.chunksCreated > 0);

  const duplicateForm = new FormData();
  duplicateForm.append(
    "file",
    new Blob([documentText], { type: "text/plain" }),
    "smoke.txt"
  );
  await expectStatus(
    await apiRequest("/api/documents", userA.token, {
      method: "POST",
      body: duplicateForm,
    }),
    409,
    "Duplicate upload"
  );
  const persistedChunkCount = await database.query<{ count: number }>(
    `SELECT COUNT(*)::integer AS count
     FROM document_chunks dc
     JOIN documents d ON d.id = dc.document_id
     WHERE d.id = $1 AND d.user_id = (
       SELECT id FROM users WHERE email = $2
     )`,
    [upload.document.id, userA.email]
  );
  assert.equal(persistedChunkCount.rows[0].count, upload.chunksCreated);

  const emptyForm = new FormData();
  emptyForm.append("file", new Blob([], { type: "text/plain" }), "empty.txt");
  await expectStatus(
    await apiRequest("/api/documents", userA.token, {
      method: "POST",
      body: emptyForm,
    }),
    400,
    "Empty file rejection"
  );

  const unsupportedForm = new FormData();
  unsupportedForm.append(
    "file",
    new Blob(["unsupported"], { type: "application/octet-stream" }),
    "unsupported.exe"
  );
  await expectStatus(
    await apiRequest("/api/documents", userA.token, {
      method: "POST",
      body: unsupportedForm,
    }),
    400,
    "Unsupported file rejection"
  );

  const userADocumentsResponse = await apiRequest(
    "/api/documents",
    userA.token
  );
  await expectStatus(userADocumentsResponse, 200, "User A document list");
  const userADocuments = (await userADocumentsResponse.json()) as {
    documents: Array<{ id: number }>;
  };
  assert.ok(userADocuments.documents.some((doc) => doc.id === upload.document.id));

  const userBDocumentsResponse = await apiRequest(
    "/api/documents",
    userB.token
  );
  await expectStatus(userBDocumentsResponse, 200, "User B document list");
  const userBDocuments = (await userBDocumentsResponse.json()) as {
    documents: Array<{ id: number }>;
  };
  assert.ok(!userBDocuments.documents.some((doc) => doc.id === upload.document.id));

  const createSessionResponse = await apiRequest(
    "/api/chat/sessions",
    userA.token,
    { method: "POST" }
  );
  await expectStatus(createSessionResponse, 201, "Chat session creation");
  const { session } = (await createSessionResponse.json()) as {
    session: { id: number };
  };

  const firstTurn = await parseChatEvents(
    await apiRequest("/api/chat", userA.token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question: "Which service is described in the smoke note?",
        documentId: upload.document.id,
        sessionId: session.id,
      }),
    })
  );
  assert.ok(
    firstTurn.some(
      (event) =>
        event.type === "sources" &&
        event.sources?.some((source) => source.documentId === upload.document.id)
    ),
    "Grounded chat should cite the uploaded document"
  );

  const followUp = await parseChatEvents(
    await apiRequest("/api/chat", userA.token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question: "What port does that service use?",
        documentId: upload.document.id,
        sessionId: session.id,
      }),
    })
  );
  const followUpAnswer = followUp
    .filter((event) => event.type === "token")
    .map((event) => event.content || "")
    .join("");
  assert.match(followUpAnswer, /6387/, "Follow-up should resolve the service reference");

  const storedSessionResponse = await apiRequest(
    `/api/chat/sessions/${session.id}`,
    userA.token
  );
  await expectStatus(storedSessionResponse, 200, "Chat history reload");
  const storedSession = (await storedSessionResponse.json()) as {
    messages: Array<{
      role: "user" | "assistant";
      sources: Array<{ documentId: number }>;
    }>;
  };
  assert.equal(storedSession.messages.length, 4);
  assert.ok(
    storedSession.messages.some(
      (message) =>
        message.role === "assistant" &&
        message.sources.some((source) => source.documentId === upload.document.id)
    ),
    "Assistant source metadata should persist with the conversation"
  );

  const crossUserSessionResponse = await apiRequest(
    `/api/chat/sessions/${session.id}`,
    userB.token
  );
  await expectStatus(crossUserSessionResponse, 404, "Cross-user chat history access");

  const userBSessionResponse = await apiRequest(
    "/api/chat/sessions",
    userB.token,
    { method: "POST" }
  );
  await expectStatus(userBSessionResponse, 201, "User B chat session creation");
  const userBSession = (await userBSessionResponse.json()) as {
    session: { id: number };
  };
  const crossUserRetrieval = await parseChatEvents(
    await apiRequest("/api/chat", userB.token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question: "What is the private marker in the Quasar note?",
        documentId: upload.document.id,
        sessionId: userBSession.session.id,
      }),
    })
  );
  const crossUserSources = crossUserRetrieval.find(
    (event) => event.type === "sources"
  );
  assert.deepEqual(
    crossUserSources?.sources,
    [],
    "User B must not retrieve User A's document chunks"
  );

  await expectStatus(
    await apiRequest(`/api/documents/${upload.document.id}`, userB.token, {
      method: "DELETE",
    }),
    404,
    "Cross-user document deletion"
  );
  const documentAfterCrossUserDelete = await database.query<{
    count: number;
  }>("SELECT COUNT(*)::integer AS count FROM documents WHERE id = $1", [
    upload.document.id,
  ]);
  assert.equal(documentAfterCrossUserDelete.rows[0].count, 1);

  await expectStatus(
    await apiRequest(`/api/documents/${upload.document.id}`, userA.token, {
      method: "DELETE",
    }),
    204,
    "Document deletion"
  );

  const remainingDocuments = await database.query<{ count: number }>(
    "SELECT COUNT(*)::integer AS count FROM documents WHERE id = $1",
    [upload.document.id]
  );
  assert.equal(remainingDocuments.rows[0].count, 0);
  const remainingChunks = await database.query<{ count: number }>(
    "SELECT COUNT(*)::integer AS count FROM document_chunks WHERE document_id = $1",
    [upload.document.id]
  );
  assert.equal(remainingChunks.rows[0].count, 0);

  const postDeleteChat = await parseChatEvents(
    await apiRequest("/api/chat", userA.token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question: "What port did the Quasar relay service use?",
        sessionId: session.id,
      }),
    })
  );
  const postDeleteSources = postDeleteChat.find(
    (event) => event.type === "sources"
  );
  const postDeleteAnswer = postDeleteChat
    .filter((event) => event.type === "token")
    .map((event) => event.content || "")
    .join("");
  assert.deepEqual(postDeleteSources?.sources, []);
  assert.equal(
    postDeleteAnswer,
    "I couldn't find the answer in your uploaded documents.",
    "Chat must not answer using deleted document content"
  );

  const sanitizedSessionResponse = await apiRequest(
    `/api/chat/sessions/${session.id}`,
    userA.token
  );
  await expectStatus(sanitizedSessionResponse, 200, "Sanitized chat history reload");
  const sanitizedSession = (await sanitizedSessionResponse.json()) as {
    messages: Array<{
      role: "user" | "assistant";
      content: string;
      sources: Array<{ documentId: number }>;
    }>;
  };
  assert.ok(
    sanitizedSession.messages.every((message) =>
      message.sources.every((source) => source.documentId !== upload.document.id)
    ),
    "Saved chat history must not retain citations to the deleted document"
  );
  assert.ok(
    sanitizedSession.messages.some(
      (message) =>
        message.role === "assistant" &&
        message.content ===
          "This response referenced a deleted document and is no longer available."
    ),
    "Saved answers based on the deleted document must be invalidated"
  );
}

async function main(): Promise<void> {
  let failure: unknown;
  try {
    await runSmokeTest();
  } catch (error) {
    failure = error;
  }

  try {
    if (createdEmails.length > 0) {
      await database.query(
        "DELETE FROM users WHERE email = ANY($1::text[])",
        [createdEmails]
      );
    }
  } catch {
    if (!failure) failure = new Error("Smoke-test data cleanup failed");
  } finally {
    await database.end();
  }

  if (failure) throw failure;
  console.log(
    "Smoke tests passed: auth, isolation, ingestion, grounded follow-up, history, and hard deletion."
  );
}

main().catch((error: unknown) => {
  console.error(
    "Smoke tests failed:",
    error instanceof Error ? error.message : "unknown error"
  );
  process.exitCode = 1;
});
