import * as cp from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const root = path.resolve(__dirname, "..");
const installers = [
  ["npm", process.execPath, path.join(root, "bin/robin-review.js")],
  ["shell", "bash", path.join(root, "scripts/install.sh")],
];

// One shared table of second-run cases for both installers. Each case states the input
// workflow files, optional pre-existing archive files and env, the exact expected
// .github/workflows and archive files after the run (complete sets; an empty expected
// archive means the archive folder must not exist), and the output patterns that must
// or must not appear. Expected files derive from their own fixture with rep(), so the
// reader sees the exact edit in one line. T11 is built into every successful case: the
// installer runs again with the same env and once more without ROBIN_REF, and the
// workflow files and the archive must not change.

// Join lines with LF; a trailing "" element adds the final newline.
const lines = (rows: string[]): string => rows.join("\n");
// Derive a variant and prove the derivation really changed the text.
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

// The fully customized workflow of T1; the other robin.yml fixtures derive from it.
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
const PERMS_COMPLETE = "permissions:\n  actions: read\n  contents: read\n  pull-requests: write";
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
// What a missing permissions: block looks like, directly after Robin's job key line.
const JOB_PERMS = "    permissions:\n      actions: read\n      contents: read\n      pull-requests: write\n";
// The warning for a permissions shape that lacks all three lines, plus the kept notice.
const WARN_ALL_THREE = [
  "Set these yourself under permissions: actions: read, contents: read, pull-requests: write.",
  "Kept .github/workflows/robin.yml unchanged.",
];

