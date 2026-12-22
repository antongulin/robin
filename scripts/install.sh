#!/usr/bin/env bash
#
# Robin installer — adds the Robin code-review workflow to the current repo.
#
# From the root of the Git repository you want Robin to review:
#   curl -fsSL https://robinreview.dev/install.sh | bash
#
# It keeps one canonical .github/workflows/robin.yml. A current reusable-workflow
# caller keeps its settings; only an explicit ref and missing permissions are updated.
# Historical Robin workflow variants are archived outside the workflows directory so
# they cannot trigger, then the companion skill is installed or updated globally.
# No sudo required. Override the action ref with ROBIN_REF=v1; an empty value is unset.
#
set -euo pipefail

REF="${ROBIN_REF:-main}"
REF_EXPLICIT=0
if [ -n "${ROBIN_REF:-}" ]; then REF_EXPLICIT=1; fi
WORKFLOW_PATH=".github/workflows/robin.yml"
WORKFLOW_DIR=".github/workflows"
ARCHIVE_DIR=".github/robin-workflow-archive"

info() { printf '\033[0;32mRobin: %s\033[0m\n' "$1"; }
warn() { printf '\033[0;33mRobin: %s\033[0m\n' "$1"; }
die()  { printf '\033[0;31mRobin: %s\033[0m\n' "$1" >&2; exit 1; }

git rev-parse --is-inside-work-tree >/dev/null 2>&1 \
  || die "Not a git repository. cd into your repo and run this again."

cd "$(git rev-parse --show-toplevel)"

is_robin_workflow() {
  grep -Eiq '^[[:space:]]*(-[[:space:]]*)?uses:[[:space:]]*antongulin/(robin|universal-code-reviewer)(/\.github/workflows/review\.ya?ml)?@[^[:space:]#]+' "$1"
}

is_robin_source_repository() {
  [ -f package.json ] && grep -Eq '"name"[[:space:]]*:[[:space:]]*"robin-review"' package.json \
    && [ -f action.yml ] \
    && [ -f skills/robin/SKILL.md ] \
    && [ -f .github/workflows/self-test.yml ]
}

# Treat CRLF and LF workflow copies as equivalent across Git configurations.
files_equal() {
  cmp -s <(sed $'s/\r$//' "$1") <(sed $'s/\r$//' "$2")
}

# The analyzer writes edited bytes and a small metadata file; selection stays in shell.
analyze_workflow() {
  local source_path="$1" output_path="$2" meta_path="$3"
  local final_newline=0 last_byte
  if [ -s "$source_path" ]; then
    last_byte="$(tail -c 1 "$source_path" | od -An -t x1 | tr -d ' \n')"
    if [ "$last_byte" = "0a" ]; then final_newline=1; fi
  fi
  LC_ALL=C awk -v out="$output_path" -v meta="$meta_path" \
    -v ref="$REF" -v edit_ref="$REF_EXPLICIT" -v final_newline="$final_newline" \
    -f "$tmp_analyzer" "$source_path"
}

analysis_value() {
  sed -n "s/^$2=//p" "$1" | head -n 1
}

load_analysis() {
  ANALYSIS_CURRENT="$(analysis_value "$1" current)"
  ANALYSIS_EDITS="$(analysis_value "$1" edits)"
  ANALYSIS_WARNING="$(analysis_value "$1" warning)"
}

# Locate the single Robin workflow customizations can be preserved from. The canonical
# path wins; otherwise exactly one recognized candidate qualifies (ambiguity preserves
# nothing). Sets ROBIN_WF_SOURCE (path or empty) and ROBIN_WF_COUNT.
scan_robin_workflows() {
  ROBIN_WF_SOURCE=""
  ROBIN_WF_COUNT=0
  if [ -f "$WORKFLOW_PATH" ] && is_robin_workflow "$WORKFLOW_PATH"; then
    ROBIN_WF_SOURCE="$WORKFLOW_PATH"
    ROBIN_WF_COUNT=1
    return 0
  fi
  [ -d "$WORKFLOW_DIR" ] || return 0
  while IFS= read -r candidate; do
    if is_robin_workflow "$candidate"; then
      ROBIN_WF_COUNT=$((ROBIN_WF_COUNT + 1))
      ROBIN_WF_SOURCE="$candidate"
    fi
  done < <(find "$WORKFLOW_DIR" -maxdepth 1 -type f \( -name '*.yml' -o -name '*.yaml' \) -print)
  if [ "$ROBIN_WF_COUNT" -gt 1 ]; then ROBIN_WF_SOURCE=""; fi
}
scan_robin_workflows

