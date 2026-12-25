/**
 * Runs the built bundle (`npm run build` first) as a child process, against a fake GitHub
 * over HTTP and a fake account queue and fake model over HTTPS on localhost.
 */
import { ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { sseMessage } = require("../testdata/anthropic-sse.cjs");

jest.setTimeout(30_000);

const BUNDLE = join(__dirname, "..", "dist", "index.js");
const TOKEN = "fixture-github-token";
const KEYS = { own: "own-input-key-0123", a: "leased-key-aaaa-1111", b: "leased-key-bbbb-2222" };
const IDS = { a: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", b: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" };
const HEAD_SHA = "b".repeat(40);
const DIFF = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-x\n+export const a = 1;\n";
const CLEAN_REVIEW = '{"summary":"ok","high":[],"medium":[],"low":[],"suggestions":[]}';

type Account = keyof typeof KEYS;
interface Reply { status?: number; body?: unknown; headers?: Record<string, string>; delayMs?: number; endless?: boolean }
interface Call {
  server: "queue" | "model" | "github";
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: string;
  json: any;
  answeredAt?: number;
  /** The connection closed before the answer was complete. */
  aborted?: boolean;
}
interface Context { child: ChildProcess; calls: Call[]; base: (account: Account) => string }
interface Scenario {
  inputs?: Record<string, string | undefined>;
  event?: { name: string; payload: unknown };
  lease?: (n: number, context: Context) => Reply;
  release?: (n: number, context: Context) => Reply;
  model?: (account: Account, n: number, context: Context, call: Call) => Reply;
  github?: (call: Call, context: Context) => Reply | undefined;
  /** An official provider host, which the bundle recognizes by its address. Its requests arrive as account "a". */
  officialHost?: string;
}

let fixtures: string;
let tls: { key: Buffer; cert: Buffer };

beforeAll(() => {
  fixtures = mkdtempSync(join(tmpdir(), "robin-queue-fixtures-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "key.pem", "-out", "cert.pem",
    "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"],
  { cwd: fixtures, stdio: "ignore" });
  tls = { key: readFileSync(join(fixtures, "key.pem")), cert: readFileSync(join(fixtures, "cert.pem")) };
  mkdirSync(join(fixtures, "repo-head"));
  writeFileSync(join(fixtures, "repo-head", "a.ts"), "export const a = 1;\n");
  execFileSync("tar", ["-czf", "repo.tgz", "repo-head"], { cwd: fixtures });
  writeFileSync(join(fixtures, "reroute.cjs"), `const https = require("https"), net = require("net"), { request } = https;
    const { REROUTE_HOST, REROUTE_PORT: port } = process.env;
    https.request = (options, ...rest) => request(options.hostname === REROUTE_HOST
      ? { ...options, host: "localhost", hostname: "localhost", port, path: "/a" + options.path } : options, ...rest);
    // The Claude SDK uses the global fetch, which does not go through https.request.
    const send = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      const url = new URL(input);
      if (url.hostname !== REROUTE_HOST) return send(input, init);
      url.host = "localhost:" + port;
      url.pathname = "/a" + url.pathname;
      return send(url, init);
    };
    // Every connection, whichever API opens it: a host that was not rerouted stops here and fails the test.
    const { connect } = net.Socket.prototype;
    net.Socket.prototype.connect = function (...args) {
      const [first, second] = Array.isArray(args[0]) ? args[0] : args;
      const host = typeof first === "object" ? first.host : second;
      if (typeof host === "string" && !["localhost", "127.0.0.1", "::1"].includes(host)) {
        console.error("Blocked a connection that would leave this machine: " + host);
        throw new Error("blocked");
      }
      return connect.apply(this, args);
    };`);
});
afterAll(() => { if (fixtures) rmSync(fixtures, { recursive: true, force: true }); });

const lease = (account: "a" | "b", effort?: string) => (context: Context): Reply => ({ status: 200, body: {
  lease_id: IDS[account], account: `account-${account}`, base_url: context.base(account), model: `model-${account}`,
  api_key: KEYS[account], expires_at: "2030-01-01T00:00:00Z", reasoning_effort: effort,
} });
const leaseA = (_n: number, context: Context) => lease("a")(context);
const leaseAThenB = (n: number, context: Context) => lease(n === 1 ? "a" : "b")(context);
const effortSent = (call: Call) => call.json.reasoning?.effort ?? call.json.reasoning_effort;
const completion = (content: string | null, extra: Record<string, unknown> = {}): Reply => ({ body: {
  id: "x", object: "chat.completion", model: "fixture-model",
  usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
  choices: [{ index: 0, finish_reason: content === null ? "tool_calls" : "stop",
    message: { role: "assistant", content, ...extra } }],
} });
const toolCall = () => completion(null, { tool_calls: [{ id: "call_1", type: "function", function: { name: "list_files", arguments: "{}" } }] });
const failure = (status: number): Reply => ({ status, body: { error: { message: "synthetic refusal", type: "synthetic" } } });

async function run(scenario: Scenario = {}) {
  const directory = mkdtempSync(join(tmpdir(), "robin-queue-run-"));
  const calls: Call[] = [];
  const counts: Record<string, number> = {};
  const next = (key: string) => (counts[key] = (counts[key] ?? 0) + 1);
  const unexpected: string[] = [];
  let child!: ChildProcess;
  let modelPort = 0;
  const context: Context = {
    get child() { return child; },
    calls,
    base: (account) => `https://localhost:${modelPort}/${account}/v1`,
  };

  const serve = (server: Call["server"], respond: (call: Call) => Reply | Buffer) =>
    (request: http.IncomingMessage, response: http.ServerResponse) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const call: Call = { server, method: request.method!, path: request.url!, headers: request.headers, body,
          json: body ? JSON.parse(body) : undefined };
        calls.push(call);
        response.on("close", () => { call.aborted = !response.writableFinished; });
        const reply = respond(call);
        if (Buffer.isBuffer(reply)) {
          response.writeHead(200, { "content-type": "application/x-gzip" });
          response.end(reply);
          return;
        }
        const send = () => {
          response.writeHead(reply.status ?? 200, { "content-type": "application/json", ...reply.headers });
          if (reply.endless) { response.write("{"); return; }
          call.answeredAt = Date.now();
          response.end(reply.status === 204 ? undefined : typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body ?? {}));
        };
        if (reply.delayMs) setTimeout(send, reply.delayMs).unref();
        else send();
      });
    };

  const github = http.createServer(serve("github", (call) => {
    const override = scenario.github?.(call, context);
    if (override) return override;
    const path = call.path.replace("/repos/fixture/repository/", "").split("?")[0];
    const route = `${call.method} ${path}`;
    if (call.method === "GET" && path.startsWith("contents/")) return { status: 404, body: { message: "Not Found" } };
    if (route === "GET pulls/7") {
      return String(call.headers.accept).includes("diff")
        ? { body: DIFF, headers: { "content-type": "text/plain" } }
        : { body: { base: { sha: "a".repeat(40) }, head: { sha: HEAD_SHA } } };
    }
    if (route === `GET tarball/${HEAD_SHA}`) return readFileSync(join(fixtures, "repo.tgz"));
    if (route === "GET collaborators/dev/permission") return { body: { permission: "write" } };
    if (["GET pulls/7/reviews", "GET pulls/7/files"].includes(route)) return { body: [] };
    if (["POST issues/7/comments", "PATCH issues/comments/5", "POST pulls/7/reviews", "POST issues/comments/9/reactions"].includes(route)) {
      return { body: { id: 5 } };
    }
    unexpected.push(route);
    return { status: 404 };
  }));
  const queue = https.createServer(tls, serve("queue", (call) => {
    if (call.path === "/robin/v1/lease") return scenario.lease?.(next("lease"), context) ?? { status: 204 };
    if (call.path === "/robin/v1/release") return scenario.release?.(next("release"), context) ?? {};
    return { status: 404 };
  }));
  const model = https.createServer(tls, serve("model", (call) => {
    const account = call.path.split("/")[1] as Account;
    return scenario.model?.(account, next(account), context, call) ?? completion(CLEAN_REVIEW);
  }));

  const servers = [github, queue, model];
  try {
    await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))));
    const [githubPort, queuePort, listening] = servers.map((server) => (server.address() as AddressInfo).port);
    modelPort = listening;

    const event = scenario.event ?? { name: "pull_request", payload: { action: "opened", pull_request: {
      number: 7, base: { sha: "a".repeat(40) }, head: { sha: HEAD_SHA }, user: { login: "dev", type: "User" } } } };
    writeFileSync(join(directory, "event.json"), JSON.stringify(event.payload));
    writeFileSync(join(directory, "output"), "");
    writeFileSync(join(directory, "summary"), "");
    mkdirSync(join(directory, "temp"));
    const inputs: Record<string, string | undefined> = {
      "github-token": TOKEN, "llm-api-key": KEYS.own, "llm-base-url": context.base("own"), model: "own-model",
      "llm-queue-url": `https://localhost:${queuePort}/robin`, "review-on-synchronize": "false", "agent-mode": "off",
      ...scenario.inputs,
    };
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH, HOME: directory, RUNNER_TEMP: join(directory, "temp"),
      NODE_EXTRA_CA_CERTS: join(fixtures, "cert.pem"), GITHUB_API_URL: `http://127.0.0.1:${githubPort}`,
      GITHUB_REPOSITORY: "fixture/repository", GITHUB_EVENT_NAME: event.name, GITHUB_EVENT_PATH: join(directory, "event.json"),
      GITHUB_OUTPUT: join(directory, "output"), GITHUB_STEP_SUMMARY: join(directory, "summary"),
      GITHUB_RUN_ID: "99", GITHUB_RUN_ATTEMPT: "1",
      ...(scenario.officialHost ? { NODE_OPTIONS: `--require "${join(fixtures, "reroute.cjs")}"`,
        REROUTE_HOST: scenario.officialHost, REROUTE_PORT: String(modelPort) } : {}),
    };
    for (const [name, value] of Object.entries(inputs)) {
      if (value !== undefined) env[`INPUT_${name.toUpperCase()}`] = value;
    }

    const started = Date.now();
    child = spawn(process.execPath, [BUNDLE], { env });
    let log = "";
    child.stdout!.on("data", (chunk) => { log += chunk; });
    child.stderr!.on("data", (chunk) => { log += chunk; });
    const hung = setTimeout(() => child.kill("SIGKILL"), 20_000);
    const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
    clearTimeout(hung);
    const exitedAt = Date.now();
    expect(unexpected).toEqual([]);
    expect(log).not.toContain("Blocked a connection");
    // Lets the servers see how their last connections ended.
    await new Promise((resolve) => setTimeout(resolve, 50));

    const temp = join(directory, "temp");
    const reportPath = readdirSync(temp).filter((name) => name.startsWith("robin-usage-"))
      .map((name) => join(temp, name, "usage-report.json")).find(existsSync); // a cancel can cut its writing short
    const report = reportPath ? readFileSync(reportPath, "utf8") : "";
    const files = [readFileSync(join(directory, "output"), "utf8"), readFileSync(join(directory, "summary"), "utf8"), report];

    const of = (server: Call["server"], suffix = "") => calls.filter((call) => call.server === server && call.path.endsWith(suffix));
    const leases = of("queue", "/lease");
    const releases = of("queue", "/release");
    const modelCalls = (account: Account) => of("model").filter((call) => call.path.startsWith(`/${account}/`));
    const comments = of("github").filter((call) => call.method !== "GET" && call.path.includes("/comments")).map((call) => String(call.json?.body ?? ""));
    const outcomes = releases.map(({ json }) => [json.lease_id === IDS.a ? "a" : "b", json.outcome, json.http_status]);
    return { code, log, calls, leases, releases, outcomes, modelCalls, comments, report: report && JSON.parse(report),
      ms: exitedAt - started, exitedAt, expectNoLeaks: () => expectNoLeaks(calls, [log.replace(/^::add-mask::.*$/gm, ""), ...files]) };
  } finally {
    child?.kill("SIGKILL");
    for (const server of servers) { server.closeAllConnections(); server.close(); }
    rmSync(directory, { recursive: true, force: true });
  }
}

