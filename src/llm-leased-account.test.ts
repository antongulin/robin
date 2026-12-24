jest.mock("@actions/core", () => ({ info: jest.fn(), warning: jest.fn(), error: jest.fn() }));

import * as core from "@actions/core";
import { OpenAI } from "openai";
import { LLMClient, LLMRequestError } from "./llm-client";
import { LlmRequestCancelledError } from "./llm-retry";
import { UsageLedger } from "./usage-report";

function setup(leased = true, model = "test-model", usage?: UsageLedger) {
  const client = new LLMClient("https://provider.invalid/v1", "test-key", model, undefined, undefined, undefined,
    undefined, undefined, undefined, usage, undefined, leased);
  const create = jest.fn();
  (client as unknown as { client: unknown }).client = { chat: { completions: { create } } };
  return { client, create };
}
function providerError(status: number, extra: Record<string, unknown> = {}, headers?: Record<string, string>) {
  return Object.assign(new Error(`${status} synthetic`), { status, ...extra, ...(headers ? { headers: new Headers(headers) } : {}) });
}
const retryAfter60 = () => providerError(429, {}, { "retry-after": "60" });
const success = { model: "test-model", choices: [{ message: { content: "review" }, finish_reason: "stop" }] };

/** Runs one call to its end under fake timers and returns its result or error. */
async function settle(client: LLMClient, signal?: AbortSignal): Promise<unknown> {
  const pending = client.chatCompletion("system", "user", false, undefined, { signal }).catch((error: unknown) => error);
  await jest.runAllTimersAsync();
  return pending;
}
const waits = () => jest.mocked(core.info).mock.calls
  .map(([message]) => /^Retrying LLM request in (\d+) ms/.exec(String(message))?.[1])
  .filter(Boolean)
  .map((ms) => Number(ms) / 1000);

