import OpenAI from "openai";
import { env } from "../config/env";

const GEMINI_OPENAI_BASE_URL =
  "https://generativelanguage.googleapis.com/v1beta/openai/";
let client: OpenAI | undefined;

export class GeminiConfigurationError extends Error {
  readonly code = "GEMINI_API_KEY_MISSING";

  constructor() {
    super("GEMINI_API_KEY is not configured");
    this.name = "GeminiConfigurationError";
  }
}

export function getGeminiClient(): OpenAI {
  if (!env.geminiApiKey) {
    throw new GeminiConfigurationError();
  }

  client ??= new OpenAI({
    apiKey: env.geminiApiKey,
    baseURL: GEMINI_OPENAI_BASE_URL,
  });
  return client;
}
