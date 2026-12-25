jest.mock("@actions/core", () => ({ info: jest.fn(), warning: jest.fn(), error: jest.fn() }));
jest.mock("./llm-retry", () => ({ ...jest.requireActual("./llm-retry"), delayMs: jest.fn(async () => undefined) }));

import * as core from "@actions/core";
import { OpenAI } from "openai";
import { ChatMessage, CompletionLengthError, CompletionRefusedError, LLMRequestError, ToolDefinition } from "./llm-client";
import { createLLMClient } from "./llm-factory";
import { LlmRequestCancelledError } from "./llm-retry";
import { OpenAIResponsesClient } from "./openai-responses-client";
import { REVIEW_JSON_SCHEMA } from "./prompts/review-schema";
import { UsageLedger } from "./usage-report";

/** GPT-6 through the installed SDK's real serialization and error classes. Only `fetch` is replaced. */

const KEY = "offline-openai-key";
const URL_V1 = "https://api.openai.com/v1";
const MODEL = "gpt-6.2-sol";
const parameters = { type: "object", properties: { path: { type: "string" } }, required: ["path"] };
const tools: ToolDefinition[] = [{ type: "function", function: { name: "read_file", description: "Read", parameters } }];

const reasoning = (id: string) => ({ id: `rs_${id}`, type: "reasoning", summary: [], encrypted_content: `sealed-${id}` });
const message = (text: string, phase: string | null = "final_answer") =>
  ({ id: "msg_1", type: "message", role: "assistant", status: "completed", phase, content: [{ type: "output_text", text, annotations: [], logprobs: [] }] });
const call = (id: string, path = "src/a.ts") =>
  ({ id: `fc_${id}`, type: "function_call", status: "completed", call_id: `call_${id}`, name: "read_file", arguments: JSON.stringify({ path }) });
const USAGE = { input_tokens: 1000, input_tokens_details: { cached_tokens: 900, cache_write_tokens: 60 },
  output_tokens: 40, output_tokens_details: { reasoning_tokens: 30 }, total_tokens: 1040 };

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const reply = (output: object[], extra: object = {}) => json(200, { id: "resp_1", object: "response", model: MODEL, status: "completed",
  error: null, incomplete_details: null, output, usage: USAGE, ...extra });
const failure = (status: number, error: object) => json(status, { error: { message: "synthetic", type: "invalid_request_error", param: null, code: null, ...error } });

interface Options { effort?: string; cap?: number; budget?: number; leased?: boolean; baseUrl?: string }
function offline(handler: (index: number, signal: AbortSignal) => Response | Promise<Response>, options: Options = {}) {
  const requests: { url: string; body: Record<string, any> }[] = [];
  const ledger = new UsageLedger([KEY]);
  ledger.configure({ requested_effort: { state: options.effort ? "configured" : "unset", value: options.effort ?? null } });
  const client = createLLMClient(options.baseUrl ?? URL_V1, KEY, MODEL, options.cap, undefined, undefined, undefined, undefined,
    options.effort, ledger, options.budget, options.leased);
  const holder = client as unknown as { client: OpenAI };
  holder.client = new OpenAI({ baseURL: holder.client.baseURL, apiKey: KEY, maxRetries: 0, fetch: (async (url: unknown, init: any) => {
    requests.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return handler(requests.length - 1, init.signal);
  }) as any });
  return { client, requests, totals: () => ledger.totalsSince(0), attempts: () => ledger.report().full.ledger };
}
const logs = () => JSON.stringify([core.info, core.warning, core.error].map(log => jest.mocked(log).mock.calls));

beforeEach(() => { jest.clearAllMocks(); });

describe("choice of the API", () => {
  test.each(["https://api.openai.com", "https://api.openai.com/v1/", "https://api.openai.com/v1/responses", "https://api.openai.com/v1/chat/completions"])(
    "%s goes to the Responses API", async baseUrl => {
      const { client, requests } = offline(() => reply([message("ok")]), { baseUrl });
      expect((await client.chatCompletion("system", "user")).content).toBe("ok");
      expect(requests[0].url).toBe("https://api.openai.com/v1/responses");
    });

  test.each([[URL_V1, "gpt-6"], [URL_V1, "gpt-6-luna"], [URL_V1, "gpt-6.1-terra"], [URL_V1, "GPT-6.2-Sol"], [URL_V1, "gpt-10-sol"],
    ["https://eu.api.openai.com/v1", MODEL]])("%s with %s needs it", (baseUrl, model) => {
    expect(createLLMClient(baseUrl, KEY, model)).toBeInstanceOf(OpenAIResponsesClient);
  });

  test.each([[URL_V1, "gpt-5.6-sol"], [URL_V1, "gpt-5"], [URL_V1, "gpt-4o"], [URL_V1, "o4-mini"], [URL_V1, "gpt-oss-120b"],
    ["http://api.openai.com/v1", MODEL], ["https://api.openai.com:8443/v1", MODEL], ["https://api.openai.com/proxy/v1", MODEL],
    ["https://api.openai.com.example.org/v1", MODEL], ["https://gateway.example.org/v1", MODEL], ["https://openrouter.ai/api/v1", "openai/gpt-6.2-sol"]])(
    "%s with %s keeps chat completions", (baseUrl, model) => {
      expect(createLLMClient(baseUrl, KEY, model)).not.toBeInstanceOf(OpenAIResponsesClient);
    });
});

