jest.mock("@actions/core", () => ({ info: jest.fn(), warning: jest.fn(), setSecret: jest.fn() }));
jest.mock("./version", () => ({ readPackageVersion: () => "2.14.0" }));

import { createHmac } from "node:crypto";
import * as core from "@actions/core";
import { AccountQueue } from "./account-queue";
import { UsageLedger } from "./usage-report";

const ADDRESS = "https://queue.example.com/robin";
const SIGNING_KEY = "fixture-signing-key";
const LEASED_KEY = "leased-key-0123456789";
const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";
const request = { repository: "owner/repo", prNumber: 12, runId: "123", runAttempt: "1", command: "review" as const };

const info = jest.mocked(core.info);
const warning = jest.mocked(core.warning);
const setSecret = jest.mocked(core.setSecret);
const realFetch = global.fetch;
let fetchMock: jest.Mock;

function answer(overrides: Record<string, unknown> = {}) {
  return { lease_id: ID_A, account: "account-a", base_url: "https://models.example.com/v1", model: "model-a",
    api_key: LEASED_KEY, expires_at: "2030-01-01T00:00:00Z", ...overrides };
}
function reply(status: number, body: unknown = "") {
  return { status, ok: status >= 200 && status < 300,
    text: async () => typeof body === "string" ? body : JSON.stringify(body) };
}
/** Like fetch and a body read: pending until the caller's signal aborts. */
function untilAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("This operation was aborted"))));
}
const hang = (_url: string, init: RequestInit) => untilAbort(init.signal!);
const sent = (index: number) => {
  const [url, init] = fetchMock.mock.calls[index] as [string, RequestInit & { headers: Record<string, string> }];
  return { url, init, body: String(init.body), json: JSON.parse(String(init.body)) };
};
const logged = () => [...info.mock.calls, ...warning.mock.calls].map(([message]) => String(message));

function queue(usage = new UsageLedger([SIGNING_KEY]), address = ADDRESS) {
  return new AccountQueue(address, SIGNING_KEY, request, usage);
}
async function leased(usage?: UsageLedger) {
  const subject = queue(usage);
  fetchMock.mockResolvedValueOnce(reply(200, answer()));
  await expect(subject.lease()).resolves.toMatchObject({ id: ID_A });
  return subject;
}
function track<T>(promise: Promise<T>) {
  const state = { done: false, value: undefined as T | undefined };
  void promise.then((value) => { state.done = true; state.value = value; });
  return state;
}
function answered(usage: UsageLedger, response: object): void {
  const record = usage.begin(undefined, 1, 1, 1, "initial", { model: "model-a", stream: false, effortRemoved: false });
  usage.capture(record, response);
  usage.received(record);
  usage.finish(record, "accepted");
}
function attempt(usage: UsageLedger, prompt: number, completion: number): void {
  answered(usage, { usage: { prompt_tokens: prompt, completion_tokens: completion } });
}
const counted = (prompt: number, completion: number, cached?: number) => ({ usage: {
  prompt_tokens: prompt, completion_tokens: completion,
  ...(cached === undefined ? {} : { prompt_tokens_details: { cached_tokens: cached } }),
} });

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  fetchMock = jest.fn();
  global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => { jest.useRealTimers(); global.fetch = realFetch; });

test("AQ1 the lease request is signed over the full path and matches the fixed vector", async () => {
  jest.setSystemTime(1_700_000_000_000);
  fetchMock.mockResolvedValueOnce(reply(204));

  await queue(undefined, `${ADDRESS}//`).lease();

  const { url, init, body } = sent(0);
  expect(url).toBe("https://queue.example.com/robin/v1/lease");
  expect(init).toMatchObject({ method: "POST", redirect: "manual" });
  expect(body).toBe('{"version":1,"repository":"owner/repo","pr_number":12,"run_id":"123","run_attempt":"1","command":"review","robin_version":"2.14.0","exclude":[]}');
  expect(init.headers).toEqual({
    "content-type": "application/json",
    "x-robin-timestamp": "1700000000",
    "x-robin-signature": "v1=fb96b586ebeaf8d1874dfc2263cf743367f9e20e756cb8d6eb5761cc19dd42d1",
  });
});