/** No key or signature in the log, the files, any GitHub body or any queue body. */
function expectNoLeaks(calls: Call[], texts: string[]): void {
  const signatures = calls.flatMap((call) => call.headers["x-robin-signature"] ?? []).map((value) => String(value).slice(3));
  expect(signatures.length).toBeGreaterThan(0);
  const exposed = [...texts, ...calls.filter((call) => call.server !== "model").map((call) => call.body)].join("\n");
  for (const secret of [...Object.values(KEYS), ...signatures]) expect(exposed).not.toContain(secret);
}

function expectSigned(call: Call): void {
  const expected = createHmac("sha256", KEYS.own)
    .update(`${call.headers["x-robin-timestamp"]}\nPOST\n${call.path}\n${call.body}`).digest("hex");
  expect(call.headers["x-robin-signature"]).toBe(`v1=${expected}`);
}

const warnings = (log: string) => log.split("\n").filter((line) => line.startsWith("::warning::"));
const queueLines = (log: string) => log.split("\n").filter((line) => line.includes("Account queue"));

test("AQ17 a lease replaces the address, key and model, and is reported once with its usage", async () => {
  const result = await run({ lease: leaseA });

  expect(result.code).toBe(0);
  expect(result.modelCalls("own")).toHaveLength(0);
  const [request] = result.modelCalls("a");
  expect(result.modelCalls("a")).toHaveLength(1);
  expect(request.headers.authorization).toBe(`Bearer ${KEYS.a}`);
  expect(request.json.model).toBe("model-a");
  expect(result.leases).toHaveLength(1);
  expect(result.leases[0].json).toMatchObject({ repository: "fixture/repository", pr_number: 7, run_id: "99", run_attempt: "1", command: "review", exclude: [] });
  expect(result.outcomes).toEqual([["a", "completed", null]]);
  expect(result.releases[0].json.usage).toMatchObject({ requests: 1, input_tokens: 10, cached_input_tokens: null, output_tokens: 2 });
  [...result.leases, ...result.releases].forEach(expectSigned);
  expect(result.comments.some((body) => body.includes("Model: model-a"))).toBe(true);
  expect(result.report).toMatchObject({ schema_version: 1, requested_model: "model-a" });
  result.expectNoLeaks();
});

