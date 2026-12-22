import * as cp from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const root = path.resolve(__dirname, "..");
const installers = [
  ["npm", process.execPath, path.join(root, "bin/robin-review.js")],
  ["shell", "bash", path.join(root, "scripts/install.sh")],
];

// One shared table of second-run cases, executed against both installers. Each case
// states the input workflow files, optional pre-existing archive files and env, the
// exact expected .github/workflows and archive files after the run (complete sets; an
// empty expected archive means the archive folder must not exist), and the output
// patterns that must or must not appear. T11 is built into every successful case: the
// installer is run again with the same env and once more without ROBIN_REF, and the
// workflow files and the archive must not change.

// Join lines with LF; a trailing "" element adds the final newline.
const lines = (rows: string[]): string => rows.join("\n");

// Derive a fixture variant and prove the derivation really changed the text.
const rep = (source: string, from: string, to: string): string => {
  if (!source.includes(from)) {
    throw new Error(`fixture pattern not found: ${JSON.stringify(from)}`);
  }
  const next = source.replace(from, to);
  if (next === source) {
    throw new Error(`fixture replace changed nothing: ${JSON.stringify(from)}`);
  }
  return next;
};

const crlf = (text: string): string => {
  const next = text.replace(/\n/g, "\r\n");
  if (next === text) throw new Error("crlf changed nothing");
  return next;
};

const noFinalNewline = (text: string): string => {
  if (!text.endsWith("\n")) throw new Error("fixture already lacks a final newline");
  return text.slice(0, -1);
};

const STARTER = fs.readFileSync(path.join(root, "templates", "robin.yml"), "utf8");

// The fully customized workflow of T1; the other robin.yml fixtures derive from it
// with rep() so the reader sees exactly what differs.
const CUSTOM_HEAD = lines([
  "# Review workflow for the café team 🎉 — do not regenerate",
  "name: Robin",
  "",
  "on:",
  "  pull_request:",
  "    types: [opened, reopened, ready_for_review, synchronize]",
  "  issue_comment:",
  "    types: [created]",
  "",
]);

const PERMS_COMPLETE = lines([
  "permissions:",
  "  actions: read",
  "  contents: read",
  "  pull-requests: write",
]);

const CUSTOM_JOBS = lines([
  "",
  "# Jobs: build first, then review.",
  "jobs:",
  "  build:",
  "    uses: acme/pipelines/.github/workflows/build.yml@main",
  "    with:",
  "      config: 'prod'",
  "",
  "  review:",
  "    uses: antongulin/robin/.github/workflows/review.yml@main",
  "    with:",
  "      runner: 'ubuntu-latest'",
  '      request-changes: "true"',
  "    secrets:",
  "      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}",
  "      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}",
  "      LLM_MODEL: ${{ vars.LLM_MODEL }}",
  "",
]);

const CUSTOM = CUSTOM_HEAD + "\n" + PERMS_COMPLETE + "\n" + CUSTOM_JOBS;

const USES_MAIN = "    uses: antongulin/robin/.github/workflows/review.yml@main";
const USES_V2 = "    uses: antongulin/robin/.github/workflows/review.yml@v2";
const REVIEW_JOB = "  review:\n" + USES_MAIN;

// T3a: the T1 file with a trailing comment on the uses: line, retagged to ROBIN_REF.
const T3A_FIXTURE = rep(CUSTOM, USES_MAIN, USES_MAIN + "  # pinned by the review team");
const T3A_EXPECTED = lines([
  "# Review workflow for the café team 🎉 — do not regenerate",
  "name: Robin",
  "",
  "on:",
  "  pull_request:",
  "    types: [opened, reopened, ready_for_review, synchronize]",
  "  issue_comment:",
  "    types: [created]",
  "",
  "permissions:",
  "  actions: read",
  "  contents: read",
  "  pull-requests: write",
  "",
  "# Jobs: build first, then review.",
  "jobs:",
  "  build:",
  "    uses: acme/pipelines/.github/workflows/build.yml@main",
  "    with:",
  "      config: 'prod'",
  "",
  "  review:",
  "    uses: antongulin/robin/.github/workflows/review.yml@v2  # pinned by the review team",
  "    with:",
  "      runner: 'ubuntu-latest'",
  '      request-changes: "true"',
  "    secrets:",
  "      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}",
  "      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}",
  "      LLM_MODEL: ${{ vars.LLM_MODEL }}",
  "",
]);