test.each([
  ["503", () => Promise.resolve(reply(503))],
  ["a network error", () => Promise.reject(new TypeError("fetch failed"))],
  ["an answer that breaks off", () => Promise.resolve({ ...reply(200), text: () => Promise.reject(new TypeError("terminated")) })],
])("AQ2 one retry after %s, signed anew", async (_name, first) => {
  fetchMock
    .mockImplementationOnce(() => { jest.setSystemTime(Date.now() + 2000); return first(); })
    .mockResolvedValueOnce(reply(200, answer()));

  await expect(queue().lease()).resolves.toMatchObject({ id: ID_A });

  expect(fetchMock).toHaveBeenCalledTimes(2);
  const [one, two] = [sent(0), sent(1)];
  expect(Number(two.init.headers["x-robin-timestamp"])).toBe(Number(one.init.headers["x-robin-timestamp"]) + 2);
  expect(two.init.headers["x-robin-signature"]).not.toBe(one.init.headers["x-robin-signature"]);
  const expected = createHmac("sha256", SIGNING_KEY)
    .update(`${two.init.headers["x-robin-timestamp"]}\nPOST\n/robin/v1/lease\n${two.body}`).digest("hex");
  expect(two.init.headers["x-robin-signature"]).toBe(`v1=${expected}`);
});

test("AQ2 a second 5xx means nothing and names the status", async () => {
  fetchMock.mockResolvedValue(reply(503));
  await expect(queue().lease()).resolves.toBeUndefined();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(warning).toHaveBeenCalledWith("Account queue: HTTP 503; using the configured LLM inputs.");
});

test.each([429, 404, 302])("AQ2 HTTP %i is not retried", async (status) => {
  fetchMock.mockResolvedValue(reply(status));
  await expect(queue().lease()).resolves.toBeUndefined();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(logged()).toEqual([`Account queue: HTTP ${status}; using the configured LLM inputs.`]);
});

test("AQ2 204 is information, not a warning", async () => {
  fetchMock.mockResolvedValue(reply(204));
  await expect(queue().lease()).resolves.toBeUndefined();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(info).toHaveBeenCalledWith("Account queue: no account is free; using the configured LLM inputs.");
  expect(warning).not.toHaveBeenCalled();
});

test.each([
  ["a fetch that never settles", 1, () => { fetchMock.mockImplementation(hang); }],
  ["a body that never ends", 1, () => {
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => ({ status: 200, ok: true, text: () => untilAbort(init.signal!) }));
  }],
  ["a retry that hangs after a late 503", 2, () => {
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(reply(503)), 9000))).mockImplementation(hang);
  }],
])("AQ3 the whole ask ends at 10 s: %s", async (_name, calls, arrange) => {
  arrange();
  const result = track(queue().lease());

  await jest.advanceTimersByTimeAsync(9999);
  expect(result.done).toBe(false);
  await jest.advanceTimersByTimeAsync(1);

  expect(result).toEqual({ done: true, value: undefined });
  expect(fetchMock).toHaveBeenCalledTimes(calls);
  expect(jest.getTimerCount()).toBe(0);
  expect(logged()).toEqual(["Account queue: no answer within 10 s; using the configured LLM inputs."]);
});

test.each<[string, unknown]>([
  ["a lease_id that is no UUID", answer({ lease_id: "lease-1" })],
  ["an empty account", answer({ account: "" })],
  ["an account of 129 characters", answer({ account: "a".repeat(129) })],
  ["an account with a newline", answer({ account: "a\nb" })],
  ["a blank model", answer({ model: "  " })],
  ["a model of 257 characters", answer({ model: "m".repeat(257) })],
  ["an empty key", answer({ api_key: "" })],
  ["a key with a space", answer({ api_key: "leased key" })],
  ["a key outside ASCII", answer({ api_key: "leased-kéy" })],
  ["an http base_url", answer({ base_url: "http://models.example.com/v1" })],
  ["a base_url with user info", answer({ base_url: "https://user:pass@models.example.com/v1" })],
  ["a base_url with a space", answer({ base_url: "https://models.example.com/a b" })],
  ["an unparseable base_url", answer({ base_url: "not-a-url" })],
  ["an unparseable expires_at", answer({ expires_at: "soon" })],
  ["text that is not JSON", `{"api_key":"${LEASED_KEY}"`],
  ["null", "null"],
])("AQ4 an answer with %s is nothing and is not reported", async (_name, body) => {
  const subject = queue();
  fetchMock.mockResolvedValue(reply(200, body));

  await expect(subject.lease()).resolves.toBeUndefined();
  await subject.release("completed");

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(logged()).toEqual(["Account queue: the answer did not match the protocol; using the configured LLM inputs."]);
  const key = typeof body === "object" ? (body as { api_key: string }).api_key : "";
  expect(setSecret.mock.calls).toEqual(key ? [[key]] : []);
});

test("AQ4 the longest allowed account and model are accepted", async () => {
  fetchMock.mockResolvedValue(reply(200, answer({ account: "a".repeat(128), model: "m".repeat(256) })));
  await expect(queue().lease()).resolves.toEqual({
    id: ID_A, account: "a".repeat(128), model: "m".repeat(256), apiKey: LEASED_KEY, baseUrl: "https://models.example.com/v1",
  });
});