// T3a: the T1 file with a trailing comment on the uses: line, retagged to ROBIN_REF.
const T3A_FIXTURE = rep(CUSTOM, USES_MAIN, USES_MAIN + "  # pinned by the review team");
const T3A_EXPECTED = rep(T3A_FIXTURE, "@main  # pinned", "@v2  # pinned");
// T3b: two current callers on different refs; the commented-out Robin line and the
// foreign job must stay untouched.
const T3B_FIXTURE = lines([
  "name: Robin", "on: [pull_request]", "",
  "permissions:", "  actions: read", "  contents: read", "  pull-requests: write",
  "",
  "jobs:",
  "  build:",
  "    uses: acme/pipelines/.github/workflows/build.yml@main",
  "    with:", "      config: prod",
  "  review:",
  "    uses: antongulin/robin/.github/workflows/review.yml@main",
  "  re-review:",
  "    uses: antongulin/robin/.github/workflows/review.yml@v1",
  "# uses: antongulin/robin/.github/workflows/review.yml@main",
  "",
]);
const T3B_EXPECTED = rep(
  rep(T3B_FIXTURE, "review.yml@main\n  re-review:", "review.yml@v2\n  re-review:"),
  "review.yml@v1",
  "review.yml@v2",
);
// The T1 file already on @v2 (T3c, T13b, T15).
const CUSTOM_V2 = rep(CUSTOM, USES_MAIN, USES_V2);
// T4a: workflow-level block with a comment inside, missing actions: read.
const T4A_FIXTURE = rep(CUSTOM, PERMS_COMPLETE, "permissions:\n  # kept minimal on purpose\n  contents: read\n  pull-requests: write");
const T4A_EXPECTED = rep(T4A_FIXTURE, "permissions:\n", "permissions:\n  actions: read\n");
// T4b: workflow-level block with only contents: read; two lines are missing.
const T4B_FIXTURE = rep(CUSTOM, PERMS_COMPLETE, "permissions:\n  contents: read");
const T4B_EXPECTED = rep(T4B_FIXTURE, "permissions:\n", "permissions:\n  actions: read\n  pull-requests: write\n");
// T4c: two callers share one incomplete workflow-level block.
const T4C_FIXTURE = rep(T3B_FIXTURE, "  actions: read\n", "");
const T4C_EXPECTED = rep(T4C_FIXTURE, "permissions:\n", "permissions:\n  actions: read\n");
// T5a: job-level block missing actions: read beside a complete workflow-level block.
const T5A_FIXTURE = rep(CUSTOM, REVIEW_JOB, "  review:\n    permissions:\n      contents: read\n      pull-requests: write\n" + USES_MAIN);
const T5A_EXPECTED = rep(T5A_FIXTURE, "    permissions:\n", "    permissions:\n      actions: read\n");
// T5b: complete job-level block beside an incomplete workflow-level block.
const T5B_FIXTURE = rep(rep(CUSTOM, PERMS_COMPLETE, "permissions:\n  contents: read"), REVIEW_JOB, "  review:\n" + JOB_PERMS + USES_MAIN);
// T6a: no permissions anywhere, with a second job before Robin's job.
const T6A_FIXTURE = rep(CUSTOM, "\n" + PERMS_COMPLETE + "\n", "");
const T6A_EXPECTED = rep(T6A_FIXTURE, "  review:\n", "  review:\n" + JOB_PERMS);
// T6b: the same shape with 4-space indentation steps.
const T6B_FIXTURE = lines([
  "name: Robin", "on: [pull_request]", "",
  "jobs:",
  "    build:",
  "        runs-on: ubuntu-latest",
  "        steps:", "            - run: echo build",
  "    review:",
  "        uses: antongulin/robin/.github/workflows/review.yml@main",
  "        secrets:", "            LLM_API_KEY: ${{ secrets.LLM_API_KEY }}",
  "",
]);
const T6B_EXPECTED = rep(T6B_FIXTURE, "    review:\n", "    review:\n        permissions:\n            actions: read\n            contents: read\n            pull-requests: write\n");
// T18: a job after Robin's job has its own incomplete block; only Robin's job is edited.
const T18_FIXTURE = T6A_FIXTURE + lines([
  "  deploy:",
  "    runs-on: ubuntu-latest",
  "    permissions:", "      contents: read",
  "    steps:", "      - run: echo deploy",
  "",
]);
const T18_EXPECTED = rep(T18_FIXTURE, "  review:\n", "  review:\n" + JOB_PERMS);
// T7/T16: permissions shapes that must be left unchanged.
const T7A_FIXTURE = rep(CUSTOM, PERMS_COMPLETE, "permissions: write-all");
const T7B_FIXTURE = rep(CUSTOM, PERMS_COMPLETE, "permissions: read-all");
const T7C_FIXTURE = rep(CUSTOM, PERMS_COMPLETE, "permissions: {}");
const T7E_FIXTURE = rep(CUSTOM, PERMS_COMPLETE, "permissions:\n  actions: read\n  contents: read\n  pull-requests: read");
const T7F_EXPECTED = rep(T7E_FIXTURE, USES_MAIN, USES_V2);
const T16A_FIXTURE = rep(CUSTOM, PERMS_COMPLETE, "permissions: { actions: read, contents: read, pull-requests: write }");
const T16B_FIXTURE = rep(CUSTOM, PERMS_COMPLETE, "permissions: { contents: read }");
// T8d: ROBIN_REF set, the uses: line is last and there is no final newline.
const T8D_FIXTURE = lines([
  "name: Robin", "on: [pull_request]", "",
  "permissions:", "  actions: read", "  contents: read", "  pull-requests: write",
  "",
  "jobs:", "  review:",
  "    uses: antongulin/robin/.github/workflows/review.yml@main",
]);
const T8D_EXPECTED = rep(T8D_FIXTURE, "@main", "@v2");
// T10a/T13a: a legacy Universal Code Reviewer workflow on @v0.
const UNIVERSAL_V0 = lines([
  "name: Universal Code Reviewer", "on: [pull_request]", "jobs:", "  review:",
  "    uses: antongulin/universal-code-reviewer/.github/workflows/review.yml@v0", "",
]);
// T10b: a pre-existing archive entry with different content.
const OLD_ARCHIVE = lines([
  "name: Robin", "jobs:", "  review:",
  "    uses: antongulin/robin/.github/workflows/review.yml@v1", "",
]);
// T12: a workflow whose only Robin line is commented out.
const COMMENTED_ONLY = lines([
  "name: Robin", "on: [pull_request]", "jobs:", "  review:",
  "    # uses: antongulin/robin/.github/workflows/review.yml@main",
  "    runs-on: ubuntu-latest", "    steps:", "      - run: echo hi", "",
]);
// T14a/T14b: a legacy @v0 caller whose job-level with: block rides onto the starter.
const WITH_BLOCK = lines(["    with:", '      llm-temperature: "1"', "", "      # tuned for the team", '      max-comments: "10"']);
const LEGACY_V0 =
  lines(["name: Robin", "jobs:", "  review:", "    uses: antongulin/robin/.github/workflows/review.yml@v0"]) + "\n" + WITH_BLOCK + "\n" +
  lines(["    secrets:", "      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}", ""]);