describe("requests", () => {
  const base = { model: MODEL, store: false, input: [{ role: "developer", content: "system" }, { role: "user", content: "user" }],
    prompt_cache_options: { mode: "explicit" } };

  test("a request without tools sends no sampling field and writes no cache", async () => {
    const { client, requests } = offline(() => reply([message("ok")]));
    await client.chatCompletion("system", "user");
    await client.chatCompletion("system", "user", true);
    expect(requests.map(({ body }) => body)).toEqual([base, { ...base,
      text: { format: { type: "json_schema", name: "robin_review", strict: true, schema: REVIEW_JSON_SCHEMA } } }]);
  });

  test.each(["low", "medium", "high", "xhigh", "max"])("effort %s and the output cap are sent natively", async effort => {
    const { client, requests, attempts } = offline(() => reply([message("ok")]), { effort, cap: 2048 });
    await client.chatCompletion("system", "user");
    expect(requests[0].body).toEqual({ ...base, reasoning: { effort }, max_output_tokens: 2048 });
    expect(attempts()[0]).toMatchObject({ sent_effort: { state: "sent", field: "reasoning.effort", value: effort },
      sent_output_limit: { field: "max_output_tokens", value: 2048 } });
  });

  test("the estimated request budget reserves output and stops an oversized request", async () => {
    const { client, requests } = offline(() => reply([message("ok")]), { budget: 8000 });
    await client.chatCompletion("system", "user");
    expect(requests[0].body.max_output_tokens).toBeGreaterThan(0);
    await expect(client.chatCompletion("system", "x".repeat(60_000))).rejects.toMatchObject({ name: "EstimatedRequestBudgetError" });
    expect(requests).toHaveLength(1);
  });

  test("a tool conversation sends every earlier output item back unchanged", async () => {
    const { client, requests } = offline(() => reply([message("ok")]));
    const native = [reasoning("1"), message("Reading.", "commentary"), reasoning("2"), call("1"), call("2", "src/b.ts")];
    const toolCall = (id: string, path: string) => ({ id: `call_${id}`, type: "function" as const, function: { name: "read_file", arguments: JSON.stringify({ path }) } });
    const history: ChatMessage[] = [
      { role: "system", content: "system" }, { role: "user", content: "diff" },
      { role: "assistant", content: "Reading.", native_content: native, tool_calls: [toolCall("1", "src/a.ts"), toolCall("2", "src/b.ts")] },
      { role: "tool", tool_call_id: "call_1", content: "A" }, { role: "tool", tool_call_id: "call_2", content: "B" },
      // Without its native items, as after an edited history.
      { role: "assistant", content: "One more.", tool_calls: [toolCall("3", "src/c.ts")] },
      { role: "tool", tool_call_id: "call_3", content: "C" }, { role: "assistant", content: "Not JSON." }, { role: "user", content: "Answer now." },
    ];
    const before = structuredClone(history);
    await client.chatWithTools(history, tools, { toolChoice: "none" });
    expect(requests[0].body).toEqual({
      model: MODEL, store: false, tool_choice: "none",
      tools: [{ type: "function", name: "read_file", description: "Read", parameters, strict: false }],
      input: [
        { role: "developer", content: "system" }, { role: "user", content: "diff" }, ...native,
        { type: "function_call_output", call_id: "call_1", output: "A" }, { type: "function_call_output", call_id: "call_2", output: "B" },
        { role: "assistant", content: "One more.", phase: "commentary" },
        { type: "function_call", call_id: "call_3", name: "read_file", arguments: '{"path":"src/c.ts"}' },
        { type: "function_call_output", call_id: "call_3", output: "C" },
        { role: "assistant", content: "Not JSON.", phase: "final_answer" }, { role: "user", content: "Answer now." },
      ],
    });
    expect(history).toEqual(before);
  });
});