test.each<[string, unknown, string | undefined]>([
  ["a level", "high", "high"],
  ["a level with spaces around it", " high ", "high"],
  ["a level of 64 characters", "e".repeat(64), "e".repeat(64)],
  ["no field", undefined, undefined],
  ["an empty string", "", undefined],
  ["a blank string", "  ", undefined],
  ["null", null, undefined],
])("AQ32 an answer with %s for reasoning_effort is a valid lease", async (_name, value, expected) => {
  fetchMock.mockResolvedValue(reply(200, answer({ reasoning_effort: value })));
  const lease = await queue().lease();
  expect(lease).toMatchObject({ id: ID_A });
  expect(lease!.reasoningEffort).toBe(expected);
  expect(logged()).toEqual([expected
    ? `Account queue: running on account "account-a" with model "model-a" and reasoning effort "${expected}".`
    : 'Account queue: running on account "account-a" with model "model-a".']);
});

test.each<[string, unknown]>([
  ["a number", 3],
  ["an object", {}],
  ["a control character", "hi\ngh"],
  ["65 characters", "e".repeat(65)],
])("AQ32 an answer with %s for reasoning_effort is nothing", async (_name, value) => {
  fetchMock.mockResolvedValue(reply(200, answer({ reasoning_effort: value })));
  await expect(queue().lease()).resolves.toBeUndefined();
  expect(logged()).toEqual(["Account queue: the answer did not match the protocol; using the configured LLM inputs."]);
});

test.each([
  "http://queue.example.com", "https://user:p@queue.example.com", "https://queue.example.com?q=1",
  "https://queue.example.com#f", "https://queue.example.com?", "https://queue.example.com#", "not a url",
])("AQ5 nothing is sent to %s", async (address) => {
  await expect(queue(undefined, address).lease()).resolves.toBeUndefined();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(logged()).toEqual([
    "Account queue: llm-queue-url must be an https URL without user info, query or fragment; using the configured LLM inputs.",
  ]);
});

test("AQ6 the key is masked before any log line and stripped from the usage report", async () => {
  const usage = new UsageLedger([SIGNING_KEY]);
  await leased(usage);

  expect(setSecret).toHaveBeenCalledWith(LEASED_KEY);
  expect(setSecret.mock.invocationCallOrder[0]).toBeLessThan(info.mock.invocationCallOrder[0]);
  usage.configure({ requested_model: `model-${LEASED_KEY}` });
  expect(usage.report().compact.requested_model).toBeNull();
});

test("AQ7 logs never quote an address, a key, a signature or a body", async () => {
  const hostile = () => Promise.reject(new TypeError(`fetch failed for ${ADDRESS} with ${SIGNING_KEY}`));
  fetchMock.mockImplementation(hostile);
  await queue().lease();
  fetchMock.mockImplementation(async (_url: string, init: { headers: Record<string, string> }) =>
    reply(500, `echo ${init.headers["x-robin-signature"]} hostile-body`));
  await queue().lease();
  const subject = await leased();
  fetchMock.mockImplementation(hostile);
  await subject.release("completed");

  const signatures = fetchMock.mock.calls.map(([, init]) => init.headers["x-robin-signature"].slice(3));
  for (const secret of [ADDRESS, "queue.example.com", SIGNING_KEY, LEASED_KEY, "hostile-body", ...signatures]) {
    expect(logged().join("\n")).not.toContain(secret);
  }
  expect(warning).toHaveBeenCalledTimes(3);
});

test("AQ8 one report per lease, with only that lease's usage and time", async () => {
  const usage = new UsageLedger();
  attempt(usage, 1000, 500);
  const subject = queue(usage);
  await subject.release("completed");
  expect(fetchMock).not.toHaveBeenCalled();

  fetchMock.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(reply(200, answer())), 1500)));
  const asked = subject.lease();
  await jest.advanceTimersByTimeAsync(1500);
  await asked;
  attempt(usage, 100, 10);
  attempt(usage, 200, 20);
  await jest.advanceTimersByTimeAsync(4000);

  let answerReport!: () => void;
  fetchMock.mockImplementationOnce(() => new Promise((resolve) => { answerReport = () => resolve(reply(200)); }));
  const first = track(subject.release("completed"));
  const second = track(subject.release("failed", 500));
  await jest.advanceTimersByTimeAsync(0);
  expect([first.done, second.done]).toEqual([false, false]);
  answerReport();
  await subject.release("completed");

  expect([first.done, second.done]).toEqual([true, true]);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(sent(1).url).toBe(`${ADDRESS}/v1/release`);
  expect(sent(1).body).toBe(`{"version":1,"lease_id":"${ID_A}","outcome":"completed","http_status":null,` +
    '"usage":{"requests":2,"input_tokens":300,"cached_input_tokens":null,"output_tokens":30,"duration_ms":4000}}');
});

