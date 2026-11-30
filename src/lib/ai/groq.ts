import { completeOpenAiChat, FREE_TIER_RATE_LIMIT_MESSAGE } from "@/lib/ai/openai";
import type { AiProvider, AiRequest, AiResult } from "@/lib/ai/types";

export const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
export const GROQ_DEFAULT_MODEL = "openai/gpt-oss-120b";

export class GroqProvider implements AiProvider {
  readonly id = "groq";

  constructor(
    private readonly apiKey: string,
    readonly model: string,
  ) {}

  complete(request: AiRequest): Promise<AiResult> {
    return completeOpenAiChat({
      providerId: this.id,
      baseUrl: GROQ_BASE_URL,
      apiKey: this.apiKey,
      model: this.model,
      request,
      rateLimitMessage: FREE_TIER_RATE_LIMIT_MESSAGE,
    });
  }
}