describe("replies", () => {
  test("text, tool calls, private items and all token counts are returned", async () => {
    const output = [reasoning("1"), message("Reading.", "commentary"), call("1"), call("2", "src/b.ts")];
    const { client, attempts, totals } = offline(() => reply(output));
    expect(await client.chatWithTools([{ role: "user", content: "diff" }], tools)).toEqual({
      content: "Reading.", nativeContent: output, model: MODEL, finishReason: "tool_calls",
      usage: { prompt_tokens: 1000, completion_tokens: 40, total_tokens: 1040, cached_input_tokens: 900, reasoning_tokens: 30 },
      toolCalls: [{ id: "call_1", name: "read_file", arguments: '{"path":"src/a.ts"}' }, { id: "call_2", name: "read_file", arguments: '{"path":"src/b.ts"}' }],
    });
    const { usage } = attempts()[0];
    expect(Object.fromEntries(Object.entries(usage).map(([key, metric]) => [key, metric.value]))).toEqual({ prompt_tokens: 1000,
      completion_tokens: 40, total_tokens: 1040, cached_input_tokens: 900, cache_write_input_tokens: 60, reasoning_tokens: 30 });
    expect(totals()).toEqual({ requests: 1, input_tokens: 1000, cached_input_tokens: 900, output_tokens: 40 });
    expect(logs()).not.toContain("sealed-");
  });

  test("commentary before the final answer is not part of the review text", async () => {
    const { client } = offline(() => reply([message("I checked the callers.", "commentary"), message('{"summary":'), message('"ok"}', null)]));
    expect(await client.chatCompletion("system", "user")).toMatchObject({ content: '{"summary":"ok"}', finishReason: "stop" });
  });

  test.each([["text", [reasoning("1")]], ["an answer beside its commentary", [message("I will check the callers.", "commentary")]]])(
    "a reply without %s is asked for again", async (_case, output) => {
    const { client, requests } = offline(index => reply(index === 0 ? output : [message("ok")]));
    expect((await client.chatCompletion("system", "user")).content).toBe("ok");
    expect(requests).toHaveLength(2);
  });

  test("an answer cut at the output limit is an error with its counts, and is not repeated", async () => {
    const { client, requests, attempts } = offline(() => reply([message("half")], { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }));
    const error = await client.chatCompletion("system", "user").catch(caught => caught);
    expect(error).toBeInstanceOf(CompletionLengthError);
    expect(error.message).toContain("completion_tokens=40");
    expect(requests).toHaveLength(1);
    expect(attempts()[0]).toMatchObject({ outcome: "length", finish_reason: "length" });
  });

  test.each([
    ["a refusal", [{ ...message(""), content: [{ type: "refusal", refusal: "PRIVATE_REFUSAL" }] }], {}, "stop_reason=refusal)"],
    ["a filtered answer", [message("half")], { status: "incomplete", incomplete_details: { reason: "content_filter" } }, "stop_reason=refusal, category=content_filter)"],
  ])("%s is its own error and is not repeated", async (_name, output, extra, text) => {
    const { client, requests, attempts } = offline(() => reply(output, extra));
    const error = await client.chatCompletion("system", "user").catch(caught => caught);
    expect(error).toBeInstanceOf(CompletionRefusedError);
    expect(error.message).toContain(text);
    expect(requests).toHaveLength(1);
    expect(attempts()[0]).toMatchObject({ finish_reason: "content_filter", usage: { prompt_tokens: { value: 1000, final: true } } });
    expect(error.message + logs()).not.toContain("PRIVATE_REFUSAL");
  });
});

