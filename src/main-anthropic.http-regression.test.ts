import * as http from "http";
import { AddressInfo } from "net";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import * as core from "@actions/core";
import * as github from "@actions/github";
import { createRepoSnapshot } from "./repo-snapshot";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { sseMessage } = require("../testdata/anthropic-sse.cjs");

jest.mock("@actions/core");
jest.mock("@actions/github", () => ({
  getOctokit: jest.fn(),
  context: { eventName: "pull_request", repo: { owner: "fixture", repo: "repository" }, payload: {} },
}));
jest.mock("./repo-snapshot");
jest.setTimeout(30_000);

// The whole action against a local fake Messages API: SDK, agent, tools, parser, review and usage
// report run without mocks. Only the official host is redirected to the loopback server.
const HEAD_SHA = "b".repeat(40);
const CONTEXT = "CONTEXT_OUTSIDE_THE_DIFF_4401";
const diff = ["diff --git a/src/first.ts b/src/first.ts", "--- a/src/first.ts", "+++ b/src/first.ts", "@@ -1 +1 @@", "-old", "+new", ""].join("\n");
const toolTurn = (id: string, name: string, input: object, usage: object) =>
  ({ stop_reason: "tool_use", usage, content: [{ type: "thinking", thinking: "", signature: `PRIVATE_${id}` }, { type: "tool_use", id, name, input }] });
const usage = (input_tokens: number, cache_read_input_tokens: number, cache_creation_input_tokens: number) =>
  ({ input_tokens, cache_read_input_tokens, cache_creation_input_tokens, output_tokens: 10 });

const QUEUE = "https://queue.invalid/robin";
const LEASE = { lease_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", account: "account-a", base_url: "https://api.anthropic.com/v1",
  model: "claude-opus-5-6", api_key: "synthetic-leased-key", expires_at: "2030-01-01T00:00:00Z", reasoning_effort: "low" };

