#!/usr/bin/env node
/**
 * From a Git repository root, npx robin-review adds Robin to that repository.
 * Node port of scripts/install.sh, so it works anywhere npx does (incl. Windows).
 *
 * Keeps one canonical .github/workflows/robin.yml. Current reusable-workflow
 * callers keep their settings and receive only requested ref/permission updates;
 * historical variants are archived before the canonical file is written. The
 * companion skill is then installed or updated globally.
 * Env overrides: ROBIN_REF=v1 (workflow ref), ROBIN_SKILL=0 (skip skill install).
 */
const fs = require("fs");
const path = require("path");
const cp = require("child_process");

const info = (msg) => console.log("\x1b[0;32mRobin: " + msg + "\x1b[0m");
const warn = (msg) => console.log("\x1b[0;33mRobin: " + msg + "\x1b[0m");
const die = (msg) => {
  console.error("\x1b[0;31mRobin: " + msg + "\x1b[0m");
  process.exit(1);
};

const refOverride = process.env.ROBIN_REF || "";
const ref = refOverride || "main";
if (!/^[A-Za-z0-9._/-]{1,100}$/.test(ref)) die("Invalid ROBIN_REF: " + JSON.stringify(ref));
if (ref === "v0") die("ROBIN_REF=v0 is obsolete. Use main or v2.");

let root;
try {
  root = cp
    .execSync("git rev-parse --show-toplevel", { stdio: ["ignore", "pipe", "ignore"] })
    .toString()
    .trim();
} catch {
  die("Not a git repository. cd into your repo and run again.");
}

