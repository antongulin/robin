jest.mock("@actions/core", () => ({ info: jest.fn(), warning: jest.fn(), error: jest.fn() }));
jest.mock("./llm-retry", () => ({ ...jest.requireActual("./llm-retry"), delayMs: jest.fn(async () => undefined) }));

import * as core from "@actions/core";
import { runAgentReview } from "./agent-review";
import { AnthropicClient } from "./anthropic-client";
import { ChatMessage, CompletionLengthError, CompletionRefusedError, LLMRequestError, ToolDefinition } from "./llm-client";
import { createLLMClient } from "./llm-factory";
import { delayMs, isContextLengthError, LlmRequestCancelledError } from "./llm-retry";
import { UsageLedger } from "./usage-report";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { sseStart, sseMessage, sseError } = require("../testdata/anthropic-sse.cjs");

/**
 * The native Claude client through the installed SDK's real serialization, stream decoding and
 * error classes. Only `fetch` is replaced.
 */

const KEY = "offline-anthropic-key";
const FINAL = '{"summary":"ok","high":[],"medium":[],"low":[],"suggestions":[]}';
const EPHEMERAL = { type: "ephemeral" };
const thinking = (signature: string) => ({ type: "thinking", thinking: "", signature });
const toolUse = (id: string, path = "src/a.ts") => ({ type: "tool_use", id, name: "read_file", input: { path } });
const parameters = { type: "object", properties: { path: { type: "string" } }, required: ["path"] };
const tools: ToolDefinition[] = [{ type: "function", function: { name: "read_file", description: "Read", parameters } }];

interface Wire { url: string; headers: Headers; body: Record<string, any> }
type Handler = (wire: Wire, index: number, signal?: AbortSignal | null) => Response | Promise<Response>;

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; jest.clearAllMocks(); });

const stream = (body: string | ReadableStream) => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
const reply = (message: object) => stream(sseMessage(message));
const text = (value: string) => ({ content: [{ type: "text", text: value }] });
const failure = (status: number, type: string, message: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ type: "error", error: { type, message }, request_id: "req_offline" }),
    { status, headers: { "content-type": "application/json", ...headers } });
/** A body that delivers `start` and then fails or stays open. */
const interrupted = (start: string, error?: Error) => stream(new ReadableStream({
  start(controller) { controller.enqueue(new TextEncoder().encode(start)); },
  pull(controller) { return error ? controller.error(error) : new Promise(() => undefined); },
}));

function offline(handler: Handler, options: { effort?: string; cap?: number; timeoutMs?: number; budget?: number; baseUrl?: string; leased?: boolean } = {}) {
  const requests: Wire[] = [];
  globalThis.fetch = (async (url: unknown, init: RequestInit = {}) => {
    const wire = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(String(init.body)) };
    requests.push(wire);
    return handler(wire, requests.length - 1, init.signal);
  }) as typeof fetch;
  const ledger = new UsageLedger([KEY]);
  ledger.configure({ requested_effort: { state: options.effort ? "configured" : "unset", value: options.effort ?? null } });
  const client = createLLMClient(options.baseUrl ?? "https://api.anthropic.com/v1", KEY, "claude-opus-5-6", options.cap,
    options.timeoutMs, undefined, undefined, undefined, options.effort, ledger, options.budget, options.leased);
  return { client, requests, totals: () => ledger.totalsSince(0), attempts: () => ledger.report().full.ledger, metrics: () => ledger.report().compact.metrics };
}

const logs = () => [core.info, core.warning, core.error].flatMap(log => jest.mocked(log).mock.calls.map(([line]) => String(line))).join("\n");

describe("endpoint selection", () => {
  test.each(["https://api.anthropic.com", "https://api.anthropic.com/v1/", "https://api.anthropic.com/v1/messages"])(
    "%s uses the Messages API", async baseUrl => {
      const { client, requests } = offline(() => reply(text("ok")), { baseUrl });
      expect((await client.chatCompletion("system", "user")).content).toBe("ok");
      expect(requests[0].url).toBe("https://api.anthropic.com/v1/messages");
    });

  test.each(["http://api.anthropic.com/v1", "https://api.anthropic.com:8443/v1", "https://api.anthropic.com/proxy/v1",
    "https://eu.api.anthropic.com/v1", "https://api.anthropic.com.example.org/v1", "https://openrouter.ai/api/v1"])(
    "%s keeps chat completions", baseUrl => {
      expect(createLLMClient(baseUrl, KEY, "claude-opus-5-6")).not.toBeInstanceOf(AnthropicClient);
    });
});