test("AQ18 a closed queue port falls back to the configured inputs", async () => {
  const closed = http.createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const { port } = closed.address() as AddressInfo;
  await new Promise((resolve) => closed.close(resolve));

  const result = await run({ inputs: { "llm-queue-url": `https://localhost:${port}/robin` } });

  expect(result.code).toBe(0);
  expect(result.modelCalls("own")).toHaveLength(1);
  expect(warnings(result.log)).toEqual(["::warning::Account queue: network error; using the configured LLM inputs."]);
  expect(result.ms).toBeLessThan(10_000);
});

test.each<[string, Scenario, number, number]>([
  ["without a queue address", { inputs: { "llm-queue-url": undefined } }, 1, 0],
  ["without llm-api-key", { inputs: { "llm-api-key": undefined } }, 1, 1],
  ["when every changed file is skipped", { github: (call) => call.path.includes("/contents/")
    ? { body: { content: Buffer.from("skip-paths:\n  - a.ts\n").toString("base64") } } : undefined }, 0, 0],
])("AQ18 no queue request %s", async (_name, scenario, modelRequests, lines) => {
  const result = await run(scenario);

  expect(result.code).toBe(0);
  expect(result.calls.filter((call) => call.server === "queue")).toHaveLength(0);
  expect(result.modelCalls("own")).toHaveLength(modelRequests);
  expect(queueLines(result.log)).toHaveLength(lines);
});