// T3b: two current callers on different refs, a commented-out Robin line and a
// foreign reusable-workflow job that must all stay untouched.
const T3B_FIXTURE = lines([
  "name: Robin",
  "on: [pull_request]",
  "",
  "permissions:",
  "  actions: read",
  "  contents: read",
  "  pull-requests: write",
  "",
  "jobs:",
  "  build:",
  "    uses: acme/pipelines/.github/workflows/build.yml@main",
  "    with:",
  "      config: prod",
  "  review:",
  "    uses: antongulin/robin/.github/workflows/review.yml@main",
  "  re-review:",
  "    uses: antongulin/robin/.github/workflows/review.yml@v1",
  "# uses: antongulin/robin/.github/workflows/review.yml@main",
  "",
]);
const T3B_EXPECTED = lines([
  "name: Robin",
  "on: [pull_request]",
  "",
  "permissions:",
  "  actions: read",
  "  contents: read",
  "  pull-requests: write",
  "",
  "jobs:",
  "  build:",
  "    uses: acme/pipelines/.github/workflows/build.yml@main",
  "    with:",
  "      config: prod",
  "  review:",
  "    uses: antongulin/robin/.github/workflows/review.yml@v2",
  "  re-review:",
  "    uses: antongulin/robin/.github/workflows/review.yml@v2",
  "# uses: antongulin/robin/.github/workflows/review.yml@main",
  "",
]);

// T3c: the T1 file already on the ROBIN_REF ref.
const T3C_FIXTURE = rep(CUSTOM, USES_MAIN, USES_V2);

// T4a: workflow-level block with a comment inside, missing actions: read.
const T4A_FIXTURE = rep(
  CUSTOM,
  PERMS_COMPLETE,
  lines([
    "permissions:",
    "  # kept minimal on purpose",
    "  contents: read",
    "  pull-requests: write",
  ]),
);
const T4A_EXPECTED = lines([
  "# Review workflow for the café team 🎉 — do not regenerate",
  "name: Robin",
  "",
  "on:",
  "  pull_request:",
  "    types: [opened, reopened, ready_for_review, synchronize]",
  "  issue_comment:",
  "    types: [created]",
  "",
  "permissions:",
  "  actions: read",
  "  # kept minimal on purpose",
  "  contents: read",
  "  pull-requests: write",
  "",
  "# Jobs: build first, then review.",
  "jobs:",
  "  build:",
  "    uses: acme/pipelines/.github/workflows/build.yml@main",
  "    with:",
  "      config: 'prod'",
  "",
  "  review:",
  "    uses: antongulin/robin/.github/workflows/review.yml@main",
  "    with:",
  "      runner: 'ubuntu-latest'",
  '      request-changes: "true"',
  "    secrets:",
  "      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}",
  "      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}",
  "      LLM_MODEL: ${{ vars.LLM_MODEL }}",
  "",
]);

// T4b: workflow-level block with only contents: read; two lines are missing.
const T4B_FIXTURE = rep(CUSTOM, PERMS_COMPLETE, lines(["permissions:", "  contents: read"]));
const T4B_EXPECTED = lines([
  "# Review workflow for the café team 🎉 — do not regenerate",
  "name: Robin",
  "",
  "on:",
  "  pull_request:",
  "    types: [opened, reopened, ready_for_review, synchronize]",
  "  issue_comment:",
  "    types: [created]",
  "",
  "permissions:",
  "  actions: read",
  "  pull-requests: write",
  "  contents: read",
  "",
  "# Jobs: build first, then review.",
  "jobs:",
  "  build:",
  "    uses: acme/pipelines/.github/workflows/build.yml@main",
  "    with:",
  "      config: 'prod'",
  "",
  "  review:",
  "    uses: antongulin/robin/.github/workflows/review.yml@main",
  "    with:",
  "      runner: 'ubuntu-latest'",
  '      request-changes: "true"',
  "    secrets:",
  "      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}",
  "      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}",
  "      LLM_MODEL: ${{ vars.LLM_MODEL }}",
  "",
]);

