import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveProvider } from "@/lib/ai";
import { OpenAiProvider, FREE_TIER_RATE_LIMIT_MESSAGE } from "@/lib/ai/openai";
import { AnthropicProvider } from "@/lib/ai/anthropic";
import { GoogleProvider } from "@/lib/ai/google";
import { OpenAiCompatibleProvider } from "@/lib/ai/compatible";
import { GroqProvider } from "@/lib/ai/groq";
import { OpenRouterProvider } from "@/lib/ai/openrouter";
import { AppError } from "@/lib/errors";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("resolveProvider", () => {
  it("defaults to the local heuristic and reports a missing key", () => {
    expect(resolveProvider({}).mode).toBe("local");
    expect(resolveProvider({ AI_PROVIDER: "openai" })).toMatchObject({
      mode: "misconfigured",
    });
    const google = resolveProvider({ AI_PROVIDER: "google", GOOGLE_API_KEY: "test-key" });
    expect(google.mode).toBe("ready");
    if (google.mode === "ready") expect(google.provider.model).toBe("gemini-3.6-flash");
    const mock = resolveProvider({ AI_PROVIDER: "mock" });
    expect(mock.mode).toBe("ready");
    if (mock.mode === "ready") expect(mock.provider.id).toBe("mock");
  });

  it("selects Groq and OpenRouter, and reports a missing key", () => {
    expect(resolveProvider({ AI_PROVIDER: "groq" })).toMatchObject({
      mode: "misconfigured",
      message: "GROQ_API_KEY is not set.",
    });
    expect(resolveProvider({ AI_PROVIDER: "openrouter", OPENROUTER_API_KEY: "  " })).toMatchObject({
      mode: "misconfigured",
      message: "OPENROUTER_API_KEY is not set.",
    });
    const groq = resolveProvider({ AI_PROVIDER: " Groq ", GROQ_API_KEY: " groq-key " });
    expect(groq.mode).toBe("ready");
    if (groq.mode === "ready") {
      expect(groq.provider.id).toBe("groq");
      expect(groq.provider.model).toBe("openai/gpt-oss-120b");
    }
    const groqModel = resolveProvider({
      AI_PROVIDER: "groq",
      GROQ_API_KEY: "groq-key",
      GROQ_MODEL: "llama-3.3-70b-versatile",
    });
    if (groqModel.mode === "ready") expect(groqModel.provider.model).toBe("llama-3.3-70b-versatile");
    const openrouter = resolveProvider({
      AI_PROVIDER: "openrouter",
      OPENROUTER_API_KEY: "router-key",
    });
    expect(openrouter.mode).toBe("ready");
    if (openrouter.mode === "ready") {
      expect(openrouter.provider.id).toBe("openrouter");
      expect(openrouter.provider.model).toBe("google/gemma-4-31b-it:free");
    }
    expect(resolveProvider({ AI_PROVIDER: "together" })).toMatchObject({
      mode: "misconfigured",
      message: expect.stringContaining("groq, openrouter"),
    });
  });
});