const STARTER_WITH_BLOCK = rep(STARTER, "review.yml@main\n    secrets:", "review.yml@main\n" + WITH_BLOCK + "\n    secrets:");
// T14c: a direct action step whose step-level with: must not be carried over.
const DIRECT_ACTION = lines([
  "name: Robin", "jobs:", "  review:", "    steps:",
  "      - uses: antongulin/robin@v1",
  "        with:", "          llm-api-key: ${{ secrets.LLM_API_KEY }}", "",
]);
// T20a: a current caller whose uses: value is in double quotes, under another file name.
const T20A_FIXTURE = rep(CUSTOM, USES_MAIN, '    uses: "antongulin/robin/.github/workflows/review.yml@main"');
// T20b: a single-quoted uses: value with a trailing comment, retagged to ROBIN_REF.
const T20B_FIXTURE = rep(CUSTOM, USES_MAIN, "    uses: 'antongulin/robin/.github/workflows/review.yml@main' # keep");
const T20B_EXPECTED = rep(T20B_FIXTURE, "@main' # keep", "@v2' # keep");
// T20c: the T14a legacy caller with its uses: value in double quotes.
const QUOTED_LEGACY_V0 = rep(LEGACY_V0, "uses: antongulin/robin/.github/workflows/review.yml@v0", 'uses: "antongulin/robin/.github/workflows/review.yml@v0"');
// T20d: a CI file whose quoted Robin line is a direct action step, beside the repository's own tests.
const QUOTED_DIRECT_ACTION = lines([
  "name: CI", "on: pull_request", "", "jobs:",
  "  test:", "    runs-on: ubuntu-latest", "    steps:", "      - run: npm test",
  "  robin:", "    runs-on: ubuntu-latest", "    steps:", '      - uses: "antongulin/robin@v2"',
  "        with:", "          llm-api-key: ${{ secrets.LLM_API_KEY }}", "",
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
  needsDiskThatIgnoresCase?: boolean;
  // Symlinks in .github/workflows: name to target. They must still be links after the run.
  links?: Record<string, string>;
}

const probeDisk = (check: (probe: string) => boolean): boolean => {
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), "robin-probe-"));
  try {
    return check(probe);
  } catch {
    return false;
  } finally {
    fs.rmSync(probe, { recursive: true, force: true });
  }
};
// macOS and Windows treat robin.yml and Robin.yml as one file by default, Linux does not.
const diskIgnoresCase = probeDisk((probe) => {
  fs.writeFileSync(path.join(probe, "Robin.yml"), "");
  return fs.existsSync(path.join(probe, "robin.yml"));
});
// Windows needs extra rights to create symlinks.
const canCreateSymlinks = probeDisk((probe) => {
  fs.symlinkSync("custom.yml", path.join(probe, "robin.yml"));
  return fs.lstatSync(path.join(probe, "robin.yml")).isSymbolicLink();
});