// T5a: job-level block missing actions: read beside a complete workflow-level block.
const T5A_FIXTURE = rep(
  CUSTOM,
  REVIEW_JOB,
  lines([
    "  review:",
    "    permissions:",
    "      contents: read",
    "      pull-requests: write",
    "    uses: antongulin/robin/.github/workflows/review.yml@main",
  ]),
);
const T5A_EXPECTED = lines([
  "# Review workflow for the café team 🎉 — do not regenerate",
  "name: Robin",
  "",
  "on:",
  "  pull_request:",
  "    types: [opened, reopened, ready_for_review, synchronize]",
  "  issue_comment:",
  "    types: [created]",
  "",
  "permissions:",
  "  actions: read",
  "  contents: read",
  "  pull-requests: write",
  "",
  "# Jobs: build first, then review.",
  "jobs:",
  "  build:",
  "    uses: acme/pipelines/.github/workflows/build.yml@main",
  "    with:",
  "      config: 'prod'",
  "",
  "  review:",
  "    permissions:",
  "      actions: read",
  "      contents: read",
  "      pull-requests: write",
  "    uses: antongulin/robin/.github/workflows/review.yml@main",
  "    with:",
  "      runner: 'ubuntu-latest'",
  '      request-changes: "true"',
  "    secrets:",
  "      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}",
  "      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}",
  "      LLM_MODEL: ${{ vars.LLM_MODEL }}",
  "",
]);

// T5b: complete job-level block beside an incomplete workflow-level block.
const T5B_FIXTURE = rep(
  rep(CUSTOM, PERMS_COMPLETE, lines(["permissions:", "  contents: read"])),
  REVIEW_JOB,
  lines([
    "  review:",
    "    permissions:",
    "      actions: read",
    "      contents: read",
    "      pull-requests: write",
    "    uses: antongulin/robin/.github/workflows/review.yml@main",
  ]),
);

// T6a: no permissions anywhere, with a second job before Robin's job.
const T6A_FIXTURE = rep(CUSTOM, "\n" + PERMS_COMPLETE + "\n", "");
const T6A_EXPECTED = lines([
  "# Review workflow for the café team 🎉 — do not regenerate",
  "name: Robin",
  "",
  "on:",
  "  pull_request:",
  "    types: [opened, reopened, ready_for_review, synchronize]",
  "  issue_comment:",
  "    types: [created]",
  "",
  "# Jobs: build first, then review.",
  "jobs:",
  "  build:",
  "    uses: acme/pipelines/.github/workflows/build.yml@main",
  "    with:",
  "      config: 'prod'",
  "",
  "  review:",
  "    permissions:",
  "      actions: read",
  "      contents: read",
  "      pull-requests: write",
  "    uses: antongulin/robin/.github/workflows/review.yml@main",
  "    with:",
  "      runner: 'ubuntu-latest'",
  '      request-changes: "true"',
  "    secrets:",
  "      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}",
  "      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}",
  "      LLM_MODEL: ${{ vars.LLM_MODEL }}",
  "",
]);

