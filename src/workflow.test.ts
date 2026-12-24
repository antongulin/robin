import { readFileSync, readdirSync } from "fs";
import { join } from "path";

const repoRoot = join(__dirname, "..");
const reviewWorkflow = readFileSync(
  join(repoRoot, ".github", "workflows", "review.yml"),
  "utf8",
);
const selfTestWorkflow = readFileSync(
  join(repoRoot, ".github", "workflows", "self-test.yml"),
  "utf8",
);
const robinTemplate = readFileSync(join(repoRoot, "templates", "robin.yml"), "utf8");
const readme = readFileSync(join(repoRoot, "README.md"), "utf8");
const advancedDocs = readFileSync(join(repoRoot, "docs", "ADVANCED.md"), "utf8");
const actionYml = readFileSync(join(repoRoot, "action.yml"), "utf8");

const slashCommandGate =
  "startsWith(github.event.comment.body, '/robin')";

/** Inputs that are secrets / token on the action, not workflow_call inputs. */
const ACTION_ONLY_SECRETS = new Set([
  "github-token",
  "llm-api-key",
  "llm-base-url",
  "model",
]);

/** Workflow-only input (not an action input). */
const WORKFLOW_ONLY_INPUTS = new Set(["runner"]);

/**
 * request-changes does not defer to `.github/robin.yml` in the reusable workflow. It is a
 * boolean with no default, which GitHub turns into false when omitted, so the standard
 * workflow posts comments. A default of true, or a string input with an empty default,
 * would start blocking existing callers' PRs.
 *
 * The string inputs below do defer: an empty default lets `.github/robin.yml` apply
 * (for llm-queue-url, the caller's ROBIN_QUEUE_URL variable).
 */
const OMITTED_IS_FALSE_BOOLEAN = ["request-changes"] as const;
const DEFER_STRING_EMPTY_DEFAULT = ["use-json-response-mode", "bot-review-policy", "bot-allowlist", "agent-mode", "max-diff-size", "agent-max-diff-size", "estimated-request-token-budget", "llm-queue-url"] as const;

/** The one input not forwarded as is: a caller's repository variable alone turns the account queue on. */
const QUEUE_URL_FORWARD = "llm-queue-url: ${{ inputs.llm-queue-url || vars.ROBIN_QUEUE_URL }}";

function parseActionInputs(source: string): string[] {
  // Scope to the inputs: section so a future outputs: block cannot pollute parity.
  const inputsBlock = source
    .split(/^inputs:\n/m)[1]
    ?.split(/^(?:outputs|runs|branding):/m)[0];
  if (!inputsBlock) return [];
  return [...inputsBlock.matchAll(/^  ([a-z0-9-]+):\n    description:/gm)].map(
    (match) => match[1],
  );
}

function publicActionInputs(): string[] {
  return parseActionInputs(actionYml).filter((name) => !ACTION_ONLY_SECRETS.has(name));
}

/** Keys under `on.workflow_call.inputs` (4-space indent under `inputs:`). */
function workflowCallInputNames(source: string): string[] {
  const callSection = source.split(/\n\s+secrets:\n/)[0] ?? source;
  const inputsBlock = callSection.split(/\n\s+inputs:\n/)[1]?.split(/\n    (?:outputs|secrets):\n/)[0];
  if (!inputsBlock) return [];
  return [...inputsBlock.matchAll(/^      ([a-z0-9-]+):\n/gm)].map((match) => match[1]);
}

/**
 * Collect `key:` names from a YAML mapping that starts after `with:`.
 * Skips blank lines and `#` comments so fixtures can document values.
 */
function mappingKeysAfterWith(source: string, withIndent: string): string[] {
  const marker = `\n${withIndent}with:\n`;
  const start = source.indexOf(marker);
  if (start < 0) return [];
  const body = source.slice(start + marker.length);
  const keyIndent = `${withIndent}  `;
  const keys: string[] = [];
  for (const line of body.split("\n")) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    if (!line.startsWith(keyIndent)) break;
    if (line.slice(keyIndent.length).startsWith(" ")) continue; // nested
    const match = line.slice(keyIndent.length).match(/^([a-z0-9-]+):/);
    if (match) keys.push(match[1]);
  }
  return keys;
}

/** `with:` keys on the Robin action step inside review.yml. */
function forwardedActionInputNames(source: string): string[] {
  return mappingKeysAfterWith(source, "        ").filter(
    (name) => !ACTION_ONLY_SECRETS.has(name),
  );
}

/** Top-level `with:` keys under the consumer job that calls the reusable workflow. */
function consumerWorkflowWithKeys(source: string): string[] {
  return mappingKeysAfterWith(source, "    ");
}