test.each([
  ["a request without usage", counted(100, 10, 40), {}, null, null, null],
  ["cached tokens on one request only", counted(100, 10, 40), counted(200, 20), 300, null, 30],
  ["every count on every request", counted(100, 10, 40), counted(200, 20, 50), 300, 90, 30],
])("AQ35 the report never sends a partial sum: %s", async (_name, one, two, input, cached, output) => {
  const usage = new UsageLedger();
  const subject = await leased(usage);
  answered(usage, one);
  answered(usage, two);
  fetchMock.mockResolvedValueOnce(reply(200));
  await subject.release("completed");

  expect(sent(1).json.usage).toMatchObject(
    { requests: 2, input_tokens: input, cached_input_tokens: cached, output_tokens: output });
});

test.each<[string, (url: string, init: RequestInit) => Promise<unknown>, string | undefined]>([
  ["HTTP 500", async () => reply(500), "HTTP 500"],
  ["a network error", async () => { throw new TypeError("fetch failed"); }, "network error"],
  ["a hang", hang, "no answer within 5 s"],
  ["201", async () => reply(201), undefined],
])("AQ9 a report answered with %s is sent once and never rejects", async (_name, respond, reason) => {
  const subject = await leased();
  fetchMock.mockImplementation(respond);
  const result = track(subject.release("completed"));

  await jest.advanceTimersByTimeAsync(4999);
  expect(result.done).toBe(reason !== "no answer within 5 s");
  await jest.advanceTimersByTimeAsync(1);

  expect(result.done).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(warning.mock.calls).toEqual(reason
    ? [[`Account queue: could not report the end of the lease (${reason}, non-fatal).`]] : []);
});

test("AQ10 cancel waits for a lease being granted and reports it as cancelled", async () => {
  const subject = queue();
  fetchMock.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(reply(200, answer())), 2000)))
    .mockResolvedValue(reply(200));
  void subject.lease();
  const cancelled = track(subject.cancel());
  expect(subject.cancelled).toBe(true);

  await jest.advanceTimersByTimeAsync(2000);

  expect(cancelled.done).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(sent(1).json).toMatchObject({ outcome: "cancelled", http_status: null,
    usage: { requests: 0, input_tokens: null, cached_input_tokens: null, output_tokens: null } });
});

test("AQ10 cancel gives an ask that never answers 3 s and reports nothing", async () => {
  const subject = queue();
  fetchMock.mockImplementation(hang);
  void subject.lease();
  const cancelled = track(subject.cancel());

  await jest.advanceTimersByTimeAsync(2999);
  expect(cancelled.done).toBe(false);
  await jest.advanceTimersByTimeAsync(1);

  expect(cancelled.done).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await jest.runAllTimersAsync();
});

test("AQ10 whoever releases after a cancel reports cancelled, and nothing more is asked", async () => {
  const subject = await leased();
  fetchMock.mockResolvedValue(reply(200));

  const cancel = subject.cancel();
  await subject.release("completed");
  await cancel;

  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(sent(1).json).toMatchObject({ outcome: "cancelled", http_status: null });
  await expect(subject.lease()).resolves.toBeUndefined();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("AQ11 cancel waits for a report already on its way", async () => {
  const subject = await leased();
  let answerReport!: () => void;
  fetchMock.mockImplementation(() => new Promise((resolve) => { answerReport = () => resolve(reply(200)); }));
  void subject.release("failed", 400);
  const cancelled = track(subject.cancel());

  await jest.advanceTimersByTimeAsync(1000);
  expect(cancelled.done).toBe(false);
  answerReport();
  await jest.advanceTimersByTimeAsync(0);

  expect(cancelled.done).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(sent(1).json).toMatchObject({ outcome: "failed", http_status: 400 });
});

test("AQ12 a refused lease is excluded and not accepted or reported again", async () => {
  const subject = await leased();
  fetchMock.mockResolvedValueOnce(reply(200));
  await subject.release("refused", 401);

  fetchMock.mockResolvedValueOnce(reply(200, answer()));
  await expect(subject.lease()).resolves.toBeUndefined();
  await subject.release("completed");

  expect(sent(2).json.exclude).toEqual([ID_A]);
  expect(fetchMock).toHaveBeenCalledTimes(3);

  fetchMock.mockResolvedValueOnce(reply(200, answer({ lease_id: ID_B })));
  await expect(subject.lease()).resolves.toMatchObject({ id: ID_B });
});
