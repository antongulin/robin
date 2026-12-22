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
const robinReference = /^[ \t]*(?:-[ \t]*)?uses:\s*antongulin\/(?:robin|universal-code-reviewer)(?:\/\.github\/workflows\/review\.ya?ml)?@[^\s#]+/im;
const currentRobinRef = /^[ \t]*(?:-[ \t]*)?uses:\s*antongulin\/robin\/\.github\/workflows\/review\.ya?ml@([A-Za-z0-9._/-]+)/im;
const relative = (target) => path.relative(root, target) || ".";
const readWorkflow = (file) => fs.readFileSync(file, "latin1");
const writeWorkflow = (file, value) => fs.writeFileSync(file, value, "latin1");

// Compare line endings without hiding trailing spaces or a missing final newline.
const stripCR = (line) => (line.endsWith("\r") ? line.slice(0, -1) : line);
const normalize = (value) => value.split("\n").map(stripCR).join("\n");

const blankLine = /^[ \t]*$/;
const commentLine = /^[ \t]*#/;
const callerLine = /^ *uses:[ \t]+antongulin\/robin\/\.github\/workflows\/review\.ya?ml@([^ \t#]+)/i;
const jobsLine = /^ *["']?jobs["']?[ \t]*:/;
const permissionsLine = /^[ \t]*(?:"permissions"|'permissions'|permissions)[ \t]*:(.*)$/;
const keyValueLine = /^[ \t]*(?:"([^"]+)"|'([^']+)'|([^ \t:#][^:]*?))[ \t]*:[ \t]*(.*)$/;
const indentOf = (line) => line.match(/^ */)[0].length;
const isReal = (line) => !blankLine.test(line) && !commentLine.test(line);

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

// Remove only YAML-style trailing comments, then surrounding matching quotes.
const scalarValue = (raw) => {
  let quote = "";
  let end = raw.length;
  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index];
    if (quote) {
      if (character === quote && (quote === "'" || raw[index - 1] !== "\\")) quote = "";
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === "#" && (index === 0 || raw[index - 1] === " " || raw[index - 1] === "\t")) {
      end = index;
      break;
    }
  }
  const value = raw.slice(0, end).replace(/^[ \t]+|[ \t]+$/g, "");
  if (!value) return "";
  const first = value[0];
  if (first === '"' || first === "'") {
    if (value.length < 2 || value[value.length - 1] !== first) return null;
    return value.slice(1, -1);
  }
  return value;
};

const parseKeyValue = (line) => {
  const match = line.match(keyValueLine);
  if (!match) return null;
  const key = (match[1] || match[2] || match[3] || "").replace(/^[ \t]+|[ \t]+$/g, "");
  const value = scalarValue(match[4]);
  if (!key || value === null || value === "") return null;
  return { key, value };
};

const assessEntries = (entries, valid = true) => {
  const granted = new Set();
  const seen = new Set();
  const low = new Set();
  for (const entry of entries) {
    if (!entry) {
      valid = false;
      continue;
    }
    const need = permissionNeeds.find((candidate) => candidate.key === entry.key);
    if (!need) continue;
    if (seen.has(entry.key)) {
      valid = false;
      granted.delete(entry.key);
      low.add(entry.key);
      continue;
    }
    seen.add(entry.key);
    if (need.values.includes(entry.value)) granted.add(entry.key);
    else low.add(entry.key);
  }
  return { granted, seen, low, valid };
};

const warningFor = (assessment) => {
  const missing = permissionNeeds.filter((need) => !assessment.granted.has(need.key));
  // An invalid block with three apparent grants still needs a human check.
  return missing.length > 0 || assessment.valid ? missing : permissionNeeds;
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

const checkBlockPermissions = (parsed, index, insertions, edits, warnings) => {
  const end = blockEnd(parsed, index);
  const rows = [];
  for (let line = index + 1; line < end; line += 1) {
    if (parsed.real[line]) rows.push(line);
  }
  const firstIndent = rows.length > 0 ? parsed.indents[rows[0]] : -1;
  const entries = rows.map((line) =>
    parsed.indents[line] === firstIndent ? parseKeyValue(parsed.text[line]) : null
  );
  const assessment = assessEntries(entries, rows.length > 0);
  const missing = permissionNeeds.filter((need) => !assessment.seen.has(need.key));
  if (assessment.valid && assessment.low.size === 0 && missing.length > 0) {
    const indent = " ".repeat(firstIndent);
    addInsertion(
      insertions,
      index,
      missing.map((need) => indent + need.line)
    );
    for (const need of missing) edits.add(`added ${need.line}`);
    return;
  }
  for (const need of warningFor(assessment)) warnings.add(need.key);
};

const splitFlowMap = (value) => {
  const inner = value.slice(1, -1);
  if (!inner.replace(/^[ \t]+|[ \t]+$/g, "")) return [];
  const parts = [];
  let start = 0;
  let quote = "";
  let depth = 0;
  for (let index = 0; index < inner.length; index += 1) {
    const character = inner[index];
    if (quote) {
      if (character === quote && (quote === "'" || inner[index - 1] !== "\\")) quote = "";
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === "{" || character === "[") {
      depth += 1;
    } else if (character === "}" || character === "]") {
      depth -= 1;
      if (depth < 0) return null;
    } else if (character === "," && depth === 0) {
      parts.push(inner.slice(start, index));
      start = index + 1;
    }
  }
  if (quote || depth !== 0) return null;
  parts.push(inner.slice(start));
  return parts;
};

const checkMapPermissions = (value, warnings) => {
  const parts = splitFlowMap(value);
  if (!parts) {
    for (const need of permissionNeeds) warnings.add(need.key);
    return;
  }
  const entries = parts.map(parseKeyValue);
  const assessment = assessEntries(entries, parts.length > 0);
  for (const need of warningFor(assessment)) warnings.add(need.key);
};

const checkPermissions = (parsed, callers, insertions, edits, warnings) => {
  const handledJobs = new Set();
  const handledWorkflowBlocks = new Set();
  for (const caller of callers) {
    if (handledJobs.has(caller.job)) continue;
    handledJobs.add(caller.job);
    const jobEnd = blockEnd(parsed, caller.job);
    let permission = -1;
    let shared = false;
    for (let line = caller.job + 1; line < jobEnd; line += 1) {
      if (
        parsed.real[line] &&
        parsed.indents[line] === parsed.indents[caller.line] &&
        permissionsLine.test(parsed.text[line])
      ) {
        permission = line;
        break;
      }
    }
    if (permission < 0) {
      shared = true;
      for (let line = 0; line < parsed.text.length; line += 1) {
        if (
          parsed.real[line] &&
          parsed.indents[line] === parsed.indents[caller.jobs] &&
          permissionsLine.test(parsed.text[line])
        ) {
          permission = line;
          break;
        }
      }
    }
    if (permission < 0) {
      const permissionIndent = " ".repeat(parsed.indents[caller.line]);
      const entryIndent = " ".repeat(
        parsed.indents[caller.line] + parsed.indents[caller.line] - parsed.indents[caller.job]
      );
      addInsertion(insertions, caller.job, [
        permissionIndent + "permissions:",
        ...permissionNeeds.map((need) => entryIndent + need.line),
      ]);
      for (const need of permissionNeeds) edits.add(`added ${need.line}`);
      continue;
    }
    if (shared) {
      if (handledWorkflowBlocks.has(permission)) continue;
      handledWorkflowBlocks.add(permission);
    }
    const value = scalarValue(parsed.text[permission].match(permissionsLine)[1]);
    if (value === "write-all") continue;
    if (value === null) {
      for (const need of permissionNeeds) warnings.add(need.key);
    } else if (value === "") {
      checkBlockPermissions(parsed, permission, insertions, edits, warnings);
    } else if (value.startsWith("{") && value.endsWith("}")) {
      checkMapPermissions(value, warnings);
    } else {
      // read-all, anchors, aliases and multi-line maps need manual review.
      for (const need of permissionNeeds) warnings.add(need.key);
    }
  }
};

const editCurrentWorkflow = (analysis, override) => {
  const replacements = new Map();
  const insertions = new Map();
  const edits = new Set();
  const warnings = new Set();
  if (override) {
    let changed = false;
    for (const caller of analysis.callers) {
      const match = caller.match;
      const start = match.index + match[0].length - match[1].length;
      const end = match.index + match[0].length;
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
      for (const addition of additions) output.push(addition + ending);
    }
  }
  const text = output.join("\n");
  return {
    text,
    edits: [...edits],
    warnings: permissionNeeds.filter((need) => warnings.has(need.key)),
  };
};

// Match the shell installer's job-level with: extraction, including its re-indentation.
const extractWithOverrides = (source) => {
  const lines = source.split("\n").map(stripCR);
  let uses = -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (/^[ \t]*uses:[ \t]*antongulin\/robin\/\.github\/workflows\/review\.ya?ml@/.test(lines[index])) {
      uses = index;
      break;
    }
  }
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
  let withLine = -1;
  for (let index = start + 1; index < end; index += 1) {
    if (indentOf(lines[index]) === base && /^[ \t]*with:[ \t]*(#.*)?$/.test(lines[index])) {
      withLine = index;
      break;
    }
  }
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

const spliceWithOverrides = (template, overrides) => {
  const addition = overrides.split("\n");
  if (addition[addition.length - 1] === "") addition.pop();
  const output = [];
  let spliced = false;
  for (const line of template.split("\n")) {
    output.push(line);
    if (!spliced && /^    uses: antongulin\/robin\//.test(line)) {
      output.push(...addition);
      spliced = true;
    }
  }
  return output.join("\n");
};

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
      || /uses:\s*actions\/create-github-app-token@/.test(source));
});

