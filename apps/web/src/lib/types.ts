export interface User {
  id: string;
  email: string;
}

export interface DocumentItem {
  id: number;
  title: string;
  fileName?: string;
  version?: number;
  createdAt?: string;
  summary?: string | null;
  suggestedQuestions?: string[] | null;
}

export interface ChatSession {
  id: number;
  title: string;
  updatedAt: string;
}

export interface ChatSource {
  documentId: number;
  filename: string;
  chunkIndex: number;
  pageNumber: number | null;
  sectionTitle: string | null;
  snippet: string;
  score: number;
  similarity?: number;
  distance?: number;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources?: ChatSource[];
}