test("AQ19 a cancelled job reports cancelled before the status comment is done", async () => {
  const result = await run({
    lease: leaseA,
    model: (_account, _n, context) => {
      context.child.kill("SIGINT");
      context.child.kill("SIGTERM");
      return { delayMs: 15_000 };
    },
    github: (call) => String(call.json?.body).includes("was interrupted") ? { body: { id: 5 }, delayMs: 1500 } : undefined,
  });

  expect(result.code).toBe(143);
  expect(result.outcomes).toEqual([["a", "cancelled", null]]);
  const patch = result.calls.find((call) => String(call.json?.body).includes("was interrupted"))!;
  expect(patch.answeredAt).toBeDefined();
  expect(result.releases[0].answeredAt!).toBeLessThan(patch.answeredAt!);
  result.expectNoLeaks();
});

test("AQ20 a job cancelled during the ask reports the lease and starts no model work", async () => {
  const result = await run({ lease: (_n, context) => {
    context.child.kill("SIGTERM");
    return { ...lease("a")(context), delayMs: 500 };
  } });

  expect(result.code).toBe(143);
  expect(result.outcomes).toEqual([["a", "cancelled", null]]);
  expect(result.releases[0].json.usage).toMatchObject({ requests: 0, input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 });
  expect(result.calls.filter((call) => call.server === "model")).toHaveLength(0);
});