describe("requests", () => {
  test("a single-shot request has no sampling, cache, tool or effort field", async () => {
    const { client, requests } = offline(() => reply(text("ok")));
    await client.chatCompletion("system", "user", true);
    expect(requests[0].body).toEqual({
      model: "claude-opus-5-6", max_tokens: 64000, stream: true,
      system: [{ type: "text", text: "system" }],
      messages: [{ role: "user", content: [{ type: "text", text: "user" }] }],
    });
    expect(requests[0].headers.get("anthropic-version")).toBeTruthy();
    expect(JSON.stringify([...requests[0].headers])).toContain(KEY);
  });

  test.each(["low", "medium", "high", "xhigh", "max"])("effort %s and the output cap are sent natively", async effort => {
    const { client, requests, attempts } = offline(() => reply(text("ok")), { effort, cap: 2048 });
    await client.chatCompletion("system", "user");
    expect(requests[0].body).toMatchObject({ output_config: { effort }, max_tokens: 2048 });
    expect(attempts()[0]).toMatchObject({ stream: true,
      sent_effort: { state: "sent", field: "output_config.effort", value: effort },
      sent_output_limit: { field: "max_tokens", value: 2048 } });
    expect(logs()).not.toContain("ignores reasoning-effort");
  });

  test("a tool conversation is converted, replayed and marked for the cache", async () => {
    const { client, requests } = offline(() => reply(text("ok")));
    const native = [thinking("sig-1"), { type: "text", text: "Reading." }, toolUse("t1"), toolUse("t2", "src/b.ts")];
    const call = (id: string, path: string) => ({ id, type: "function" as const, function: { name: "read_file", arguments: JSON.stringify({ path }) } });
    const messages: ChatMessage[] = [
      { role: "system", content: "system" }, { role: "user", content: "diff" },
      { role: "assistant", content: "Reading.", native_content: native, tool_calls: [call("t1", "src/a.ts"), call("t2", "src/b.ts")] },
      { role: "tool", tool_call_id: "t1", content: "A" }, { role: "tool", tool_call_id: "t2", content: "B" },
      { role: "assistant", content: null, tool_calls: [call("t3", "src/c.ts")] },
      { role: "tool", tool_call_id: "t3", content: "C" }, { role: "user", content: "Answer now." },
    ];
    const before = structuredClone(messages);
    await client.chatWithTools(messages, tools);
    expect(requests[0].body).toEqual({
      model: "claude-opus-5-6", max_tokens: 64000, stream: true, cache_control: EPHEMERAL,
      system: [{ type: "text", text: "system", cache_control: EPHEMERAL }],
      tools: [{ name: "read_file", description: "Read", input_schema: parameters }],
      messages: [
        { role: "user", content: [{ type: "text", text: "diff", cache_control: EPHEMERAL }] },
        { role: "assistant", content: native },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "A" }, { type: "tool_result", tool_use_id: "t2", content: "B" }] },
        { role: "assistant", content: [toolUse("t3", "src/c.ts")] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t3", content: "C" }, { type: "text", text: "Answer now." }] },
      ],
    });
    expect(messages).toEqual(before);
  });

  test("the estimated request budget still stops an oversized request before it is sent", async () => {
    const { client, requests } = offline(() => reply(text("ok")), { budget: 8000 });
    await expect(client.chatCompletion("system", "x".repeat(60_000))).rejects.toMatchObject({ name: "EstimatedRequestBudgetError" });
    expect(requests).toHaveLength(0);
  });
});

