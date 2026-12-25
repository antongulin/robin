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

case "$REF" in
  *[!A-Za-z0-9._/-]*|'') die "Invalid ROBIN_REF: $REF" ;;
  v0) die "ROBIN_REF=v0 is obsolete. Use main or v2." ;;
esac

is_robin_workflow() {
  # In quotes, only a call of review.yml counts. A file with a quoted direct action step stays where it is.
  grep -Eiq '^[[:space:]]*(-[[:space:]]*)?uses:[[:space:]]*(antongulin/(robin|universal-code-reviewer)(/\.github/workflows/review\.ya?ml)?|["'"'"']antongulin/(robin|universal-code-reviewer)/\.github/workflows/review\.ya?ml)@[^[:space:]#"'"'"']+' "$1"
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
  local final_newline=0
  if [ -s "$source_path" ] && [ -z "$(tail -c 1 "$source_path")" ]; then
    final_newline=1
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
      && { tr '\r\n' '  ' < "$candidate" | LC_ALL=C grep -Eq "(^|[^[:alnum:]_])(ROBIN_TOKEN|github-token)[\"']?[[:space:]]*:|(^|[^[:alnum:]_])secrets[\"']?[[:space:]]*:[[:space:]]*[\"']?inherit([^[:alnum:]_]|$)|uses:[[:space:]]*[\"']?actions/create-github-app-token@"; }; then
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
  use_prefix_re = "^ *uses:[ \t]+[\"']?antongulin/robin/\\.github/workflows/review\\.ya?ml@"
  use_re = use_prefix_re "[^ \t#\"']+"
  perm_count = 3
  perm_key[1] = "actions"
  perm_line[1] = "actions: read"
  perm_key[2] = "contents"
  perm_line[2] = "contents: read"
  perm_key[3] = "pull-requests"
  perm_line[3] = "pull-requests: write"
  current_lines = 0
  ref_changed = 0
  for (i = 1; i <= perm_count; i++) {
    edited[perm_key[i]] = 0
    warned[perm_key[i]] = 0
  }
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
  }
  for (i = 1; i <= n; i++) {
    parent[i] = 0
    if (!real[i]) continue
    for (j = i - 1; j >= 1; j--)
      if (real[j] && indent[j] < indent[i]) { parent[i] = j; break }
  }

  # Find reusable-workflow job callers, quoted or not, excluding obsolete v0.
  for (i = 1; i <= n; i++) {
    if (!real[i] || tolower(line[i]) !~ use_re) continue
    lower = tolower(line[i])
    match(lower, use_prefix_re)
    prefix = RLENGTH
    rest = substr(line[i], prefix + 1)
    match(rest, /^[^ \t#"']+/)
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
  warning = ""
  for (i = 1; i <= perm_count; i++) {
    key = perm_key[i]
    if (edited[key]) add_edit("added " perm_line[i])
    if (warned[key]) add_warning(perm_line[i])
  }
  print "current=" current_lines > meta
  print "edits=" edits > meta
  print "warning=" warning > meta
  close(meta)

  # Insertions follow a newline-terminated line and inherit its CR convention.
  for (i = 1; i <= n; i++) {
    printf "%s", raw[i] > out
    if (i < n || final_newline) printf "\n" > out
    for (k = 1; k <= insert_count[i]; k++) {
      printf "%s", insert_text[i, k] > out
      if (has_cr(raw[i])) printf "%s", CR > out
      printf "\n" > out
    }
  }
  if (n) close(out)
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
function insert_job_permissions(job, use,    use_indent, entry_indent, i, key) {
  use_indent = indent[use]
  entry_indent = use_indent + (use_indent - indent[job])
  add_insert(job, pad(use_indent) "permissions:")
  for (i = 1; i <= perm_count; i++) {
    key = perm_key[i]
    add_insert(job, pad(entry_indent) perm_line[i])
    edited[key] = 1
  }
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
function note_target(key, val,    i) {
  for (i = 1; i <= perm_count; i++) {
    if (key != perm_key[i]) continue
    seen[key] = 1
    if (key == "pull-requests") {
      if (val != "write") low[key] = 1
    } else if (val != "read" && val != "write") {
      low[key] = 1
    }
    return
  }
}
function granted(key) { return seen[key] && !low[key] }
function all_granted(    i) {
  for (i = 1; i <= perm_count; i++)
    if (!granted(perm_key[i])) return 0
  return 1
}
function warn_permissions(all,    i, key) {
  for (i = 1; i <= perm_count; i++) {
    key = perm_key[i]
    if (all || !granted(key)) warned[key] = 1
  }
}

# Empty permissions values own an indented entry block.
function process_block(p,    x, first, entry_indent, unparsed, low_any, i, key) {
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
  low_any = 0
  for (i = 1; i <= perm_count; i++)
    if (low[perm_key[i]]) low_any = 1
  if (first && !unparsed && !low_any) {
    for (i = 1; i <= perm_count; i++) {
      key = perm_key[i]
      if (!seen[key]) {
        add_insert(p, pad(entry_indent) perm_line[i])
        edited[key] = 1
      }
    }
    return
  }
  warn_permissions(0)
}

# Flow maps use the same entry grammar and literal comma separators.
function process_map(v,    inner, count, i) {
  inner = substr(v, 2, length(v) - 2)
  if (clean(inner) == "") { warn_permissions(0); return }
  count = split(inner, map_parts, ",")
  for (i = 1; i <= count; i++)
    if (parse_entry(map_parts[i])) note_target(pk, pv)
  if (all_granted()) return
  warn_permissions(0)
}

function process_permissions(p,    raw_value, value, i, key) {
  for (i = 1; i <= perm_count; i++) {
    key = perm_key[i]
    seen[key] = 0
    low[key] = 0
  }
  raw_value = substr(line[p], indent[p] + 1)
  match(raw_value, /^["']?permissions["']?[ \t]*:/)
  raw_value = substr(raw_value, RLENGTH + 1)
  value = clean(raw_value)
  if (value == "") { process_block(p); return }
  if (value == "write-all") return
  if (value ~ /^\{.*\}$/) { process_map(value); return }
  warn_permissions(1)
}
AWK

# Determine whether a current caller will be kept before the ref warning below.
KEEP_SOURCE=""
KEEP_EDITS=""
KEEP_WARNING=""
KEPT_OWN_SETTINGS=0
if [ -f "$WORKFLOW_PATH" ] && is_robin_workflow "$WORKFLOW_PATH"; then
  analyze_workflow "$WORKFLOW_PATH" "$tmp_kept" "$tmp_kept_meta"
  load_analysis "$tmp_kept_meta"
  if [ "$ANALYSIS_CURRENT" -gt 0 ]; then
    KEEP_SOURCE="$WORKFLOW_PATH"
    KEEP_EDITS="$ANALYSIS_EDITS"
    KEEP_WARNING="$ANALYSIS_WARNING"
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
    analyze_workflow "$KEEP_SOURCE" "$tmp_kept" "$tmp_kept_meta"
    load_analysis "$tmp_kept_meta"
    KEEP_EDITS="$ANALYSIS_EDITS"
    KEEP_WARNING="$ANALYSIS_WARNING"
  else
    KEEP_SOURCE=""
  fi
fi

# Preserve an existing modern Robin ref unless ROBIN_REF explicitly overrides it.
if [ "$REF_EXPLICIT" -eq 0 ]; then
  if [ "$ROBIN_WF_COUNT" -gt 1 ]; then
    if [ -z "$KEEP_SOURCE" ]; then
      warn "Multiple Robin workflows found; using default ref ($REF)."
    fi
  elif [ -n "$ROBIN_WF_SOURCE" ]; then
    # Preserve refs only from modern Robin workflows. Legacy Universal Code Reviewer
    # refs (including obsolete v0 tags) intentionally migrate to the current default.
    existing_ref="$(sed -nE 's|^[[:space:]]*(-[[:space:]]*)?uses:[[:space:]]*["'"'"']?antongulin/robin/\.github/workflows/review\.ya?ml@([A-Za-z0-9._/-]+).*|\2|p' "$ROBIN_WF_SOURCE" | head -n 1)"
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
        if (lines[i] ~ /^[[:space:]]*uses:[[:space:]]*["'"'"']?antongulin\/robin\/\.github\/workflows\/review\.ya?ml@/) { u = i; base = ind(lines[i]); break }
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

# Carry over the consumer's `with:` overrides (e.g. llm-temperature) so re-running the
# installer never silently reverts documented settings. The splice assumes the heredoc
# template above has no `with:` key of its own — keep it that way, or teach the splice
# to merge, before ever adding template defaults.
if [ -z "$KEEP_SOURCE" ] && [ -n "$ROBIN_WF_SOURCE" ]; then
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

# Find the archive name once for both move and copy operations. Sets destination.
archive_destination() {
  local source_path="$1" base_name suffix=1
  mkdir -p "$ARCHIVE_DIR"
  base_name="$(basename "$source_path")"
  destination="$ARCHIVE_DIR/${base_name}.disabled"
  while [ -f "$destination" ] && ! files_equal "$source_path" "$destination"; do
    destination="$ARCHIVE_DIR/${base_name}.${suffix}.disabled"
    suffix=$((suffix + 1))
  done
}

archive_workflow() {
  local source_path="$1"
  archive_destination "$source_path"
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
  local source_path="$1"
  archive_destination "$source_path"
  if [ -f "$destination" ]; then
    info "An identical copy of the previous $source_path is already at $destination."
  else
    cp "$source_path" "$destination"
    info "Copied the previous $source_path to $destination."
  fi
  # Reusing an identical destination still records the archived previous bytes.
  ARCHIVED_WORKFLOW_COUNT=$((ARCHIVED_WORKFLOW_COUNT + 1))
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

  canonical_current=0
  if [ -f "$WORKFLOW_PATH" ] && files_equal "$WORKFLOW_PATH" "$tmp_rendered"; then canonical_current=1; fi

  # Keep a canonical file only when it is kept or already current.
  archive_skip=""
  if [ "$KEEP_SOURCE" = "$WORKFLOW_PATH" ] || [ "$canonical_current" -eq 1 ]; then
    archive_skip="$WORKFLOW_PATH"
    # A disk that ignores case can list robin.yml as Robin.yml. Skip it by that name, so the
    # canonical workflow is not archived as if it were another file.
    if [ -z "$(find "$WORKFLOW_DIR" -maxdepth 1 -name 'robin.yml' -print)" ]; then
      archive_skip="$(LC_ALL=C find "$WORKFLOW_DIR" -maxdepth 1 -iname 'robin.yml' -print)"
    fi
  fi
  # A kept robin.yml that is a symlink needs the file it points to, so that file stays too.
  keep_link_target=0
  if [ "$KEEP_SOURCE" = "$WORKFLOW_PATH" ] && [ -L "$WORKFLOW_PATH" ]; then keep_link_target=1; fi

  if [ -d "$WORKFLOW_DIR" ]; then
    while IFS= read -r candidate; do
      if is_robin_workflow "$candidate"; then
        if [ "$candidate" = "$archive_skip" ]; then continue; fi
        if [ "$keep_link_target" -eq 1 ] && [ "$candidate" -ef "$WORKFLOW_PATH" ]; then continue; fi
        archive_workflow "$candidate"
        WORKFLOW_CHANGED=1
      fi
    done < <(find "$WORKFLOW_DIR" -maxdepth 1 -type f \( -name '*.yml' -o -name '*.yaml' \) -print)
  fi

  if [ -n "$KEEP_SOURCE" ]; then
    if [ "$KEEP_SOURCE" = "$WORKFLOW_PATH" ]; then
      if [ -n "$KEEP_EDITS" ]; then
        copy_workflow_to_archive "$WORKFLOW_PATH"
        cat "$tmp_kept" > "$WORKFLOW_PATH"
        WORKFLOW_CHANGED=1
        info "Updated $WORKFLOW_PATH ($KEEP_EDITS); all other settings were kept."
      elif [ -n "$KEEP_WARNING" ]; then
        info "Kept $WORKFLOW_PATH unchanged."
      else
        info "$WORKFLOW_PATH is already current; its settings were kept."
      fi
    else
      mkdir -p "$WORKFLOW_DIR"
      cat "$tmp_kept" > "$WORKFLOW_PATH"
      WORKFLOW_CHANGED=1
      if [ -n "$KEEP_EDITS" ]; then
        info "Created $WORKFLOW_PATH from $KEEP_SOURCE ($KEEP_EDITS); its settings were kept."
      else
        info "Created $WORKFLOW_PATH from $KEEP_SOURCE; its settings were kept."
      fi
    fi
    if ! files_equal "$WORKFLOW_PATH" "$tmp_rendered"; then KEPT_OWN_SETTINGS=1; fi
    if [ -n "$KEEP_WARNING" ]; then
      warn "Robin needs more permissions than $WORKFLOW_PATH gives it. Set these yourself under permissions: $KEEP_WARNING."
    fi
  elif [ "$canonical_current" -eq 1 ]; then
    info "$WORKFLOW_PATH is already current."
  else
    mkdir -p "$WORKFLOW_DIR"
    mv "$tmp_rendered" "$WORKFLOW_PATH"
    info "Created canonical $WORKFLOW_PATH (ref: ${REF})."
    WORKFLOW_CHANGED=1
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
if [ "$KEPT_OWN_SETTINGS" -eq 1 ]; then
cat <<EOF

Next — check your secrets:

  Your workflow kept its own settings and secrets. Check that each secret it uses exists in this repository (Settings → Secrets and variables → Actions).
EOF
else
cat <<EOF

Next — set three repository secrets (free OpenRouter shown):

  gh secret set LLM_API_KEY  --body "sk-or-..."                    # your OpenRouter key
  gh secret set LLM_BASE_URL --body "https://openrouter.ai/api/v1"
  gh secret set LLM_MODEL    --body "openrouter/free"

  (no gh CLI? add them at Settings → Secrets and variables → Actions)
EOF
fi
cat <<EOF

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
