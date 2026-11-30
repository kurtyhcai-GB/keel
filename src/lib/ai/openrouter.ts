import { completeOpenAiChat, FREE_TIER_RATE_LIMIT_MESSAGE } from "@/lib/ai/openai";
import type { AiProvider, AiRequest, AiResult } from "@/lib/ai/types";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/**
 * General instruction model on the OpenRouter free tier.
 * Present on https://openrouter.ai/api/v1/models and listed with response_format support.
 */
export const OPENROUTER_DEFAULT_MODEL = "google/gemma-4-31b-it:free";

export type OpenRouterAttribution = {
  referer?: string;
  title?: string;
};

export class OpenRouterProvider implements AiProvider {
  readonly id = "openrouter";

  constructor(
    private readonly apiKey: string,
    readonly model: string,
    private readonly attribution: OpenRouterAttribution = {},
  ) {}

  complete(request: AiRequest): Promise<AiResult> {
    const extraHeaders: Record<string, string> = {};
    if (this.attribution.referer) extraHeaders["HTTP-Referer"] = this.attribution.referer;
    if (this.attribution.title) extraHeaders["X-Title"] = this.attribution.title;
    return completeOpenAiChat({
      providerId: this.id,
      baseUrl: OPENROUTER_BASE_URL,
      apiKey: this.apiKey,
      model: this.model,
      request,
      extraHeaders,
      rateLimitMessage: FREE_TIER_RATE_LIMIT_MESSAGE,
    });
  }
}
