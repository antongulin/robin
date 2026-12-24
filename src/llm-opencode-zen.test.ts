jest.mock("@actions/core", () => ({ info: jest.fn(), warning: jest.fn(), error: jest.fn() }));
import * as core from "@actions/core";
import { Response } from "node-fetch";
import { LLMClient } from "./llm-client";
import { isOpenCodeZenEndpoint } from "./llm-provider";

const ZEN = "https://opencode.ai/zen/v1";
const GO = "https://opencode.ai/zen/go/v1";
const OTHER = "https://provider.invalid/v1";
const refusal = (field: string) => ({
  status: 400,
  body: { type: "error", error: {
    type: "invalid_request_error",
    message: `${field}: cannot be represented by openai-responses; use scoped provider_options when the destination has an equivalent option`,
  } },
});
const ok = {
  status: 200,
  body: { id: "offline", object: "chat.completion", created: 0, model: "test-model",
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "ok" } }] },
};
const messages = [{ role: "system", content: "system" }, { role: "user", content: "user" }];
const plain = { model: "test-model", messages, stream: false, temperature: 0.1, max_tokens: 1234 };

function offline(base: string, replies: { status: number; body: unknown }[], effort = "max") {
  const client = new LLMClient(base, "offline-key", "test-model", 1234, 60000, 1, 0.1, undefined, effort);
  const requests: { body: Record<string, unknown>; headers: Record<string, string> }[] = [];
  const sdk = (client as unknown as {
    client: { fetch: (url: unknown, init: { body: string; headers: Record<string, string> }) => Promise<Response> };
  }).client;
  sdk.fetch = async (_url, init) => {
    requests.push({ body: JSON.parse(init.body), headers: init.headers });
    const { status, body } = replies[Math.min(requests.length, replies.length) - 1];
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  return { client, requests };
}

beforeEach(() => jest.clearAllMocks());

test.each([
  [ZEN, true],
  [`${ZEN}/`, true],
  ["https://OpenCode.ai:443/zen/v1/chat/completions/", true],
  [GO, false],
  ["https://opencode.ai/zen", false],
  ["https://opencode.ai/zen/v2", false],
  ["https://opencode.ai:8443/zen/v1", false],
  ["http://opencode.ai/zen/v1", false],
  ["https://x.opencode.ai/zen/v1", false],
  ["https://opencode.ai.example.com/zen/v1", false],
  ["bad", false],
])("address match: %s", (url, expected) => {
  expect(isOpenCodeZenEndpoint(url)).toBe(expected);
});

test("sends the effort as native reasoning_effort, without Go's session header", async () => {
  const { client, requests } = offline(ZEN, [ok]);
  await expect(client.chatCompletion("system", "user")).resolves.toMatchObject({ content: "ok" });
  expect(requests.map(({ body }) => body)).toEqual([{ ...plain, reasoning_effort: "max" }]);
  expect(Object.keys(requests[0].headers).map((name) => name.toLowerCase())).not.toContain("x-opencode-session");
});

test.each([
  [OTHER, "reasoning", { reasoning: { effort: "max", exclude: true } }],
  [ZEN, "reasoning_effort", { reasoning_effort: "max" }],
])("%s: an effort that cannot be represented is dropped once, with a notice", async (base, field, controls) => {
  const { client, requests } = offline(base, [refusal(field), ok]);
  await expect(client.chatCompletion("system", "user")).resolves.toMatchObject({ content: "ok" });
  await client.chatCompletion("system", "user");
  expect(requests.map(({ body }) => body)).toEqual([{ ...plain, ...controls }, plain, plain]);
  expect(client.getReasoningFallbackReason()).toBe("unsupported");
  expect((core.warning as jest.Mock).mock.calls.filter(([text]) => String(text).includes("reasoning effort"))).toHaveLength(1);
});

test("the same refusal of another field keeps the effort", async () => {
  const { client, requests } = offline(OTHER, [refusal("metadata")]);
  await expect(client.chatCompletion("system", "user")).rejects.toThrow("HTTP 400");
  expect(requests).toHaveLength(1);
  expect(client.getReasoningFallbackReason()).toBeUndefined();
});

test("OpenCode Go still surfaces the refusal and keeps the effort", async () => {
  const { client, requests } = offline(GO, [refusal("reasoning_effort")]);
  await expect(client.chatCompletion("system", "user")).rejects.toThrow("HTTP 400");
  expect(requests.map(({ body }) => body)).toEqual([{ ...plain, reasoning_effort: "max" }]);
});
