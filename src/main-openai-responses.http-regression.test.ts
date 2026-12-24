import * as http from "http";
import { AddressInfo } from "net";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import * as core from "@actions/core";
import * as github from "@actions/github";
import { createRepoSnapshot } from "./repo-snapshot";

const mockApi = { origin: "" };
jest.mock("@actions/core");
jest.mock("@actions/github", () => ({
  getOctokit: jest.fn(),
  context: { eventName: "pull_request", repo: { owner: "fixture", repo: "repository" }, payload: {} },
}));
jest.mock("./repo-snapshot");
// The real SDK; only the official host is redirected to the loopback server.
jest.mock("openai", () => {
  const actual = jest.requireActual("openai");
  class OpenAI extends actual.OpenAI {
    constructor(options: object) {
      super({ ...options, fetch: (url: unknown, init: RequestInit) => fetch(String(url).replace("https://api.openai.com", mockApi.origin), init) });
    }
  }
  return { ...actual, OpenAI };
});
jest.setTimeout(30_000);

// The whole action against a local fake Responses API: SDK, agent, tools, parser, review and usage
// report run without mocks.
const HEAD_SHA = "b".repeat(40);
const CONTEXT = "CONTEXT_OUTSIDE_THE_DIFF_6502";
const diff = ["diff --git a/src/first.ts b/src/first.ts", "--- a/src/first.ts", "+++ b/src/first.ts", "@@ -1 +1 @@", "-old", "+new", ""].join("\n");
const QUEUE = "https://queue.invalid/robin";
const LEASE = { lease_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", account: "account-a", base_url: "https://api.openai.com/v1",
  model: "gpt-6.2-sol", api_key: "synthetic-leased-key", expires_at: "2030-01-01T00:00:00Z", reasoning_effort: "high" };

const usage = (input_tokens: number, cached_tokens: number, cache_write_tokens: number) => ({ input_tokens, output_tokens: 10, total_tokens: input_tokens + 10,
  input_tokens_details: { cached_tokens, cache_write_tokens }, output_tokens_details: { reasoning_tokens: 6 } });
const response = (output: object[], counts = usage(20, 0, 0)) =>
  ({ id: "resp_offline", object: "response", model: "gpt-6.2-sol", status: "completed", error: null, incomplete_details: null, output, usage: counts });
const text = (value: string) => ({ id: "msg_1", type: "message", role: "assistant", status: "completed", phase: "final_answer",
  content: [{ type: "output_text", text: value, annotations: [] }] });
const toolTurn = (id: string, name: string, input: object, counts: ReturnType<typeof usage>) => response([
  { id: `rs_${id}`, type: "reasoning", summary: [], encrypted_content: `PRIVATE_${id}` },
  { id: `fc_${id}`, type: "function_call", status: "completed", call_id: `call_${id}`, name, arguments: JSON.stringify(input) },
], counts);