// T6b: the same shape with 4-space indentation steps.
const T6B_FIXTURE = lines([
  "name: Robin",
  "on: [pull_request]",
  "",
  "jobs:",
  "    build:",
  "        runs-on: ubuntu-latest",
  "        steps:",
  "            - run: echo build",
  "    review:",
  "        uses: antongulin/robin/.github/workflows/review.yml@main",
  "        secrets:",
  "            LLM_API_KEY: ${{ secrets.LLM_API_KEY }}",
  "",
]);
const T6B_EXPECTED = lines([
  "name: Robin",
  "on: [pull_request]",
  "",
  "jobs:",
  "    build:",
  "        runs-on: ubuntu-latest",
  "        steps:",
  "            - run: echo build",
  "    review:",
  "        permissions:",
  "            actions: read",
  "            contents: read",
  "            pull-requests: write",
  "        uses: antongulin/robin/.github/workflows/review.yml@main",
  "        secrets:",
  "            LLM_API_KEY: ${{ secrets.LLM_API_KEY }}",
  "",
]);

// T7: permissions shapes that must be left unchanged.
const T7A_FIXTURE = rep(CUSTOM, PERMS_COMPLETE, "permissions: write-all");
const T7B_FIXTURE = rep(CUSTOM, PERMS_COMPLETE, "permissions: read-all");
const T7C_FIXTURE = rep(CUSTOM, PERMS_COMPLETE, "permissions: {}");
const T7D_FIXTURE = rep(CUSTOM, PERMS_COMPLETE, "permissions: { contents: read }");
const T7E_FIXTURE = rep(
  CUSTOM,
  PERMS_COMPLETE,
  lines([
    "permissions:",
    "  actions: read",
    "  contents: read",
    "  pull-requests: read",
  ]),
);
// T7f: the T7e file retagged to ROBIN_REF; the too-low block stays unchanged.
const T7F_EXPECTED = lines([
  "# Review workflow for the café team 🎉 — do not regenerate",
  "name: Robin",
  "",
  "on:",
  "  pull_request:",
  "    types: [opened, reopened, ready_for_review, synchronize]",
  "  issue_comment:",
  "    types: [created]",
  "",
  "permissions:",
  "  actions: read",
  "  contents: read",
  "  pull-requests: read",
  "",
  "# Jobs: build first, then review.",
  "jobs:",
  "  build:",
  "    uses: acme/pipelines/.github/workflows/build.yml@main",
  "    with:",
  "      config: 'prod'",
  "",
  "  review:",
  "    uses: antongulin/robin/.github/workflows/review.yml@v2",
  "    with:",
  "      runner: 'ubuntu-latest'",
  '      request-changes: "true"',
  "    secrets:",
  "      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}",
  "      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}",
  "      LLM_MODEL: ${{ vars.LLM_MODEL }}",
  "",
]);

// T8d: ROBIN_REF set, the uses: line is the last line of the file and there is no
// final newline; permissions are complete so only the ref changes.
const T8D_FIXTURE = lines([
  "name: Robin",
  "on: [pull_request]",
  "",
  "permissions:",
  "  actions: read",
  "  contents: read",
  "  pull-requests: write",
  "",
  "jobs:",
  "  review:",
  "    uses: antongulin/robin/.github/workflows/review.yml@main",
]);
const T8D_EXPECTED = lines([
  "name: Robin",
  "on: [pull_request]",
  "",
  "permissions:",
  "  actions: read",
  "  contents: read",
  "  pull-requests: write",
  "",
  "jobs:",
  "  review:",
  "    uses: antongulin/robin/.github/workflows/review.yml@v2",
]);

// T10a: a legacy Universal Code Reviewer workflow beside the customized robin.yml.
const UNIVERSAL_V0 = lines([
  "name: Universal Code Reviewer",
  "on: [pull_request]",
  "jobs:",
  "  review:",
  "    uses: antongulin/universal-code-reviewer/.github/workflows/review.yml@v0",
  "",
]);

// T10b: pre-existing archive entry with different content.
const OLD_ARCHIVE = lines([
  "name: Robin",
  "jobs:",
  "  review:",
  "    uses: antongulin/robin/.github/workflows/review.yml@v1",
  "",
]);