async function execute(replies: object[], command = "review", extraInputs: Record<string, string> = {}) {
  const root = await mkdtemp(join(tmpdir(), "robin-anthropic-"));
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/context.ts"), `// ${CONTEXT}\n`);
  jest.mocked(createRepoSnapshot).mockResolvedValue({ root, cleanup: async () => undefined });
  const requests: { path?: string; body: Record<string, any> }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      requests.push({ path: req.url, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(sseMessage(replies[Math.min(requests.length, replies.length) - 1]));
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const realFetch = globalThis.fetch;
  const queueCalls: { path: string; body: Record<string, any> }[] = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (String(url).startsWith(QUEUE)) {
      queueCalls.push({ path: String(url).slice(QUEUE.length), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify(LEASE));
    }
    return realFetch(String(url).replace("https://api.anthropic.com", `http://127.0.0.1:${port}`), init);
  }) as typeof fetch;

  const summary = command === "summary";
  (github.context as any).eventName = summary ? "issue_comment" : "pull_request";
  (github.context as any).payload = summary
    ? { action: "created", issue: { number: 7, pull_request: {} }, comment: { body: "/summary", user: { login: "maintainer", type: "User" } } }
    : { action: "opened", pull_request: { number: 7, base: { sha: "a".repeat(40) }, head: { sha: HEAD_SHA } } };
  const createReview = jest.fn().mockResolvedValue({ data: { id: 30 } });
  const createComment = jest.fn().mockResolvedValue({ data: { id: 10 } });
  const updateComment = jest.fn().mockResolvedValue({});
  jest.mocked(github.getOctokit).mockReturnValue({
    request: jest.fn().mockResolvedValue({ data: diff }),
    paginate: jest.fn().mockResolvedValue([]),
    rest: {
      repos: {
        getCollaboratorPermissionLevel: jest.fn().mockResolvedValue({ data: { permission: "admin" } }),
        getContent: jest.fn().mockRejectedValue(Object.assign(new Error("Not found"), { status: 404 })),
      },
      pulls: { get: jest.fn().mockResolvedValue({ data: { base: { sha: "a".repeat(40) }, head: { sha: HEAD_SHA } } }),
        listFiles: jest.fn(), listReviews: jest.fn(), createReview },
      issues: { createComment, updateComment },
    },
  } as any);
  const inputs: Record<string, string> = { "github-token": "synthetic-github-key", "llm-api-key": "synthetic-anthropic-key",
    "llm-base-url": "https://api.anthropic.com/v1", model: "claude-opus-5-6", "reasoning-effort": "low", ...extraInputs };
  jest.mocked(core.getInput).mockImplementation(name => inputs[name] || "");
  jest.mocked(core.getBooleanInput).mockReturnValue(false);
  jest.mocked(core.summary.addRaw).mockReturnValue(core.summary);
  jest.mocked(core.summary.write).mockResolvedValue(core.summary);
  const signals = new Map((["SIGTERM", "SIGINT"] as const).map(signal => [signal, process.listeners(signal)]));
  try {
    await jest.isolateModulesAsync(async () => { await (await import("./main")).actionCompletion; });
    const output = (name: string) => jest.mocked(core.setOutput).mock.calls.find(([key]) => key === name)?.[1];
    const report = JSON.parse(await readFile(output("usage-report-path"), "utf8"));
    const visible = JSON.stringify([createReview.mock.calls, createComment.mock.calls, updateComment.mock.calls,
      jest.mocked(core.info).mock.calls, jest.mocked(core.warning).mock.calls, jest.mocked(core.error).mock.calls, report]);
    await rm(join(output("usage-report-path"), ".."), { recursive: true, force: true });
    return { requests, queueCalls, createReview, report, visible, lastStatus: updateComment.mock.calls.at(-1)?.[0].body as string };
  } finally {
    globalThis.fetch = realFetch;
    for (const [signal, previous] of signals) {
      for (const listener of process.listeners(signal)) if (!previous.includes(listener)) process.removeListener(signal, listener);
    }
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
}

beforeEach(() => { jest.clearAllMocks(); });

test("agent mode reviews over two tool turns and reports cache reads and writes", async () => {
  const review = JSON.stringify({ summary: "Checked.", high: [], medium: [], suggestions: [],
    low: [{ description: "Finding from the third turn.", file: "src/first.ts", line: 1 }] });
  const { requests, createReview, report, visible } = await execute([
    toolTurn("t1", "read_file", { path: "src/context.ts" }, usage(5, 0, 1000)),
    toolTurn("t2", "grep", { pattern: "CONTEXT" }, usage(5, 1000, 200)),
    { content: [{ type: "text", text: review }], usage: usage(5, 1200, 100) },
  ]);

  expect(requests.map(({ path }) => path)).toEqual(Array(3).fill("/v1/messages"));
  const [first, second, third] = requests.map(({ body }) => body);
  expect(first).toMatchObject({ output_config: { effort: "low" }, cache_control: { type: "ephemeral" } });
  expect(second.messages.slice(0, 1)).toEqual(first.messages);
  expect(third.messages.slice(0, 3)).toEqual(second.messages);
  expect(second.messages[1].content[0]).toEqual({ type: "thinking", thinking: "", signature: "PRIVATE_t1" });
  expect(second.messages[2].content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t1", content: expect.stringContaining(CONTEXT) });
  expect(third.messages[4].content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t2", content: expect.stringContaining("src/context.ts") });

  expect(JSON.stringify(createReview.mock.calls)).toContain("Finding from the third turn.");
  const sums = Object.fromEntries(Object.entries<any>(report.metrics).map(([key, metric]) => [key, metric.observed_sum]));
  expect(sums).toMatchObject({ prompt_tokens: 3515, cached_input_tokens: 2200, cache_write_input_tokens: 1300, completion_tokens: 30, total_tokens: 3545 });
  expect(report).toMatchObject({ provider: "anthropic", state: "completed", agent_activity: { turns: 3, tool_calls: 2, compactions: 0 } });
  expect(visible).not.toMatch(/PRIVATE_t|synthetic-anthropic-key/);
});

test("a leased Claude account gets its cache reads and writes counted in the queue's input tokens", async () => {
  const { requests, queueCalls, visible } = await execute([
    toolTurn("t1", "read_file", { path: "src/context.ts" }, usage(5, 0, 1000)),
    toolTurn("t2", "grep", { pattern: "CONTEXT" }, usage(5, 1000, 200)),
    { content: [{ type: "text", text: '{"summary":"ok","high":[],"medium":[],"low":[],"suggestions":[]}' }], usage: usage(5, 1200, 100) },
  ], "review", { "llm-queue-url": QUEUE });

  expect(requests).toHaveLength(3);
  expect(queueCalls.map(({ path }) => path)).toEqual(["/v1/lease", "/v1/release"]);
  // 15 uncached + 2200 read from the cache + 1300 written to it.
  expect(queueCalls[1].body).toMatchObject({ lease_id: LEASE.lease_id, outcome: "completed", http_status: null,
    usage: { requests: 3, input_tokens: 3515, cached_input_tokens: 2200, output_tokens: 30 } });
  expect(visible).not.toContain(LEASE.api_key);
});

test("a refusal fails the run with its reason instead of posting an empty review", async () => {
  const { requests, createReview, lastStatus } = await execute([
    { content: [], stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: "PRIVATE" } }]);
  // One agent turn, then the usual diff-only fallback.
  expect(requests).toHaveLength(2);
  expect(createReview).not.toHaveBeenCalled();
  expect(core.setFailed).toHaveBeenCalled();
  expect(lastStatus).toContain("The model refused this request (stop_reason=refusal, category=cyber)");
});

test("/summary works without tools or cache markers", async () => {
  const { requests, visible } = await execute([{ content: [{ type: "text", text: "SUMMARY FROM CLAUDE" }] }], "summary");
  expect(requests).toHaveLength(1);
  expect(JSON.stringify(requests[0].body)).not.toMatch(/"tools"|cache_control/);
  expect(visible).toContain("SUMMARY FROM CLAUDE");
});