let selectedRef = ref;
if (!process.env.ROBIN_REF) {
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

const analyses = new Map();
const analysisFor = (file) => {
  if (!analyses.has(file)) analyses.set(file, analyzeWorkflow(readWorkflow(file)));
  return analyses.get(file);
};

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
  if (fs.existsSync(destination)) return { destination, copied: false };
  fs.copyFileSync(source, destination);
  archivedWorkflowCount += 1;
  return { destination, copied: true };
};

const emitPermissionWarning = (warnings) => {
  if (warnings.length === 0) return;
  warn(
    `Robin needs more permissions than ${relative(workflowPath)} gives it. Set these yourself under permissions: ${warnings
      .map((need) => need.line)
      .join(", ")}.`
  );
};

let workflowChanged = false;
if (isRobinSourceRepository) {
  warn("Robin source repository detected — leaving its self-test workflows untouched.");
  if (fs.existsSync(workflowPath) && robinReference.test(readWorkflow(workflowPath))) {
    warn(`${relative(workflowPath)} is a redundant consumer workflow; remove it instead of committing it here.`);
  }
} else if (customIdentityWorkflows.length > 0) {
  warn("Preserved custom identity workflows; no workflow files were changed or archived.");
  for (const file of customIdentityWorkflows) info(relative(file));
  warn("Update workflow refs/settings manually, including any requested ROBIN_REF override.");
} else {
  if (fs.existsSync(workflowPath) && !robinReference.test(readWorkflow(workflowPath))) {
    die(`${relative(workflowPath)} exists but is not a Robin workflow. Move or rename it, then run again.`);
  }

  const canonicalAnalysis = fs.existsSync(workflowPath) ? analysisFor(workflowPath) : null;
  const canonicalKept = canonicalAnalysis && canonicalAnalysis.callers.length > 0;
  const otherCurrentCallers = robinWorkflows.filter(
    (candidate) => candidate !== workflowPath && analysisFor(candidate).callers.length > 0
  );
  let kept = false;

  if (canonicalKept) {
    kept = true;
    const source = readWorkflow(workflowPath);
    const edited = editCurrentWorkflow(canonicalAnalysis, refOverride);
    for (const candidate of robinWorkflows) {
      if (candidate === workflowPath) continue;
      archiveWorkflow(candidate);
      workflowChanged = true;
    }
    if (edited.text !== source) {
      const copy = copyWorkflowToArchive(workflowPath);
      if (copy.copied) {
        info(`Copied the previous ${relative(workflowPath)} to ${relative(copy.destination)}.`);
      } else {
        info(`An identical copy of the previous ${relative(workflowPath)} is already at ${relative(copy.destination)}.`);
      }
      writeWorkflow(workflowPath, edited.text);
      workflowChanged = true;
      info(`Updated ${relative(workflowPath)} (${edited.edits.join(", ")}); all other settings were kept.`);
    } else if (edited.warnings.length > 0) {
      info(`Kept ${relative(workflowPath)} unchanged.`);
    } else {
      info(`${relative(workflowPath)} is already current; its settings were kept.`);
    }
    emitPermissionWarning(edited.warnings);
  } else if (!fs.existsSync(workflowPath) && otherCurrentCallers.length === 1) {
    kept = true;
    const sourcePath = otherCurrentCallers[0];
    const source = readWorkflow(sourcePath);
    const edited = editCurrentWorkflow(analysisFor(sourcePath), refOverride);
    for (const candidate of robinWorkflows) {
      archiveWorkflow(candidate);
      workflowChanged = true;
    }
    fs.mkdirSync(workflowDir, { recursive: true });
    writeWorkflow(workflowPath, edited.text);
    workflowChanged = true;
    const editText = edited.edits.length > 0 ? ` (${edited.edits.join(", ")})` : "";
    info(`Created ${relative(workflowPath)} from ${relative(sourcePath)}${editText}; its settings were kept.`);
    emitPermissionWarning(edited.warnings);
  }

  if (!kept) {
    if (!process.env.ROBIN_REF && robinWorkflows.length > 1) {
      warn(`Multiple Robin workflows found; using default ref (${ref}).`);
    }

    // The canonical path wins for migration; otherwise only one Robin source is unambiguous.
    const migrationSource =
      fs.existsSync(workflowPath) && robinReference.test(readWorkflow(workflowPath))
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

    const desired = normalize(workflow);
    const canonicalIsCurrent =
      fs.existsSync(workflowPath) && normalize(readWorkflow(workflowPath)) === desired;

    for (const candidate of robinWorkflows) {
      if (candidate === workflowPath && canonicalIsCurrent) continue;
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
  console.log(`
  1. Add three repository secrets (Settings → Secrets and variables → Actions):
       LLM_API_KEY   — e.g. your OpenRouter key (sk-or-…)
       LLM_BASE_URL   — e.g. https://openrouter.ai/api/v1
       LLM_MODEL     — e.g. openrouter/free
  2. Commit and push .github/workflows/robin.yml
     ${archivedWorkflowCount > 0 ? "Review and remove .github/robin-workflow-archive after confirming the migration." : workflowChanged ? "A canonical workflow was created." : "No workflow change was needed."}
  3. Open a PR — Robin reviews it automatically. Comment /robin to re-run.

  Docs: https://github.com/antongulin/robin#readme
`);
}