# Custom identity can depend on steps, jobs and inherited secrets. Preserve the whole
# workflow set rather than rebuilding a partial configuration or adding a duplicate.
CUSTOM_IDENTITY=0
if [ -d "$WORKFLOW_DIR" ]; then
  while IFS= read -r candidate; do
    if grep -Eiq 'antongulin/robin(/\.github/workflows/review\.ya?ml)?@' "$candidate" \
      && { tr '\r\n' '  ' < "$candidate" | LC_ALL=C grep -Eq "(^|[^[:alnum:]_])(ROBIN_TOKEN|github-token)[\"']?[[:space:]]*:|(^|[^[:alnum:]_])secrets[\"']?[[:space:]]*:[[:space:]]*[\"']?inherit([^[:alnum:]_]|$)|uses:[[:space:]]*actions/create-github-app-token@"; }; then
      CUSTOM_IDENTITY=1
    fi
  done < <(find "$WORKFLOW_DIR" -maxdepth 1 -type f \( -name '*.yml' -o -name '*.yaml' \) -print)
fi

tmp_workflow="$(mktemp)"
tmp_rendered="$(mktemp)"
tmp_with="$(mktemp)"
tmp_spliced=""
tmp_analyzer="$(mktemp)"
tmp_analysis="$(mktemp)"
tmp_meta="$(mktemp)"
tmp_kept="$(mktemp)"
tmp_kept_meta="$(mktemp)"
trap 'rm -f "$tmp_workflow" "$tmp_rendered" "$tmp_with" "$tmp_analyzer" "$tmp_analysis" "$tmp_meta" "$tmp_kept" "$tmp_kept_meta" ${tmp_spliced:+"$tmp_spliced"}' EXIT