test("AQ20 a job cancelled before the ask asks nothing", async () => {
  const result = await run({ lease: leaseA, github: (call, context) => {
    // Held, so the run gets as far as the ask while the job is being cancelled.
    if (String(call.json?.body).includes("was interrupted")) return { body: { id: 5 }, delayMs: 1500 };
    if (!String(call.headers.accept).includes("diff")) return undefined;
    context.child.kill("SIGTERM");
    return { body: DIFF, headers: { "content-type": "text/plain" }, delayMs: 300 };
  }, model: () => ({ delayMs: 15_000 }) });

  expect(result.code).toBe(143);
  expect(result.calls.filter((call) => call.server !== "github")).toHaveLength(0);
});

test("AQ21 a job cancelled while the report is in flight waits for it", async () => {
  const result = await run({ lease: leaseA, release: (_n, context) => {
    context.child.kill("SIGTERM");
    return { delayMs: 1000 };
  } });

  expect(result.code).toBe(143);
  expect(result.outcomes).toEqual([["a", "completed", null]]);
  expect(result.releases[0].aborted).toBe(false);
  expect(result.releases[0].answeredAt!).toBeLessThanOrEqual(result.exitedAt);
});

test("AQ22 a job cancelled after a failure reports cancelled once", async () => {
  const result = await run({
    lease: leaseA,
    model: () => failure(400),
    github: (call, context) => {
      if (!String(call.json?.body).includes("couldn't finish")) return undefined;
      context.child.kill("SIGTERM");
      return { body: { id: 5 }, delayMs: 500 };
    },
  });

  expect(result.code).toBe(143);
  expect(result.outcomes).toEqual([["a", "cancelled", null]]);
});

test("AQ23, AQ34 a refused account is given back and the review finishes on the next one", async () => {
  const result = await run({
    inputs: { "reasoning-effort": "low" },
    lease: (n, context) => lease(n === 1 ? "a" : "b", n === 1 ? "high" : "medium")(context),
    // Longer than the status comment's update interval, so the next write is seen.
    model: (account) => account === "a" ? failure(401) : { ...completion(CLEAN_REVIEW), delayMs: 3200 },
  });

  expect(result.code).toBe(0);
  expect(result.calls.filter((call) => call.server === "queue").map((call) => call.path.split("/").pop()))
    .toEqual(["lease", "release", "lease", "release"]);
  expect(result.outcomes).toEqual([["a", "refused", 401], ["b", "completed", null]]);
  expect(result.leases[1].json.exclude).toEqual([IDS.a]);
  expect(result.modelCalls("a")).toHaveLength(1);
  expect(result.comments.some((body) => body.includes("Model: model-b"))).toBe(true);
  expect(["a", "b"].map((account) => effortSent(result.modelCalls(account as Account)[0]))).toEqual(["high", "medium"]);
  expect(result.report).toMatchObject({ requested_model: "model-b", state: "completed",
    requested_effort: { state: "configured", value: "medium" } });
  result.expectNoLeaks();
});