describe("errors", () => {
  test.each([
    ["unsupported", { code: "unsupported_value", message: "Unsupported value: 'max' is not supported with the 'gpt-6.2-sol' model." }],
    ["invalid-value", { code: "invalid_value", message: "Invalid value: 'max'. Supported values are: 'low', 'medium', and 'high'." }],
  ])("a rejected effort falls back once and stays off (%s)", async (reason, error) => {
    const { client, requests } = offline(index => index === 0 ? failure(400, { param: "reasoning.effort", ...error }) : reply([message("ok")]), { effort: "max" });
    await client.chatCompletion("system", "user");
    await client.chatCompletion("system", "user");
    expect(requests.map(({ body }) => body.reasoning)).toEqual([{ effort: "max" }, undefined, undefined]);
    expect(client.getReasoningFallbackReason()).toBe(reason);
    expect(logs()).toContain("Provider rejected the configured reasoning effort");
  });

  test("another rejected field surfaces without a second request", async () => {
    const { client, requests } = offline(() => failure(400, { param: "max_output_tokens", code: "integer_below_min_value" }), { effort: "max", cap: 1 });
    await expect(client.chatCompletion("system", "user")).rejects.toThrow("Provider rejected request parameters (HTTP 400)");
    expect(requests).toHaveLength(1);
  });

  // https://developers.openai.com/api/docs/guides/error-codes
  test.each(["insufficient_quota", "credit_balance_exhausted", "organization_spend_limit_exceeded", "project_spend_limit_exceeded",
    "api_key_spend_limit_exceeded", "organization_usage_limit_exceeded"])("a leased 429 with %s is a refused account that used no tokens", async code => {
    const { client, requests, totals } = offline(() => failure(429, { type: "billing_error", code }), { leased: true });
    await expect(client.chatCompletion("system", "user")).rejects.toThrow("Provider rate limit exceeded (HTTP 429)");
    expect(client.refusedStatus).toBe(429);
    // The short schedule for a used-up quota, not the six attempts of a capacity burst.
    expect(requests).toHaveLength(3);
    expect(totals()).toEqual({ requests: 3, input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 });
  });

  test("a rejected tool_choice none is sent once more without tools, then the error surfaces", async () => {
    // Accepts at last, so that an endless retry fails this test instead of hanging it.
    const { client, requests } = offline(index => index < 5
      ? failure(400, { message: "only `\"auto\"` is supported for `tool_choice`." }) : reply([message("late")]));
    await expect(client.chatWithTools([{ role: "user", content: "review" }], tools, { toolChoice: "none" })).rejects.toThrow(LLMRequestError);
    expect(requests.map(({ body }) => ["tools" in body, body.tool_choice])).toEqual([[true, "none"], [false, undefined]]);
  });

  test.each([401, 403])("a leased HTTP %i is a refused account", async status => {
    const { client, requests } = offline(() => failure(status, { code: "invalid_api_key" }), { leased: true });
    await expect(client.chatCompletion("system", "user")).rejects.toBeInstanceOf(LLMRequestError);
    expect([client.refusedStatus, requests.length]).toEqual([status, 1]);
  });

  test.each([
    ["server_error", 3, "Provider server error (HTTP 500)", undefined],
    ["rate_limit_exceeded", 6, "Provider rate limit exceeded (HTTP 429)", 429],
    ["credit_balance_exhausted", 3, "Provider rate limit exceeded (HTTP 429)", 429],
    ["bio_policy", 1, "Provider rejected request parameters (HTTP 400)", undefined],
  ])("a reply that failed with %s follows the shared rules, and its tokens are unknown", async (code, sent, text, refusedStatus) => {
    const { client, requests, totals } = offline(() => reply([], { status: "failed", usage: null, error: { code, message: "PRIVATE_FAILURE" } }), { leased: true });
    const error = await client.chatCompletion("system", "user").catch(caught => caught);
    expect(error.message).toContain(text);
    expect(requests).toHaveLength(sent);
    expect(client.refusedStatus).toBe(refusedStatus);
    expect(totals()).toEqual({ requests: sent, input_tokens: null, cached_input_tokens: null, output_tokens: null });
    expect(error.message + logs()).not.toContain("PRIVATE_FAILURE");
  });

  test("a cancelled call ends without a retry and its token counts stay unknown", async () => {
    const controller = new AbortController();
    const { client, requests, totals, attempts } = offline((_index, signal) => new Promise<Response>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      // Cancelled while the request is in flight: sent, and not yet answered.
      setImmediate(() => controller.abort());
    }));
    await expect(client.chatWithTools([{ role: "user", content: "diff" }], tools, { signal: controller.signal }))
      .rejects.toBeInstanceOf(LlmRequestCancelledError);
    expect(requests).toHaveLength(1);
    expect(totals()).toEqual({ requests: 1, input_tokens: null, cached_input_tokens: null, output_tokens: null });
    expect(attempts()[0].usage.prompt_tokens).toEqual({ value: null, final: false, conflict: false });
  });

  test("a reply that never finished is asked for again, not used", async () => {
    const { client, requests } = offline(index => reply([message(index === 0 ? "half" : "ok")], index === 0 ? { status: "cancelled" } : {}));
    expect((await client.chatCompletion("system", "user")).content).toBe("ok");
    expect(requests).toHaveLength(2);
  });
});
