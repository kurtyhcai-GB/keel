import { AppError } from "@/lib/errors";

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 3;
export const DEFAULT_AI_REQUEST_TIMEOUT_MS = 180_000;

/** Shown when the provider rejects the body as too large (HTTP 413). */
export const PAYLOAD_TOO_LARGE_MESSAGE =
  "The request is too large for this model or plan's token limits (HTTP 413). Groq's free tier often rejects long prompts. Shorten the resume or posting, or switch to a model with a larger context window.";

export function aiRequestTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.AI_REQUEST_TIMEOUT_MS;
  if (raw == null || raw.trim() === "") return DEFAULT_AI_REQUEST_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_AI_REQUEST_TIMEOUT_MS;
  const rounded = Math.round(parsed);
  return rounded > 0 ? rounded : DEFAULT_AI_REQUEST_TIMEOUT_MS;
}

export function aiTimeoutMessage(timeoutMs: number): string {
  const seconds = Math.max(1, Math.round(timeoutMs / 1000));
  return `The AI provider took longer than ${seconds} seconds to respond. Try again, use a faster model, or raise AI_REQUEST_TIMEOUT_MS in .env.`;
}

function isTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: string }).name;
  return name === "TimeoutError" || name === "AbortError";
}

export type PostJsonOptions = {
  /**
   * When set, HTTP 429 throws this message immediately and is not retried.
   * The provider body is omitted so a daily cap does not surface raw error text.
   */
  rateLimitMessage?: string;
};

function retryDelayMs(attempt: number): number {
  return 250 * (attempt + 1);
}

export async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  options?: PostJsonOptions,
): Promise<unknown> {
  const timeoutMs = aiRequestTimeoutMs();
  let lastError: Error | undefined;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (isTimeoutError(error)) throw new AppError(aiTimeoutMessage(timeoutMs), 504);
      throw error;
    }
    const text = await response.text();
    if (response.ok) {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new Error("The model provider returned a response that was not JSON.");
      }
    }
    if (response.status === 413) throw new AppError(PAYLOAD_TOO_LARGE_MESSAGE, 413);
    if (response.status === 429 && options?.rateLimitMessage) {
      throw new Error(options.rateLimitMessage);
    }
    lastError = new Error(`The model provider returned ${response.status}: ${text.slice(0, 400)}`);
    if (RETRYABLE_STATUSES.has(response.status) && attempt < MAX_ATTEMPTS - 1) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs(attempt)));
      continue;
    }
    throw lastError;
  }
  throw lastError ?? new Error("The model provider request failed.");
}

export function readOpenAiText(payload: unknown): string {
  const content = (payload as { choices?: Array<{ message?: { content?: unknown } }> })
    .choices?.[0]?.message?.content;
  if (typeof content === "string" && content.trim()) return content;
  if (Array.isArray(content)) {
    const text = content
      .map((part) => {
        if (typeof part === "object" && part && "text" in part) {
          return String((part as { text: unknown }).text);
        }
        return "";
      })
      .join("");
    if (text.trim()) return text;
  }
  throw new Error("The model response did not include message text.");
}

export function splitMessages(messages: { role: string; content: string }[]): {
  system: string;
  user: string;
} {
  const system = messages
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n\n");
  const user = messages
    .filter((message) => message.role === "user")
    .map((message) => message.content)
    .join("\n\n");
  return { system, user };
}