// T12: a workflow whose only Robin line is commented out.
const COMMENTED_ONLY = lines([
  "name: Robin",
  "on: [pull_request]",
  "jobs:",
  "  review:",
  "    # uses: antongulin/robin/.github/workflows/review.yml@main",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - run: echo hi",
  "",
]);

interface Case {
  name: string;
  files: Record<string, string>;
  archive?: Record<string, string>;
  env?: Record<string, string>;
  expectFiles: Record<string, string>;
  expectArchive: Record<string, string>;
  outputContains?: string[];
  outputNotContains?: string[];
  exitCode?: number;
}

const cases: Case[] = [
  {
    name: "T1 keeps a fully customized robin.yml byte-identical",
    files: { "robin.yml": CUSTOM },
    expectFiles: { "robin.yml": CUSTOM },
    expectArchive: {},
    outputContains: ["is already current", "settings were kept"],
  },
  {
    name: "T2a keeps the unmodified starter workflow",
    files: { "robin.yml": STARTER },
    expectFiles: { "robin.yml": STARTER },
    expectArchive: {},
    outputContains: ["is already current", "settings were kept"],
  },
  {
    name: "T2b keeps the CRLF starter workflow",
    files: { "robin.yml": crlf(STARTER) },
    expectFiles: { "robin.yml": crlf(STARTER) },
    expectArchive: {},
    outputContains: ["is already current", "settings were kept"],
  },
  {
    name: "T3a retags the ref to ROBIN_REF and keeps the trailing comment",
    files: { "robin.yml": T3A_FIXTURE },
    env: { ROBIN_REF: "v2" },
    expectFiles: { "robin.yml": T3A_EXPECTED },
    expectArchive: { "robin.yml.disabled": T3A_FIXTURE },
  },
  {
    name: "T3b retags every current caller and leaves commented and foreign uses lines",
    files: { "robin.yml": T3B_FIXTURE },
    env: { ROBIN_REF: "v2" },
    expectFiles: { "robin.yml": T3B_EXPECTED },
    expectArchive: { "robin.yml.disabled": T3B_FIXTURE },
  },
  {
    name: "T3c changes nothing when ROBIN_REF equals the current ref",
    files: { "robin.yml": T3C_FIXTURE },
    env: { ROBIN_REF: "v2" },
    expectFiles: { "robin.yml": T3C_FIXTURE },
    expectArchive: {},
    outputContains: ["is already current", "settings were kept"],
  },
  {
    name: "T4a adds actions: read to a commented workflow-level block",
    files: { "robin.yml": T4A_FIXTURE },
    expectFiles: { "robin.yml": T4A_EXPECTED },
    expectArchive: { "robin.yml.disabled": T4A_FIXTURE },
  },
  {
    name: "T4b adds two missing lines to a workflow-level block",
    files: { "robin.yml": T4B_FIXTURE },
    expectFiles: { "robin.yml": T4B_EXPECTED },
    expectArchive: { "robin.yml.disabled": T4B_FIXTURE },
  },
  {
    name: "T5a adds actions: read to the job-level block only",
    files: { "robin.yml": T5A_FIXTURE },
    expectFiles: { "robin.yml": T5A_EXPECTED },
    expectArchive: { "robin.yml.disabled": T5A_FIXTURE },
  },
  {
    name: "T5b keeps an incomplete workflow-level block when the job block is complete",
    files: { "robin.yml": T5B_FIXTURE },
    expectFiles: { "robin.yml": T5B_FIXTURE },
    expectArchive: {},
    outputContains: ["is already current", "settings were kept"],
  },
  {
    name: "T6a inserts a permissions block after Robin's job key only",
    files: { "robin.yml": T6A_FIXTURE },
    expectFiles: { "robin.yml": T6A_EXPECTED },
    expectArchive: { "robin.yml.disabled": T6A_FIXTURE },
  },
  {
    name: "T6b inserts a permissions block with 4-space indentation steps",
    files: { "robin.yml": T6B_FIXTURE },
    expectFiles: { "robin.yml": T6B_EXPECTED },
    expectArchive: { "robin.yml.disabled": T6B_FIXTURE },
  },
  {
    name: "T7a leaves write-all unchanged and without a warning",
    files: { "robin.yml": T7A_FIXTURE },
    expectFiles: { "robin.yml": T7A_FIXTURE },
    expectArchive: {},
    outputContains: ["is already current", "settings were kept"],
    outputNotContains: ["pull-requests: write"],
  },
  {
    name: "T7b warns on read-all without editing",
    files: { "robin.yml": T7B_FIXTURE },
    expectFiles: { "robin.yml": T7B_FIXTURE },
    expectArchive: {},
    outputContains: ["pull-requests: write"],
  },
  {
    name: "T7c warns on an empty permissions map without editing",
    files: { "robin.yml": T7C_FIXTURE },
    expectFiles: { "robin.yml": T7C_FIXTURE },
    expectArchive: {},
    outputContains: ["pull-requests: write"],
  },
  {
    name: "T7d warns on a one-line permissions map without editing",
    files: { "robin.yml": T7D_FIXTURE },
    expectFiles: { "robin.yml": T7D_FIXTURE },
    expectArchive: {},
    outputContains: ["pull-requests: write"],
  },
  {
    name: "T7e warns on pull-requests: read without editing",
    files: { "robin.yml": T7E_FIXTURE },
    expectFiles: { "robin.yml": T7E_FIXTURE },
    expectArchive: {},
    outputContains: ["pull-requests: write"],
  },
  {
    name: "T7f retags the ref and still warns on pull-requests: read",
    files: { "robin.yml": T7E_FIXTURE },
    env: { ROBIN_REF: "v2" },
    expectFiles: { "robin.yml": T7F_EXPECTED },
    expectArchive: { "robin.yml.disabled": T7E_FIXTURE },
    outputContains: ["pull-requests: write"],
  },
  {
    name: "T8a adds a CRLF line to a CRLF file",
    files: { "robin.yml": crlf(T4A_FIXTURE) },
    expectFiles: { "robin.yml": crlf(T4A_EXPECTED) },
    expectArchive: { "robin.yml.disabled": crlf(T4A_FIXTURE) },
  },
  {
    name: "T8b inserts a CRLF permissions block into a CRLF file",
    files: { "robin.yml": crlf(T6A_FIXTURE) },
    expectFiles: { "robin.yml": crlf(T6A_EXPECTED) },
    expectArchive: { "robin.yml.disabled": crlf(T6A_FIXTURE) },
  },
  {
    name: "T8c keeps a missing final newline when adding a permission",
    files: { "robin.yml": noFinalNewline(T4A_FIXTURE) },
    expectFiles: { "robin.yml": noFinalNewline(T4A_EXPECTED) },
    expectArchive: { "robin.yml.disabled": noFinalNewline(T4A_FIXTURE) },
  },
  {
    name: "T8d retags a uses: line that is the last line without a newline",
    files: { "robin.yml": T8D_FIXTURE },
    env: { ROBIN_REF: "v2" },
    expectFiles: { "robin.yml": T8D_EXPECTED },
    expectArchive: { "robin.yml.disabled": T8D_FIXTURE },
  },
  {
    name: "T9a moves a lone current caller to robin.yml with the same bytes",
    files: { "code-review.yml": CUSTOM },
    expectFiles: { "robin.yml": CUSTOM },
    expectArchive: { "code-review.yml.disabled": CUSTOM },
  },
  {
    name: "T9b moves a lone current caller to robin.yml with the added line",
    files: { "ai-review.yaml": T4A_FIXTURE },
    expectFiles: { "robin.yml": T4A_EXPECTED },
    expectArchive: { "ai-review.yaml.disabled": T4A_FIXTURE },
  },
  {
    name: "T10a keeps robin.yml and archives a legacy universal workflow",
    files: { "robin.yml": CUSTOM, "code-review.yml": UNIVERSAL_V0 },
    expectFiles: { "robin.yml": CUSTOM },
    expectArchive: { "code-review.yml.disabled": UNIVERSAL_V0 },
  },
  {
    name: "T10b archives the previous version as robin.yml.1.disabled",
    files: { "robin.yml": T4A_FIXTURE },
    archive: { "robin.yml.disabled": OLD_ARCHIVE },
    expectFiles: { "robin.yml": T4A_EXPECTED },
    expectArchive: { "robin.yml.disabled": OLD_ARCHIVE, "robin.yml.1.disabled": T4A_FIXTURE },
  },
  {
    name: "T12a refuses a robin.yml whose only Robin line is commented out",
    files: { "robin.yml": COMMENTED_ONLY },
    exitCode: 1,
    expectFiles: { "robin.yml": COMMENTED_ONLY },
    expectArchive: {},
    outputContains: ["is not a Robin workflow"],
  },
  {
    name: "T12b ignores a commented-out Robin line under another name",
    files: { "notes.yml": COMMENTED_ONLY },
    expectFiles: { "notes.yml": COMMENTED_ONLY, "robin.yml": STARTER },
    expectArchive: {},
  },
];

