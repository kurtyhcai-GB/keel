import { afterEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/lib/errors";
import {
  aiRequestTimeoutMs,
  aiTimeoutMessage,
  DEFAULT_AI_REQUEST_TIMEOUT_MS,
  PAYLOAD_TOO_LARGE_MESSAGE,
  postJson,
} from "@/lib/ai/http";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("aiRequestTimeoutMs", () => {
  it("defaults to 3 minutes when unset, blank, invalid, or non-positive", () => {
    expect(aiRequestTimeoutMs({})).toBe(DEFAULT_AI_REQUEST_TIMEOUT_MS);
    expect(aiRequestTimeoutMs({ AI_REQUEST_TIMEOUT_MS: "  " })).toBe(DEFAULT_AI_REQUEST_TIMEOUT_MS);
    expect(aiRequestTimeoutMs({ AI_REQUEST_TIMEOUT_MS: "nope" })).toBe(DEFAULT_AI_REQUEST_TIMEOUT_MS);
    expect(aiRequestTimeoutMs({ AI_REQUEST_TIMEOUT_MS: "0" })).toBe(DEFAULT_AI_REQUEST_TIMEOUT_MS);
    expect(aiRequestTimeoutMs({ AI_REQUEST_TIMEOUT_MS: "-5" })).toBe(DEFAULT_AI_REQUEST_TIMEOUT_MS);
  });

  it("reads a positive millisecond value", () => {
    expect(aiRequestTimeoutMs({ AI_REQUEST_TIMEOUT_MS: "90000" })).toBe(90_000);
    expect(aiRequestTimeoutMs({ AI_REQUEST_TIMEOUT_MS: " 45000 " })).toBe(45_000);
  });
});

describe("postJson retries", () => {
  it("retries transient provider errors before failing", async () => {
    vi.useFakeTimers();
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        attempts += 1;
        if (attempts < 3) {
          return new Response("overloaded", { status: 503 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const promise = postJson("https://example.test/v1", {}, { ping: true });
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toEqual({ ok: true });
    expect(attempts).toBe(3);
  });

  it("retries a 429 by default and skips the retry when a rate-limit message is set", async () => {
    vi.useFakeTimers();
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        attempts += 1;
        if (attempts < 3) return new Response("quota", { status: 429 });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const promise = postJson("https://example.test/v1", {}, { ping: true });
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toEqual({ ok: true });
    expect(attempts).toBe(3);

    attempts = 0;
    vi.useRealTimers();
    await expect(
      postJson("https://example.test/v1", { Authorization: "Bearer secret-key" }, {}, {
        rateLimitMessage: "Daily cap reached.",
      }),
    ).rejects.toThrow("Daily cap reached.");
    expect(attempts).toBe(1);
  });

  it("does not retry a 404", async () => {
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        attempts += 1;
        return new Response("model not found", { status: 404 });
      }),
    );
    await expect(postJson("https://example.test/v1", {}, {})).rejects.toThrow(/404/);
    expect(attempts).toBe(1);
  });

  it("maps HTTP 413 to a payload-too-large AppError and does not retry", async () => {
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        attempts += 1;
        return new Response("request too large", { status: 413 });
      }),
    );
    const error = await postJson("https://example.test/v1", {}, {}).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ status: 413, message: PAYLOAD_TOO_LARGE_MESSAGE });
    expect(attempts).toBe(1);
  });

  it("maps a timeout to an AppError and does not retry", async () => {
    vi.stubEnv("AI_REQUEST_TIMEOUT_MS", "67000");
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        attempts += 1;
        const timeout = new Error("The operation was aborted due to timeout");
        timeout.name = "TimeoutError";
        throw timeout;
      }),
    );
    const error = await postJson("https://example.test/v1", {}, {}).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ status: 504, message: aiTimeoutMessage(67_000) });
    expect(attempts).toBe(1);
  });
});