# Line-based, byte-preserving analysis and editing. The shell supplies whether the
# source ended in a newline because awk records do not retain that distinction.
cat > "$tmp_analyzer" <<'AWK'
BEGIN {
  CR = sprintf("%c", 13)
  use_prefix_re = "^ *uses:[ \t]+antongulin/robin/\\.github/workflows/review\\.ya?ml@"
  use_re = use_prefix_re "[^ \t#]+"
  current_lines = 0
  ref_changed = 0
  edit_actions = 0
  edit_contents = 0
  edit_pull = 0
  warn_actions = 0
  warn_contents = 0
  warn_pull = 0
}
{
  raw[NR] = $0
  line[NR] = $0
  if (substr(line[NR], length(line[NR]), 1) == CR)
    line[NR] = substr(line[NR], 1, length(line[NR]) - 1)
}
END {
  n = NR
  for (i = 1; i <= n; i++) {
    indent[i] = 0
    while (substr(line[i], indent[i] + 1, 1) == " ") indent[i]++
    real[i] = (line[i] !~ /^[ \t]*$/ && line[i] !~ /^[ \t]*#/)
    ending[i] = (i < n || final_newline) ? "\n" : ""
  }
  for (i = 1; i <= n; i++) {
    parent[i] = 0
    if (!real[i]) continue
    for (j = i - 1; j >= 1; j--)
      if (real[j] && indent[j] < indent[i]) { parent[i] = j; break }
  }

  # Find reusable-workflow job callers, excluding quoted values and obsolete v0.
  for (i = 1; i <= n; i++) {
    if (!real[i] || tolower(line[i]) !~ use_re) continue
    lower = tolower(line[i])
    match(lower, use_prefix_re)
    prefix = RLENGTH
    rest = substr(line[i], prefix + 1)
    match(rest, /^[^ \t#]+/)
    ref_len = RLENGTH
    old_ref = substr(rest, 1, ref_len)
    if (old_ref == "v0") continue
    job = parent[i]
    if (!job) continue
    if (substr(line[job], indent[job] + 1, 1) == "-") continue
    jobs = parent[job]
    if (!jobs) continue
    if (line[jobs] !~ /^ *["']?jobs["']?[ \t]*:/) continue
    if (parent[jobs]) continue
    current[i] = 1
    current_lines++
    use_prefix[i] = prefix
    use_reflen[i] = ref_len
    use_ref[i] = old_ref
    if (!job_seen[job]) {
      job_seen[job] = 1
      job_list[++job_count] = job
      job_use[job] = i
      job_jobs[job] = jobs
    }
  }

  # Replace only the captured ref; all other bytes on the line stay untouched.
  if (edit_ref) {
    for (i = 1; i <= n; i++)
      if (current[i] && use_ref[i] != ref) {
        raw[i] = substr(raw[i], 1, use_prefix[i]) ref substr(raw[i], use_prefix[i] + use_reflen[i] + 1)
        ref_changed = 1
      }
  }

  # Process each job once; a workflow-level permissions block is shared by its jobs.
  for (j = 1; j <= job_count; j++) {
    job = job_list[j]
    use = job_use[job]
    jobs = job_jobs[job]
    job_end = n + 1
    for (x = job + 1; x <= n; x++)
      if (real[x] && indent[x] <= indent[job]) { job_end = x; break }
    perm = 0
    for (x = job + 1; x < job_end; x++)
      if (is_permissions(x, indent[use])) { perm = x; break }
    if (!perm)
      for (x = 1; x <= n; x++)
        if (is_permissions(x, indent[jobs])) { perm = x; break }
    if (!perm) {
      insert_job_permissions(job, use)
      continue
    }
    if (perm_seen[perm]) continue
    perm_seen[perm] = 1
    process_permissions(perm)
  }

  edits = ""
  if (ref_changed) edits = "ref: " ref
  if (edit_actions) add_edit("added actions: read")
  if (edit_contents) add_edit("added contents: read")
  if (edit_pull) add_edit("added pull-requests: write")
  warning = ""
  if (warn_actions) warning = "actions: read"
  if (warn_contents) add_warning("contents: read")
  if (warn_pull) add_warning("pull-requests: write")
  print "current=" current_lines > meta
  print "edits=" edits > meta
  print "warning=" warning > meta
  close(meta)

  # Re-emit records with their original CR and final-newline state. Inserted records
  # inherit their predecessor's CR convention; only a required separator is added.
  out_count = 0
  for (i = 1; i <= n; i++) {
    add_output(raw[i], (ending[i] == "" ? inferred_cr(i) : 0))
    for (k = 1; k <= insert_count[i]; k++)
      add_output(insert_text[i, k], follow_cr(i))
  }
  for (i = 1; i <= out_count; i++) {
    printf "%s", output_text[i] > out
    if (i < out_count || final_newline) {
      if (output_cr[i] && !has_cr(output_text[i])) printf "%s", CR > out
      printf "\n" > out
    }
  }
  if (out_count) close(out)
}

function pad(count,    s) {
  s = ""
  while (count-- > 0) s = s " "
  return s
}
function trim(s) {
  sub(/^[ \t]+/, "", s)
  sub(/[ \t]+$/, "", s)
  return s
}
function has_cr(s) { return substr(s, length(s), 1) == CR }
function is_permissions(i, expected,    s) {
  if (!real[i] || indent[i] != expected) return 0
  s = substr(line[i], expected + 1)
  return s ~ /^["']?permissions["']?[ \t]*:/
}
function inferred_cr(i,    j) {
  for (j = i - 1; j >= 1; j--)
    if (ending[j] != "") return has_cr(raw[j]) ? 1 : 0
  for (j = i + 1; j <= n; j++)
    if (ending[j] != "") return has_cr(raw[j]) ? 1 : 0
  return 0
}
function follow_cr(i) {
  if (ending[i] != "") return has_cr(raw[i]) ? 1 : 0
  return inferred_cr(i)
}
function add_output(text, cr) {
  out_count++
  output_text[out_count] = text
  output_cr[out_count] = cr
}
function add_insert(i, text) {
  insert_count[i]++
  insert_text[i, insert_count[i]] = text
}
function add_edit(text) {
  if (edits != "") edits = edits ", "
  edits = edits text
}
function add_warning(text) {
  if (warning != "") warning = warning ", "
  warning = warning text
}
function insert_job_permissions(job, use,    use_indent, job_indent, entry_indent) {
  use_indent = indent[use]
  job_indent = indent[job]
  entry_indent = use_indent + (use_indent - job_indent)
  add_insert(job, pad(use_indent) "permissions:")
  add_insert(job, pad(entry_indent) "actions: read")
  add_insert(job, pad(entry_indent) "contents: read")
  add_insert(job, pad(entry_indent) "pull-requests: write")
  edit_actions = 1
  edit_contents = 1
  edit_pull = 1
}

# Clean only for comparison; the original bytes are never normalized.
function clean(s) {
  if (match(s, /(^|[ \t])#.*$/)) s = substr(s, 1, RSTART - 1)
  gsub(/["']/, "", s)
  return trim(s)
}

# Parse the deliberately small entry grammar shared by blocks and flow maps.
function parse_entry(s,    cleaned, colon) {
  pk = ""
  pv = ""
  cleaned = clean(s)
  if (cleaned !~ /^[A-Za-z-]+[ \t]*:[ \t]+[A-Za-z-]+$/) return 0
  colon = index(cleaned, ":")
  pk = trim(substr(cleaned, 1, colon - 1))
  pv = trim(substr(cleaned, colon + 1))
  return 1
}
function reset_states() {
  seen["actions"] = 0
  seen["contents"] = 0
  seen["pull-requests"] = 0
  low["actions"] = 0
  low["contents"] = 0
  low["pull-requests"] = 0
}
function note_target(key, val) {
  if (key != "actions" && key != "contents" && key != "pull-requests") return
  seen[key] = 1
  if (key == "pull-requests") {
    if (val != "write") low[key] = 1
  } else if (val != "read" && val != "write") {
    low[key] = 1
  }
}
function granted(key) { return seen[key] && !low[key] }
function all_granted() {
  return granted("actions") && granted("contents") && granted("pull-requests")
}
function warn_states() {
  if (!granted("actions")) warn_actions = 1
  if (!granted("contents")) warn_contents = 1
  if (!granted("pull-requests")) warn_pull = 1
}
function warn_all() {
  warn_actions = 1
  warn_contents = 1
  warn_pull = 1
}

# Empty permissions values own an indented entry block.
function process_block(p,    x, first, entry_indent, unparsed, low_any) {
  reset_states()
  first = 0
  entry_indent = 0
  unparsed = 0
  for (x = p + 1; x <= n; x++) {
    if (real[x] && indent[x] <= indent[p]) break
    if (!real[x]) continue
    if (!first) { first = x; entry_indent = indent[x] }
    if (indent[x] != entry_indent) { unparsed = 1; continue }
    if (!parse_entry(line[x])) { unparsed = 1; continue }
    note_target(pk, pv)
  }
  if (all_granted()) return
  low_any = low["actions"] || low["contents"] || low["pull-requests"]
  if (first && !unparsed && !low_any) {
    if (!seen["actions"]) {
      add_insert(p, pad(entry_indent) "actions: read")
      edit_actions = 1
    }
    if (!seen["contents"]) {
      add_insert(p, pad(entry_indent) "contents: read")
      edit_contents = 1
    }
    if (!seen["pull-requests"]) {
      add_insert(p, pad(entry_indent) "pull-requests: write")
      edit_pull = 1
    }
    return
  }
  warn_states()
}

# Flow maps use the same entry grammar and literal comma separators.
function process_map(v,    inner, count, i) {
  reset_states()
  inner = substr(v, 2, length(v) - 2)
  if (clean(inner) == "") { warn_states(); return }
  count = split(inner, map_parts, ",")
  for (i = 1; i <= count; i++)
    if (parse_entry(map_parts[i])) note_target(pk, pv)
  if (all_granted()) return
  warn_states()
}

function process_permissions(p,    raw_value, value) {
  raw_value = substr(line[p], indent[p] + 1)
  match(raw_value, /^["']?permissions["']?[ \t]*:/)
  raw_value = substr(raw_value, RLENGTH + 1)
  value = clean(raw_value)
  if (value == "") { process_block(p); return }
  if (value == "write-all") return
  if (value ~ /^\{.*\}$/) { process_map(value); return }
  warn_all()
}
AWK

# Determine whether a current caller will be kept before the ref warning below.
KEEP_MODE="none"
KEEP_SOURCE=""
KEEP_CHANGED=0
KEEP_EDITS=""
KEEP_WARNING=""
if [ -f "$WORKFLOW_PATH" ] && is_robin_workflow "$WORKFLOW_PATH"; then
  analyze_workflow "$WORKFLOW_PATH" "$tmp_kept" "$tmp_kept_meta"
  load_analysis "$tmp_kept_meta"
  if [ "$ANALYSIS_CURRENT" -gt 0 ]; then
    KEEP_MODE="canonical"
    KEEP_SOURCE="$WORKFLOW_PATH"
    KEEP_EDITS="$ANALYSIS_EDITS"
    KEEP_WARNING="$ANALYSIS_WARNING"
    if cmp -s "$WORKFLOW_PATH" "$tmp_kept"; then KEEP_CHANGED=0; else KEEP_CHANGED=1; fi
  fi
elif [ ! -f "$WORKFLOW_PATH" ] && [ -d "$WORKFLOW_DIR" ]; then
  CURRENT_CALLER_FILES=0
  while IFS= read -r candidate; do
    if is_robin_workflow "$candidate"; then
      analyze_workflow "$candidate" "$tmp_analysis" "$tmp_meta"
      load_analysis "$tmp_meta"
      if [ "$ANALYSIS_CURRENT" -gt 0 ]; then
        CURRENT_CALLER_FILES=$((CURRENT_CALLER_FILES + 1))
        KEEP_SOURCE="$candidate"
      fi
    fi
  done < <(find "$WORKFLOW_DIR" -maxdepth 1 -type f \( -name '*.yml' -o -name '*.yaml' \) -print)
  if [ "$CURRENT_CALLER_FILES" -eq 1 ]; then
    KEEP_MODE="takeover"
    analyze_workflow "$KEEP_SOURCE" "$tmp_kept" "$tmp_kept_meta"
    load_analysis "$tmp_kept_meta"
    KEEP_EDITS="$ANALYSIS_EDITS"
    KEEP_WARNING="$ANALYSIS_WARNING"
    if cmp -s "$KEEP_SOURCE" "$tmp_kept"; then KEEP_CHANGED=0; else KEEP_CHANGED=1; fi
  else
    KEEP_SOURCE=""
  fi
fi

# Preserve an existing modern Robin ref unless ROBIN_REF explicitly overrides it.
if [ "$REF_EXPLICIT" -eq 0 ]; then
  if [ "$ROBIN_WF_COUNT" -gt 1 ]; then
    if [ "$KEEP_MODE" = "none" ]; then
      warn "Multiple Robin workflows found; using default ref ($REF)."
    fi
  elif [ -n "$ROBIN_WF_SOURCE" ]; then
    # Preserve refs only from modern Robin workflows. Legacy Universal Code Reviewer
    # refs (including obsolete v0 tags) intentionally migrate to the current default.
    existing_ref="$(sed -nE 's|^[[:space:]]*(-[[:space:]]*)?uses:[[:space:]]*antongulin/robin/\.github/workflows/review\.ya?ml@([A-Za-z0-9._/-]+).*|\2|p' "$ROBIN_WF_SOURCE" | head -n 1)"
    if [ -n "$existing_ref" ] && [ "$existing_ref" != "v0" ]; then REF="$existing_ref"; fi
  fi
fi

# Print the job-level `with:` block of a modern reusable-workflow consumer, re-indented
# to the canonical template's 4-space job level. Current callers are kept whole, so this
# is only for an obsolete @v0 caller migrated to the starter. Only a `with:` that is a
# sibling of the `uses: antongulin/robin/.github/workflows/review.yml@...` job key
# qualifies — a legacy step-level `with:` targets the direct action's inputs and must not
# be carried over. Blank lines inside the block are kept (trailing ones dropped); the
# `with:` key line is normalized, so a comment on it is not carried — comments on entry
# lines are.
extract_with_overrides() {
  sed $'s/\r$//' "$1" | awk '
    function ind(s) { return match(s, /[^ ]/) - 1 }
    function boundary(s, base) {
      return s !~ /^[[:space:]]*$/ && s !~ /^[[:space:]]*#/ && ind(s) < base
    }
    { lines[NR] = $0 }
    END {
      u = 0
      for (i = 1; i <= NR; i++)
        if (lines[i] ~ /^[[:space:]]*uses:[[:space:]]*antongulin\/robin\/\.github\/workflows\/review\.ya?ml@/) { u = i; base = ind(lines[i]); break }
      if (!u) exit
      # Bound the job block holding the Robin uses: key, so a sibling job listed
      # earlier in the file cannot donate its own with: block.
      start = 0
      for (i = u - 1; i >= 1; i--) if (boundary(lines[i], base)) { start = i; break }
      end = NR + 1
      for (i = u + 1; i <= NR; i++) if (boundary(lines[i], base)) { end = i; break }
      w = 0
      for (i = start + 1; i < end; i++)
        if (lines[i] ~ /^[[:space:]]*with:[[:space:]]*(#.*)?$/ && ind(lines[i]) == base) { w = i; break }
      if (!w) exit
      # The header is emitted lazily so an entry-less with: yields no output.
      # Blank lines and comments at or above the base indent are held back and
      # emitted only when another entry follows, so trailing ones are not captured
      # and a comment between entries cannot terminate the block.
      hp = 0
      np = 0
      for (i = w + 1; i < end; i++) {
        if (lines[i] ~ /^[[:space:]]*$/) { pend[++np] = ""; continue }
        d = ind(lines[i])
        if (lines[i] ~ /^[[:space:]]*#/ && d <= base) {
          p = 4 + d - base
          if (p < 0) p = 0
          pend[++np] = pads(p) substr(lines[i], d + 1)
          continue
        }
        if (d <= base) break
        if (!hp) { print "    with:"; hp = 1 }
        for (j = 1; j <= np; j++) print pend[j]
        np = 0
        printf "%" (4 + d - base) "s%s\n", "", substr(lines[i], d + 1)
      }
    }
    function pads(n, s) { s = ""; while (n-- > 0) s = s " "; return s }'
}

case "$REF" in
  *[!A-Za-z0-9._/-]*|'') die "Invalid ROBIN_REF: $REF" ;;
esac

# Quoted heredoc: keeps ${{ secrets.* }} literal for GitHub Actions.
cat > "$tmp_workflow" <<'YAML'
# Generated by robin-review. Re-run `npx robin-review` to check for updates.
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
    uses: antongulin/robin/.github/workflows/review.yml@__REF__
    secrets:
      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}
      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}
      LLM_MODEL: ${{ secrets.LLM_MODEL }}
YAML
sed "s|@__REF__|@${REF}|" "$tmp_workflow" > "$tmp_rendered"

archive_workflow() {
  local source_path="$1" base_name destination suffix=1
  mkdir -p "$ARCHIVE_DIR"
  base_name="$(basename "$source_path")"
  destination="$ARCHIVE_DIR/${base_name}.disabled"
  while [ -f "$destination" ] && ! files_equal "$source_path" "$destination"; do
    destination="$ARCHIVE_DIR/${base_name}.${suffix}.disabled"
    suffix=$((suffix + 1))
  done
  if [ -f "$destination" ]; then
    rm -f "$source_path"
    info "Removed $source_path (identical copy already at $destination)."
  else
    mv "$source_path" "$destination"
    info "Archived $source_path → $destination (cannot trigger in this location)."
  fi
  ARCHIVED_WORKFLOW_COUNT=$((ARCHIVED_WORKFLOW_COUNT + 1))
}

# Keep the old bytes before an in-place edit, without moving the live workflow.
copy_workflow_to_archive() {
  local source_path="$1" base_name destination suffix=1
  mkdir -p "$ARCHIVE_DIR"
  base_name="$(basename "$source_path")"
  destination="$ARCHIVE_DIR/${base_name}.disabled"
  while [ -f "$destination" ] && ! files_equal "$source_path" "$destination"; do
    destination="$ARCHIVE_DIR/${base_name}.${suffix}.disabled"
    suffix=$((suffix + 1))
  done
  if [ -f "$destination" ]; then
    info "An identical copy of the previous $source_path is already at $destination."
  else
    cp "$source_path" "$destination"
    info "Copied the previous $source_path to $destination."
  fi
  # Reusing an identical destination still records the archived previous bytes.
  ARCHIVED_WORKFLOW_COUNT=$((ARCHIVED_WORKFLOW_COUNT + 1))
}

archive_robin_workflows() {
  local skip_path="$1" candidate
  [ -d "$WORKFLOW_DIR" ] || return 0
  while IFS= read -r candidate; do
    if is_robin_workflow "$candidate" && [ "$candidate" != "$skip_path" ]; then
      archive_workflow "$candidate"
      WORKFLOW_CHANGED=1
    fi
  done < <(find "$WORKFLOW_DIR" -maxdepth 1 -type f \( -name '*.yml' -o -name '*.yaml' \) -print)
}

WORKFLOW_CHANGED=0
ARCHIVED_WORKFLOW_COUNT=0
SOURCE_REPOSITORY=0
if is_robin_source_repository; then
  SOURCE_REPOSITORY=1
  warn "Robin source repository detected — leaving its self-test workflows untouched."
  if [ -f "$WORKFLOW_PATH" ] && is_robin_workflow "$WORKFLOW_PATH"; then
    warn "$WORKFLOW_PATH is a redundant consumer workflow; remove it instead of committing it here."
  fi
elif [ "$CUSTOM_IDENTITY" -eq 1 ]; then
  warn "Preserved custom identity workflows; no workflow files were changed or archived."
  warn "Update workflow refs/settings manually, including any requested ROBIN_REF override."
else
  if [ -f "$WORKFLOW_PATH" ] && ! is_robin_workflow "$WORKFLOW_PATH"; then
    die "$WORKFLOW_PATH exists but is not a Robin workflow. Move or rename it, then run again."
  fi

  if [ "$KEEP_MODE" = "canonical" ]; then
    archive_robin_workflows "$WORKFLOW_PATH"
    if [ "$KEEP_CHANGED" -eq 1 ]; then
      copy_workflow_to_archive "$WORKFLOW_PATH"
      cat "$tmp_kept" > "$WORKFLOW_PATH"
      WORKFLOW_CHANGED=1
      info "Updated $WORKFLOW_PATH ($KEEP_EDITS); all other settings were kept."
    elif [ -n "$KEEP_WARNING" ]; then
      info "Kept $WORKFLOW_PATH unchanged."
    else
      info "$WORKFLOW_PATH is already current; its settings were kept."
    fi
    if [ -n "$KEEP_WARNING" ]; then
      warn "Robin needs more permissions than $WORKFLOW_PATH gives it. Set these yourself under permissions: $KEEP_WARNING."
    fi
  elif [ "$KEEP_MODE" = "takeover" ]; then
    archive_robin_workflows ""
    mkdir -p "$WORKFLOW_DIR"
    cat "$tmp_kept" > "$WORKFLOW_PATH"
    WORKFLOW_CHANGED=1
    if [ "$KEEP_CHANGED" -eq 1 ] && [ -n "$KEEP_EDITS" ]; then
      info "Created $WORKFLOW_PATH from $KEEP_SOURCE ($KEEP_EDITS); its settings were kept."
    else
      info "Created $WORKFLOW_PATH from $KEEP_SOURCE; its settings were kept."
    fi
    if [ -n "$KEEP_WARNING" ]; then
      warn "Robin needs more permissions than $WORKFLOW_PATH gives it. Set these yourself under permissions: $KEEP_WARNING."
    fi
  else
    # Carry over the consumer's `with:` overrides only on the old starter path. The
    # splice assumes the heredoc template above has no `with:` key of its own — keep it
    # that way, or teach the splice to merge, before ever adding template defaults.
    if [ -n "$ROBIN_WF_SOURCE" ]; then
      extract_with_overrides "$ROBIN_WF_SOURCE" > "$tmp_with"
      if [ -s "$tmp_with" ]; then
        tmp_spliced="$(mktemp)"
        awk -v wf="$tmp_with" '
          { print }
          /^    uses: antongulin\/robin\// && !done {
            while ((getline line < wf) > 0) print line
            done = 1
          }' "$tmp_rendered" > "$tmp_spliced"
        mv "$tmp_spliced" "$tmp_rendered"
        if ! files_equal "$ROBIN_WF_SOURCE" "$tmp_rendered"; then
          info "Preserved existing \`with:\` overrides from $ROBIN_WF_SOURCE."
        fi
      fi
    fi

    canonical_current=0
    if [ -f "$WORKFLOW_PATH" ] && files_equal "$WORKFLOW_PATH" "$tmp_rendered"; then canonical_current=1; fi
    if [ "$canonical_current" -eq 1 ]; then
      archive_robin_workflows "$WORKFLOW_PATH"
      info "$WORKFLOW_PATH is already current."
    else
      archive_robin_workflows ""
      mkdir -p "$WORKFLOW_DIR"
      mv "$tmp_rendered" "$WORKFLOW_PATH"
      info "Created canonical $WORKFLOW_PATH (ref: ${REF})."
      WORKFLOW_CHANGED=1
    fi
  fi
fi

# Install the companion chat skill so any coding agent can automatically drive Robin's
# review loop during ordinary PR work. Uses the cross-platform skills CLI to
# install for every detected agent, globally. Best-effort — the GitHub Action works
# without it. Set ROBIN_SKILL=0 to skip.
install_skill() {
  [ "${ROBIN_SKILL:-1}" = "0" ] && return 0

  if ! command -v npx >/dev/null 2>&1; then
    warn "Skipping companion skill — Node.js/npx not found."
    warn "Install it later: npx skills add https://github.com/antongulin/robin --all --global"
    return 0
  fi

  info "Installing the Robin chat skill for all coding agents…"
  # --agent '*' = every supported agent, --global = user-level (available everywhere).
  if npx -y skills add https://github.com/antongulin/robin --skill robin --agent '*' --global --yes >/dev/null 2>&1; then
    info "Robin chat skill installed (all agents). It activates automatically for PR work."
  else
    warn "Couldn't auto-install the skill. Run: npx skills add https://github.com/antongulin/robin --all --global"
  fi
}
install_skill

if [ "$SOURCE_REPOSITORY" -eq 1 ]; then
cat <<EOF

Robin's source repository already reviews itself through Self-Test.
The global companion skill was installed or updated; no consumer workflow is needed here.
EOF
elif [ "$CUSTOM_IDENTITY" -eq 1 ]; then
  info "Keep your existing token setup. Docs: https://github.com/antongulin/robin/blob/main/docs/ADVANCED.md#custom-review-identity"
else
cat <<EOF

Next — set three repository secrets (free OpenRouter shown):

  gh secret set LLM_API_KEY  --body "sk-or-..."                    # your OpenRouter key
  gh secret set LLM_BASE_URL --body "https://openrouter.ai/api/v1"
  gh secret set LLM_MODEL    --body "openrouter/free"

  (no gh CLI? add them at Settings → Secrets and variables → Actions)

Then commit and push:

  git add $WORKFLOW_PATH
  git commit -m "ci: add Robin code review"
  git push

Open a pull request and Robin will review it. Docs: https://robinreview.dev
EOF
if [ "$ARCHIVED_WORKFLOW_COUNT" -gt 0 ]; then
  printf '\nInspect .github/robin-workflow-archive, then remove it after confirming the migration.\n'
  printf 'Archived files cannot trigger GitHub Actions from there.\n'
fi
fi