function workflowCallInputBlock(source: string, name: string): string | undefined {
  const callSection = source.split(/\n\s+secrets:\n/)[0] ?? source;
  const match = callSection.match(
    new RegExp(`^      ${name}:\\n((?:        [^\\n]*\\n)+)`, "m"),
  );
  return match?.[1];
}

describe("reusable review workflow", () => {
  it("makes custom identity opt-in while keeping the starter workflow unchanged", () => {
    expect(reviewWorkflow).toMatch(/ROBIN_TOKEN:\n\s+description: .+\n\s+required: false/);
    expect(reviewWorkflow).toContain("github-token: ${{ secrets.ROBIN_TOKEN || github.token }}");
    expect(robinTemplate).not.toContain("ROBIN_TOKEN");
    expect(robinTemplate).not.toContain("create-github-app-token");
  });
  it("keeps the documented App example covered by workflow linting", () => {
    const appExample = readFileSync(join(repoRoot, "testdata/consumer-workflows/github-app.yml"), "utf8");
    expect(advancedDocs).toContain("```yaml\n" + appExample + "```");
  });
  it.each([
    ["review.yml", reviewWorkflow],
    ["self-test.yml", selfTestWorkflow],
  ])("accepts /robin comment triggers in %s", (_name, workflow) => {
    expect(workflow).toContain(slashCommandGate);
    expect(workflow).toContain("startsWith(github.event.comment.body, '/review')");
  });

  it("lets the account queue variable reach both self-test runs of the action", () => {
    const steps = selfTestWorkflow.split(/^ {6}- /m).filter((step) => /^ {8}uses: \.\/$/m.test(step));
    expect(steps).toHaveLength(2);
    for (const step of steps) expect(step).toContain("          llm-queue-url: ${{ vars.ROBIN_QUEUE_URL }}\n");
  });

  it("keeps the consumer template on the canonical reusable workflow without a synchronize trigger", () => {
    expect(robinTemplate).toContain("Generated by robin-review");
    expect(robinTemplate).toContain(
      "uses: antongulin/robin/.github/workflows/review.yml@main",
    );
    expect(robinTemplate).toContain("types: [opened, reopened, ready_for_review]");
    expect(robinTemplate).not.toContain("synchronize");
    expect(robinTemplate).toContain("actions: read");
    expect(robinTemplate).toContain("LLM_API_KEY: ${{ secrets.LLM_API_KEY }}");
    expect(robinTemplate).not.toContain("- uses: antongulin/robin@");
  });

  it("keeps review-on-synchronize a real opt-in described by the shipped surfaces", () => {
    // The action reads the input again, so the descriptions must not call it an ignored no-op.
    expect(actionYml).not.toContain("Deprecated and ignored");
    expect(actionYml).toContain("review-on-synchronize:");
    expect(readme).toContain("review-on-synchronize");
    expect(advancedDocs).toContain("`review-on-synchronize`");
    // The installer/CLI/template defaults omit synchronize; callers add the event to opt in.
    expect(robinTemplate).not.toContain("synchronize");
    // The genuine cancellation fix and 45-minute timeout stay regardless of the trigger default.
    expect(reviewWorkflow).toContain("concurrency:");
    expect(reviewWorkflow).toContain("cancel-in-progress: true");
    expect(reviewWorkflow).toContain("timeout-minutes: 45");
    // The self-test workflow is CI for this repository, so it keeps synchronize.
    expect(selfTestWorkflow).toContain("synchronize");
  });

  it("exposes every non-secret action input through workflow_call and forwards it", () => {
    const expected = [...publicActionInputs(), ...WORKFLOW_ONLY_INPUTS].sort();
    expect(workflowCallInputNames(reviewWorkflow).sort()).toEqual(expected);

    const forwarded = forwardedActionInputNames(reviewWorkflow).sort();
    expect(forwarded).toEqual(publicActionInputs().sort());

    for (const name of publicActionInputs()) {
      expect(reviewWorkflow).toContain(
        name === "llm-queue-url" ? QUEUE_URL_FORWARD : `${name}: \${{ inputs.${name} }}`,
      );
    }
  });

  it("scopes action input parsing to the inputs section (ignores outputs)", () => {
    const synthetic = [
      "name: Test",
      "inputs:",
      "  fail-on-high:",
      "    description: Fail on high",
      "  request-changes:",
      "    description: Advisor mode",
      "outputs:",
      "  summary:",
      "    description: Review summary",
      "runs:",
      "  using: node24",
      "",
    ].join("\n");
    expect(parseActionInputs(synthetic)).toEqual([
      "fail-on-high",
      "request-changes",
    ]);
  });

  it("keeps request-changes without a default and defer-to-config inputs empty", () => {
    for (const name of OMITTED_IS_FALSE_BOOLEAN) {
      const block = workflowCallInputBlock(reviewWorkflow, name);
      expect(block).toBeDefined();
      expect(block).toContain("type: boolean");
      // Ignore comments that mention "default"; only a real YAML key counts.
      expect(block).not.toMatch(/^\s*default:/m);
    }
    for (const name of DEFER_STRING_EMPTY_DEFAULT) {
      const block = workflowCallInputBlock(reviewWorkflow, name);
      expect(block).toBeDefined();
      expect(block).toContain("type: string");
      expect(block).toContain('default: ""');
    }
    const agentActionInput = actionYml.match(/^  agent-mode:\n((?:    [^\n]*\n)+)/m)?.[1];
    expect(agentActionInput).toBeDefined();
    expect(agentActionInput).toContain('default: ""');
    const queueActionInput = actionYml.match(/^  llm-queue-url:\n((?:    [^\n]*\n)+)/m)?.[1];
    expect(queueActionInput).toContain('default: ""');
    expect(reviewWorkflow.match(/^          agent-mode: .+$/m)?.[0].trim()).toBe(
      "agent-mode: ${{ inputs.agent-mode }}",
    );
  });

  it("documents every public action input in ADVANCED.md", () => {
    for (const name of publicActionInputs()) {
      expect(advancedDocs).toContain(`\`${name}\``);
    }
  });

  it("exposes only reasoning-effort as a reasoning setting", () => {
    expect(publicActionInputs().filter((name) => name.includes("reasoning"))).toEqual([
      "reasoning-effort",
    ]);
    expect(actionYml).not.toContain("reasoning-exclude");
    expect(reviewWorkflow).not.toContain("reasoning-exclude");
  });

  it("documents reasoning-effort config precedence and its unsupported-parameter fallback", () => {
    expect(advancedDocs).toContain("### Reasoning effort (provider-dependent)");
    expect(advancedDocs).toContain("reasoning-effort: high");
    expect(advancedDocs).toContain(".github/robin.yml");
    expect(advancedDocs).toContain("400/422");
    expect(readme).toContain("reasoning-effort");
  });

  it("keeps a consumer fixture that exercises every workflow_call input", () => {
    const fixtureDir = join(repoRoot, "testdata", "consumer-workflows");
    const fixtures = readdirSync(fixtureDir).filter((name) => name.endsWith(".yml"));
    expect(fixtures).toContain("all-inputs.yml");

    const fixture = readFileSync(join(fixtureDir, "all-inputs.yml"), "utf8");
    expect(consumerWorkflowWithKeys(fixture).sort()).toEqual(
      workflowCallInputNames(reviewWorkflow).sort(),
    );
  });

  it("lets callers choose a GitHub-hosted or self-hosted runner", () => {
    expect(reviewWorkflow).toContain("runner:");
    expect(reviewWorkflow).toContain(
      'description: "Runner label or JSON array of labels to use for the review job."',
    );
    expect(reviewWorkflow).toContain("default: '\"ubuntu-latest\"'");
    expect(reviewWorkflow).toContain("runs-on: ${{ fromJSON(inputs.runner) }}");
  });

  it("documents local and Coolify self-hosted runner usage", () => {
    expect(readme).toContain("## Running on a self-hosted runner");
    expect(readme).toContain("runner: '[\"self-hosted\", \"local\"]'");
    expect(readme).toContain(
      "runner: '[\"self-hosted\", \"linux\", \"coolify\"]'",
    );
    expect(readme).toContain("runner: '\"ubuntu-latest\"'");
    expect(readme).toContain(
      "Self-hosted runners can execute arbitrary workflow code.",
    );
    expect(readme).toContain(
      "Repository Settings -> Actions -> Runners -> New self-hosted runner",
    );
    expect(readme).toContain(
      "A matching self-hosted runner must be online when GitHub starts the review job.",
    );
    expect(readme).toContain(
      "Docker is optional; it is just one way to run the GitHub Actions runner.",
    );
    expect(readme).toContain(
      "If no matching runner is online, GitHub queues the job until one comes online.",
    );
  });
});


test("UR12 usage output maps from action step through job to workflow without exporting a local path", () => {
  expect(actionYml).toMatch(/outputs:\n  usage-report:\n    description:/);
  expect(actionYml).toMatch(/  usage-report-path:\n    description:/);
  expect(reviewWorkflow).toContain("id: robin");
  expect(reviewWorkflow).toContain("usage-report: ${{ steps.robin.outputs.usage-report }}");
  expect(reviewWorkflow).toContain("value: ${{ jobs.review.outputs.usage-report }}");
  expect(reviewWorkflow).not.toContain("usage-report-path");
  expect(reviewWorkflow).not.toContain("actions/upload-artifact");
});