async function execute(replies: object[], command = "review", extraInputs: Record<string, string> = {}) {
  const root = await mkdtemp(join(tmpdir(), "robin-openai-responses-"));
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/context.ts"), `// ${CONTEXT}\n`);
  jest.mocked(createRepoSnapshot).mockResolvedValue({ root, cleanup: async () => undefined });
  const requests: { path?: string; key?: string; body: Record<string, any> }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      requests.push({ path: req.url, key: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(replies[Math.min(requests.length, replies.length) - 1]));
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  mockApi.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const realFetch = globalThis.fetch;
  const queueCalls: { path: string; body: Record<string, any> }[] = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (!String(url).startsWith(QUEUE)) return realFetch(String(url), init);
    queueCalls.push({ path: String(url).slice(QUEUE.length), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify(LEASE));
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
  const inputs: Record<string, string> = { "github-token": "synthetic-github-key", "llm-api-key": "synthetic-openai-key",
    "llm-base-url": "https://api.openai.com/v1", model: "gpt-6.2-sol", "reasoning-effort": "high", ...extraInputs };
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

const REVIEW = JSON.stringify({ summary: "Checked.", high: [], medium: [], suggestions: [],
  low: [{ description: "Finding from the third turn.", file: "src/first.ts", line: 1 }] });
const twoToolTurns = [
  toolTurn("t1", "read_file", { path: "src/context.ts" }, usage(1000, 0, 990)),
  toolTurn("t2", "grep", { pattern: "CONTEXT" }, usage(1200, 990, 200)),
  response([text(REVIEW)], usage(1300, 1190, 100)),
];

beforeEach(() => { jest.clearAllMocks(); });

test("agent mode carries reasoning over two tool turns and reports cached input", async () => {
  const { requests, createReview, report, visible } = await execute(twoToolTurns);

  expect(requests.map(({ path }) => path)).toEqual(Array(3).fill("/v1/responses"));
  const [first, second, third] = requests.map(({ body }) => body);
  expect(first).toMatchObject({ store: false, reasoning: { effort: "high" } });
  expect(first).not.toHaveProperty("prompt_cache_options");
  // Append-only: every request starts with the whole one before it, then its reply and the tool results.
  expect(second.input.slice(0, 4)).toEqual([...first.input, ...twoToolTurns[0].output]);
  expect(second.input[4]).toMatchObject({ type: "function_call_output", call_id: "call_t1", output: expect.stringContaining(CONTEXT) });
  expect(third.input.slice(0, 7)).toEqual([...second.input, ...twoToolTurns[1].output]);
  expect(third.input[7]).toMatchObject({ type: "function_call_output", call_id: "call_t2", output: expect.stringContaining("src/context.ts") });

  expect(JSON.stringify(createReview.mock.calls)).toContain("Finding from the third turn.");
  const sums = Object.fromEntries(Object.entries<any>(report.metrics).map(([key, metric]) => [key, metric.observed_sum]));
  expect(sums).toEqual({ prompt_tokens: 3500, cached_input_tokens: 2180, cache_write_input_tokens: 1290,
    completion_tokens: 30, reasoning_tokens: 18, total_tokens: 3530 });
  expect(report).toMatchObject({ provider: "openai", state: "completed", agent_activity: { turns: 3, tool_calls: 2, compactions: 0 } });
  expect(visible).not.toMatch(/PRIVATE_t|synthetic-openai-key/);
});

test("a leased account uses its own key and effort, and the queue gets all input tokens", async () => {
  const { requests, queueCalls, visible } = await execute(twoToolTurns, "review", { "llm-queue-url": QUEUE, model: "gpt-4o", "reasoning-effort": "" });

  expect(requests.map(({ key }) => key)).toEqual(Array(3).fill(`Bearer ${LEASE.api_key}`));
  expect(requests[0].body).toMatchObject({ model: "gpt-6.2-sol", reasoning: { effort: "high" } });
  expect(queueCalls.map(({ path }) => path)).toEqual(["/v1/lease", "/v1/release"]);
  expect(queueCalls[1].body).toMatchObject({ lease_id: LEASE.lease_id, outcome: "completed", http_status: null,
    usage: { requests: 3, input_tokens: 3500, cached_input_tokens: 2180, output_tokens: 30 } });
  expect(visible).not.toContain(LEASE.api_key);
});

test("a refusal fails the run with its reason instead of posting an empty review", async () => {
  const { requests, createReview, lastStatus } = await execute([
    response([{ ...text(""), content: [{ type: "refusal", refusal: "PRIVATE" }] }])]);
  // One agent turn, then the usual diff-only fallback.
  expect(requests).toHaveLength(2);
  expect(createReview).not.toHaveBeenCalled();
  expect(core.setFailed).toHaveBeenCalled();
  expect(lastStatus).toContain("The model refused this request (stop_reason=refusal)");
  expect(lastStatus).not.toContain("PRIVATE");
});

test("/summary works without tools", async () => {
  const { requests, visible } = await execute([response([text("SUMMARY FROM GPT-6")])], "summary");
  expect(requests).toHaveLength(1);
  expect(requests[0].body).not.toHaveProperty("tools");
  expect(visible).toContain("SUMMARY FROM GPT-6");
});
