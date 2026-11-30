import { postJson, readOpenAiText } from "@/lib/ai/http";
import { AppError } from "@/lib/errors";
import { DEFAULT_MAX_TOKENS, type AiProvider, type AiRequest, type AiResult } from "@/lib/ai/types";

/** Shown when a free-tier daily cap (or other quota) returns HTTP 429. */
export const FREE_TIER_RATE_LIMIT_MESSAGE =
  "The provider rate limit was reached (HTTP 429). Free tiers have a daily request cap. Wait and try again later, or switch to another model or provider.";

export async function completeOpenAiChat(options: {
  providerId: string;
  baseUrl: string;
  apiKey?: string;
  model: string;
  request: AiRequest;
  extraHeaders?: Record<string, string>;
  /** When set, HTTP 429 becomes this user-facing message and is not retried. */
  rateLimitMessage?: string;
}): Promise<AiResult> {
  try {
    return await requestChatCompletion(options);
  } catch (error) {
    throw toProviderError(error, options.apiKey, options.rateLimitMessage);
  }
}

async function requestChatCompletion(options: {
  providerId: string;
  baseUrl: string;
  apiKey?: string;
  model: string;
  request: AiRequest;
  extraHeaders?: Record<string, string>;
  rateLimitMessage?: string;
}): Promise<AiResult> {
  const url = `${options.baseUrl.replace(/\/$/, "")}/chat/completions`;
  const headers: Record<string, string> = { ...options.extraHeaders };
  if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`;
  const body: Record<string, unknown> = {
    model: options.model,
    temperature: options.request.temperature ?? 0.2,
    max_tokens: options.request.maxTokens ?? DEFAULT_MAX_TOKENS,
    messages: options.request.messages,
  };
  const postOptions = { rateLimitMessage: options.rateLimitMessage };
  let payload: unknown;
  if (options.request.json) {
    try {
      payload = await postJson(
        url,
        headers,
        { ...body, response_format: { type: "json_object" } },
        postOptions,
      );
    } catch (error) {
      if (!isUnsupportedJsonMode(error)) throw error;
      payload = await postJson(url, headers, body, postOptions);
    }
  } else {
    payload = await postJson(url, headers, body, postOptions);
  }
  const text = readOpenAiText(payload);
  return {
    text: options.request.json ? extractJsonText(text) : text,
    provider: options.providerId,
    model: options.model,
  };
}

function isUnsupportedJsonMode(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (!/\b(400|422)\b/.test(error.message)) return false;
  return /response_format|json_object|json mode|json_schema|unsupported.{0,40}json|does not support.{0,40}json/i.test(
    error.message,
  );
}

function toProviderError(error: unknown, apiKey: string | undefined, rateLimitMessage: string | undefined): Error {
  const raw = error instanceof Error ? error.message : "The model provider request failed.";
  const message = redactSecret(raw, apiKey);
  if (rateLimitMessage && raw === rateLimitMessage) return new AppError(rateLimitMessage, 429);
  if (message !== raw) return new Error(message);
  return error instanceof Error ? error : new Error(message);
}

function redactSecret(message: string, secret: string | undefined): string {
  if (!secret) return message;
  return message.split(secret).join("[redacted]");
}

/** Pull a JSON object or array out of model text that may include fences or a short preface. */
export function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  const withoutFence = trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  if (isJson(withoutFence)) return withoutFence;
  if (isJson(trimmed)) return trimmed;
  for (let index = 0; index < withoutFence.length; index += 1) {
    const character = withoutFence[index];
    if (character !== "{" && character !== "[") continue;
    const slice = sliceBalanced(withoutFence, index);
    if (slice && isJson(slice)) return slice;
  }
  return withoutFence;
}

function isJson(value: string): boolean {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

function sliceBalanced(text: string, start: number): string | null {
  const stack: string[] = [];
  let inString = false;
  let escape = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index]!;
    if (inString) {
      if (escape) escape = false;
      else if (character === "\\") escape = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      continue;
    }
    if (character === "{" || character === "[") {
      stack.push(character);
      continue;
    }
    if (character === "}" || character === "]") {
      const expected = character === "}" ? "{" : "[";
      if (stack.at(-1) !== expected) return null;
      stack.pop();
      if (stack.length === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

export class OpenAiProvider implements AiProvider {
  readonly id = "openai";

  constructor(
    private readonly apiKey: string,
    readonly model: string,
  ) {}

  complete(request: AiRequest): Promise<AiResult> {
    return completeOpenAiChat({
      providerId: this.id,
      baseUrl: "https://api.openai.com/v1",
      apiKey: this.apiKey,
      model: this.model,
      request,
    });
  }
}