describe("provider requests", () => {
  it("sends an OpenAI chat completion with the bearer token", async () => {
    const seen: { url?: string; auth?: string } = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        seen.url = url;
        seen.auth = new Headers(init.headers).get("authorization") ?? undefined;
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }),
          { status: 200 },
        );
      }),
    );
    const result = await new OpenAiProvider("test-key", "gpt-test").complete({
      json: true,
      messages: [{ role: "user", content: "Return JSON." }],
    });
    expect(seen.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(seen.auth).toBe("Bearer test-key");
    expect(result.text).toContain("ok");
    expect(result.provider).toBe("openai");
  });

  it("calls Anthropic and Google with their own headers", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push(`${url} ${new Headers(init.headers).get("x-api-key") ?? ""} ${new Headers(init.headers).get("x-goog-api-key") ?? ""}`);
        if (String(url).includes("anthropic")) {
          return new Response(JSON.stringify({ content: [{ type: "text", text: "anthropic-ok" }] }), {
            status: 200,
          });
        }
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: "google-ok" }] } }] }),
          { status: 200 },
        );
      }),
    );
    const anthropic = await new AnthropicProvider("anthropic-key", "claude-test").complete({
      messages: [
        { role: "system", content: "rules" },
        { role: "user", content: "job" },
      ],
    });
    const google = await new GoogleProvider("google-key", "gemini-test").complete({
      messages: [{ role: "user", content: "job" }],
    });
    expect(anthropic.text).toBe("anthropic-ok");
    expect(google.text).toBe("google-ok");
    expect(calls.some((call) => call.includes("anthropic-key"))).toBe(true);
    expect(calls.some((call) => call.includes("google-key") && call.includes("gemini-test"))).toBe(true);
  });

  it("uses a configured OpenAI-compatible base URL", async () => {
    let seen = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        seen = String(url);
        return new Response(JSON.stringify({ choices: [{ message: { content: "local-ok" } }] }), {
          status: 200,
        });
      }),
    );
    const result = await new OpenAiCompatibleProvider(
      "http://127.0.0.1:11434/v1/",
      "llama",
    ).complete({
      messages: [{ role: "user", content: "hi" }],
    });
    expect(seen).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(result.provider).toBe("openai-compatible");
    expect(result.text).toBe("local-ok");
  });

  it("defaults output limits high enough for extraction and honors an override", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        const body = bodies.at(-1) as { contents?: unknown };
        if (body.contents) {
          return new Response(
            JSON.stringify({ candidates: [{ content: { parts: [{ text: "google-ok" }] } }] }),
            { status: 200 },
          );
        }
        if (String(init.body).includes("claude")) {
          return new Response(JSON.stringify({ content: [{ type: "text", text: "anthropic-ok" }] }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
      }),
    );
    await new GoogleProvider("k", "gemini-test").complete({
      messages: [{ role: "user", content: "hi" }],
    });
    await new OpenAiProvider("k", "gpt-test").complete({
      messages: [{ role: "user", content: "hi" }],
    });
    await new AnthropicProvider("k", "claude-test").complete({
      messages: [{ role: "user", content: "hi" }],
    });
    await new OpenAiCompatibleProvider("http://127.0.0.1:9/v1", "llama").complete({
      maxTokens: 512,
      messages: [{ role: "user", content: "hi" }],
    });
    expect(bodies[0]).toMatchObject({ generationConfig: { maxOutputTokens: 16384 } });
    expect(bodies[1]).toMatchObject({ max_tokens: 16384 });
    expect(bodies[2]).toMatchObject({ max_tokens: 16384 });
    expect(bodies[3]).toMatchObject({ max_tokens: 512 });
  });

  it("refuses a Google reply that hit the output token limit", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(
          JSON.stringify({
            candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: '{"facts":' }] } }],
          }),
          { status: 200 },
        );
      }),
    );
    await expect(
      new GoogleProvider("k", "gemini-test").complete({
        messages: [{ role: "user", content: "hi" }],
      }),
    ).rejects.toThrow(/cut off \(output token limit\)/);
  });
});