describe("replies", () => {
  test("text, tool calls, private content and all input tokens are returned", async () => {
    const content = [thinking("sig-1"), { type: "text", text: "Reading." }, toolUse("t1"), toolUse("t2", "src/b.ts")];
    const usage = { input_tokens: 7, cache_read_input_tokens: 900, cache_creation_input_tokens: 93, output_tokens: 40,
      output_tokens_details: { thinking_tokens: 30 } };
    const { client, attempts, metrics } = offline(() => reply({ content, usage, stop_reason: "tool_use" }));
    const result = await client.chatWithTools([{ role: "user", content: "diff" }], tools);
    expect(result).toMatchObject({ content: "Reading.", finishReason: "tool_calls", model: "claude-opus-5-6",
      toolCalls: [{ id: "t1", name: "read_file", arguments: '{"path":"src/a.ts"}' }, { id: "t2", name: "read_file", arguments: '{"path":"src/b.ts"}' }],
      usage: { prompt_tokens: 1000, completion_tokens: 40, total_tokens: 1040, cached_input_tokens: 900, reasoning_tokens: 30 } });
    expect(JSON.parse(JSON.stringify(result.nativeContent))).toEqual(content);
    expect(attempts()[0]).toMatchObject({ finish_reason: "tool_calls", outcome: "accepted", finished: true });
    const sums = Object.fromEntries(Object.entries(metrics()).map(([key, metric]) => [key, metric.observed_sum]));
    expect(sums).toEqual({ prompt_tokens: 1000, completion_tokens: 40, total_tokens: 1040, cached_input_tokens: 900,
      cache_write_input_tokens: 93, reasoning_tokens: 30 });
    expect(logs()).not.toContain("sig-1");
  });

  test.each(["max_tokens", "model_context_window_exceeded"])("a reply cut by %s is the shared length error", async stop_reason => {
    const { client, requests, attempts } = offline(() => reply({ ...text("half"), stop_reason }));
    await expect(client.chatCompletion("system", "user")).rejects.toBeInstanceOf(CompletionLengthError);
    expect(requests).toHaveLength(1);
    expect(attempts()[0]).toMatchObject({ finish_reason: "length", outcome: "length" });
  });

  test("a refusal is a clear error, is not retried and never shows provider text", async () => {
    const { client, requests, attempts } = offline(() => reply({ content: [], stop_reason: "refusal",
      stop_details: { type: "refusal", category: "cyber", explanation: "PRIVATE EXPLANATION" } }));
    const error = await client.chatCompletion("system", "user").catch(e => e);
    expect(error).toBeInstanceOf(CompletionRefusedError);
    expect(error.message).toBe("The model refused this request (stop_reason=refusal, category=cyber). Partial text and tool calls were discarded.");
    expect(requests).toHaveLength(1);
    expect(attempts()[0]).toMatchObject({ finish_reason: "content_filter", outcome: "error" });
    expect(logs()).not.toContain("PRIVATE EXPLANATION");
  });

  test("an empty reply is retried like for other providers", async () => {
    const { client, requests } = offline((_wire, index) => reply(index === 0 ? { content: [thinking("sig")] } : text("ok")));
    expect((await client.chatCompletion("system", "user")).content).toBe("ok");
    expect(requests).toHaveLength(2);
  });
});

describe("effort fallback", () => {
  test.each([
    ["an unknown value", "minimal", "output_config.effort: Input should be 'low', 'medium', 'high', 'xhigh' or 'max'", "invalid-value"],
    ["a model without effort", "low", "This model does not support the effort parameter.", "unsupported"],
  ])("%s is dropped once, with a notice, for the rest of the run", async (_name, effort, message, reason) => {
    const { client, requests, attempts } = offline(({ body }) =>
      body.output_config ? failure(400, "invalid_request_error", message) : reply(text("ok")), { effort });
    await client.chatCompletion("system", "user");
    await client.chatCompletion("system", "user");
    expect(requests.map(({ body }) => body.output_config?.effort)).toEqual([effort, undefined, undefined]);
    expect(client.getReasoningFallbackReason()).toBe(reason);
    expect(attempts().map(attempt => attempt.sent_effort.state)).toEqual(["sent", "removed-by-compatibility", "removed-by-compatibility"]);
    expect(jest.mocked(core.warning).mock.calls.join("\n")).toContain("continuing this run without reasoning controls");
  });

  test("any other rejected request surfaces without a second try", async () => {
    const { client, requests } = offline(() => failure(400, "invalid_request_error", "max_tokens: too large"), { effort: "low" });
    await expect(client.chatCompletion("system", "user")).rejects.toThrow("Provider rejected request parameters (HTTP 400)");
    expect(requests).toHaveLength(1);
  });
});