beforeEach(() => { jest.clearAllMocks(); jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

test.each([
  [401, "Provider authentication failed (HTTP 401)"],
  [402, "Provider request failed (HTTP 402)"],
  [403, "Provider access denied (HTTP 403)"],
])("AQ13 HTTP %i ends a leased call at once and stays refused", async (status, summary) => {
  const { client, create } = setup();
  create.mockRejectedValue(providerError(status));

  const first = await settle(client);
  const second = await settle(client);

  expect(first).toBeInstanceOf(LLMRequestError);
  expect((first as Error).message).toBe(`Failed to get response from LLM: ${summary}`);
  expect(second).toBe(first);
  expect(client.refusedStatus).toBe(status);
  expect(create).toHaveBeenCalledTimes(1);

  const unleased = setup(false);
  unleased.create.mockRejectedValue(providerError(status));
  await settle(unleased.client);
  await settle(unleased.client);
  expect(unleased.client.refusedStatus).toBeUndefined();
  expect(unleased.create).toHaveBeenCalledTimes(2);
});

test("AQ13 a router stall does not hide or retry a leased 401", async () => {
  const { client, create } = setup(true, "openrouter/free");
  create.mockRejectedValue(providerError(401));

  const error = await settle(client);

  expect((error as Error).message).toBe("Failed to get response from LLM: OpenRouter stall: no first response");
  expect(client.refusedStatus).toBe(401);
  expect(create).toHaveBeenCalledTimes(1);
});

test.each([
  ["no Retry-After", () => providerError(429), [5, 10, 20, 40, 45], 6],
  ["Retry-After: 60", retryAfter60, [60, 60], 3],
])("AQ14 leased 429s end after 2 minutes (%s)", async (_name, failure, expected, attempts) => {
  const { client, create } = setup();
  create.mockImplementation(async () => { throw failure(); });
  const started = Date.now();

  await expect(settle(client)).resolves.toBeInstanceOf(LLMRequestError);

  expect(waits()).toEqual(expected);
  expect(Date.now() - started).toBe(120_000);
  expect(create).toHaveBeenCalledTimes(attempts);
  expect(client.refusedStatus).toBe(429);
});

test("AQ15 any other result restarts the 2 minutes", async () => {
  const { client, create } = setup();
  create.mockRejectedValueOnce(retryAfter60()).mockRejectedValueOnce(providerError(500))
    .mockRejectedValueOnce(retryAfter60()).mockRejectedValueOnce(retryAfter60()).mockResolvedValue(success);

  await expect(settle(client)).resolves.toMatchObject({ content: "review" });

  expect(waits()).toEqual([60, 4, 60, 60]);
  expect(client.refusedStatus).toBeUndefined();
});

test.each([
  ["nothing in between", false, 120_000],
  ["a good answer in between", true, 180_000],
])("AQ37 a 429 streak carries over to the next call: %s", async (_name, answered, refusedAt) => {
  const { client, create } = setup();
  create.mockImplementation(async () => { throw providerError(429); });
  const started = Date.now();
  const deadline = new AbortController();
  setTimeout(() => deadline.abort(), 60_000);

  await expect(settle(client, deadline.signal)).resolves.toBeInstanceOf(LlmRequestCancelledError);
  expect(client.refusedStatus).toBeUndefined();
  if (answered) {
    create.mockResolvedValueOnce(success);
    await expect(settle(client)).resolves.toMatchObject({ content: "review" });
  }
  await expect(settle(client)).resolves.toBeInstanceOf(LLMRequestError);

  expect(Date.now() - started).toBe(refusedAt);
  expect(client.refusedStatus).toBe(429);
});

test("AQ15 429s that use up the attempts before 2 minutes are a refusal too", async () => {
  const { client, create } = setup(true, "openrouter/free");
  for (let i = 0; i < 4; i++) create.mockRejectedValueOnce(providerError(500));
  create.mockRejectedValue(providerError(429));
  const started = Date.now();

  await expect(settle(client)).resolves.toBeInstanceOf(LLMRequestError);

  expect(create).toHaveBeenCalledTimes(6);
  expect(Date.now() - started).toBeLessThan(120_000);
  expect(client.refusedStatus).toBe(429);
});

test("AQ16 a used-up quota keeps today's short schedule, then counts as refused", async () => {
  const { client, create } = setup();
  create.mockRejectedValue(providerError(429, { code: "insufficient_quota" }));

  await expect(settle(client)).resolves.toBeInstanceOf(LLMRequestError);

  expect(create).toHaveBeenCalledTimes(3);
  expect(waits()).toEqual([2, 4]);
  expect(client.refusedStatus).toBe(429);
});

const tokens = { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 40 } };
const countedSuccess = { ...success, usage: tokens };
const exact = { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 };
const unknown = { input_tokens: null, cached_input_tokens: null, output_tokens: null };

test.each([
  ["a 429, then a good answer", () => providerError(429), true, { requests: 2, ...exact }],
  ["a timeout, then a good answer", () => new OpenAI.APIConnectionTimeoutError(), true, { requests: 2, ...unknown }],
  ["only 429 answers", () => providerError(429), false, { requests: 6, input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 }],
  ["a 500, then a good answer", () => providerError(500), true, { requests: 2, ...unknown }],
])("AQ36 only a request that may have used tokens makes a count unknown: %s", async (_name, failure, recovers, totals) => {
  const usage = new UsageLedger();
  const { client, create } = setup(true, "test-model", usage);
  create.mockImplementation(async () => { throw failure(); });
  if (recovers) create.mockImplementationOnce(async () => { throw failure(); }).mockResolvedValue(countedSuccess);

  await settle(client);

  expect(usage.totalsSince(0)).toEqual(totals);
});

test("AQ36 the usage report itself still counts a refused request as unknown", async () => {
  const usage = new UsageLedger();
  const { client, create } = setup(true, "test-model", usage);
  create.mockRejectedValueOnce(providerError(429)).mockResolvedValue(countedSuccess);

  await settle(client);
  usage.totalsSince(0);

  const { full } = usage.report();
  expect(full.attempts).toBe(2);
  expect(full.ledger.map((row) => [row.outcome, row.usage.prompt_tokens])).toEqual([
    ["error", { value: null, final: false, conflict: false }],
    ["accepted", { value: 100, final: true, conflict: false }],
  ]);
  expect(full.metrics.prompt_tokens).toEqual({ observed_sum: 100, observed_attempts: 1, final_attempts: 1,
    unknown_attempts: 1, nonfinal_attempts: 0, complete: false, overflow: false });
});

test("AQ36 a 429 before the first chunk of a stream costs nothing", async () => {
  const usage = new UsageLedger();
  const { client, create } = setup(true, "openrouter/free", usage);
  create.mockRejectedValueOnce(providerError(429)).mockResolvedValue({
    [Symbol.asyncIterator]: async function* () {
      yield { model: "vendor/model", choices: [{ delta: { content: "review" }, finish_reason: "stop" }], usage: tokens };
    },
  });

  await expect(settle(client)).resolves.toMatchObject({ content: "review" });

  expect(usage.totalsSince(0)).toEqual({ requests: 2, ...exact });
});

test.each([
  "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
  "You have reached your specified API usage limits. You will regain access on 2030-01-01 at 00:00 UTC.",
  "You have reached your specified workspace API usage limits. You will regain access on 2030-01-01 at 00:00 UTC.",
])("a leased 400 that names a used-up account counts as refused: %s", async (message) => {
  const refusal = () => Object.assign(new Error(`400 ${message}`), { status: 400 });
  const { client, create } = setup();
  create.mockRejectedValue(refusal());

  const first = await settle(client);

  expect(first).toBeInstanceOf(LLMRequestError);
  expect(await settle(client)).toBe(first);
  expect(client.refusedStatus).toBe(400);
  expect(create).toHaveBeenCalledTimes(1);

  const unleased = setup(false);
  unleased.create.mockRejectedValue(refusal());
  const error = await settle(unleased.client);
  await settle(unleased.client);
  expect((error as Error).message).toBe((first as Error).message);
  expect(unleased.client.refusedStatus).toBeUndefined();
  expect(unleased.create).toHaveBeenCalledTimes(2);
});

test.each([
  [400, "max_tokens: 200000 is above the limits of this model"],
  [400, "prompt is too long: 1200000 tokens > 1000000 maximum"],
  [500, "Your credit balance is too low to access the Anthropic API."],
])("a leased %i with another meaning is not a refusal: %s", async (status, message) => {
  const { client, create } = setup();
  create.mockRejectedValue(Object.assign(new Error(`${status} ${message}`), { status }));

  await expect(settle(client)).resolves.toBeInstanceOf(LLMRequestError);

  expect(client.refusedStatus).toBeUndefined();
});

test("a rejected tool_choice none does not refuse a leased account", async () => {
  const { client, create } = setup();
  create.mockRejectedValueOnce(providerError(400, { param: "tool_choice" })).mockResolvedValue(success);
  const tools = [{ type: "function" as const, function: { name: "read_file", parameters: { type: "object" } } }];

  await expect(client.chatWithTools([{ role: "user", content: "review" }], tools, { toolChoice: "none" }))
    .resolves.toMatchObject({ content: "review" });
  expect(client.refusedStatus).toBeUndefined();
  await expect(settle(client)).resolves.toMatchObject({ content: "review" });
  expect(create).toHaveBeenCalledTimes(3);
});