const workflowDir = path.join(root, ".github", "workflows");
const workflowPath = path.join(workflowDir, "robin.yml");
const archiveDir = path.join(root, ".github", "robin-workflow-archive");
// In quotes, only a call of review.yml counts. A file with a quoted direct action step stays where it is.
const robinReference = /^[ \t]*(?:-[ \t]*)?uses:[ \t]*(?:antongulin\/(?:robin|universal-code-reviewer)(?:\/\.github\/workflows\/review\.ya?ml)?|["']antongulin\/(?:robin|universal-code-reviewer)\/\.github\/workflows\/review\.ya?ml)@[^\s#"']+/im;
const currentRobinRef = /^[ \t]*(?:-[ \t]*)?uses:[ \t]*["']?antongulin\/robin\/\.github\/workflows\/review\.ya?ml@([A-Za-z0-9._/-]+)/im;

const relative = (target) => path.relative(root, target) || ".";
const readWorkflow = (file) => fs.readFileSync(file, "latin1");
const writeWorkflow = (file, value) => fs.writeFileSync(file, value, "latin1");

// Compare line endings without hiding trailing spaces or a missing final newline.
const stripCR = (line) => (line.endsWith("\r") ? line.slice(0, -1) : line);
const normalize = (value) => value.split("\n").map(stripCR).join("\n");

const blankLine = /^[ \t]*$/;
const commentLine = /^[ \t]*#/;
const callerLine = /^ *uses:[ \t]+["']?antongulin\/robin\/\.github\/workflows\/review\.ya?ml@([^ \t#"']+)/i;
const jobsLine = /^ *["']?jobs["']?[ \t]*:/;
const permissionsLine = /^[ \t]*(?:"permissions"|'permissions'|permissions)[ \t]*:(.*)$/;
const indentOf = (line) => line.match(/^ */)[0].length;
const isReal = (line) => !blankLine.test(line) && !commentLine.test(line);

// Parse lines rather than YAML so every byte we do not edit stays unchanged.
const parseWorkflow = (source) => {
  const lines = source.split("\n");
  const text = lines.map(stripCR);
  const real = text.map(isReal);
  const indents = text.map(indentOf);
  const parents = text.map((_, index) => {
    for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
      if (real[earlier] && indents[earlier] < indents[index]) return earlier;
    }
    return -1;
  });
  return { lines, text, real, indents, parents };
};

const currentCallers = (parsed) => {
  const callers = [];
  for (let index = 0; index < parsed.text.length; index += 1) {
    if (!parsed.real[index]) continue;
    const match = parsed.text[index].match(callerLine);
    if (!match || match[1] === "v0") continue;
    const job = parsed.parents[index];
    if (job < 0 || parsed.text[job].slice(parsed.indents[job]).startsWith("-")) continue;
    const jobs = parsed.parents[job];
    if (jobs < 0 || !jobsLine.test(parsed.text[jobs]) || parsed.parents[jobs] !== -1) continue;
    callers.push({ line: index, job, jobs, match });
  }
  return callers;
};

const analyzeWorkflow = (source) => {
  const parsed = parseWorkflow(source);
  return { ...parsed, callers: currentCallers(parsed) };
};

const permissionNeeds = [
  { key: "actions", values: ["read", "write"], line: "actions: read" },
  { key: "contents", values: ["read", "write"], line: "contents: read" },
  { key: "pull-requests", values: ["write"], line: "pull-requests: write" },
];

// This deliberately small grammar is shared by block entries and one-line maps.
const clean = (value) => value.replace(/(^|[ \t])#.*$/, "").replace(/["']/g, "").replace(/^[ \t]+|[ \t]+$/g, "");
const entryPattern = /^([A-Za-z-]+)[ \t]*:[ \t]+([A-Za-z-]+)$/;

const parseEntry = (line) => {
  const match = clean(line).match(entryPattern);
  return match ? { key: match[1], value: match[2] } : null;
};

const assessEntries = (entries) => {
  const states = permissionNeeds.map((need) => ({ need, seen: false, low: false }));
  let unparsed = false;
  for (const entry of entries) {
    if (!entry) {
      unparsed = true;
      continue;
    }
    const state = states.find((candidate) => candidate.need.key === entry.key);
    if (!state) continue;
    state.seen = true;
    if (!state.need.values.includes(entry.value)) state.low = true;
  }
  return { states, unparsed, low: states.some((state) => state.low) };
};

const blockEnd = (parsed, index) => {
  let end = index + 1;
  while (end < parsed.text.length && (!parsed.real[end] || parsed.indents[end] > parsed.indents[index])) {
    end += 1;
  }
  return end;
};

const addInsertion = (insertions, index, lines) => {
  insertions.set(index, (insertions.get(index) || []).concat(lines));
};

const checkEntries = (entries, block, insertions, edits, warnings) => {
  const assessment = assessEntries(entries);
  // A complete grant wins even when an unrelated entry is not parseable.
  if (assessment.states.every((state) => state.seen && !state.low)) return;
  if (block && entries.length > 0 && !assessment.unparsed && !assessment.low) {
    const missing = assessment.states.filter((state) => !state.seen);
    const indent = " ".repeat(block.indent);
    addInsertion(insertions, block.index, missing.map((state) => indent + state.need.line));
    for (const state of missing) {
      edits.add(`added ${state.need.line}`);
    }
    return;
  }
  for (const state of assessment.states) {
    if (!state.seen || state.low) warnings.add(state.need.key);
  }
};

const findPermissions = (parsed, start, end, indent) => {
  for (let line = start; line < end; line += 1) {
    if (parsed.real[line] && parsed.indents[line] === indent && permissionsLine.test(parsed.text[line])) {
      return line;
    }
  }
  return -1;
};

// Check each caller job's own block before considering the shared workflow block.
const checkPermissions = (parsed, callers, insertions, edits, warnings) => {
  const handledJobs = new Set();
  const handledWorkflowBlocks = new Set();
  for (const caller of callers) {
    if (handledJobs.has(caller.job)) continue;
    handledJobs.add(caller.job);
    const jobEnd = blockEnd(parsed, caller.job);
    let permission = findPermissions(parsed, caller.job + 1, jobEnd, parsed.indents[caller.line]);
    let shared = false;
    if (permission < 0) {
      shared = true;
      permission = findPermissions(parsed, 0, parsed.text.length, parsed.indents[caller.jobs]);
    }
    if (permission < 0) {
      const permissionIndent = " ".repeat(parsed.indents[caller.line]);
      const entryIndent = " ".repeat(parsed.indents[caller.line] * 2 - parsed.indents[caller.job]);
      addInsertion(insertions, caller.job, [
        permissionIndent + "permissions:",
        ...permissionNeeds.map((need) => entryIndent + need.line),
      ]);
      for (const need of permissionNeeds) {
        edits.add(`added ${need.line}`);
      }
      continue;
    }
    if (shared) {
      if (handledWorkflowBlocks.has(permission)) continue;
      handledWorkflowBlocks.add(permission);
    }
    const value = clean(parsed.text[permission].match(permissionsLine)[1]);
    if (value === "write-all") continue;
    const map = value.match(/^\{(.*)\}$/);
    let entries;
    let block = null;
    if (value === "") {
      const end = blockEnd(parsed, permission);
      const rows = [];
      for (let line = permission + 1; line < end; line += 1) {
        if (parsed.real[line]) rows.push(line);
      }
      const indent = rows.length > 0 ? parsed.indents[rows[0]] : 0;
      entries = rows.map((line) => parsed.indents[line] === indent ? parseEntry(parsed.text[line]) : null);
      block = { index: permission, indent };
    } else if (map) {
      const inside = map[1].replace(/^[ \t]+|[ \t]+$/g, "");
      entries = inside ? inside.split(",").map((part) => parseEntry(part)) : [];
    } else {
      // read-all, anchors, aliases and multi-line maps need manual review.
      for (const need of permissionNeeds) {
        warnings.add(need.key);
      }
      continue;
    }
    checkEntries(entries, block, insertions, edits, warnings);
  }
};

// Apply only ref and permission edits, preserving all other lines and endings.
const editCurrentWorkflow = (analysis, override) => {
  const replacements = new Map();
  const insertions = new Map();
  const edits = new Set();
  const warnings = new Set();
  if (override) {
    let changed = false;
    for (const caller of analysis.callers) {
      const match = caller.match;
      const start = match[0].length - match[1].length;
      const end = match[0].length;
      const original = analysis.lines[caller.line];
      const replacement = original.slice(0, start) + override + original.slice(end);
      if (replacement !== original) {
        replacements.set(caller.line, replacement);
        changed = true;
      }
    }
    if (changed) edits.add(`ref: ${override}`);
  }
  checkPermissions(analysis, analysis.callers, insertions, edits, warnings);
  const output = [];
  for (let index = 0; index < analysis.lines.length; index += 1) {
    const line = replacements.get(index) || analysis.lines[index];
    output.push(line);
    const additions = insertions.get(index);
    if (additions) {
      const ending = line.endsWith("\r") ? "\r" : "";
      for (const addition of additions) {
        output.push(addition + ending);
      }
    }
  }
  return {
    text: output.join("\n"),
    // Fixed order, so two jobs that lack different lines still give a stable list.
    edits: [`ref: ${override}`, ...permissionNeeds.map((need) => `added ${need.line}`)]
      .filter((edit) => edits.has(edit)),
    warnings: permissionNeeds.filter((need) => warnings.has(need.key)),
  };
};

// Match the shell installer's job-level with: extraction, including its re-indentation.
const extractWithOverrides = (source) => {
  const lines = source.split("\n").map(stripCR);
  const uses = lines.findIndex((line) =>
    /^[ \t]*uses:[ \t]*["']?antongulin\/robin\/\.github\/workflows\/review\.ya?ml@/.test(line));
  if (uses < 0) return "";
  const base = indentOf(lines[uses]);
  const boundary = (line) => isReal(line) && indentOf(line) < base;
  let start = -1;
  for (let index = uses - 1; index >= 0; index -= 1) {
    if (boundary(lines[index])) {
      start = index;
      break;
    }
  }
  let end = lines.length;
  for (let index = uses + 1; index < lines.length; index += 1) {
    if (boundary(lines[index])) {
      end = index;
      break;
    }
  }
  const withLine = lines.findIndex((line, index) =>
    index > start && index < end && indentOf(line) === base && /^[ \t]*with:[ \t]*(#.*)?$/.test(line));
  if (withLine < 0) return "";
  const output = [];
  let pending = [];
  let header = false;
  for (let index = withLine + 1; index < end; index += 1) {
    const line = lines[index];
    if (blankLine.test(line)) {
      pending.push("");
      continue;
    }
    const indent = indentOf(line);
    if (commentLine.test(line) && indent <= base) {
      pending.push(" ".repeat(Math.max(0, 4 + indent - base)) + line.slice(indent));
      continue;
    }
    if (indent <= base) break;
    if (!header) {
      output.push("    with:");
      header = true;
    }
    output.push(...pending);
    pending = [];
    output.push(" ".repeat(4 + indent - base) + line.slice(indent));
  }
  return header ? output.join("\n") + "\n" : "";
};

const spliceWithOverrides = (template, overrides) => template.replace(
  /^    uses: antongulin\/robin\/[^\n]*\n/m,
  (line) => line + overrides
);

const isRobinSourceRepository = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    return (
      pkg.name === "robin-review" &&
      fs.existsSync(path.join(root, "action.yml")) &&
      fs.existsSync(path.join(root, "skills", "robin", "SKILL.md")) &&
      fs.existsSync(path.join(root, ".github", "workflows", "self-test.yml"))
    );
  } catch {
    return false;
  }
})();

const workflowFiles = fs.existsSync(workflowDir)
  ? fs
      .readdirSync(workflowDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.ya?ml$/i.test(entry.name))
      .map((entry) => path.join(workflowDir, entry.name))
  : [];

// A disk that ignores case can list robin.yml as Robin.yml. Compare listed files with that
// name, so the canonical workflow is not archived as if it were another file.
const listedWorkflowPath = (() => {
  if (!fs.existsSync(workflowPath)) return workflowPath;
  const names = fs.readdirSync(workflowDir);
  if (names.includes("robin.yml")) return workflowPath;
  const listed = names.find((name) => name.toLowerCase() === "robin.yml");
  return listed ? path.join(workflowDir, listed) : workflowPath;
})();

const robinWorkflows = workflowFiles.filter((candidate) =>
  robinReference.test(readWorkflow(candidate))
);

// Keep the whole workflow: custom identity can depend on other steps/jobs. Rebuilding
// just its secrets block would erase that wiring. Conservative detection is intentional.
const customIdentityWorkflows = workflowFiles.filter((candidate) => {
  const source = readWorkflow(candidate);
  return /antongulin\/robin(?:\/\.github\/workflows\/review\.ya?ml)?@/i.test(source)
    && (/\b(?:ROBIN_TOKEN|github-token)["']?\s*:/.test(source)
      || /\bsecrets["']?\s*:\s*["']?inherit\b/.test(source)
      || /uses:\s*["']?actions\/create-github-app-token@/.test(source));
});

const analyses = new Map();

const analysisFor = (file) => {
  if (!analyses.has(file)) analyses.set(file, analyzeWorkflow(readWorkflow(file)));
  return analyses.get(file);
};

const callerFiles = robinWorkflows.filter((candidate) => analysisFor(candidate).callers.length > 0);
const keptSource = fs.existsSync(workflowPath)
    ? analysisFor(workflowPath).callers.length > 0
      ? workflowPath
      : ""
    : callerFiles.length === 1
      ? callerFiles[0]
      : "";

let selectedRef = ref;
if (!process.env.ROBIN_REF) {
  if (!keptSource && !fs.existsSync(workflowPath) && robinWorkflows.length > 1) {
    warn(`Multiple Robin workflows found; using default ref (${ref}).`);
  }
  const canonicalSource = fs.existsSync(workflowPath)
    ? readWorkflow(workflowPath)
    : robinWorkflows.length === 1
      ? readWorkflow(robinWorkflows[0])
      : "";
  const match = canonicalSource.match(currentRobinRef);
  if (match && match[1] !== "v0") selectedRef = match[1];
}

let workflow = `# Generated by robin-review. Re-run \`npx robin-review\` to check for updates.
name: Robin

on:
  pull_request:
    types: [opened, reopened, ready_for_review]
  issue_comment:
    types: [created]

permissions:
  actions: read
  contents: read
  pull-requests: write

jobs:
  review:
    uses: antongulin/robin/.github/workflows/review.yml@${selectedRef}
    secrets:
      LLM_API_KEY: \${{ secrets.LLM_API_KEY }}
      LLM_BASE_URL: \${{ secrets.LLM_BASE_URL }}
      LLM_MODEL: \${{ secrets.LLM_MODEL }}
`;

let archivedWorkflowCount = 0;

const archiveDestination = (source, original) => {
  fs.mkdirSync(archiveDir, { recursive: true });
  const base = path.basename(source);
  let destination = path.join(archiveDir, base + ".disabled");
  let suffix = 1;
  while (fs.existsSync(destination) && normalize(readWorkflow(destination)) !== normalize(original)) {
    destination = path.join(archiveDir, `${base}.${suffix}.disabled`);
    suffix += 1;
  }
  return destination;
};

const archiveWorkflow = (source) => {
  const original = readWorkflow(source);
  const destination = archiveDestination(source, original);
  if (fs.existsSync(destination)) {
    fs.unlinkSync(source);
    info(`Removed ${relative(source)} (identical copy already at ${relative(destination)}).`);
  } else {
    fs.renameSync(source, destination);
    info(`Archived ${relative(source)} → ${relative(destination)} (cannot trigger in this location).`);
  }
  archivedWorkflowCount += 1;
};

const copyWorkflowToArchive = (source) => {
  const original = readWorkflow(source);
  const destination = archiveDestination(source, original);
  archivedWorkflowCount += 1;
  if (fs.existsSync(destination)) return { destination, copied: false };
  fs.copyFileSync(source, destination);
  return { destination, copied: true };
};

const emitPermissionWarning = (warnings) => {
  if (warnings.length === 0) return;
  warn(`Robin needs more permissions than ${relative(workflowPath)} gives it. Set these yourself under permissions: ${
    warnings.map((need) => need.line).join(", ")}.`);
};

let workflowChanged = false;
let keptOwnSettings = false;
if (isRobinSourceRepository) {
  warn("Robin source repository detected — leaving its self-test workflows untouched.");
  if (fs.existsSync(workflowPath) && robinReference.test(readWorkflow(workflowPath))) {
    warn(`${relative(workflowPath)} is a redundant consumer workflow; remove it instead of committing it here.`);
  }
} else if (customIdentityWorkflows.length > 0) {
  warn("Preserved custom identity workflows; no workflow files were changed or archived.");
  for (const file of customIdentityWorkflows) {
    info(relative(file));
  }
  warn("Update workflow refs/settings manually, including any requested ROBIN_REF override.");
} else {
  if (fs.existsSync(workflowPath) && !robinReference.test(readWorkflow(workflowPath))) {
    die(`${relative(workflowPath)} exists but is not a Robin workflow. Move or rename it, then run again.`);
  }

  if (keptSource) {
    const inPlace = keptSource === workflowPath;
    const source = readWorkflow(keptSource);
    const edited = editCurrentWorkflow(analysisFor(keptSource), refOverride);

    // A kept robin.yml that is a symlink needs the file it points to, so that file stays too.
    const linkTarget = inPlace && fs.lstatSync(workflowPath).isSymbolicLink()
      ? fs.statSync(workflowPath, { bigint: true })
      : null;
    const isLinkTarget = (candidate) => {
      if (!linkTarget) return false;
      const listed = fs.statSync(candidate, { bigint: true });
      return listed.dev === linkTarget.dev && listed.ino === linkTarget.ino;
    };

    for (const candidate of robinWorkflows) {
      if ((inPlace && candidate === listedWorkflowPath) || isLinkTarget(candidate)) continue;
      archiveWorkflow(candidate);
      workflowChanged = true;
    }

    if (!inPlace || edited.text !== source) {
      if (inPlace) {
        const copy = copyWorkflowToArchive(workflowPath);
        if (copy.copied) info(`Copied the previous ${relative(workflowPath)} to ${relative(copy.destination)}.`);
        else info(`An identical copy of the previous ${relative(workflowPath)} is already at ${relative(copy.destination)}.`);
      }
      fs.mkdirSync(workflowDir, { recursive: true });
      writeWorkflow(workflowPath, edited.text);
      workflowChanged = true;
    }

    if (!inPlace) {
      const editText = edited.edits.length > 0 ? ` (${edited.edits.join(", ")})` : "";
      info(`Created ${relative(workflowPath)} from ${relative(keptSource)}${editText}; its settings were kept.`);
    } else if (edited.text !== source) {
      info(`Updated ${relative(workflowPath)} (${edited.edits.join(", ")}); all other settings were kept.`);
    } else if (edited.warnings.length > 0) {
      info(`Kept ${relative(workflowPath)} unchanged.`);
    } else {
      info(`${relative(workflowPath)} is already current; its settings were kept.`);
    }
    keptOwnSettings = normalize(readWorkflow(workflowPath)) !== normalize(workflow);
    emitPermissionWarning(edited.warnings);
  } else {
    // The canonical path wins for migration; otherwise only one Robin source is unambiguous.
    const migrationSource = fs.existsSync(workflowPath) && robinReference.test(readWorkflow(workflowPath))
      ? workflowPath
      : robinWorkflows.length === 1
        ? robinWorkflows[0]
        : "";
    if (migrationSource) {
      const overrides = extractWithOverrides(readWorkflow(migrationSource));
      if (overrides) {
        workflow = spliceWithOverrides(workflow, overrides);
        if (normalize(readWorkflow(migrationSource)) !== normalize(workflow)) {
          info(`Preserved existing \`with:\` overrides from ${relative(migrationSource)}.`);
        }
      }
    }
    const canonicalIsCurrent = fs.existsSync(workflowPath) &&
      normalize(readWorkflow(workflowPath)) === normalize(workflow);

    for (const candidate of robinWorkflows) {
      if (candidate === listedWorkflowPath && canonicalIsCurrent) continue;
      archiveWorkflow(candidate);
      workflowChanged = true;
    }

    if (canonicalIsCurrent) {
      info(`${relative(workflowPath)} is already current.`);
    } else {
      fs.mkdirSync(workflowDir, { recursive: true });
      writeWorkflow(workflowPath, workflow);
      info(`Created canonical ${relative(workflowPath)} (ref: ${selectedRef}).`);
      workflowChanged = true;
    }
  }
}

if (process.env.ROBIN_SKILL !== "0") {
  info("Installing the Robin chat skill for coding agents…");
  try {
    cp.execSync(
      'npx -y skills add https://github.com/antongulin/robin --skill robin --agent "*" --global --yes',
      { stdio: "ignore", timeout: 180000 }
    );
    info("Robin chat skill installed (all agents). It activates automatically for PR work.");
  } catch {
    warn(
      "Couldn't auto-install the skill. Run: npx -y skills add https://github.com/antongulin/robin --skill robin --agent \"*\" --global --yes"
    );
  }
}

info("Next steps:");
if (isRobinSourceRepository) {
  console.log(`
  Robin's source repository already reviews itself through Self-Test.
  The global companion skill was installed or updated; no consumer workflow is needed here.
`);
} else if (customIdentityWorkflows.length > 0) {
  console.log("Keep your existing token setup. Docs: https://github.com/antongulin/robin/blob/main/docs/ADVANCED.md#custom-review-identity");
} else {
  const secretsStep = keptOwnSettings
    ? "Your workflow kept its own settings and secrets. Check that each secret it uses exists in this repository (Settings → Secrets and variables → Actions)."
    : `Add three repository secrets (Settings → Secrets and variables → Actions):
       LLM_API_KEY   — e.g. your OpenRouter key (sk-or-…)
       LLM_BASE_URL  — e.g. https://openrouter.ai/api/v1
       LLM_MODEL     — e.g. openrouter/free`;
  console.log(`
  1. ${secretsStep}
  2. Commit and push .github/workflows/robin.yml
     ${archivedWorkflowCount > 0 ? "Review and remove .github/robin-workflow-archive after confirming the migration." : workflowChanged ? "A canonical workflow was created." : "No workflow change was needed."}
  3. Open a PR — Robin reviews it automatically. Comment /robin to re-run.

  Docs: https://github.com/antongulin/robin#readme
`);
}