test("AQ24 in agent mode the next account starts the agent review over, with no diff-only fallback", async () => {
  const result = await run({
    inputs: { "agent-mode": "auto" },
    lease: leaseAThenB,
    model: (account, n) => account === "a" ? (n === 1 ? toolCall() : failure(401)) : completion(CLEAN_REVIEW),
  });

  expect(result.code).toBe(0);
  expect(result.modelCalls("a")).toHaveLength(2);
  expect(result.modelCalls("a").every((call) => call.json.tools?.length > 0)).toBe(true);
  const [fresh] = result.modelCalls("b");
  expect(fresh.json.tools.length).toBeGreaterThan(0);
  expect(fresh.json.messages.map((message: { role: string }) => message.role)).toEqual(["system", "user"]);
  expect(result.log).not.toContain("diff-only");
  expect(result.outcomes).toEqual([["a", "refused", 401], ["b", "completed", null]]);
});

test("AQ25 a second refusal ends as an ordinary provider error", async () => {
  const result = await run({ lease: leaseAThenB, model: (account) => failure(account === "a" ? 401 : 403) });

  expect(result.code).toBe(1);
  expect(result.leases).toHaveLength(2);
  expect(result.outcomes).toEqual([["a", "refused", 401], ["b", "refused", 403]]);
  expect(result.comments.at(-1)).toContain("Provider access denied (HTTP 403)");
  expect(result.modelCalls("own")).toHaveLength(0);
  result.expectNoLeaks();
});

test("AQ26, AQ34 with nothing free after a refusal the configured inputs finish the review", async () => {
  const result = await run({
    inputs: { "reasoning-effort": "low" },
    lease: (n, context) => n === 1 ? lease("a", "high")(context) : { status: 204 },
    model: (account) => account === "a" ? failure(401) : { ...completion(CLEAN_REVIEW), delayMs: 3200 },
  });

  expect(result.code).toBe(0);
  expect(result.outcomes).toEqual([["a", "refused", 401]]);
  const [own] = result.modelCalls("own");
  expect(own.headers.authorization).toBe(`Bearer ${KEYS.own}`);
  expect(own.json.model).toBe("own-model");
  expect(result.comments.some((body) => body.includes("Still working") && body.includes("Model: own-model") && body.includes("starting again"))).toBe(true);
  expect([effortSent(result.modelCalls("a")[0]), effortSent(own)]).toEqual(["high", "low"]);
  expect(result.report).toMatchObject({ requested_model: "own-model", requested_effort: { state: "configured", value: "low" } });
});

test.each([
  ["with its own effort", "high", "high"],
  ["without the field", undefined, "low"],
])("AQ33 a lease %s decides the effort that is sent and reported", async (_name, leased, expected) => {
  const result = await run({ inputs: { "reasoning-effort": "low" }, lease: (_n, context) => lease("a", leased)(context) });

  expect(result.code).toBe(0);
  expect(effortSent(result.modelCalls("a")[0])).toBe(expected);
  expect(result.report).toMatchObject({ requested_effort: { state: "configured", value: expected } });
});

test("AQ27 a redirect from the queue is not followed", async () => {
  const result = await run({ lease: () => ({ status: 307, headers: { location: "/elsewhere" } }) });

  expect(result.code).toBe(0);
  expect(result.calls.filter((call) => call.path === "/elsewhere")).toHaveLength(0);
  expect(result.modelCalls("own")).toHaveLength(1);
});

test("AQ27 a report answer that never ends does not keep the process alive", async () => {
  const result = await run({ lease: leaseA, release: () => ({ endless: true }) });

  expect(result.code).toBe(0);
  expect(result.ms).toBeLessThan(5000);
  expect(warnings(result.log)).toEqual([]);
});