const cases: Case[] = [
  { name: "T1 keeps a fully customized robin.yml byte-identical",
    files: { "robin.yml": CUSTOM },
    expectFiles: { "robin.yml": CUSTOM },
    expectArchive: {},
    outputContains: ["is already current", "settings were kept"],
    outputNotContains: ["Set these yourself"] },
  { name: "T2a keeps the unmodified starter workflow",
    files: { "robin.yml": STARTER },
    expectFiles: { "robin.yml": STARTER },
    expectArchive: {},
    outputContains: ["is already current", "settings were kept"] },
  { name: "T2b keeps the CRLF starter workflow",
    files: { "robin.yml": crlf(STARTER) },
    expectFiles: { "robin.yml": crlf(STARTER) },
    expectArchive: {},
    outputContains: ["is already current", "settings were kept"] },
  { name: "T3a retags the ref to ROBIN_REF and keeps the trailing comment",
    files: { "robin.yml": T3A_FIXTURE },
    env: { ROBIN_REF: "v2" },
    expectFiles: { "robin.yml": T3A_EXPECTED },
    expectArchive: { "robin.yml.disabled": T3A_FIXTURE },
    outputContains: ["Updated .github/workflows/robin.yml (ref: v2); all other settings were kept."] },
  { name: "T3b retags every current caller and leaves commented and foreign uses lines",
    files: { "robin.yml": T3B_FIXTURE },
    env: { ROBIN_REF: "v2" },
    expectFiles: { "robin.yml": T3B_EXPECTED },
    expectArchive: { "robin.yml.disabled": T3B_FIXTURE } },
  { name: "T3c changes nothing when ROBIN_REF equals the current ref",
    files: { "robin.yml": CUSTOM_V2 },
    env: { ROBIN_REF: "v2" },
    expectFiles: { "robin.yml": CUSTOM_V2 },
    expectArchive: {},
    outputContains: ["is already current", "settings were kept"] },
  { name: "T4a adds actions: read to a commented workflow-level block",
    files: { "robin.yml": T4A_FIXTURE },
    expectFiles: { "robin.yml": T4A_EXPECTED },
    expectArchive: { "robin.yml.disabled": T4A_FIXTURE },
    outputContains: [
      "Updated .github/workflows/robin.yml (added actions: read); all other settings were kept.",
      "Copied the previous .github/workflows/robin.yml to .github/robin-workflow-archive/robin.yml.disabled.",
    ] },
  { name: "T4b adds two missing lines to a workflow-level block",
    files: { "robin.yml": T4B_FIXTURE },
    expectFiles: { "robin.yml": T4B_EXPECTED },
    expectArchive: { "robin.yml.disabled": T4B_FIXTURE } },
  { name: "T4c adds the missing line once when two callers share the block",
    files: { "robin.yml": T4C_FIXTURE },
    expectFiles: { "robin.yml": T4C_EXPECTED },
    expectArchive: { "robin.yml.disabled": T4C_FIXTURE } },
  { name: "T4d retags the ref and adds the missing line in one run",
    files: { "robin.yml": T4A_FIXTURE },
    env: { ROBIN_REF: "v2" },
    expectFiles: { "robin.yml": rep(T4A_EXPECTED, USES_MAIN, USES_V2) },
    expectArchive: { "robin.yml.disabled": T4A_FIXTURE },
    outputContains: [
      "Updated .github/workflows/robin.yml (ref: v2, added actions: read); all other settings were kept.",
    ] },
  { name: "T5a adds actions: read to the job-level block only",
    files: { "robin.yml": T5A_FIXTURE },
    expectFiles: { "robin.yml": T5A_EXPECTED },
    expectArchive: { "robin.yml.disabled": T5A_FIXTURE } },
  { name: "T5b keeps an incomplete workflow-level block when the job block is complete",
    files: { "robin.yml": T5B_FIXTURE },
    expectFiles: { "robin.yml": T5B_FIXTURE },
    expectArchive: {},
    outputContains: ["is already current", "settings were kept"] },
  { name: "T6a inserts a permissions block after Robin's job key only",
    files: { "robin.yml": T6A_FIXTURE },
    expectFiles: { "robin.yml": T6A_EXPECTED },
    expectArchive: { "robin.yml.disabled": T6A_FIXTURE } },
  { name: "T6b inserts a permissions block with 4-space indentation steps",
    files: { "robin.yml": T6B_FIXTURE },
    expectFiles: { "robin.yml": T6B_EXPECTED },
    expectArchive: { "robin.yml.disabled": T6B_FIXTURE } },
  { name: "T7a leaves write-all unchanged and without a warning",
    files: { "robin.yml": T7A_FIXTURE },
    expectFiles: { "robin.yml": T7A_FIXTURE },
    expectArchive: {},
    outputContains: ["is already current", "settings were kept"],
    outputNotContains: ["Set these yourself"] },
  { name: "T7b warns on read-all without editing",
    files: { "robin.yml": T7B_FIXTURE },
    expectFiles: { "robin.yml": T7B_FIXTURE },
    expectArchive: {},
    outputContains: WARN_ALL_THREE,
    outputNotContains: ["is already current"] },
  { name: "T7c warns on an empty permissions map without editing",
    files: { "robin.yml": T7C_FIXTURE },
    expectFiles: { "robin.yml": T7C_FIXTURE },
    expectArchive: {},
    outputContains: WARN_ALL_THREE,
    outputNotContains: ["is already current"] },
  { name: "T7e warns on pull-requests: read without editing",
    files: { "robin.yml": T7E_FIXTURE },
    expectFiles: { "robin.yml": T7E_FIXTURE },
    expectArchive: {},
    outputContains: [
      "Set these yourself under permissions: pull-requests: write.",
      "Kept .github/workflows/robin.yml unchanged.",
    ],
    outputNotContains: ["is already current"] },
  { name: "T7f retags the ref and still warns on pull-requests: read",
    files: { "robin.yml": T7E_FIXTURE },
    env: { ROBIN_REF: "v2" },
    expectFiles: { "robin.yml": T7F_EXPECTED },
    expectArchive: { "robin.yml.disabled": T7E_FIXTURE },
    outputContains: ["Set these yourself under permissions: pull-requests: write."] },
  { name: "T8a adds a CRLF line to a CRLF file",
    files: { "robin.yml": crlf(T4A_FIXTURE) },
    expectFiles: { "robin.yml": crlf(T4A_EXPECTED) },
    expectArchive: { "robin.yml.disabled": crlf(T4A_FIXTURE) } },
  { name: "T8b inserts a CRLF permissions block into a CRLF file",
    files: { "robin.yml": crlf(T6A_FIXTURE) },
    expectFiles: { "robin.yml": crlf(T6A_EXPECTED) },
    expectArchive: { "robin.yml.disabled": crlf(T6A_FIXTURE) } },
  { name: "T8c keeps a missing final newline when adding a permission",
    files: { "robin.yml": noFinalNewline(T4A_FIXTURE) },
    expectFiles: { "robin.yml": noFinalNewline(T4A_EXPECTED) },
    expectArchive: { "robin.yml.disabled": noFinalNewline(T4A_FIXTURE) } },
  { name: "T8d retags a uses: line that is the last line without a newline",
    files: { "robin.yml": T8D_FIXTURE },
    env: { ROBIN_REF: "v2" },
    expectFiles: { "robin.yml": T8D_EXPECTED },
    expectArchive: { "robin.yml.disabled": T8D_FIXTURE } },
  { name: "T9a moves a lone current caller to robin.yml with the same bytes",
    files: { "code-review.yml": CUSTOM },
    expectFiles: { "robin.yml": CUSTOM },
    expectArchive: { "code-review.yml.disabled": CUSTOM },
    outputContains: ["Created .github/workflows/robin.yml from .github/workflows/code-review.yml; its settings were kept."] },
  { name: "T9b moves a lone current caller to robin.yml with the added line",
    files: { "ai-review.yaml": T4A_FIXTURE },
    expectFiles: { "robin.yml": T4A_EXPECTED },
    expectArchive: { "ai-review.yaml.disabled": T4A_FIXTURE },
    outputContains: ["Created .github/workflows/robin.yml from .github/workflows/ai-review.yaml (added actions: read); its settings were kept."] },
  { name: "T10a keeps robin.yml and archives a legacy universal workflow",
    files: { "robin.yml": CUSTOM, "code-review.yml": UNIVERSAL_V0 },
    expectFiles: { "robin.yml": CUSTOM },
    expectArchive: { "code-review.yml.disabled": UNIVERSAL_V0 } },
  { name: "T10b archives the previous version as robin.yml.1.disabled",
    files: { "robin.yml": T4A_FIXTURE },
    archive: { "robin.yml.disabled": OLD_ARCHIVE },
    expectFiles: { "robin.yml": T4A_EXPECTED },
    expectArchive: { "robin.yml.disabled": OLD_ARCHIVE, "robin.yml.1.disabled": T4A_FIXTURE } },
  { name: "T12a refuses a robin.yml whose only Robin line is commented out",
    files: { "robin.yml": COMMENTED_ONLY },
    exitCode: 1,
    expectFiles: { "robin.yml": COMMENTED_ONLY },
    expectArchive: {},
    outputContains: ["is not a Robin workflow"] },
  { name: "T12b ignores a commented-out Robin line under another name",
    files: { "notes.yml": COMMENTED_ONLY },
    expectFiles: { "notes.yml": COMMENTED_ONLY, "robin.yml": STARTER },
    expectArchive: {} },
  { name: "T13a takes over the current caller and archives the legacy workflow beside it",
    files: { "code-review.yml": CUSTOM, "old-review.yml": UNIVERSAL_V0 },
    expectFiles: { "robin.yml": CUSTOM },
    expectArchive: { "code-review.yml.disabled": CUSTOM, "old-review.yml.disabled": UNIVERSAL_V0 },
    outputNotContains: ["Multiple Robin workflows found"] },
  { name: "T13b falls back to the starter when two current callers make the source ambiguous",
    files: { "code-review.yml": CUSTOM_V2, "ai-review.yaml": CUSTOM },
    expectFiles: { "robin.yml": STARTER },
    expectArchive: { "code-review.yml.disabled": CUSTOM_V2, "ai-review.yaml.disabled": CUSTOM },
    outputContains: ["Multiple Robin workflows found; using default ref (main)"] },
  { name: "T14a migrates a legacy @v0 robin.yml and carries its with: block onto the starter",
    files: { "robin.yml": LEGACY_V0 },
    expectFiles: { "robin.yml": STARTER_WITH_BLOCK },
    expectArchive: { "robin.yml.disabled": LEGACY_V0 },
    outputContains: ["Preserved existing `with:` overrides from .github/workflows/robin.yml."] },
  { name: "T14b migrates the same legacy file under another name",
    files: { "code-review.yml": LEGACY_V0 },
    expectFiles: { "robin.yml": STARTER_WITH_BLOCK },
    expectArchive: { "code-review.yml.disabled": LEGACY_V0 },
    outputContains: ["Preserved existing `with:` overrides from .github/workflows/code-review.yml."] },
  { name: "T14c does not carry a step-level with: from a direct action step",
    files: { "robin.yml": DIRECT_ACTION },
    expectFiles: { "robin.yml": STARTER },
    expectArchive: { "robin.yml.disabled": DIRECT_ACTION } },
  { name: "T15 treats an empty ROBIN_REF as no ref change",
    files: { "robin.yml": CUSTOM_V2 },
    env: { ROBIN_REF: "" },
    expectFiles: { "robin.yml": CUSTOM_V2 },
    expectArchive: {},
    outputContains: ["settings were kept"] },
  { name: "refuses an invalid ROBIN_REF before any change",
    files: { "robin.yml": CUSTOM },
    env: { ROBIN_REF: "main\njobs: {}" },
    exitCode: 1,
    expectFiles: { "robin.yml": CUSTOM },
    expectArchive: {},
    outputContains: ["Invalid ROBIN_REF"] },
  { name: "refuses the obsolete ROBIN_REF=v0 before any change",
    files: { "robin.yml": CUSTOM },
    env: { ROBIN_REF: "v0" },
    exitCode: 1,
    expectFiles: { "robin.yml": CUSTOM },
    expectArchive: {},
    outputContains: ["ROBIN_REF=v0 is obsolete. Use main or v2."] },
  { name: "T16a accepts a complete one-line permissions map",
    files: { "robin.yml": T16A_FIXTURE },
    expectFiles: { "robin.yml": T16A_FIXTURE },
    expectArchive: {},
    outputContains: ["settings were kept"],
    outputNotContains: ["Set these yourself"] },
  { name: "T16b warns with both missing lines for a one-line map",
    files: { "robin.yml": T16B_FIXTURE },
    expectFiles: { "robin.yml": T16B_FIXTURE },
    expectArchive: {},
    outputContains: ["Set these yourself under permissions: actions: read, pull-requests: write."] },
  { name: "T17a keeps a complete Robin.yml (needs a disk that ignores case)",
    needsDiskThatIgnoresCase: true,
    files: { "Robin.yml": CUSTOM },
    expectFiles: { "Robin.yml": CUSTOM },
    expectArchive: {},
    outputContains: ["settings were kept"] },
  { name: "T17b edits Robin.yml in place (needs a disk that ignores case)",
    needsDiskThatIgnoresCase: true,
    files: { "Robin.yml": T4A_FIXTURE },
    expectFiles: { "Robin.yml": T4A_EXPECTED },
    expectArchive: { "robin.yml.disabled": T4A_FIXTURE } },
  { name: "T17c keeps the unmodified starter as Robin.yml (needs a disk that ignores case)",
    needsDiskThatIgnoresCase: true,
    files: { "Robin.yml": STARTER },
    expectFiles: { "Robin.yml": STARTER },
    expectArchive: {},
    outputContains: ["settings were kept"] },
  { name: "T18 leaves a later job's own incomplete permissions block alone",
    files: { "robin.yml": T18_FIXTURE },
    expectFiles: { "robin.yml": T18_EXPECTED },
    expectArchive: { "robin.yml.disabled": T18_FIXTURE } },
  { name: "T19a keeps the file that a symlinked robin.yml points to (needs symlinks)",
    files: { "custom.yml": CUSTOM },
    links: { "robin.yml": "custom.yml" },
    expectFiles: { "custom.yml": CUSTOM, "robin.yml": CUSTOM },
    expectArchive: {},
    outputContains: ["settings were kept"] },
  { name: "T19b edits the file that a symlinked robin.yml points to (needs symlinks)",
    files: { "custom.yml": T4A_FIXTURE },
    links: { "robin.yml": "custom.yml" },
    expectFiles: { "custom.yml": T4A_EXPECTED, "robin.yml": T4A_EXPECTED },
    expectArchive: { "robin.yml.disabled": T4A_FIXTURE } },
  { name: "T20a moves a double-quoted current caller to robin.yml with the same bytes",
    files: { "review-bot.yml": T20A_FIXTURE },
    expectFiles: { "robin.yml": T20A_FIXTURE },
    expectArchive: { "review-bot.yml.disabled": T20A_FIXTURE },
    outputContains: ["Created .github/workflows/robin.yml from .github/workflows/review-bot.yml; its settings were kept."] },
  { name: "T20b retags a single-quoted ref and keeps the quotes and the comment",
    files: { "robin.yml": T20B_FIXTURE },
    env: { ROBIN_REF: "v2" },
    expectFiles: { "robin.yml": T20B_EXPECTED },
    expectArchive: { "robin.yml.disabled": T20B_FIXTURE },
    outputContains: ["Updated .github/workflows/robin.yml (ref: v2); all other settings were kept."] },
  { name: "T20c migrates a quoted @v0 robin.yml and carries its with: block onto the starter",
    files: { "robin.yml": QUOTED_LEGACY_V0 },
    expectFiles: { "robin.yml": STARTER_WITH_BLOCK },
    expectArchive: { "robin.yml.disabled": QUOTED_LEGACY_V0 },
    outputContains: ["Preserved existing `with:` overrides from .github/workflows/robin.yml."] },
  { name: "T20d leaves a file with a quoted direct action step where it is",
    files: { "ci.yml": QUOTED_DIRECT_ACTION },
    expectFiles: { "ci.yml": QUOTED_DIRECT_ACTION, "robin.yml": STARTER },
    expectArchive: {} },
  { name: "T21a does not ask for the starter secrets after keeping a customized workflow",
    files: { "robin.yml": CUSTOM },
    expectFiles: { "robin.yml": CUSTOM },
    expectArchive: {},
    outputContains: [
      "Your workflow kept its own settings and secrets. Check that each secret it uses exists in this repository (Settings → Secrets and variables → Actions).",
    ],
    outputNotContains: ["openrouter/free", "three repository secrets"] },
  { name: "T21b still lists the three secrets after keeping the unmodified starter",
    files: { "robin.yml": STARTER },
    expectFiles: { "robin.yml": STARTER },
    expectArchive: {},
    outputContains: ["three repository secrets", "openrouter/free"],
    outputNotContains: ["kept its own settings"] },
];