describe("failures", () => {
  test("a wrong key stops at once and is not echoed", async () => {
    const { client, requests } = offline(() => failure(401, "authentication_error", `invalid key ${KEY}`));
    await expect(client.chatCompletion("system", "user")).rejects.toThrow("Provider authentication failed (HTTP 401)");
    expect(requests).toHaveLength(1);
    expect(logs()).not.toContain(KEY);
  });

  test.each([
    "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
    "You have reached your specified API usage limits. You will regain access on 2030-01-01 at 00:00 UTC.",
    "You have reached your specified workspace API usage limits. You will regain access on 2030-01-01 at 00:00 UTC.",
  ])("a used-up account refuses a leased client and nobody else: %s", async message => {
    const refuse = () => failure(400, "invalid_request_error", message);
    const leased = offline(refuse, { effort: "low", leased: true });
    const first = await leased.client.chatCompletion("system", "user").catch(error => error);
    expect(first).toBeInstanceOf(LLMRequestError);
    await expect(leased.client.chatCompletion("system", "user")).rejects.toBe(first);
    expect(leased.client.refusedStatus).toBe(400);
    expect(leased.requests).toHaveLength(1);
    expect(leased.totals()).toEqual({ requests: 1, input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 });

    const own = offline(refuse, { effort: "low" });
    await expect(own.client.chatCompletion("system", "user")).rejects.toThrow(first.message);
    await expect(own.client.chatCompletion("system", "user")).rejects.toThrow(first.message);
    expect(own.client.refusedStatus).toBeUndefined();
    expect(own.requests).toHaveLength(2);
  });

  test.each([["a leased client", true], ["any other client", false]])(
    "a used-up monthly spend cap keeps the short schedule for %s", async (_name, leased) => {
      const { client, requests, totals } = offline(() => new Response(JSON.stringify({ type: "error", error: {
        type: "rate_limit_error", message: "synthetic", details: { error_code: "enforced_spend_limit_reached" },
      } }), { status: 429, headers: { "content-type": "application/json" } }), { leased });
      await expect(client.chatCompletion("system", "user")).rejects.toThrow("Provider rate limit exceeded (HTTP 429)");
      expect(requests).toHaveLength(3);
      expect(jest.mocked(delayMs).mock.calls.map(([ms]) => ms)).toEqual([2000, 4000]);
      expect(client.refusedStatus).toBe(leased ? 429 : undefined);
      expect(totals()).toEqual({ requests: 3, input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 });
    });

  test("a leased 400 about the request itself is no refusal", async () => {
    const { client } = offline(() => failure(400, "invalid_request_error", "max_tokens: Field required"), { leased: true });
    await expect(client.chatCompletion("system", "user")).rejects.toThrow("HTTP 400");
    expect(client.refusedStatus).toBeUndefined();
  });

  test("a rate limit after the reply started leaves the queue's token counts unknown, not 0", async () => {
    const { client, totals } = offline((_wire, index) => index === 0
      ? stream(sseStart() + sseError("rate_limit_error", "slow")) : reply(text("ok")), { leased: true });
    await client.chatCompletion("system", "user");
    expect(totals()).toEqual({ requests: 2, input_tokens: null, cached_input_tokens: null, output_tokens: null });
  });

  test("a rate limit waits for Retry-After", async () => {
    const { client, requests } = offline((_wire, index) => index === 0
      ? failure(429, "rate_limit_error", "slow down", { "retry-after": "30" }) : reply(text("ok")));
    expect((await client.chatCompletion("system", "user")).content).toBe("ok");
    expect(requests).toHaveLength(2);
    expect(jest.mocked(delayMs).mock.calls[0][0]).toBe(30_000);
  });

  test.each([
    ["an overloaded response", () => failure(529, "overloaded_error", "Overloaded"), "Provider server error (HTTP 529)"],
    ["an overload inside the stream", () => stream(sseStart() + sseError("overloaded_error", "Overloaded")), "Provider server error (HTTP 529)"],
    ["a rate limit inside the stream", () => stream(sseStart() + sseError("rate_limit_error", "slow")), "Provider rate limit exceeded (HTTP 429)"],
    ["an API error inside the stream", () => stream(sseStart() + sseError("api_error", "Internal")), "Provider server error (HTTP 500)"],
    ["a dropped connection", () => interrupted(sseStart(), Object.assign(new TypeError("terminated"), { cause: { code: "UND_ERR_SOCKET" } })), "Provider request failed"],
    ["a reply that ends early", () => stream(sseStart(text("half"))), "Provider request failed"],
  ])("%s is retried and named", async (_name, broken, label) => {
    const { client, requests } = offline((_wire, index) => index === 0 ? broken() : reply(text("ok")));
    expect((await client.chatCompletion("system", "user")).content).toBe("ok");
    expect(requests).toHaveLength(2);
    expect(jest.mocked(core.warning).mock.calls.join("\n")).toContain(`LLM attempt 1/3 failed: ${label}`);
  });

  test("a prompt above the context window is recognised for compaction", async () => {
    const { client, requests } = offline(() => failure(400, "invalid_request_error", "prompt is too long: 1000001 tokens > 1000000 maximum"));
    const error = await client.chatCompletion("system", "user").catch(e => e);
    expect(error).toBeInstanceOf(LLMRequestError);
    expect(isContextLengthError(error)).toBe(true);
    expect(requests).toHaveLength(1);
  });

  test("no response within llm-timeout-ms is a timeout and is retried", async () => {
    const { client, requests } = offline((_wire, index, signal) => index === 0
      ? new Promise((_resolve, reject) => signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))
      : reply(text("ok")), { timeoutMs: 30 });
    expect((await client.chatCompletion("system", "user")).content).toBe("ok");
    expect(requests).toHaveLength(2);
    expect(logs()).toContain("with no response from the provider");
  });

  test("a reply that starts and then goes silent ends at the idle limit and is retried", async () => {
    jest.useFakeTimers();
    try {
      const { client, requests } = offline((_wire, index) => index === 0 ? interrupted(sseStart()) : reply(text("ok")));
      const pending = client.chatCompletion("system", "user");
      await jest.advanceTimersByTimeAsync(301_000);
      expect((await pending).content).toBe("ok");
      expect(requests).toHaveLength(2);
      expect(logs()).toContain("the provider started a response, then stopped sending data");
    } finally {
      jest.useRealTimers();
    }
  });

  test("a cancelled call ends without a retry and keeps the counts it saw", async () => {
    const controller = new AbortController();
    const { client, requests, attempts } = offline(() => interrupted(sseStart({ usage: { input_tokens: 3, cache_read_input_tokens: 20 } })));
    const pending = client.chatWithTools([{ role: "user", content: "diff" }], tools, { signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    await expect(pending).rejects.toBeInstanceOf(LlmRequestCancelledError);
    expect(requests).toHaveLength(1);
    expect(attempts()[0].usage.prompt_tokens).toEqual({ value: 23, final: false, conflict: false });
  });
});

describe("agent history", () => {
  const investigate = (handler: Handler, budgets = {}, result = "RESULT ".repeat(400)) => {
    const run = offline(handler);
    const toolbox = { describe: () => "Reading", execute: jest.fn(async () => result) };
    return { ...run, review: runAgentReview({ llm: run.client, toolbox, annotatedDiff: "1 +x", changedFiles: ["src/a.ts"], instructions: "", budgets }) };
  };
  const step = (index: number) => ({ stop_reason: "tool_use", content: [thinking(`sig-${index}`), toolUse(`t${index}`)] });

  test("every turn only adds to the previous request, up to the repair of the final answer", async () => {
    const { requests, review } = investigate((_wire, index) =>
      reply(index < 2 ? step(index) : { content: [thinking(`sig-${index}`), { type: "text", text: index === 2 ? "Not a review." : FINAL }] }),
    { maxTurns: 2 });
    expect((await review).content).toBe(FINAL);
    expect(requests).toHaveLength(4);
    for (let index = 1; index < requests.length; index++) {
      const { messages: earlier, ...fixed } = requests[index - 1].body;
      const { messages, ...rest } = requests[index].body;
      delete fixed.tool_choice;
      delete rest.tool_choice;
      expect(rest).toEqual(fixed);
      expect(messages.slice(0, earlier.length)).toEqual(earlier);
      expect(messages[earlier.length].content[0]).toEqual(thinking(`sig-${index - 1}`));
    }
  });

  test("an edited history goes back without the thinking that was bound to it", async () => {
    const { requests, review } = investigate((_wire, index) => reply(index < 4 ? step(index) : text(FINAL)), { maxContextBytes: 9000 });
    expect((await review).content).toBe(FINAL);
    const edited = requests.findIndex(({ body }) => JSON.stringify(body).includes("Earlier tool result removed"));
    expect(edited).toBeGreaterThan(0);
    expect(JSON.stringify(requests[edited - 1].body)).toContain("sig-0");
    expect(JSON.stringify(requests[edited].body)).not.toContain("sig-");
    expect(requests[edited].body.messages[1]).toEqual({ role: "assistant", content: [toolUse("t0")] });
  });

  test("the turn kept behind a summary goes back without its thinking too", async () => {
    const long = { stop_reason: "tool_use", content: [thinking("sig-0"), { type: "text", text: "x".repeat(4000) }, toolUse("t0")] };
    let turn = 0;
    const { requests, review } = investigate(({ body }) =>
      reply(!body.tools ? text("NOTES") : [long, step(1), text(FINAL)][turn++]), { maxContextBytes: 9000 }, "ok");
    expect(await review).toMatchObject({ content: FINAL, compactions: 1 });
    expect(requests.map(({ body }) => Boolean(body.tools))).toEqual([true, true, false, true]);
    const { messages } = requests[3].body;
    expect(messages[0].content[0].text).toContain("NOTES");
    expect(messages.slice(1)).toEqual([
      { role: "assistant", content: [toolUse("t1")] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] },
    ]);
  });
});