test.each<[string, Scenario, [string, number | null]]>([
  ["a model error", { model: () => failure(400) }, ["failed", 400]],
  ["a GitHub error", { github: (call) => call.method === "POST" && call.path.endsWith("/reviews")
    ? { status: 422, body: { message: "Validation Failed" } } : undefined }, ["failed", null]],
  ["a high finding with fail-on-high", { inputs: { "fail-on-high": "true" }, model: () => completion(
    '{"summary":"x","high":[{"file":"a.ts","line":1,"title":"t","description":"d"}],"medium":[],"low":[],"suggestions":[]}') },
  ["completed", null]],
])("AQ28 %s is reported as the run's outcome", async (_name, scenario, expected) => {
  const result = await run({ lease: leaseA, ...scenario });

  expect(result.code).toBe(1);
  expect(result.outcomes).toEqual([["a", ...expected]]);
});

test("AQ29 /summary asks for a summary lease and runs on it", async () => {
  const result = await run({
    event: { name: "issue_comment", payload: { action: "created", issue: { number: 7, pull_request: {} },
      comment: { id: 9, body: "/summary", user: { login: "dev", type: "User" } } } },
    lease: leaseA,
    model: () => completion("A short summary."),
  });

  expect(result.code).toBe(0);
  expect(result.leases[0].json).toMatchObject({ command: "summary", pr_number: 7 });
  expect(result.modelCalls("a")).toHaveLength(1);
  expect(result.modelCalls("own")).toHaveLength(0);
  expect(result.outcomes).toEqual([["a", "completed", null]]);
});

test("AQ30 a refusal on the JSON retry restarts the whole review", async () => {
  const result = await run({
    lease: leaseAThenB,
    model: (account, n) => account === "a" ? (n === 1 ? completion("I cannot produce that.") : failure(401)) : completion(CLEAN_REVIEW),
  });

  expect(result.code).toBe(0);
  expect(result.modelCalls("a")).toHaveLength(2);
  expect(result.modelCalls("b")).toHaveLength(1);
  expect(result.modelCalls("b")[0].json.messages).toEqual(result.modelCalls("a")[0].json.messages);
  expect(result.outcomes).toEqual([["a", "refused", 401], ["b", "completed", null]]);
});

test.each<[string, Record<string, string>]>([
  ["agent mode", { "agent-mode": "auto", "agent-max-diff-size": "10" }],
  ["single-shot mode", { "max-diff-size": "10" }],
])("AQ31 a diff above the cap takes no account (%s)", async (_name, inputs) => {
  const result = await run({ inputs, lease: leaseA });

  expect(result.code).toBe(1);
  expect(result.calls.filter((call) => call.server !== "github")).toHaveLength(0);
  expect(result.comments.at(-1)).toContain("the complete filtered diff is");
});

test("a 400 that says the credit is used up moves the review to the next account", async () => {
  const message = "Your credit balance is too low to access the Anthropic API.";
  const result = await run({
    lease: leaseAThenB,
    model: (account) => account === "a" ? { status: 400, body: { error: { message, type: "invalid_request_error" } } } : completion(CLEAN_REVIEW),
  });

  expect(result.code).toBe(0);
  expect(result.outcomes).toEqual([["a", "refused", 400], ["b", "completed", null]]);
  expect(result.modelCalls("a")).toHaveLength(1);
});

test("in agent mode a refused account is not tried again with a diff-only review", async () => {
  const result = await run({ inputs: { "agent-mode": "auto" }, lease: leaseAThenB, model: () => failure(401) });

  expect(result.code).toBe(1);
  expect(result.outcomes).toEqual([["a", "refused", 401], ["b", "refused", 401]]);
  expect(result.log).not.toContain("running single-shot diff review instead");
  expect(result.comments.at(-1)).toContain("Provider authentication failed (HTTP 401)");
  expect(result.comments.join("\n")).not.toContain("diff-only");
});

