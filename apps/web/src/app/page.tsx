"use client";

import { ChangeEvent, FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type {
  ChatMessage,
  ChatSession,
  ChatSource,
  DocumentItem,
} from "@/lib/types";

export default function HomePage() {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string>("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [docs, setDocs] = useState<DocumentItem[]>([]);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      content: "Upload a document on the left, then ask a question about what's inside.",
    },
  ]);
  const [chatSessions, setChatSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<number | null>(null);
  const [chatSessionError, setChatSessionError] = useState<string | null>(null);
  const [loadingChatSession, setLoadingChatSession] = useState(false);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [selectedDocumentId, setSelectedDocumentId] = useState("all");
  const [expandedSourceId, setExpandedSourceId] = useState<string | null>(null);
  const [documentToDelete, setDocumentToDelete] =
    useState<DocumentItem | null>(null);
  const [deletingDocumentId, setDeletingDocumentId] = useState<number | null>(
    null
  );
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const hasActiveFileMatch =
    selectedFile !== null &&
    docs.some(
      (doc) =>
        (doc.fileName || doc.title).trim().toLowerCase() ===
        selectedFile.name.trim().toLowerCase()
    );

  useEffect(() => {
    const savedToken = localStorage.getItem("docrag_token");
    if (!savedToken) {
      router.replace("/login");
      return;
    }

    async function initializeSession() {
      try {
        const res = await fetch("/api/auth/me", {
          headers: { Authorization: `Bearer ${savedToken}` },
        });
        if (res.status === 401) {
          handleLogout();
          return;
        }
        if (!res.ok) {
          throw new Error("Could not verify your account.");
        }

        const data = await res.json();
        setUserEmail(data.user.email);
        localStorage.removeItem("docrag_email");
        setToken(savedToken);
        void fetchDocuments(savedToken);
        void refreshChatSessions(savedToken, true);
      } catch {
        setAuthError("Could not verify your account. Please sign in again.");
      }
    }

    void initializeSession();
  }, [router]);

  async function fetchDocuments(authToken: string) {
    try {
      const res = await fetch("/api/documents", {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        handleLogout();
        return;
      }
      if (res.ok) {
        const data = await res.json();
        const documents: DocumentItem[] = data.documents || [];
        setDocs(documents);
        setSelectedDocumentId((selectedId) =>
          selectedId !== "all" &&
          !documents.some((doc) => String(doc.id) === selectedId)
            ? "all"
            : selectedId
        );
      }
    } catch {
      // Ignore transient network error on initial load before API is started
    }
  }

  async function refreshChatSessions(
    authToken: string,
    selectLatest = false
  ) {
    try {
      const res = await fetch("/api/chat/sessions", {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        handleLogout();
        return;
      }
      if (!res.ok) throw new Error("Could not load saved chats.");

      const data = (await res.json()) as { sessions: ChatSession[] };
      setChatSessions(data.sessions);
      setChatSessionError(null);
      if (selectLatest && data.sessions.length > 0) {
        await loadChatSession(authToken, data.sessions[0].id);
      }
    } catch {
      setChatSessionError("Could not load saved chats.");
    }
  }

  async function loadChatSession(authToken: string, sessionId: number) {
    setLoadingChatSession(true);
    setChatSessionError(null);
    try {
      const res = await fetch(`/api/chat/sessions/${sessionId}`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        handleLogout();
        return;
      }
      const data = (await res.json()) as {
        session: ChatSession;
        messages: Array<{
          id: number;
          role: "user" | "assistant";
          content: string;
          sources?: ChatSource[];
        }>;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Could not load this chat.");
      }

      setActiveSessionId(data.session.id);
      setMessages(
        data.messages.length
          ? data.messages.map((message) => ({
              id: String(message.id),
              role: message.role,
              content: message.content,
              ...(message.sources?.length ? { sources: message.sources } : {}),
            }))
          : [
              {
                id: `welcome-${data.session.id}`,
                role: "assistant",
                content:
                  "Upload a document on the left, then ask a question about what's inside.",
              },
            ]
      );
      setExpandedSourceId(null);
    } catch (error) {
      setChatSessionError(
        error instanceof Error ? error.message : "Could not load this chat."
      );
    } finally {
      setLoadingChatSession(false);
    }
  }

  async function createChatSession(authToken: string): Promise<ChatSession> {
    const res = await fetch("/api/chat/sessions", {
      method: "POST",
      headers: { Authorization: `Bearer ${authToken}` },
    });
    const data = (await res.json().catch(() => ({}))) as {
      session?: ChatSession;
      error?: string;
    };
    const session = data.session;
    if (!res.ok || !session) {
      throw new Error(data.error || "Could not create a new chat.");
    }

    setChatSessions((previous) => [
      session,
      ...previous.filter((item) => item.id !== session.id),
    ]);
    setActiveSessionId(session.id);
    setChatSessionError(null);
    return session;
  }

  async function handleNewChat() {
    if (!token || asking) return;
    setLoadingChatSession(true);
    try {
      const session = await createChatSession(token);
      setMessages([
        {
          id: `welcome-${session.id}`,
          role: "assistant",
          content:
            "Upload a document on the left, then ask a question about what's inside.",
        },
      ]);
      setExpandedSourceId(null);
    } catch (error) {
      setChatSessionError(
        error instanceof Error ? error.message : "Could not create a new chat."
      );
    } finally {
      setLoadingChatSession(false);
    }
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] || null;
    setSelectedFile(file);
    setUploadStatus(null);
  }

  async function handleUpload(e: FormEvent) {
    e.preventDefault();
    if (!selectedFile || !token) return;

    setUploading(true);
    setUploadStatus(null);

    try {
      const formData = new FormData();
      formData.append("file", selectedFile);

      const res = await fetch("/api/documents", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });

      const data = await res.json();
      if (!res.ok) {
        setUploadStatus(data.error || "Upload failed");
        return;
      }

      const versionLabel =
        typeof data.document?.version === "number"
          ? ` as version ${data.document.version}`
          : "";
      setUploadStatus(`Uploaded "${selectedFile.name}"${versionLabel}`);
      setSelectedFile(null);
      await fetchDocuments(token);
    } catch {
      setUploadStatus("Could not reach the backend server.");
    } finally {
      setUploading(false);
    }
  }

  async function handleDeleteDocument() {
    if (!documentToDelete || !token || deletingDocumentId !== null) return;

    const documentId = documentToDelete.id;
    setDeletingDocumentId(documentId);
    setDeleteError(null);
    try {
      const res = await fetch(`/api/documents/${documentId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        handleLogout();
        return;
      }
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(data.error || "Could not delete this document.");
      }

      setDocs((previous) => previous.filter((doc) => doc.id !== documentId));
      setSelectedDocumentId((selectedId) =>
        selectedId === String(documentId) ? "all" : selectedId
      );
      setMessages((previous) =>
        previous.map((message) => {
          if (
            !message.sources?.some(
              (source) => source.documentId === documentId
            )
          ) {
            return message;
          }
          return {
            ...message,
            content:
              message.role === "assistant"
                ? "This response referenced a deleted document and is no longer available."
                : message.content,
            sources: [],
          };
        })
      );
      setDocumentToDelete(null);
    } catch (error) {
      setDeleteError(
        error instanceof Error ? error.message : "Could not delete this document."
      );
    } finally {
      setDeletingDocumentId(null);
    }
  }

  function handleAsk(e: FormEvent) {
    e.preventDefault();
    void askQuestion(question, selectedDocumentId);
  }

  async function askQuestion(
    questionText: string,
    documentId: string = selectedDocumentId
  ) {
    const trimmed = questionText.trim();
    if (!trimmed || !token || asking) return;

    const assistantId = `${Date.now()}-a`;
    const userMsg: ChatMessage = {
      id: `${Date.now()}-u`,
      role: "user",
      content: trimmed,
    };

    setMessages((prev) => [
      ...prev,
      userMsg,
      { id: assistantId, role: "assistant", content: "" },
    ]);
    setQuestion("");
    setAsking(true);

    try {
      let sessionId = activeSessionId;
      if (sessionId === null) {
        const session = await createChatSession(token);
        sessionId = session.id;
      }

      const res = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          question: trimmed,
          documentId:
            documentId === "all" ? null : Number(documentId),
          sessionId,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Error getting answer.");
      }
      if (!res.body) {
        throw new Error("The server did not provide a streaming response.");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let streamError: string | null = null;
      let receivedDoneEvent = false;

      const handleEvent = (rawEvent: string) => {
        for (const line of rawEvent.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const payload = line.slice("data:".length).trim();
          if (!payload) continue;

          const event = JSON.parse(payload) as {
            type?: string;
            content?: string;
            sources?: ChatSource[];
            error?: string;
            sessionId?: number;
          };
          if (event.type === "sources" && Array.isArray(event.sources)) {
            if (event.sessionId) setActiveSessionId(event.sessionId);
            setMessages((prev) =>
              prev.map((message) =>
                message.id === assistantId
                  ? { ...message, sources: event.sources }
                  : message
              )
            );
          } else if (event.type === "token" && event.content) {
            setMessages((prev) =>
              prev.map((message) =>
                message.id === assistantId
                  ? { ...message, content: message.content + event.content }
                  : message
              )
            );
          } else if (event.type === "error") {
            streamError = event.error || "Failed to generate answer.";
            setMessages((prev) =>
              prev.map((message) =>
                message.id === assistantId
                  ? {
                      ...message,
                      content: message.content
                        ? `${message.content}\n\n${streamError}`
                        : streamError,
                    }
                  : message
              )
            );
          } else if (event.type === "done") {
            receivedDoneEvent = true;
          }
        }
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          buffer += decoder.decode(value, { stream: !done });
          let separator = buffer.indexOf("\n\n");
          while (separator !== -1) {
            handleEvent(buffer.slice(0, separator));
            buffer = buffer.slice(separator + 2);
            separator = buffer.indexOf("\n\n");
          }
          if (done) break;
        }
        if (buffer.trim()) handleEvent(buffer);
      } finally {
        reader.releaseLock();
      }

      if (!receivedDoneEvent && !streamError) {
        throw new Error("The response ended before the answer was complete.");
      }
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Could not reach the backend server.";
      setMessages((prev) =>
        prev.map((item) =>
          item.id === assistantId
            ? {
                ...item,
                content: item.content
                  ? `${item.content}\n\n${message}`
                  : message,
              }
            : item
        )
      );
    } finally {
      setAsking(false);
      void refreshChatSessions(token);
    }
  }

  function handleLogout() {
    localStorage.removeItem("docrag_token");
    localStorage.removeItem("docrag_email");
    router.replace("/login");
  }

  if (!token) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-slate-500">
        {authError ? (
          <div className="text-center">
            <p>{authError}</p>
            <button
              onClick={handleLogout}
              className="mt-3 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Return to sign in
            </button>
          </div>
        ) : (
          "Loading..."
        )}
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col md:h-dvh md:min-h-0 md:overflow-hidden">
      {/* Top Bar */}
      <header className="flex shrink-0 items-center justify-between border-b border-slate-200 bg-white px-6 py-3">
        <div className="flex items-center gap-3">
          <span className="text-base font-semibold text-slate-900">DocRAG</span>
          <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
            Milestone 0
          </span>
        </div>
        <div className="flex items-center gap-4 text-sm">
          {userEmail && <span className="text-slate-600">{userEmail}</span>}
          <button
            onClick={handleLogout}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Sign out
          </button>
        </div>
      </header>

      {/* Main Split Workspace */}
      <div className="mx-auto grid w-full max-w-6xl flex-1 grid-cols-1 gap-6 p-6 md:min-h-0 md:grid-cols-12">
        {/* Left Sidebar: Upload & Documents */}
        <aside className="space-y-6 md:col-span-4 md:min-h-0 md:overflow-y-auto">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="text-sm font-semibold text-slate-900">Upload Document</h2>
            <form onSubmit={handleUpload} className="mt-3 space-y-3">
              <input
                type="file"
                accept=".txt,.md,.pdf"
                onChange={handleFileChange}
                className="block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-900 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-white hover:file:bg-slate-800"
              />
              <button
                type="submit"
                disabled={!selectedFile || uploading}
                className="w-full rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {uploading
                  ? "Uploading & indexing..."
                  : hasActiveFileMatch
                    ? "Upload New Version"
                    : "Upload & Index"}
              </button>
            </form>
            {uploadStatus && (
              <p className="mt-2 text-xs text-slate-700">{uploadStatus}</p>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="text-sm font-semibold text-slate-900">Your Documents</h2>
            {docs.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500">No documents uploaded yet.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {docs.map((doc) => (
                  <li
                    key={doc.id}
                    className="rounded-lg border border-slate-200 bg-slate-50 p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-xs font-semibold text-slate-800">
                        {doc.title || doc.fileName || doc.id}
                        <span className="ml-2 font-normal text-slate-500">
                          v{doc.version ?? 1}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={
                          asking ||
                          loadingChatSession ||
                          deletingDocumentId !== null
                        }
                        onClick={() => {
                          setDeleteError(null);
                          setDocumentToDelete(doc);
                        }}
                        className="shrink-0 text-xs font-medium text-red-700 hover:text-red-900 disabled:opacity-50"
                      >
                        Delete
                      </button>
                    </div>
                    {doc.summary && (
                      <p className="mt-2 whitespace-pre-line text-xs leading-5 text-slate-600">
                        {doc.summary}
                      </p>
                    )}
                    {doc.suggestedQuestions &&
                      doc.suggestedQuestions.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-1.5">
                          {doc.suggestedQuestions.map((suggestedQuestion) => (
                            <button
                              key={suggestedQuestion}
                              type="button"
                              disabled={asking || loadingChatSession}
                              onClick={() => {
                                setSelectedDocumentId(String(doc.id));
                                void askQuestion(
                                  suggestedQuestion,
                                  String(doc.id)
                                );
                              }}
                              className="rounded-full border border-slate-300 bg-white px-2.5 py-1 text-left text-xs text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                            >
                              {suggestedQuestion}
                            </button>
                          ))}
                        </div>
                      )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>

        {/* Right Pane: Chat */}
        <main className="flex min-h-[60vh] flex-col rounded-xl border border-slate-200 bg-white shadow-sm md:col-span-8 md:min-h-0">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3">
            <h2 className="text-sm font-semibold text-slate-900">Chat with your documents</h2>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void handleNewChat()}
                disabled={asking || loadingChatSession}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                New chat
              </button>
              <label className="flex items-center gap-2 text-xs text-slate-600">
                Chat
                <select
                  aria-label="Saved chats"
                  value={activeSessionId?.toString() || ""}
                  disabled={asking || loadingChatSession}
                  onChange={(e) => {
                    const sessionId = Number(e.target.value);
                    if (Number.isSafeInteger(sessionId) && sessionId > 0) {
                      void loadChatSession(token, sessionId);
                    }
                  }}
                  className="max-w-48 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-700 disabled:opacity-50"
                >
                  <option value="" disabled>
                    Select a saved chat
                  </option>
                  {chatSessions.map((session) => (
                    <option key={session.id} value={session.id}>
                      {session.title || "New chat"}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-600">
                Document
                <select
                  value={selectedDocumentId}
                  onChange={(e) => setSelectedDocumentId(e.target.value)}
                  className="max-w-56 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-700"
                >
                  <option value="all">All documents</option>
                  {docs.map((doc) => (
                    <option key={doc.id} value={doc.id}>
                      {doc.fileName || doc.title}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
            {chatSessionError && (
              <p className="text-xs text-red-600">{chatSessionError}</p>
            )}
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex ${
                  msg.role === "user" ? "justify-end" : "justify-start"
                }`}
              >
              <div className="max-w-[80%]">
                <div
                  className={`rounded-xl px-4 py-2.5 text-sm whitespace-pre-wrap ${
                    msg.role === "user"
                      ? "bg-slate-900 text-white"
                      : "bg-slate-100 text-slate-800"
                  }`}
                >
                  {msg.content}
                </div>
                {msg.sources && msg.sources.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {msg.sources.map((source) => {
                      const sourceId = `${msg.id}-${source.documentId}-${source.chunkIndex}`;
                      const isExpanded = expandedSourceId === sourceId;
                      const similarity =
                        source.similarity ??
                        (source.distance === undefined
                          ? null
                          : 1 - source.distance);
                      const location = source.pageNumber
                        ? `p. ${source.pageNumber}`
                        : source.sectionTitle || `chunk ${source.chunkIndex + 1}`;

                      return (
                        <div key={sourceId}>
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            onClick={() =>
                              setExpandedSourceId(
                                isExpanded ? null : sourceId
                              )
                            }
                            title={
                              similarity === null
                                ? `Relevance score: ${source.score.toFixed(3)}`
                                : `Cosine similarity: ${similarity.toFixed(3)}`
                            }
                            className="rounded-full border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-100"
                          >
                            {source.filename} · {location}
                          </button>
                          {isExpanded && (
                            <p className="mt-1 max-w-md rounded-lg border border-slate-200 bg-white p-2 text-xs text-slate-600">
                              {source.snippet}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                </div>
              </div>
            ))}
            {asking && (
              <div className="text-xs text-slate-500">Thinking...</div>
            )}
          </div>

          <form
            onSubmit={handleAsk}
            className="flex shrink-0 gap-2 border-t border-slate-200 p-4"
          >
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask a question about your documents..."
              className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!question.trim() || asking}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              Send
            </button>
          </form>
        </main>
      </div>
      {documentToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-document-title"
            aria-describedby="delete-document-description"
            className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl"
          >
            <h2
              id="delete-document-title"
              className="text-base font-semibold text-slate-900"
            >
              Delete document?
            </h2>
            <p
              id="delete-document-description"
              className="mt-2 text-sm text-slate-600"
            >
              Permanently delete{" "}
              {documentToDelete.title ||
                documentToDelete.fileName ||
                "this document"}
              , its indexed content, and its saved citations? This cannot be
              undone.
            </p>
            {deleteError && (
              <p role="alert" className="mt-3 text-sm text-red-700">
                {deleteError}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={deletingDocumentId !== null}
                onClick={() => setDocumentToDelete(null)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingDocumentId !== null}
                onClick={() => void handleDeleteDocument()}
                className="rounded-lg bg-red-700 px-3 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-50"
              >
                {deletingDocumentId === documentToDelete.id
                  ? "Deleting..."
                  : "Delete permanently"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}