describe.each(installers)("%s installer second run", (_name, command, script) => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "robin-second-run-"));
    cp.execFileSync("git", ["init", "-q"], { cwd: dir });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const workflowsDir = () => path.join(dir, ".github", "workflows");
  const archiveDir = () => path.join(dir, ".github", "robin-workflow-archive");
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
    workflows: readSet(workflowsDir()),
    archive: readSet(archiveDir()),
    archiveExists: fs.existsSync(archiveDir()),
  });

  for (const testCase of cases) {
    const cannotRun = (testCase.needsDiskThatIgnoresCase && !diskIgnoresCase)
      || (testCase.links && !canCreateSymlinks);
    const runCase = cannotRun ? it.skip : it;
    runCase(testCase.name, () => {
      writeSet(workflowsDir(), testCase.files);
      if (testCase.archive) writeSet(archiveDir(), testCase.archive);
      const links = Object.entries(testCase.links ?? {});
      for (const [name, target] of links) fs.symlinkSync(target, path.join(workflowsDir(), name));

      const first = runInstaller(testCase.env ?? {});
      const output = `${first.stdout}${first.stderr}`;
      expect(first.status).toBe(testCase.exitCode ?? 0);
      expect(readSet(workflowsDir())).toEqual(testCase.expectFiles);
      for (const [name, target] of links) {
        expect(fs.readlinkSync(path.join(workflowsDir(), name))).toBe(target);
      }
      if (Object.keys(testCase.expectArchive).length === 0) {
        expect(fs.existsSync(archiveDir())).toBe(false);
      } else {
        expect(readSet(archiveDir())).toEqual(testCase.expectArchive);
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