test("a leased GPT-6 account reviews through the Responses API over a tool turn", async () => {
  const usage = (input_tokens: number, cached_tokens: number) => ({ input_tokens, output_tokens: 5, total_tokens: input_tokens + 5,
    input_tokens_details: { cached_tokens }, output_tokens_details: { reasoning_tokens: 3 } });
  const toolTurn = [
    { id: "rs_1", type: "reasoning", summary: [], encrypted_content: "fixture-reasoning" },
    { id: "fc_1", type: "function_call", call_id: "call_1", name: "read_file", arguments: '{"path":"a.ts"}', status: "completed" },
  ];
  const answer = [{ id: "msg_1", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: CLEAN_REVIEW, annotations: [] }] }];
  const result = await run({
    officialHost: "api.openai.com",
    inputs: { "agent-mode": "auto" },
    lease: (_n, context) => {
      const reply = lease("a", "high")(context);
      return { ...reply, body: { ...(reply.body as object), base_url: "https://api.openai.com/v1", model: "gpt-6.2-sol" } };
    },
    model: (_account, n) => ({ body: { id: `resp_${n}`, object: "response", model: "gpt-6.2-sol", status: "completed", error: null,
      incomplete_details: null, output: n === 1 ? toolTurn : answer, usage: n === 1 ? usage(100, 0) : usage(150, 90) } }),
  });

  expect(result.code).toBe(0);
  const [first, second, ...others] = result.modelCalls("a");
  expect(others).toHaveLength(0);
  expect([first.path, first.headers.authorization, effortSent(first)]).toEqual(["/a/v1/responses", `Bearer ${KEYS.a}`, "high"]);
  expect(second.json.input).toEqual([...first.json.input, ...toolTurn,
    { type: "function_call_output", call_id: "call_1", output: expect.stringContaining("export const a = 1;") }]);
  expect(result.outcomes).toEqual([["a", "completed", null]]);
  expect(result.releases[0].json.usage).toMatchObject({ requests: 2, input_tokens: 250, cached_input_tokens: 90, output_tokens: 10 });
  result.expectNoLeaks();
});

test("a leased Claude account reviews through the Messages API over a tool turn", async () => {
  const turn = (stop_reason: string, content: object[], input_tokens: number, cache_creation_input_tokens: number, cache_read_input_tokens: number): Reply => ({
    headers: { "content-type": "text/event-stream" },
    body: sseMessage({ stop_reason, content, usage: { input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens: 5 } }),
  });
  const toolTurn = [{ type: "thinking", thinking: "", signature: "fixture-signature" },
    { type: "tool_use", id: "toolu_1", name: "read_file", input: { path: "a.ts" } }];
  const result = await run({
    officialHost: "api.anthropic.com",
    inputs: { "agent-mode": "auto" },
    lease: (_n, context) => {
      const reply = lease("a", "high")(context);
      return { ...reply, body: { ...(reply.body as object), base_url: "https://api.anthropic.com/v1", model: "claude-opus-5-6" } };
    },
    model: (_account, n) => n === 1
      ? turn("tool_use", toolTurn, 100, 40, 0)
      : turn("end_turn", [{ type: "text", text: CLEAN_REVIEW }], 10, 0, 140),
  });

  expect(result.code).toBe(0);
  const calls = result.modelCalls("a");
  const sent = ["/a/v1/messages", `Bearer ${KEYS.a}`, "high"];
  expect(calls.map((call) => [call.path, call.headers.authorization, call.json.output_config?.effort])).toEqual([sent, sent]);
  expect(calls[1].json.messages.slice(-2)).toEqual([
    { role: "assistant", content: toolTurn },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: expect.stringContaining("export const a = 1;") }] },
  ]);
  expect(result.outcomes).toEqual([["a", "completed", null]]);
  expect(result.releases[0].json.usage).toMatchObject({ requests: 2, input_tokens: 290, cached_input_tokens: 140, output_tokens: 10 });
  result.expectNoLeaks();
});