describe.each(installers)("%s installer second run", (_name, command, script) => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "robin-second-run-"));
    cp.execFileSync("git", ["init", "-q"], { cwd: dir });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  for (const testCase of cases) {
    it(testCase.name, () => {
      const workflowsDir = path.join(dir, ".github", "workflows");
      const archiveDir = path.join(dir, ".github", "robin-workflow-archive");

      const writeSet = (base: string, files: Record<string, string>) => {
        for (const [name, content] of Object.entries(files)) {
          const target = path.join(base, name);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, content);
        }
      };
      const readSet = (base: string): Record<string, string> => {
        if (!fs.existsSync(base)) return {};
        const out: Record<string, string> = {};
        for (const name of fs.readdirSync(base).sort()) {
          out[name] = fs.readFileSync(path.join(base, name), "utf8");
        }
        return out;
      };
      const runInstaller = (env: Record<string, string>) => {
        const fullEnv: NodeJS.ProcessEnv = { ...process.env, ROBIN_SKILL: "0" };
        delete fullEnv.ROBIN_REF;
        Object.assign(fullEnv, env);
        return cp.spawnSync(command, [script], { cwd: dir, env: fullEnv, encoding: "utf8" });
      };
      const snapshot = () => ({
        workflows: readSet(workflowsDir),
        archive: readSet(archiveDir),
        archiveExists: fs.existsSync(archiveDir),
      });

      writeSet(workflowsDir, testCase.files);
      if (testCase.archive) writeSet(archiveDir, testCase.archive);

      const first = runInstaller(testCase.env ?? {});
      const output = `${first.stdout}${first.stderr}`;
      expect(first.status).toBe(testCase.exitCode ?? 0);
      expect(readSet(workflowsDir)).toEqual(testCase.expectFiles);
      if (Object.keys(testCase.expectArchive).length === 0) {
        expect(fs.existsSync(archiveDir)).toBe(false);
      } else {
        expect(readSet(archiveDir)).toEqual(testCase.expectArchive);
      }
      for (const pattern of testCase.outputContains ?? []) expect(output).toContain(pattern);
      for (const pattern of testCase.outputNotContains ?? []) {
        expect(output).not.toContain(pattern);
      }

      if ((testCase.exitCode ?? 0) !== 0) return;

      // T11: re-running with the same env, and once more without ROBIN_REF, must not
      // change the workflow files or the archive.
      const before = snapshot();
      const second = runInstaller(testCase.env ?? {});
      expect(second.status).toBe(0);
      expect(snapshot()).toEqual(before);
      const withoutRef = { ...(testCase.env ?? {}) };
      delete withoutRef.ROBIN_REF;
      const third = runInstaller(withoutRef);
      expect(third.status).toBe(0);
      expect(snapshot()).toEqual(before);
    });
  }
});