describe("OpenAI-compatible chat client", () => {
  it("calls Groq with JSON mode, temperature 0.2, and records the provider", async () => {
    const seen: { url?: string; auth?: string; body?: Record<string, unknown> } = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        seen.url = String(url);
        seen.auth = new Headers(init.headers).get("authorization") ?? undefined;
        seen.body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({ choices: [{ message: { content: '{"score":70}' } }] }), {
          status: 200,
        });
      }),
    );
    const result = await new GroqProvider("groq-secret", "openai/gpt-oss-120b").complete({
      json: true,
      messages: [{ role: "user", content: "Return JSON." }],
    });
    expect(seen.url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(seen.auth).toBe("Bearer groq-secret");
    expect(seen.body).toMatchObject({
      model: "openai/gpt-oss-120b",
      temperature: 0.2,
      response_format: { type: "json_object" },
    });
    expect(seen.body?.max_tokens).toBe(16384);
    expect(JSON.parse(result.text)).toEqual({ score: 70 });
    expect(result.provider).toBe("groq");
    expect(result.model).toBe("openai/gpt-oss-120b");
    expect(seen.url).not.toContain("groq-secret");
    expect(JSON.stringify(seen.body)).not.toContain("groq-secret");
  });

  it("sends optional OpenRouter attribution headers and honors an explicit temperature", async () => {
    const seen: { referer?: string | null; title?: string | null; temperature?: number } = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const headers = new Headers(init.headers);
        seen.referer = headers.get("http-referer");
        seen.title = headers.get("x-title");
        seen.temperature = (JSON.parse(String(init.body)) as { temperature?: number }).temperature;
        return new Response(JSON.stringify({ choices: [{ message: { content: "plain" } }] }), {
          status: 200,
        });
      }),
    );
    const named = await new OpenRouterProvider("router-secret", "google/gemma-4-31b-it:free", {
      referer: "http://localhost:4317",
      title: "Keel",
    }).complete({
      temperature: 0,
      messages: [{ role: "user", content: "hi" }],
    });
    expect(seen.referer).toBe("http://localhost:4317");
    expect(seen.title).toBe("Keel");
    expect(seen.temperature).toBe(0);
    expect(named.provider).toBe("openrouter");
    expect(named.model).toBe("google/gemma-4-31b-it:free");

    await new OpenRouterProvider("router-secret", "google/gemma-4-31b-it:free").complete({
      messages: [{ role: "user", content: "hi" }],
    });
    expect(seen.referer).toBeNull();
    expect(seen.title).toBeNull();

    const resolved = resolveProvider({
      AI_PROVIDER: "openrouter",
      OPENROUTER_API_KEY: "router-secret",
      OPENROUTER_MODEL: "custom/model:free",
      OPENROUTER_HTTP_REFERER: " https://example.test ",
      OPENROUTER_APP_TITLE: " Keel ",
    });
    if (resolved.mode !== "ready") throw new Error("expected a ready OpenRouter provider");
    await resolved.provider.complete({ messages: [{ role: "user", content: "hi" }] });
    expect(resolved.provider.model).toBe("custom/model:free");
    expect(seen.referer).toBe("https://example.test");
    expect(seen.title).toBe("Keel");
  });

  it("falls back when JSON mode is unsupported and extracts JSON from surrounding text", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        bodies.push(body);
        if (body.response_format) {
          return new Response(
            JSON.stringify({ error: { message: "response_format json_object is not supported" } }),
            { status: 400 },
          );
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: 'Draft follows.\n```json\n{"ok":true,"note":"brace } inside"}\n```\nThanks.',
                },
              },
            ],
          }),
          { status: 200 },
        );
      }),
    );
    const result = await new GroqProvider("groq-secret", "openai/gpt-oss-120b").complete({
      json: true,
      messages: [{ role: "user", content: "Return JSON." }],
    });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.response_format).toEqual({ type: "json_object" });
    expect(bodies[1]?.response_format).toBeUndefined();
    expect(JSON.parse(result.text)).toEqual({ ok: true, note: "brace } inside" });
  });

  it("turns HTTP 429 into a rate-limit message and does not reveal the API key", async () => {
    let attempts = 0;
    const logs: unknown[][] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logs.push(args);
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args);
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        attempts += 1;
        return new Response(JSON.stringify({ error: { message: "rate limit for key groq-secret" } }), {
          status: 429,
        });
      }),
    );
    const error = await new GroqProvider("groq-secret", "openai/gpt-oss-120b")
      .complete({ messages: [{ role: "user", content: "hi" }] })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ status: 429, message: FREE_TIER_RATE_LIMIT_MESSAGE });
    expect(String((error as Error).message)).not.toContain("groq-secret");
    expect(attempts).toBe(1);
    expect(logs.flat().join(" ")).not.toContain("groq-secret");
    errorSpy.mockRestore();
    logSpy.mockRestore();
  });

  it("redacts an API key echoed in a provider error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response("invalid api key groq-secret", { status: 401 });
      }),
    );
    await expect(
      new OpenRouterProvider("groq-secret", "google/gemma-4-31b-it:free").complete({
        messages: [{ role: "user", content: "hi" }],
      }),
    ).rejects.toThrow(/\[redacted\]/);
    await expect(
      new OpenRouterProvider("groq-secret", "google/gemma-4-31b-it:free").complete({
        messages: [{ role: "user", content: "hi" }],
      }),
    ).rejects.not.toThrow(/groq-secret/);
  });
});
