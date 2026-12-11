export interface User {
  id: string;
  email: string;
}

export interface DocumentItem {
  id: string;
  title: string;
  fileName?: string;
  createdAt?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
}