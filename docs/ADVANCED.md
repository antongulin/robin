# <img src="https://www.robinreview.dev/brand/favicon-48.png" width="32" height="32" alt="" /> Advanced guide

This document is for maintainers and power users. For a short setup, see the [README](../README.md).

## Repository config file

Copy [`.github/robin.yml.example`](../.github/robin.yml.example) to `.github/robin.yml` on your default branch.

```yaml
max-diff-size: 25000
agent-max-diff-size: 25000
max-comments: 10
json-response-mode: true
# request-changes: false   # direct action steps only; the standard workflow ignores this key, see below
# bot-review-policy: none   # optional: skip automatic reviews of GitHub Bot authors; default all
# bot-allowlist: []   # use a sequence of logins with bot-review-policy: allowlist
# reasoning-effort: high   # unset: no reasoning control is sent (provider default). Set low/medium/high/… to send it, or "off" to be explicit
# agent-mode: off   # unset: auto (repository tools). Set off for a diff-only review
# agent-max-turns: 40
skip-paths:
  - "**/generated/**"
```

| Key | Purpose |
| --- | --- |
| `max-diff-size` | Blank input inherits base config, then `500000`. Counted after `skip-paths` and built-in exclusions; a larger filtered diff fails before the corresponding single-shot review or summary request instead of being truncated. This also applies to a single-shot fallback or structured retry after an agent request |
| `max-comments` | Used when the workflow still passes the action default (`15`) |
| `json-response-mode` | Used when `use-json-response-mode` is empty (action default defers to this file) |
| `request-changes` | Direct action steps only, when the `request-changes` input is empty: `true` (default) submits a "Request changes" review on high findings; `false` posts comments only. The standard reusable workflow ignores this key: set `request-changes` under `with:` there |
| `reasoning-effort` | Used when the `reasoning-effort` action/workflow input is empty. Provider-dependent reasoning value; when both are unset no reasoning control is sent and the provider/model decides, `off` also sends no reasoning configuration |
| `agent-mode` | Used when the `agent-mode` input is empty. When both are unset, `auto` runs the [multi-turn agent review](#agent-mode-multi-turn-review-with-repository-context). Explicit `off` uses a single-shot diff review without a snapshot or tools |
| `agent-max-turns` | Used when the `agent-max-turns` input is empty. Tool-calling turns before the final review is requested (default `40`, max `100`) |
| `agent-max-diff-size` | Used when the `agent-max-diff-size` input is empty. Diff characters sent up front in agent mode (default `500000`); a larger filtered diff fails before the agent request. `max-diff-size` still applies to the single-shot fallback |
| `estimated-request-token-budget` | Blank input inherits this setting, then `off`; positive safe integer enables the guard, `off` disables it. See [request budgets](#estimated-request-budget) |
| `skip-paths` | Extra paths removed from the diff before the LLM call |
| `bot-review-policy` | `all` (default), `none`, or `allowlist`; blank action/workflow input defers here. Applies to automatic PR reviews only |
| `bot-allowlist` | YAML sequence of string logins (default empty); blank action/workflow input defers here. Used by `allowlist` policy; `[]` clears the list |

Lockfiles (npm, yarn, pnpm, Cargo, Gemfile, poetry), `dist/`, `node_modules/`, and minified assets are always skipped automatically. If every changed file is skipped, the action posts a status comment and skips the LLM call.

The config file uses a small YAML subset (line-based keys only), not full YAML nesting.

Read configuration from the PR base branch: changing it only in the PR does not
change that PR's settings. For `bot-review-policy`, `bot-allowlist`,
`reasoning-effort`, `use-json-response-mode`, the three `agent-*`
inputs, `max-diff-size` and `estimated-request-token-budget`, a nonblank input
overrides the corresponding config key. Empty
or omitted input defers to config, then to the documented default.
`use-json-response-mode` maps to config `json-response-mode`.

`request-changes` defers to config only on a direct action step. The reusable workflow
declares it as a boolean, and GitHub sets an omitted boolean to `false`. That value
overrides the config key, so the standard workflow posts high findings as comments
unless the caller sets `request-changes: true` under `with:`.

`max-diff-size` no longer uses the old numeric-default sentinel: an explicit
`50000` wins over config, including values forwarded by older reusable workflows.
All three budget/character metadata defaults stay blank. `max-comments` retains its
existing convention: config wins when the workflow passes `15`. `skip-paths` has
no workflow input. Other inputs have no repository-config equivalent. The example
sets both diff caps to `25000` for agent and single-shot paths; `25000` and `10`
are sample overrides, not defaults.

## Estimated request budget

Robin sends the complete filtered request by default: the estimated request guard is
**off** unless you set a numeric budget. In that state Robin applies no byte-based
token estimate, no `ceil(budget / 16)` safety reserve and no budget-derived output cap,
so an unset `max-output-tokens` leaves the output cap to the provider/model. Claude on
Anthropic's own address is the exception: its API requires a cap, so Robin sends 64000.
The guard applies to arbitrary provider/model IDs,
including custom local endpoints; Robin does not discover capacity or load a
tokenizer/model registry. Set a numeric budget below your endpoint's effective context
when needed. Published context sizes and supported output caps can differ from the
capacity your deployment makes available.

When you set a positive safe integer, the `utf8-json-div3-v1` heuristic uses the
complete final JSON request body, serialized with two-space indentation. That is the
body of the API in use: Chat Completions, Anthropic's Messages API for Claude, or
OpenAI's Responses API for GPT-6 and later:

- Estimated input = `ceil(UTF-8 bytes / 3)`, including stream mode, annotated diff,
  instructions, history, private assistant replay, tool schemas/calls/results and
  response format. Authentication headers and usage-report metadata are excluded.
- Safety headroom = `ceil(budget / 16)`.
- Unset `max-output-tokens` sends `max(1, min(32000, floor(budget / 8)))` as the output
  cap. An explicit positive safe integer is sent unchanged and reserved in full.
- A request proceeds only if estimated input + output cap + safety <= budget.
  Equality passes. Preflight failure makes no provider call and adds no physical
  attempt to the usage ledger; earlier observed usage stays in that report.

At 256000, the 32000 output cap and 16000 safety leave **208000 estimated input**.
The derived output cap applies only while the guard is enabled. Robin tries the
endpoint's alternate cap spelling on parameter rejection but never drops or clamps an
explicit cap. Unsupported caps can fail; choose a supported explicit value.

Agent review measures its working history with the same serialized bytes. Recovery aims
to remove half of that history or the estimated excess (three bytes per estimated token),
whichever is larger. If the excess consumes all mutable history, Robin stops without
attempting a summary. The original diff and instructions stay intact; every retry must
meet the smaller target and pass the full-request guard again.

This heuristic can accept a request the provider cannot fit or reject one it could
fit. JSON bytes differ from actual tokenization and chat framing; the safety reserve
is heuristic too. Unicode, escaped content, annotations and large instructions can
push an otherwise eligible diff over budget. Estimates do not replace provider-reported
tokens, establish a hard token ceiling, or prove that a request fits your model.

Both independent raw limits default to **500000 JavaScript string characters**.
This allowance leaves working room; it is not an exact conversion from a token budget.
Passing a raw cap does not establish whole-request fit. Tune the controls for
your endpoint, for example on the **PR base branch**:

```yaml
estimated-request-token-budget: 64000
max-diff-size: 100000
agent-max-diff-size: 100000
```

The same controls work in a caller job/direct step's existing `with:` block as quoted
strings. A nonblank input wins over config, then internal defaults. Increasing the
working budget never increases an explicit raw cap. Numeric settings must be positive
safe integers; malformed explicit values fail before dispatch without echoing them.
Quoted config numbers/`off` and inline comments work.

An empty value in `.github/robin.yml`, such as `max-diff-size:`, is invalid.
Remove or comment out the key to inherit the default. Blank action/workflow
inputs still defer to repository config.

`estimated-request-token-budget: off` stays valid and matches the default: the estimate
and its derived output cap are not applied, while explicit output/character caps still
apply. There is no automatic disable on provider rejection. Once you set a numeric
budget, `/summary`, structured retries, outer retries, compatibility rebuilds, compaction
and forced-final requests, and final-answer repairs, all face the same guard. A complete
diff-only fallback must fit its actual request; Robin never clips the diff.

**Limits with the estimate off.** These controls stay in force:

| Control | Default or behavior |
| --- | --- |
| `max-output-tokens` | An explicit value is sent unchanged. Unset, the provider/model chooses the cap; Claude on Anthropic's address gets 64000 |
| `max-diff-size`, `agent-max-diff-size` | 500000 characters each. A larger filtered diff fails before its request |
| `agent-max-turns` | 40, maximum 100 |
| Agent deadline | 30 minutes, including the finalization reserve |
| Working-history target | Soft target of 450000 UTF-8 bytes; excludes the immutable system prompt and original review input |
| Agent context recovery | One initial dispatch plus at most two strictly smaller recovery dispatches per logical request |

Provider context and output limits, request timeouts, rate limits and transport errors can
stop a run with the guard on or off. Disabling the estimate does not guarantee that a
review completes.

Each agent turn resends its accumulated investigation after bounded compaction.
**Total invocation usage can exceed any per-request budget** across these requests. A new
`/robin` starts a fresh conversation with the current PR diff/head; it does not resume
the previous investigation. The [usage report](#llm-usage-reports) records actual
provider observations separately from this per-request estimate.

## Automatic bot PR reviews

`bot-review-policy` controls automatic `pull_request` reviews:

| Value | Review eligibility |
| --- | --- |
| `all` | Everyone, including bot authors. Default; existing installations need no changes |
| `none` | Everyone except authors whose GitHub user type is `Bot` |
| `allowlist` | Humans plus Bot authors whose login appears in `bot-allowlist`. An empty list excludes all bots |

Robin checks the PR author's GitHub type and login, not the actor who opened,
reopened, or updated the PR. Automated ordinary `User` accounts and unknown author
types remain eligible. Login matches are exact and case-insensitive; policy values
are `all`, `none`, and `allowlist` in lowercase. Include the full login, such as
`dependabot[bot]`, rather than a display name or a substring.

Choose one source, or override base config with nonblank workflow inputs:

```yaml
# .github/robin.yml on the PR base branch
bot-review-policy: allowlist
bot-allowlist:
  - "dependabot[bot]"
  - "renovate[bot]"
```

```yaml
# Caller job's with: block (also supported by the direct action)
with:
  bot-review-policy: allowlist
  bot-allowlist: "dependabot[bot],renovate[bot]"
```

Omitted, empty, or whitespace-only bot inputs defer to the same setting in base
config. An explicit `bot-review-policy: all` overrides a restrictive base policy.
To clear a base allowlist from the workflow, pass `bot-allowlist: '[]'`; an empty
string defers rather than clearing. In repo config, use `bot-allowlist: []` or an
empty sequence. Removing the repo key also leaves an empty list. Clearing the list
only excludes bots under `allowlist`; use `none` to exclude all Bot authors.

The config parser accepts a block sequence of string logins or `[]` for the list;
nonempty inline arrays, scalar lists, nested mappings, and non-string entries are
invalid. Quote numeric or YAML boolean-like login strings. Invalid policy/list
values produce an Actions warning and skip automatic Bot-author reviews, including
under `all`; they do not silently restore the permissive default. A valid workflow
input replaces an invalid config value for that same setting. Human reviews and
authorized manual commands continue.

Robin logs the reason for a filtered skip before fetching the diff, downloading a
snapshot, creating a status comment, or contacting the LLM. A successful skipped
run does not mean a review was posted. A maintainer can comment `/review` on an
excluded bot PR; existing `min-command-permission` checks still apply, and Robin
still ignores bot-authored comments. Synchronize reviews also require the existing
`review-on-synchronize` opt-in and workflow trigger.

## Pinning the action

These refs describe a **direct action step**, `uses: antongulin/robin@…`:

| Ref | When to use |
| --- | --- |
| `@main` | Latest changes on the default branch |
| `@v2` | Latest `2.x` release (floating tag, updated each release) |
| `@v2.13.6` | Exact release pin with the default of `auto` |
| `@v2.12.4` | Exact release pin with the default of `off` |
| Full commit SHA | The action implementation at that commit |
| `@v0` | **Do not use** — outdated; workflows often fail |

```yaml
uses: antongulin/robin@v2.13.6
```

A reusable-workflow ref pins only its workflow file. The workflows at `main`,
`v2` and `v2.12.4` call `antongulin/robin@main` internally, so even an exact
workflow tag or SHA can receive action changes from `main`. See the
[migration guide](#default-change-and-migration) for explicit compatibility settings
and the [direct action example](#custom-review-identity) for permissions and credentials.

## Releases

Releases are automated with [Release Please](https://github.com/googleapis/release-please) (`.github/workflows/release.yml`):

1. Conventional commits on `main` accumulate in a **Release** pull request (`chore: release X.Y.Z`).
2. The workflow verifies release PR heads with read-only permissions, including while approval is pending. After successful verification, PRs without the required approval report **WAITING**. A maintainer reviews and merges them; automation can also merge an approved, verified head under the existing rules.
3. The workflow updates `package.json`, `CHANGELOG.md`, creates tag `vX.Y.Z`, and publishes [GitHub release notes](https://github.com/antongulin/robin/releases).
4. The workflow moves floating `v<major>` and `v<major>.<minor>` tags to the new release. For v2 and later, it also keeps `v1` at the latest `1.x` tag.

The main push after a maintainer merge resumes publication from that PR's exact
merge SHA. Bot-token merges publish in the same run, then dispatch npm at the
exact release tag because GitHub suppresses token-generated release events.

For recovery, run **Release** on **main** with `release-pr` set to the release PR
number. Recovery verifies the merged tree even if GitHub deleted the source branch,
and matching existing releases remain safe to resume without moving newer floating
tags backward. See [Release approval and recovery](../CONTRIBUTING.md#release-approval-and-recovery)
for commands and failure states. Do not create tags or releases by hand.

## Low-cost and free setups

### OpenRouter free router

| Secret | Value |
| --- | --- |
| `LLM_API_KEY` | OpenRouter API key |
| `LLM_BASE_URL` | `https://openrouter.ai/api/v1` |
| `LLM_MODEL` | `openrouter/free` |

Set both diff caps to limit input on agent and single-shot paths:

```yaml
jobs:
  review:
    uses: antongulin/robin/.github/workflows/review.yml@main
    with:
      max-diff-size: "25000"
      agent-max-diff-size: "25000"
    secrets:
      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}
      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}
      LLM_MODEL: ${{ secrets.LLM_MODEL }}
```

### Save GitHub Actions minutes

- Leave `synchronize` out of the trigger (the shipped default) so Robin reviews once when the PR opens and you comment `/review` after fixes (see [Review every push (opt-in)](#review-every-push-opt-in)).
- Lower `max-diff-size` and `agent-max-diff-size` to reject larger diffs before review.
- **Free tier:** GitHub Free includes about **2,000 Actions minutes/month** for public and private repos; GitHub Pro about **3,000 minutes/month** (limits can change — see [GitHub billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions) for your account).
- **Heavy usage:** use a [self-hosted runner](https://docs.github.com/en/actions/hosting-your-own-runners) so LLM wait time does not consume hosted minutes.

To use a self-hosted runner with the reusable workflow, pass `runner` as valid JSON. A single label is a JSON string; multiple labels are a JSON array.

Coolify example:

```yaml
jobs:
  review:
    uses: antongulin/robin/.github/workflows/review.yml@main
    with:
      runner: '["self-hosted", "linux", "coolify"]'
    secrets:
      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}
      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}
      LLM_MODEL: ${{ secrets.LLM_MODEL }}
```

## All workflow inputs

Available on the [direct action](../action.yml) and the [reusable workflow](../.github/workflows/review.yml), unless noted. LLM credentials are action inputs / reusable-workflow secrets respectively.

| Input | Default | Description |
| --- | --- | --- |
| `github-token` / `ROBIN_TOKEN` | `${{ github.token }}` | Token for PR API and comments. Direct action input / optional reusable-workflow secret. See [Custom review identity](#custom-review-identity) |
| `llm-api-key` / `LLM_API_KEY` | Direct action: blank, using public `ollama` placeholder | Provider API key; the reusable workflow requires the secret |
| `llm-base-url` / `LLM_BASE_URL` | — | Base URL of an OpenAI-compatible API, or `https://api.anthropic.com/v1` for Claude (required). See [Provider notes](#provider-notes) |
| `model` / `LLM_MODEL` | — | Model name (required) |
| `llm-queue-url` | empty (off; the standard workflow then uses the `ROBIN_QUEUE_URL` variable) | Address of your own service that picks the LLM account for each review. See [Account queue](#account-queue-optional) |
| `fail-on-high` | `false` | Fail the check if high-severity issues are found |
| `request-changes` | Standard workflow: `false`. Direct action step: empty (repo config, then `true`) | `true` submits a blocking REQUEST_CHANGES review on high findings; `false` posts a non-blocking COMMENT (advisor mode). In the standard workflow, set it under `with:`; `.github/robin.yml` cannot change it there |
| `max-diff-size` | empty (base config, then `500000`) | Max diff characters for a single-shot review or `/summary`, after path filters. A larger filtered diff fails before the model request with its observed size and this limit |
| `estimated-request-token-budget` | empty (base config, then `off`) | Estimated input + sent output cap + safety per request when numeric; `off` (default) disables this guard and its derived output cap. See [request budgets](#estimated-request-budget) |
| `max-output-tokens` | empty | Positive safe integer; unset with enabled budget sends a scaled cap up to `32000`; unset with guard off uses provider/model default (Claude on Anthropic's address: `64000`, because its API requires a cap) |
| `reasoning-effort` | empty (defer to repo config; unset anywhere sends nothing) | Provider reasoning effort, provider-dependent (for example `low`, `medium`, `high`). Empty defers to `.github/robin.yml`; if that is also unset, no reasoning control is sent and the provider/model default applies. `off` also sends no reasoning configuration |
| `llm-timeout-ms` | `600000` | Per-attempt wait for the provider's response to start (10 minutes). See [LLM timeout and wait logging](#llm-timeout-and-wait-logging) |
| `llm-temperature` | `0.1` | Sampling temperature (0–2). Raise only if your model rejects the default — some models accept a single fixed value (Kimi requires `1`). Not sent to Claude on Anthropic's address or to OpenAI's reasoning models, which reject it |
| `max-comments` | `15` | Max inline comments |
| `review-on-synchronize` | `false` | Reusable workflow / action input. When the workflow triggers on `synchronize`, set `true` to review every push to an existing PR; default `false` skips pushes and re-reviews with `/review` |
| `bot-review-policy` | empty (defer to repo config, then `all`) | Automatic PR review policy: `all`, `none`, or `allowlist`. See [Automatic bot PR reviews](#automatic-bot-pr-reviews); authorized manual commands bypass the filter |
| `bot-allowlist` | empty (defer to repo config, then empty list) | Comma-separated exact, case-insensitive bot author logins; `[]` clears the base list. An empty list excludes all bots under `allowlist` |
| `runner` | `'"ubuntu-latest"'` | Reusable workflow only: runner as a JSON string or JSON array |
| `min-command-permission` | `write` | Minimum repository permission for slash commands: `read`, `triage`, `write`, `maintain`, or `admin` |
| `review-instructions` | empty | Extra prompt text for code reviews (not `/summary`); appended to the built-in prompt alongside the rules file |
| `review-instructions-file` | `.github/code-reviewer.md` | Rules file on the base branch for code reviews; empty disables this file. Missing files do not block review |
| `config-file` | `.github/robin.yml` | Repo config path on the base branch |
| `use-json-response-mode` | empty (defer to repo config, else true) | Request strict JSON-schema output (`response_format: json_schema`) for reviews, stepping down to `json_object` and then to no `response_format` if the provider rejects it. No effect for Claude on Anthropic's address. For GPT-6 and later on OpenAI's address the schema has no step-down: a rejection ends the request with the provider's HTTP 400. Pass `"true"` / `"false"` on the reusable workflow |
| `agent-mode` | empty (defer to repo config, then `auto`) | `auto` lets the model read the repository with tools before reviewing. Tool rejection or snapshot failure attempts a complete diff-only fallback subject to `max-diff-size`; explicit `off` skips the snapshot/tools and uses single-shot |
| `agent-max-turns` | empty (defer to repo config, then `40`) | Maximum tool-calling turns in agent mode (capped at 100) |
| `agent-max-diff-size` | empty (defer to repo config, then `500000`) | Diff characters sent up front in agent mode, after path filters. A larger filtered diff fails before the agent request with its observed size and this limit; agent tools read PR head files, so they cannot restore dropped diff hunks. `max-diff-size` still applies to the single-shot fallback |

## Agent mode (multi-turn review with repository context)

With `agent-mode: auto`, `/review` uses a multi-turn conversation with repository tools.
Robin selects `auto` when neither the input nor base-branch `.github/robin.yml` sets
`agent-mode`. Explicit `off` selects a single-shot diff review and skips snapshot/tool
work. `/summary` stays single-shot in either mode.

### Default change and migration

The new default applies on `main` and from v2.13.0 onward.
In v2.12.4's direct action, an unset mode selected `off`. The reusable workflows at
`main`, `v2` and `v2.12.4` call the action at `@main` inside the job, so their callers
receive action changes from `main` independently of the outer workflow's release.
A tag or SHA pin of those workflow files pins only the outer workflow. Direct action
refs differ: `antongulin/robin@v2.12.4` keeps that release's implementation, a full
action SHA keeps that commit, and direct `@v2` follows the floating release tag.

To keep the previous diff-only behavior, commit this to the **PR base branch**
(usually your default branch). A config change only on the feature head does not
affect that PR's settings:

```yaml
# .github/robin.yml
agent-mode: off
```

For a reusable-workflow caller, add or update the mode in the job's existing `with:`
block, keeping its other inputs and secrets:

```yaml
jobs:
  review:
    uses: antongulin/robin/.github/workflows/review.yml@main
    with:
      agent-mode: "off"
    secrets:
      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}
      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}
      LLM_MODEL: ${{ secrets.LLM_MODEL }}
```

For a direct action step, add the same input to that step's existing `with:` block:

```yaml
- uses: antongulin/robin@main
  with:
    github-token: ${{ github.token }}
    llm-api-key: ${{ secrets.LLM_API_KEY }}
    llm-base-url: ${{ secrets.LLM_BASE_URL }}
    model: ${{ secrets.LLM_MODEL }}
    agent-mode: "off"
```

A recognized nonblank input (`auto` or `off`) wins over base-branch config. Blank or
omitted inputs defer to that config, then to `auto`. If your workflow already passes
`auto`, change that input to `"off"`; adding config `off` alone will not override it.
Robin leaves both metadata defaults blank to preserve this precedence.

### Model compatibility and usage

Repository tools let the model check callers, types and tests before reporting findings.
They also let it send additional repository content to your configured LLM endpoint.
The snapshot download and extra requests can add network traffic, runner time, tokens
and provider usage. Choose explicit `off` for weak, local or small-context models until
you have verified their behavior on representative changes.

Tool support is a protocol requirement, separate from review quality and context
capacity. A local endpoint may reject tools; a model may accept tools but ignore them,
misuse them or return poor findings. Robin does not detect model quality or choose a
mode from the model name. Neither mode guarantees compatibility with a local model.
Character caps are not token/context guarantees: even a 50k-character diff plus prompts
and output may exceed a small model's effective context. Lower limits or reduce the PR
scope to match the model you run; compaction cannot guarantee a fit.

### Investigation and limits

1. Robin downloads the PR head commit as a tarball through the GitHub API and unpacks it
   into the runner's temp directory. No `actions/checkout` step is needed, and the code is
   only read, never executed.
2. The model gets the line-numbered diff plus three read-only tools: `read_file`, `grep`,
   and `list_files`. It uses them to read full files, find callers of changed functions,
   and look up definitions before it decides something is a bug. `read_file` returns a
   short notice instead of the file for a path that matches one of Robin's built-in
   exclusions (lockfiles, `dist/`, `node_modules/`, `*.min.js`, `*.min.css`); the notice
   points to the source or manifest and, for a file `grep` can search (a text file up to
   2 MB, not minified, with no line longer than 2000 characters), to `grep` with that exact
   path. A missing or outside path keeps its own error. `grep` and recursive `list_files`
   already leave those paths out when they walk a directory; `grep` still searches a file
   you name in its `path`. `skip-paths` still filters only the diff, so the agent can read a
   path you list there. The agent cannot inspect committed build output such as
   `dist/index.js`, so check it in CI instead (for example `git diff --exit-code` after the
   build).
3. When it has enough context it returns the usual JSON review. Findings can include an
   exact replacement for the affected lines, which Robin posts as a one-click GitHub
   **suggested change** when every line in the range is in the same diff hunk.

The investigation uses these limits. Match them to your model and workload:

| Limit | Default |
| --- | --- |
| Tool-calling turns | 40 (`agent-max-turns`, max 100) |
| Diff sent up front | 500k characters (`agent-max-diff-size`); a larger filtered diff fails before the agent request. The single-shot fallback keeps `max-diff-size` (500k) and fails before that request if the filtered diff exceeds it. Neither cap guarantees a fit in the model's context |
| Tool calls per turn | 16 |
| Investigation time | 30 minutes, including the final-review reserve |
| Output per tool call | about 50k characters (`read_file` returns up to 2000 lines and says where to continue) |
| `grep` | 300 matches, optional `context_lines` (0-5), files up to 2 MB, up to 100k files scanned |
| `list_files` | 2000 entries |
| Repository snapshot | 500 MB compressed |

When the turn limit or investigation cutoff is reached, Robin asks the model for its
final review without tools, provided time remains before the overall deadline.

If that forced final answer has text but Robin cannot turn it into a review (the same
condition that triggers the structured JSON retry), Robin asks once more in the same
conversation, without tools, for only the JSON object. A parseable reply becomes the review.
After any other outcome (an unparseable reply, a provider, budget or context failure, or the
deadline) Robin keeps the original answer, and the structured JSON retry runs as before. A
natural finish the model makes on its own is never repaired, and neither is an empty answer.
The repair counts as one extra agent turn in the stats line and the usage report, is
reported under the `forced-final` phase, and adds one log line that starts with
`Final review repair`. A caller cancellation during the repair still ends the run, as it
does anywhere else.

**Context compaction.** A soft pressure valve targets about 450k UTF-8 bytes of the
*working history*: everything the investigation added after the system prompt and the
original diff/instructions. The full diff therefore never forces cleanup by itself, and
the valve makes no token-capacity guarantee. Crossing the target triggers at most one
cleanup step per new evidence epoch:

1. Robin first elides only tool results the model has already consumed (a later
   assistant turn exists), oldest first. This is mechanical, needs no model call, and
   never expands a short result.
2. If that is not enough, Robin asks the model once for concise notes (at most 12000
   UTF-8 bytes) about the investigation so far: suspected bugs with evidence, facts it
   established, what it already checked, and what is left. The full transcript is sent
   unclipped, and the rebuild is committed only when it fits the target and is strictly
   smaller; otherwise Robin keeps the previous state.

Provider context errors and an enabled estimated request budget drive the same cleanup
reactively, and an explicit numeric guard can tighten the target by the measured excess.
A logical model request gets one initial dispatch plus at most two strictly smaller
recovery dispatches; each must meet the target and shrink the body, otherwise Robin stops
with the original error. There is no lifetime compaction ceiling. A default/`off` run may
still send an accepted request above the soft target: proactive cleanup never fails the
review on its own, and the provider's own limit remains the hard boundary. Base input,
oversized notes or assistant history can still fail without a provider call.

**Deadline.** The 30-minute investigation budget includes a finalization reserve
(`min(120000 ms, 10% of the budget)`), so Robin stops starting investigation work early
enough to ask for the final review without tools. Each request is aborted at its own
deadline, and nothing is dispatched after it. If time runs out mid-turn, remaining tool
calls receive explicit "not executed" results so the transcript stays valid.
Expiry of the overall agent deadline or caller cancellation is terminal and does not
start a diff-only fallback. If context recovery reaches the investigation cutoff while
time remains, Robin surfaces the original context error, allowing the existing complete
diff-only fallback. It does not resend an unchanged overfull agent request to finalize.

**Fallback.** If the model or provider rejects tool calling (for example OpenRouter's
"No endpoints found that support tool use", or Ollama's "does not support tools"), the
snapshot download fails, or the agent loop errors, Robin logs a warning and attempts a
single-shot diff review. The final status identifies a completed fallback and its reason;
a failed status reports the failure. The fallback sends the complete filtered diff only
if it fits `max-diff-size` and, when enabled, the estimated request budget; a larger diff or
request fails before dispatch. Provider or output
failures can still prevent a review. Robin downloads the snapshot before it can learn
that the endpoint rejects tools. Explicit `off` avoids that work. `/summary` stays
single-shot and uses `max-diff-size`.

Explicit `finish_reason=length` is an exception: the output is incomplete, even if it
contains text or tool calls. Robin discards that partial output and fails the review
without retrying the same request or starting a single-shot fallback. The error includes
available token counts (including reasoning tokens when returned); these counts do not
establish which limit caused the truncation. Check the model/provider's output and
reasoning generation limits and reduce the review scope. If the input is too large,
split the change into smaller logically complete PRs, keeping related implementation
and tests together, or select a model/provider with larger effective context capacity.
After adjusting the cause, comment `/robin` to try again. Missing finish metadata remains compatible.
When the error adds "Reasoning used the whole output budget", the model spent every output token
on reasoning and produced no answer text. Raise `max-output-tokens` or lower `reasoning-effort`.
Large generated or minified files in the diff make this more likely (exclude them with
`skip-paths`), as do a stale or unrelated `review-instructions` input in the caller workflow, a low
`max-output-tokens`, and a high `reasoning-effort`. Robin does not retry with lower effort, because
that would silently change a setting you chose.
If a compaction summary fails or does not shrink the history enough, Robin keeps the
previous notes and unsummarized messages, apart from already-consumed tool results safely
elided in step 1. Proactive cleanup can continue the review; reactive recovery stops if it
cannot meet the smaller target.

Agent mode can make more requests and consume more tokens than a single-shot review.
The reusable workflow's job timeout is 45 minutes. Lower `agent-max-turns` to limit
investigation turns, or set explicit `agent-mode: off` for diff-only reviews. Turn, tool-call
and compaction statistics describe the investigation; they are not total request counts,
cost analytics, a whole-run token ceiling or a measure of review quality. Retries,
compaction and a fallback can add requests beyond the reported investigation turns.

## Account queue (optional)

This is for people who run Robin in many repositories and have several LLM accounts. You
write a small HTTPS service that picks the account for one review at a time. Robin asks it
for a base URL, model and key at the start, and reports how the lease ended. Robin ships no
such service; this section is the protocol (version 1) for building one.

Without the setting, nothing changes. When the service gives nothing, Robin uses its own
`llm-api-key`, `llm-base-url` and `model`, so those stay required.

### Turning it on

With the standard reusable workflow, set a repository or organization variable named
`ROBIN_QUEUE_URL` (**Settings -> Secrets and variables -> Actions -> Variables**). The caller
file needs no change. The `llm-queue-url` input wins over the variable:

```yaml
with:
  llm-queue-url: https://queue.example.com/robin
```

The input works on its own. A direct action step does not read the variable, so pass it
there, for example `llm-queue-url: ${{ vars.ROBIN_QUEUE_URL }}`.

The address must be `https`, with no user info and no `?` or `#`. It may have a path, such
as `/robin`. Robin refuses any other address, logs why and uses its own inputs.

The `llm-api-key` input is also the signing key, so your service must know its value. With no
`llm-api-key`, Robin asks nothing and logs one line that says so.

### Requests and signature

Robin sends two kinds of `POST` with a JSON body: `<address>/v1/lease` and
`<address>/v1/release`. Trailing slashes on the address are dropped. Each request has these
headers:

| Header | Value |
| --- | --- |
| `content-type` | `application/json` |
| `x-robin-timestamp` | Unix time in seconds |
| `x-robin-signature` | `v1=` followed by the hex HMAC-SHA256 of `<timestamp>\nPOST\n<path>\n<raw body>` |

The HMAC key is the `llm-api-key` value as UTF-8, without any spaces or line breaks around it.
`<path>` is the path of the full request URL, including any path in your address. `\n` is one
newline byte, and nothing follows the body. A retry gets a new timestamp and signature.

Example with the key `fixture-signing-key` and the address
`https://queue.example.com/robin`:

```bash
BODY='{"version":1,"repository":"owner/repo","pr_number":12,"run_id":"123","run_attempt":"1","command":"review","robin_version":"2.14.0","exclude":[]}'
printf '%s\nPOST\n%s\n%s' 1700000000 /robin/v1/lease "$BODY" \
  | openssl dgst -sha256 -hmac 'fixture-signing-key'
```

The result is `fb96b586ebeaf8d1874dfc2263cf743367f9e20e756cb8d6eb5761cc19dd42d1`, so the
header is `x-robin-signature: v1=fb96b586ebeaf8d1874dfc2263cf743367f9e20e756cb8d6eb5761cc19dd42d1`.

Your service should compute the signature over the bytes it received, compare it in constant
time and reject old timestamps.

### Lease

`POST <address>/v1/lease`:

```json
{"version":1,"repository":"owner/repo","pr_number":12,"run_id":"123","run_attempt":"1","command":"review","robin_version":"2.14.0","exclude":[]}
```

| Field | Meaning |
| --- | --- |
| `version` | Protocol version, `1` |
| `repository` | `owner/name` of the repository under review |
| `pr_number` | Pull request number (a number) |
| `run_id`, `run_attempt` | GitHub Actions run ID and attempt (strings) |
| `command` | `review` or `summary` |
| `robin_version` | The running Robin version, or `unknown` |
| `exclude` | Lease ids this run gave back as `refused`, in order. Do not lease those again to this run |

To grant a lease, answer `200`:

```json
{"lease_id":"0b6f6c1e-3f5a-4d0e-9a57-2c1f4b8e7d31","account":"account-a","base_url":"https://llm.example.com/v1","model":"model-a","api_key":"leased-key","expires_at":"2027-01-01T12:00:00Z","reasoning_effort":"high"}
```

| Field | Must be |
| --- | --- |
| `lease_id` | A UUID that is not in `exclude` |
| `account` | 1 to 128 characters, no control characters. A name for your records and the run log |
| `base_url` | An `https` URL with no user info, in printable ASCII without spaces |
| `model` | 1 to 256 characters, not blank, no control characters |
| `api_key` | Printable ASCII without spaces, not empty |
| `expires_at` | A date and time, for example ISO 8601. Robin checks that it parses and does not use it |
| `reasoning_effort` | Optional. Up to 64 characters, no control characters. Used instead of the configured [`reasoning-effort`](#reasoning-effort-provider-dependent) while this lease runs, with the same values and the same handling of a level the provider rejects. Missing or empty keeps the configured effort |

`base_url`, `api_key` and `model` replace `llm-base-url`, `llm-api-key` and `model` for the
whole review. Robin treats them like the inputs, including provider detection from the base
URL. Apart from an optional `reasoning_effort`, all other settings stay.

The run log shows the account name, the model and any leased effort, and it can show the
leased base URL. The pull request comment shows the model. None of these are masked. GitHub
also prints the inputs of an action in the run log, so expect the address of your service to
be visible there.

| Answer | What Robin does |
| --- | --- |
| `200` with every field valid | Runs the review on the lease |
| `204` (nothing free) | Uses its own inputs |
| A `5xx` or a network error | Retries once, immediately; if that fails too, uses its own inputs |
| No complete answer in time | Uses its own inputs, without a retry |
| Anything else, including a redirect or a `200` that does not match the table above | Uses its own inputs. No release follows |

Each time Robin falls back to its own inputs, it logs one line that says why. Asking takes at
most 10 seconds in all, counting both tries and reading the body. A retry repeats the same
`run_id`, `run_attempt` and `exclude`, so answer it with the lease you already gave.

### Release

`POST <address>/v1/release`:

```json
{"version":1,"lease_id":"0b6f6c1e-3f5a-4d0e-9a57-2c1f4b8e7d31","outcome":"completed","http_status":null,"usage":{"requests":9,"input_tokens":200000,"cached_input_tokens":149000,"output_tokens":54000,"duration_ms":180000}}
```

| Field | Meaning |
| --- | --- |
| `version` | Protocol version, `1` |
| `lease_id` | The lease that ended |
| `outcome` | `completed`, `failed`, `cancelled` or `refused` (below) |
| `http_status` | With `refused`, the status that refused the account. With `failed`, the provider's HTTP status when there is one. Otherwise `null` |
| `usage.requests` | LLM request attempts on this lease; `0` when none was sent |
| `usage.input_tokens`, `usage.cached_input_tokens`, `usage.output_tokens` | Sums of what the provider reported for those attempts. A request the provider refused with a 4xx status, a 429 included, counts as 0 tokens, so all three are `0` when no request was sent or every one was refused. A count is `null` only when a request may have used tokens without reporting them: a timeout, a broken stream, a 5xx, a network error, an aborted request, or an answer without that count. A sum is never partial. `input_tokens` is all input, cache reads and cache writes included, and `cached_input_tokens` is a part of it |
| `usage.duration_ms` | Time since Robin received the lease |

| Outcome | When |
| --- | --- |
| `completed` | The run got to its end. A `fail-on-high` failure is still `completed` |
| `failed` | The run stopped on an error, from the provider, GitHub or Robin |
| `cancelled` | The job was cancelled |
| `refused` | The leased account refused the call (below) |

Any `2xx` answer accepts the report, and Robin ignores the body. It sends one `POST`, without
a retry, and waits at most 5 seconds. A failed report logs a warning and never changes the
result of the review.

### When Robin asks and reports

Robin asks only when it is about to call the model: after every decision to skip, and right
before it builds the LLM client. It also does not ask when the filtered diff is already too
large for its cap (`max-diff-size`, or `agent-max-diff-size` in agent mode).

Robin reports once per lease: at the end of the run, on an error, when the account is refused,
and when the job is cancelled. Some leases get no report, so let leases expire:

- The runner is lost or the process is killed before the report is sent.
- The job is cancelled while Robin is asking. Robin waits at most 3 seconds for the answer,
  and a lease granted after that is not reported.
- Your service granted a lease, but Robin did not receive a valid answer (a lost or late
  answer, or one that does not match).

### Refused accounts

A leased account counts as refused when it answers `401`, `402` or `403`, or a `400` whose text
says that the credit balance is too low or that you reached your API usage limits, as Claude does.
Robin stops that call at once. It also counts as refused when a call ends on a `429`:

- after 2 minutes of `429` answers in a row, counted across the review's calls (waits follow the
  [rate-limit schedule](#review-timing), cut off at that limit);
- after Robin's short retries, when the `429` names a used-up quota such as
  `insufficient_quota` or `credit_balance_exhausted`;
- or when Robin's attempts run out first.

Robin then reports `refused`, asks once more with that lease in `exclude`, and starts the
review again on the new lease, or on its own inputs when nothing is free. It moves at most
once per run. A refusal of the second lease is reported as `refused` too and ends the run as
an ordinary provider error. Without a lease, rate limits and errors behave as before.

### Safety

- The service decides where your diff, and in agent mode your repository files, are sent.
  Use only a service you control or trust.
- `llm-api-key` signs the requests and is never sent to the service.
- Both the service address and the leased `base_url` must be `https` without user info.
- Redirects are not followed on the two calls to the service. Model requests behave as they
  do without a queue.
- Robin masks the received key with `core.setSecret` before doing anything else with it, and
  strips it from usage reports. No log line or comment shows a key or a signature.

## LLM usage reports

Robin records metadata at each physical SDK dispatch, below its outer and
request-compatibility retry loops. The ledger retains preceding work when an empty
response, truncation, compaction failure, parsing/posting error or diff-only fallback
ends or changes the review. `/summary` has its own phase. Accounting does not change
request parameters, effort, output limits, retries, character caps or the verdict.
It does not request extra usage chunks from providers that omit them.
With a lease from the [account queue](#account-queue-optional), `requested_model` names the
leased model and the received key is stripped like the configured ones.

### Outputs and retention

| Surface | Contents and lifetime |
| --- | --- |
| Actions job summary | Concise branded totals/coverage and escaped aggregate JSON in a details block |
| `usage-report` action output | Model-free compact aggregate JSON, also mapped through the reusable job to `workflow_call.outputs.usage-report` |
| `usage-report-path` action output | Full sanitized JSON ledger in a uniquely owned runner-temp file; available to later steps in the **same job** |

Use `needs.<review-job>.outputs.usage-report` in a dependent caller job. The reusable
workflow does **not** forward its local file path or upload an artifact. To retain
individual attempts, use the direct action in a job you control, give its step an
`id`, and consume `steps.<id>.outputs.usage-report-path` in a later step. You own
optional upload, access and retention. Runner/OS temp cleanup controls the local
file's lifetime; it is not a durable download.

The `usage-report` output sets `requested_model` to `null` and `model_groups` to
`[]`, and adds the removed groups to `model_groups_omitted`. It preserves the other
schema version 1 fields, including counts, coverage and correlation. Model labels
often come from `LLM_MODEL` secrets; repeating them can cause GitHub to suppress
the entire job output. The summary and local file retain sanitized model metadata.
GitHub can still suppress an output that matches another secret; see
[GitHub's job output rules](https://docs.github.com/en/actions/writing-workflows/workflow-syntax-for-github-actions#jobsjob_idoutputs).

Robin attempts each sink independently on handled completion/failure. A reporting
failure produces a fixed warning and does not fail the review. Failed-job outputs
may be unavailable; the summary also contains the compact JSON. Abrupt termination,
the existing signal-exit path, OOM and runner loss can prevent any final report.
No report guarantees consumption visibility for an interrupted in-flight request.

### Schema version 1 and coverage

The aggregate contains invocation UUID, repository/PR, head SHA and provenance,
command, Actions run ID/attempt, state, requested model/effort, provider class,
logical-call and physical-attempt counts, outcomes/triggers, per-phase counts and
metrics, model groups, and agent activity when a completed agent review supplies it.
The full file adds `ledger`, one record per physical attempt, with logical-call ID,
phase and optional agent/compaction ordinals, outer/compatibility attempt ordinals,
retry trigger, compatibility adjustment, streaming state, sent model/effort/output
limit, reported model, finish/outcome and numeric observations. Metadata-only phase
context never goes to the provider.

`state` describes the handled action outcome when Robin writes the report:

| Value | Meaning |
| --- | --- |
| `skipped` | Robin created a ledger, then returned before model work, for example because no eligible changes remained or the bot policy skipped the review |
| `completed` | The review or summary path finished without a caught failure or a `fail-on-high` failure |
| `failed` | Preparation, provider, parsing or posting failed, or `fail-on-high` failed the check after a completed review |

Use each ledger entry's `outcome` for the provider attempt result. A failed action
can retain successful requests and their usage. A skipped report has zero attempts;
a preflight failure can also have zero attempts with `state: failed`. Events that
return before ledger creation, such as an unmatched trigger, publish no usage report.

`metrics` contains `prompt_tokens`, `completion_tokens`, `total_tokens`,
`cached_input_tokens`, `cache_write_input_tokens` and `reasoning_tokens`. Each metric has:

| Field | Meaning |
| --- | --- |
| `observed_sum` | Sum of known safe nonnegative integers, or `null` with no observations or arithmetic overflow |
| `observed_attempts` / `final_attempts` | Attempts with a numeric observation / a final, nonconflicting observation |
| `unknown_attempts` / `nonfinal_attempts` | Attempts missing that metric / attempts with observations that cannot establish final counts |
| `complete` / `overflow` | Whether all dispatched attempts have final counts and collector coverage is intact / safe integer addition overflowed |

An explicit reported zero is valid. Missing usage, timeouts and failed requests do
not mean zero tokens. A zero-dispatch failure has no known token sum and zero
unknown dispatched attempts. Prompt, completion and reported total sum independently;
Robin does not invent absent totals or reconcile provider inconsistencies. Cached
input, cache writes and reasoning are breakdowns (subsets of prompt and completion in
OpenAI's contract); Robin never adds them again. Claude reports uncached input, cache reads
and cache writes apart; for Claude, Robin adds them up in `prompt_tokens`, shows reads as
`cached_input_tokens` and writes as `cache_write_input_tokens`. OpenAI reports cache writes for
GPT-6 as a part of all input. Most other providers do not
report cache writes, so that metric stays unknown there. Compatible providers may define these
fields differently. Totals do not establish dollars, OpenCode Go plan percentages,
account-level attribution or review quality, and enforce no token budget.

For cumulative stream usage, Robin keeps the latest valid value **per metric** and
counts it once. Earlier-only fields, decreasing counters and interrupted streams
retain observations with incomplete coverage. A reported model change sets
`model_conflict`. No response model means `null`; Robin does not substitute the
requested model. Requested effort and the actual sent field/value/state remain
separate, including `off`, `unset`, `not-sent` and `removed-by-compatibility`.
`collector_incomplete` marks an observation failure. Compact JSON stays within
64 KiB UTF-8 by omitting only model-group details with `model_groups_omitted` set to
the omitted count; all counts/metrics and the full local ledger remain intact.

PR events supply an `event` head snapshot. Comment-triggered runs reuse fetched PR
metadata or try a best-effort read and label the head `observed`. Unknown stays
`null`; the Actions checkout SHA is not a substitute for the PR head. This is
correlation, not proof that the diff and head were acquired atomically.

The report copies allowlisted metadata and safe numeric fields. It excludes prompt,
source, tool arguments/results, private reasoning, credential values and raw request,
response and error bodies. Model/effort identifiers have a bounded grammar and known
configured credentials are suppressed. Treat provider-supplied identifiers as
untrusted metadata; this does not audit existing SDK/debug/error logs. Only usage
already exposed by the SDK (including a preserved `error.usage` envelope) is visible;
usage discarded by SDK error parsing remains unknown.

An omitted API key uses the public `ollama` placeholder on the wire without
suppressing model names containing that word. Explicitly supplied keys, including
`ollama` and short credentials, still suppress matching identifiers in the report.

## Review timing

Measure the review job and its Robin step separately in GitHub Actions:

| Measurement | Calculation | What it includes |
| --- | --- | --- |
| Queue/start delay | Job start minus run creation | Time before this job starts, including any prerequisite jobs |
| Job duration | Job completion minus job start | Runner setup, action download, Robin and cleanup |
| Robin step duration | Robin step completion minus step start | Diff/snapshot preparation, model requests, retries and posting |
| Observed LLM request interval | Response or failure log timestamp minus the corresponding `LLM attempt` timestamp | Request wait, including any parameter fallback inside that attempt; not pure model inference time |

A successful job can skip a review or handle `/help`. Confirm `Posted review #…`
and the linked PR review before counting it as a completed review. Track failed,
cancelled, skipped and still-running jobs separately.

Agent mode can make many model requests before producing a review. At its turn limit or
investigation cutoff, Robin asks for a final answer without tools while time remains.
Overall agent deadline expiry and caller cancellation stop the run without fallback. Other eligible failures
can start a single-shot fallback, whose requests have their own timeout and retries.
Snapshot preparation, fallback and posting also take time, so the agent deadline does
not cap total job duration; the workflow job timeout still applies. Look for `Agent turn`, fallback warnings,
`LLM attempt` and `Retrying LLM request` in the log.

A native provider rate limit (HTTP 429) usually means a short capacity burst, so it gets its
own bounded schedule: up to six total attempts, waiting 5, 10, 20, 40 and then 60 seconds.
A provider `Retry-After` header (seconds or an HTTP-date) can only lengthen a wait: the
client waits for whichever is longer, the scheduled delay or the clamped hint, and never
more than 60 seconds. A 429 whose provider `code` or `type` names a permanent condition
(`insufficient_quota`, `billing_hard_limit_reached`, `billing_not_active`, or one of OpenAI's codes for
[used-up credit or a spend limit](https://developers.openai.com/api/docs/guides/error-codes), such as
`credit_balance_exhausted`), or whose `error.details.error_code` is Anthropic's
`enforced_spend_limit_reached` ([monthly spend cap](https://platform.claude.com/docs/en/api/rate-limits)),
is not a capacity burst and keeps the ordinary schedule below, so a quota problem surfaces in seconds instead
of after the full backoff. OpenRouter’s free daily quota (`free-models-per-day`) also keeps
the ordinary schedule; its per-minute free limit keeps the rate-limit schedule. Other
retriable failures keep the existing attempt count and linear waits (three attempts for a
fixed model, five for OpenRouter routers). In agent mode every wait is cancellable through
the agent deadline; single-shot and `/summary` requests have no request deadline, so only
the workflow job timeout bounds their waits. SDK-internal retries stay disabled so the two retry
loops are never multiplied.

To compare providers, match repository, review mode, diff size, Robin revision and
retry behavior, and check that requests started after the provider change. Masked
base URLs and model IDs cannot prove which endpoint or model served a request.
Secret-write receipts establish intended configuration at that time; keep that
attribution separate from direct runtime evidence. A few unmatched jobs cannot
establish a provider speedup.

## Usage patterns

### Advisor mode (never block the PR)

Useful when Robin is an assistant and humans own merge decisions. The standard workflow
already works this way: it posts every review as a comment. Set the input to state it
explicitly, or set it to `true` to submit high findings as a "Request changes" review:

```yaml
jobs:
  review:
    uses: antongulin/robin/.github/workflows/review.yml@main
    with:
      request-changes: false   # boolean; false is also the result when this line is omitted
    secrets:
      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}
      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}
      LLM_MODEL: ${{ secrets.LLM_MODEL }}
```

A direct action step requests changes by default. For advisor mode there, set the input to
`"false"`, or leave it empty and set the repo config:

```yaml
# .github/robin.yml (direct action steps only)
request-changes: false
```

### Review every push (opt-in)

The shipped template reviews once when the PR opens (and on `/review`). To also review
every push to a PR, add `synchronize` to the trigger and set `review-on-synchronize: true`:

```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
  issue_comment:
    types: [created]

jobs:
  review:
    uses: antongulin/robin/.github/workflows/review.yml@main
    with:
      review-on-synchronize: true
    secrets:
      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}
      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}
      LLM_MODEL: ${{ secrets.LLM_MODEL }}
```

### Manual review only

Useful for public repos with many forks (controls when the LLM runs):

```yaml
on:
  issue_comment:
    types: [created]

jobs:
  review:
    uses: antongulin/robin/.github/workflows/review.yml@main
    secrets:
      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}
      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}
      LLM_MODEL: ${{ secrets.LLM_MODEL }}
```

### Direct action (full control in one file)

```yaml
jobs:
  review:
    if: |
      github.event_name == 'pull_request' ||
      (
        github.event_name == 'issue_comment' &&
        github.event.issue.pull_request &&
        contains(fromJSON('["OWNER", "MEMBER", "COLLABORATOR"]'), github.event.comment.author_association) &&
        (
          startsWith(github.event.comment.body, '/review') ||
          startsWith(github.event.comment.body, '/robin') ||
          startsWith(github.event.comment.body, '/summary') ||
          startsWith(github.event.comment.body, '/help')
        )
      )
    runs-on: ubuntu-latest
    timeout-minutes: 45
    steps:
      - uses: antongulin/robin@main
        with:
          github-token: ${{ secrets.GITHUB_TOKEN }}
          llm-api-key: ${{ secrets.LLM_API_KEY }}
          llm-base-url: ${{ secrets.LLM_BASE_URL }}
          model: ${{ secrets.LLM_MODEL }}
          max-comments: "10"
```

### Strict mode (fail on high severity)

```yaml
jobs:
  review:
    uses: antongulin/robin/.github/workflows/review.yml@main
    with:
      fail-on-high: true
    secrets:
      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}
      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}
      LLM_MODEL: ${{ secrets.LLM_MODEL }}
```

### LLM timeout and wait logging

If you raise `llm-timeout-ms` above 10 minutes, also raise the job `timeout-minutes`.

`llm-timeout-ms` bounds the wait for the provider's response to start. While an attempt is in
flight, Robin logs `LLM attempt N/M: still waiting for provider (S s elapsed)` every 60 seconds.
When an attempt ends by timeout, it logs one line before the usual failure and retry lines:
`LLM attempt N/M timed out after S s with no response from the provider.` when `llm-timeout-ms`
was reached before the response started, or `LLM attempt N/M timed out after S s: the provider
started a response, then stopped sending data.` when the provider stopped mid-response. A response
that starts and then stops sending data ends when the HTTP connection has been idle for 5 minutes
or `llm-timeout-ms` plus 1 second, whichever is longer (about 10 minutes with the default). For Claude
on Anthropic's address it is always 5 minutes.

### Provider notes

Every provider uses the OpenAI chat-completions wire format, except Anthropic and OpenAI's GPT-6 and
later. Robin normalizes the base URL (trailing slash, a pasted `/chat/completions`, `/responses` or
`/messages` suffix, a missing `/v1` on the OpenAI and Anthropic hosts) and adjusts the request shape
for the hosts below. Self-hosted and proxy URLs are passed through unchanged.

| Provider | `LLM_BASE_URL` | Notes |
| --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | `reasoning-effort` is sent as OpenAI-native `reasoning_effort`. Reasoning models (`o1`, `o3`, `o4-mini`, `gpt-5*`, `codex-*`) are sent without `temperature` and with `max_completion_tokens` instead of `max_tokens`, because they reject both. GPT-6 and later use the Responses API; see [GPT-6 through the Responses API](#gpt-6-through-the-responses-api) |
| Anthropic (Claude) | `https://api.anthropic.com/v1` | Uses Anthropic's own [Messages API](https://platform.claude.com/docs/en/api/messages) with your regular Anthropic API key (`LLM_API_KEY`). `https://api.anthropic.com` without `/v1` is accepted. See [Claude through the Messages API](#claude-through-the-messages-api) |
| OpenRouter | `https://openrouter.ai/api/v1` | `reasoning-effort` uses the OpenRouter `reasoning: { effort, exclude }` object; router models get stall detection and provider fallbacks |
| OpenCode Go | `https://opencode.ai/zen/go/v1` | Keep your existing `LLM_API_KEY` and provider settings; Robin supplies the required User-Agent and one UUID `x-opencode-session` per client run, reusing it across retries and turns. This is automatic only for the official Go endpoint. Configured effort uses top-level `reasoning_effort`; rejections surface without dropping it. See [OpenCode Go](https://opencode.ai/docs/go/#where-can-i-use-it) |
| OpenCode (pay-as-you-go) | `https://opencode.ai/zen/v1` | Configured effort uses top-level `reasoning_effort`; a rejected effort falls back once without it |
| Mistral | `https://api.mistral.ai/v1` | Configured reasoning effort uses top-level `reasoning_effort`. Rejected values fall back once without it. For example, `deepseek-v4-1-flash-1017` accepted `none`, `low`, `high`, `xhigh`, and `max`, but rejected `medium` on 2026-11-22. Text parts supply the reply; thinking parts are never published. Tool-calling turns may receive no reasoning. |
| Anything else (Groq, Ollama, vLLM, gateways) | provider URL | Default request shape; unsupported parameters are recovered as described below |

### Claude through the Messages API

With `LLM_BASE_URL` set to `https://api.anthropic.com/v1`, Robin uses Anthropic's official SDK and
Messages API. Any other address, including a proxy or another Anthropic host, keeps the
chat-completions format.

- **Caching.** Agent mode marks the tools, system prompt, diff and growing conversation for Anthropic's
  [prompt cache](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) (five-minute
  lifetime, renewed by each turn). Later turns read the earlier input from the cache at a lower price.
  Writing to the cache costs more than plain input, so a single-shot review and `/summary`, which send
  their input once, do not use it. When Robin trims old tool results, the next turn writes the
  conversation from the first changed message again. After a compaction it writes everything but the
  tools and system prompt again.
- **Effort.** `reasoning-effort` is sent as `output_config.effort`. Claude knows `low`, `medium`, `high`,
  `xhigh` and `max`, and not every model accepts every level. A rejected value falls back once to the
  model's default, with a warning in the log and the status comment. Unset sends nothing.
- **Output.** The API requires an output limit. Robin sends `max-output-tokens` when it is set. Otherwise
  it sends the cap derived from `estimated-request-token-budget` (32000 at most) or, without a budget,
  64000. Thinking counts toward it. `llm-temperature` and JSON response mode have no effect: the API
  rejects sampling parameters, and the review relies on the prompt and the fallback parser.
- **Refusals.** When Claude declines a request, Robin reports
  `The model refused this request (stop_reason=refusal, …)` and does not retry that request. In agent
  mode the usual diff-only fallback still runs.
- **Time limits.** Replies are streamed. `llm-timeout-ms` bounds the wait for the response to start, and a
  response that sends no data for 5 minutes ends the attempt.

### GPT-6 through the Responses API

OpenAI's models from GPT-6 on refuse function tools together with reasoning in Chat Completions, and
agent mode needs both. With `LLM_BASE_URL` set to `https://api.openai.com/v1` (or a regional host such
as `https://eu.api.openai.com/v1`) and a model named `gpt-6…` or later, Robin uses the
[Responses API](https://developers.openai.com/api/docs/guides/migrate-to-responses). Older OpenAI models
and every other address, including a proxy that serves the same model, keep the chat-completions format.

- **No stored responses.** Every request sends `store: false`, so OpenAI keeps no response for later use.
  Its [abuse monitoring logs](https://developers.openai.com/api/docs/guides/your-data) still apply, as they
  do to Chat Completions.
- **Reasoning.** OpenAI returns the model's reasoning encrypted, and Robin sends it back unchanged on the
  next turn, with the tool results behind it. When Robin trims or compacts the history, it leaves the
  earlier reasoning out, because OpenAI drops reasoning behind an edited history.
- **Caching.** In agent mode, OpenAI [caches](https://developers.openai.com/api/docs/guides/prompt-caching)
  the growing conversation by itself, and later turns read the earlier input at a lower price. Writing to
  the cache costs more than plain input, so a single-shot review and `/summary`, which send their input
  once, turn it off.
- **Effort.** `reasoning-effort` is sent as `reasoning.effort`. The levels depend on the model;
  `gpt-6.2-sol` takes `low`, `medium`, `high`, `xhigh` and `max`. A rejected value falls back once to the
  model's default, with a warning in the log and the status comment. Unset sends nothing.
- **Output.** `max-output-tokens` is sent as `max_output_tokens`, and reasoning counts toward it. Unset
  sends no limit. `llm-temperature` has no effect: these models reject it.
- **Refusals.** When the model declines a request or OpenAI filters the answer, Robin reports
  `The model refused this request (stop_reason=refusal…)` and does not retry that request. In agent mode
  the usual diff-only fallback still runs.
- **Time limits.** The reply arrives in one piece, so `llm-timeout-ms` (10 minutes by default) bounds each
  request. Raise it if a large review at `xhigh` or `max` runs into it.

### Models that reject request parameters

Newer models refuse parameters older ones accepted — OpenAI reasoning models return
`Unsupported value: 'temperature' does not support 0.1 with this model` and
`Unsupported parameter: 'max_tokens' … Use 'max_completion_tokens' instead`. When a
400/422 response names one of the optional parameters Robin sent (`temperature`,
`max_tokens`, `max_completion_tokens`, `response_format`), Robin logs a warning, adjusts
that one parameter (omits `temperature`, renames the token cap between
`max_tokens`/`max_completion_tokens`, or steps `response_format` down from `json_schema` to `json_object`
and then drops it), re-sends once, and keeps the adjusted shape for the rest of the run.
Each parameter is adjusted at most once per run (`response_format` gets its one extra
step down), so a provider that keeps rejecting surfaces its real error instead of looping.
The token cap is never silently dropped: Robin tries the other field name first, and if the
endpoint rejects both spellings it surfaces the provider error rather than running uncapped.
A genuine token-limit **value** error (for example below a provider's minimum) surfaces too,
instead of being mistaken for an unsupported field.
Known OpenAI reasoning families skip the round trip and start with the right shape.

Dropping `temperature` or `response_format` is safe: the model falls back to its own default
sampling, and the review parser already handles non-JSON output. Auth, rate-limit, server,
and unrelated validation errors do not trigger this path.

Some providers support only `tool_choice: "auto"` (Meta's Muse Ember is one). They reject
the agent's final request, which sends `tool_choice: "none"`, with a 400 or 422 that names
`tool_choice`. Others accept `"none"`, but answer 400 when the model calls a tool anyway (Groq:
`Tool choice is none, but model called a tool`). In both cases Robin logs a warning and sends
that request once more without `tools` and `tool_choice`, and keeps that shape for later
no-tools requests of the run, such as the final answer repair. If that request fails too, the
usual diff-only fallback runs. Turns that may call tools do not change. The input of the extra
request may not be read from the provider's cache.

### Models that require a fixed temperature

Robin samples at `0.1` so reviews stay near-deterministic. Some providers reject that and
accept only one value — Kimi models require `1`. Robin recovers automatically by
retrying without `temperature` (see above); set `llm-temperature` only when you want a
specific value sent rather than the model default:

```yaml
jobs:
  review:
    uses: antongulin/robin/.github/workflows/review.yml@main
    with:
      llm-temperature: "1"
    secrets:
      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}
      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}
      LLM_MODEL: ${{ secrets.LLM_MODEL }}
```

Accepted range is 0–2. Out-of-range or non-numeric values log a warning and fall back to
`0.1`. Raising temperature makes findings less repeatable, so change it only when the
provider requires it. Re-running the installer keeps this and every other setting in a
current `robin.yml`. See [Rerunning an installer](#rerunning-an-installer) for other cases.

### Reasoning effort (provider-dependent)

Some providers and models accept a reasoning-effort control. Robin sends none unless you
ask for one: when `reasoning-effort` is unset or whitespace everywhere, the request carries
no reasoning control and the provider/model default applies. Set a value to send it in the
provider's shape (below); set `off` to be explicit about sending nothing. On the official
OpenCode Go endpoint, Robin surfaces rejected efforts without dropping them. Other
providers use the compatibility fallback described below.

Set it per repository in `.github/robin.yml` — the normal location, because reasoning is
configuration, not a credential:

```yaml
# .github/robin.yml
reasoning-effort: high   # or low / medium / a provider-specific name, or off
```

The workflow input overrides the repo config when non-empty, so consumers can scope an
effort to a single caller:

```yaml
jobs:
  review:
    uses: antongulin/robin/.github/workflows/review.yml@main
    with:
      reasoning-effort: "high"
    secrets:
      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}
      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}
      LLM_MODEL: ${{ secrets.LLM_MODEL }}
```

Common values are `low`, `medium`, and `high`; exact names are provider-dependent (some
providers also use `minimal`, `xhigh`, or `max`). Robin forwards the trimmed value
unchanged. For OpenCode Go with `deepseek-v4.1-flash`, use:

```yaml
# .github/robin.yml
reasoning-effort: max
```

The request shape depends on `LLM_BASE_URL`:

- `api.openai.com`: OpenAI-native `reasoning_effort: "<value>"`, or `reasoning: { effort: "<value>" }` for
  GPT-6 and later.
- Official `https://api.mistral.ai/v1` endpoint (including normalized trailing slashes and
  `/chat/completions` suffixes): top-level `reasoning_effort: "<value>"`. Other paths on
  that host use the generic shape below.
- Official `https://opencode.ai/zen/go/v1` endpoint (including normalized trailing slashes
  and `/chat/completions` suffixes): top-level `reasoning_effort: "<value>"`, with no nested
  `reasoning` object. Robin retains any configured effort across retries. If Go rejects it,
  the error surfaces instead of retrying without effort. Other hosts, HTTP URLs,
  and nondefault ports use the generic shape below.
- OpenCode's pay-as-you-go endpoint `https://opencode.ai/zen/v1`: top-level
  `reasoning_effort: "<value>"` too. A rejected effort falls back once, as described below.
- Official `https://api.anthropic.com/v1` endpoint: Claude's own `output_config: { effort: "<value>" }`.
  Other Anthropic hosts and paths get nothing, because the OpenAI-compatible endpoint ignores it.
- Everything else: OpenRouter-style `reasoning: { effort: "<value>", exclude: true }` —
  Robin requests exclusion of hidden reasoning. Providers that expect a different native
  parameter reject it, and the fallback below then runs the review without reasoning controls.

If a provider supplies a string `reasoning_content`, Robin preserves it as private metadata
and replays it unchanged on that assistant's own message in later requests. This includes
streamed string deltas, retained compaction tails, the final request with tool choice
`none`, and the copy of a forced final answer that the repair request sends back. Robin
keeps this metadata out of summaries, progress updates, logs, and visible
reviews; only `content` supplies review text. When any provider returns `content` as an
array of parts, Robin uses the parts with type `text`, and only when the reply would
otherwise be empty; thinking parts are never published or kept. Provider errors can echo
the request, so Robin reports a failure category and HTTP status instead of the provider's
raw error text.
The native error remains available internally for retry, compatibility and context-limit
decisions. Empty-response diagnostics show known completion-reason labels, or `unknown`
if the provider sends an invalid value. Explicit low-level SDK debug logging can still
expose raw payloads.

For providers other than OpenCode Go, if a provider rejects the parameter itself as unknown
or unsupported, or clearly rejects the configured effort value (a 400/422 response such as `Unsupported parameter: reasoning`
or `reasoning effort must be one of low, medium, high`), Robin logs a warning and retries
that completion once without the reasoning control. It then keeps running without a
reasoning override for the rest of the run. When the retry succeeds, the review completes
normally. If you set the value yourself (input or `.github/robin.yml`), the final status
comment also keeps a visible warning telling you to update `reasoning-effort`. With no value
configured, no reasoning control is sent in the first place, so this fallback only ever runs
for a value you configured. Mistral error formats are recognized for this fallback only on the official
`https://api.mistral.ai/v1` endpoint.

Auth, rate-limit, server, timeout, and unrelated validation errors do not trigger this
fallback. The retry omits the optional reasoning override; it does not guess a different
provider-specific effort value.

## Custom review identity

This is optional. With no `ROBIN_TOKEN` mapping, existing reusable-workflow callers
keep `github.token` and the `github-actions[bot]` identity. An empty secret also uses
that default. A nonempty but invalid or expired token causes an API error; Robin does
not switch identities after an authentication failure. No new secret is required for
the default setup, and the installers do not enable custom identity for you.

### GitHub App: create and use the token in one job

Install your GitHub App on the repository with **Contents: read**, **Pull requests:
write**, and **Actions: read**. Store its **Client ID** (shown in the App settings)
as the `ROBIN_APP_CLIENT_ID` repository variable and its private key as the `ROBIN_APP_PRIVATE_KEY` repository secret. Keep your three
existing LLM secrets. Use the direct action so token creation and the review share
one job.

[GitHub recommends Client ID](https://github.blog/changelog/2024-05-01-github-apps-can-now-use-the-client-id-to-fetch-installation-tokens/) for new setups. The token action at `@v2` still names
its input `app-id`; pass the Client ID as that input's value. Existing numeric App ID
configurations remain supported and do not need to change.

```yaml
name: Robin
on:
  pull_request:
    types: [opened, reopened, ready_for_review]
  issue_comment:
    types: [created]

permissions:
  contents: read

jobs:
  review:
    if: >-
      github.event_name == 'pull_request' ||
      (github.event.issue.pull_request &&
       contains(fromJSON('["OWNER", "MEMBER", "COLLABORATOR"]'), github.event.comment.author_association) &&
       (startsWith(github.event.comment.body, '/robin') ||
        startsWith(github.event.comment.body, '/review') ||
        startsWith(github.event.comment.body, '/summary') ||
        startsWith(github.event.comment.body, '/help')))
    runs-on: ubuntu-latest
    timeout-minutes: 45
    concurrency:
      group: robin-${{ github.event.pull_request.number || github.event.issue.number }}-${{ github.workflow }}
      cancel-in-progress: true
    steps:
      - uses: actions/create-github-app-token@v2
        id: app-token
        with:
          app-id: ${{ vars.ROBIN_APP_CLIENT_ID }}
          private-key: ${{ secrets.ROBIN_APP_PRIVATE_KEY }}
          permission-contents: read
          permission-pull-requests: write
          permission-actions: read
      - uses: antongulin/robin@v2
        with:
          github-token: ${{ steps.app-token.outputs.token }}
          llm-api-key: ${{ secrets.LLM_API_KEY }}
          llm-base-url: ${{ secrets.LLM_BASE_URL }}
          model: ${{ secrets.LLM_MODEL }}
```

The token stays in the job and the token action revokes it during cleanup. Do not pass
it through `needs.<job>.outputs`: GitHub omits secret-containing job outputs, and the
token action revokes tokens when their creation job ends. See the
[token action documentation](https://github.com/actions/create-github-app-token/tree/v2#how-it-works)
and [GitHub job-output rules](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idoutputs).

GitHub withholds repository secrets from fork PR workflows. This setup does not change
that rule. For a fork PR, use the existing maintainer `/robin` command path after
inspection; do not switch to `pull_request_target`.

### Reusable workflow: supply a token secret

Store a fine-grained PAT with the same repository permissions as `ROBIN_TOKEN`, then
add one mapping to your existing caller. Keep its current inputs and triggers:

```yaml
jobs:
  review:
    uses: antongulin/robin/.github/workflows/review.yml@main
    secrets:
      ROBIN_TOKEN: ${{ secrets.ROBIN_TOKEN }}
      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}
      LLM_BASE_URL: ${{ secrets.LLM_BASE_URL }}
      LLM_MODEL: ${{ secrets.LLM_MODEL }}
```

Use a workflow revision that declares `ROBIN_TOKEN`; older pinned releases reject
unknown secrets. Passing `secrets: inherit` also makes a repository's `ROBIN_TOKEN`
available to this workflow. Remove the explicit mapping (or the inherited secret)
to return to the default identity.

A PAT posts as its owner. GitHub disallows approving or requesting changes on your
own PR. Robin also only dismisses stale blocking reviews from bot accounts, so a
PAT-authored blocking review may need manual dismissal after a clean rerun. Prefer
a GitHub App for automated reviews. For PAT advisor mode in the standard workflow, keep
`request-changes` unset or `false` under `with:`; on a direct action step, set the input to
`"false"` or set `request-changes: false` in `.github/robin.yml`.
Changing identity does not change the LLM provider, review triggers, or command permissions.

### Rerunning an installer

Both installers preserve the workflow files when a modern Robin workflow contains
`ROBIN_TOKEN`, an explicit `github-token`, an App-token step, or `secrets: inherit`.
They skip workflow regeneration and archiving, including `ROBIN_REF` overrides, so
token steps, secret aliases, triggers, and job dependencies survive. The companion
skill update still runs unless `ROBIN_SKILL=0`. Update refs and settings in these
workflows yourself.

A `robin.yml` that calls `antongulin/robin/.github/workflows/review.yml` on a ref other
than `v0` is kept too: triggers, secret and variable names, `with:` settings, other jobs,
comments and line endings. The installer edits only two things in it:

- **Ref:** with `ROBIN_REF` set, every such call in the file moves to that ref.
- **Permissions:** Robin needs `actions: read`, `contents: read` and
  `pull-requests: write`. A missing line is added to the job's own `permissions:` block, or
  to the workflow's block when the job has none. Without any block, Robin's job gets one.
  A line added to the workflow's block also applies to other jobs that have no block of
  their own. `write-all` stays. The installer does not edit `read-all`, an empty block, a
  one-line `{ ... }` map that lacks something, or a value that is too low. It prints the
  lines you need to set instead.

Before an edit, the previous version is copied to `.github/robin-workflow-archive/`.

| Found in `.github/workflows/` | Result |
| --- | --- |
| `robin.yml` calls Robin | It is kept. Other Robin workflows are archived |
| No `robin.yml`, one file under another name calls Robin | Its content becomes `robin.yml`, with the same two edits. The original and any legacy Robin workflows are archived |
| No `robin.yml`, two or more files call Robin | All are archived and the starter workflow is written |
| `robin.yml` uses `@v0` or the action directly, and another file calls Robin | Both are archived and the starter workflow is written. A job-level `with:` block of a `review.yml@v0` caller in `robin.yml` is carried over. Copy other settings back from the archive |
| Only Universal Code Reviewer, `@v0` or direct action workflows | They are archived and the starter workflow is written. A job-level `with:` block of a single `review.yml@v0` caller is carried over |
| `robin.yml` is not a Robin workflow | The installer stops and changes nothing |

## Review flow

1. PR opened, reopened, or marked ready for review → automatic review.
2. Status comment appears, then updates when done.
3. Author pushes fixes → no automatic re-review (by default).
4. Maintainer comments `/robin` or `/review` for another pass.

The action fetches diffs and, in agent mode, a read-only tarball of the PR head through the GitHub API. `actions/checkout` is not required unless other steps need local files.

## Model robustness

Robin is built to give good reviews even when the LLM is a weak, free, or
randomly-routed model (e.g. OpenRouter's free tier). The prompt and parser do the
heavy lifting so the model doesn't have to. If you change `src/prompts/`, keep these
constraints in mind — they are why reviews stay usable across models:

- **Line-numbered diff.** The diff sent to the model is annotated with real new-file
  line numbers (`src/diff-annotate.ts`), and the prompt tells the model to copy those
  exact numbers. Weak models are bad at counting lines; handing them the numbers keeps
  inline comments anchored to the right place instead of drifting or being dropped.
- **Few-shot severity calibration.** The prompt includes worked HIGH/MEDIUM/LOW/
  SUGGESTION examples plus an explicit rule: *impact ≠ confidence; never inflate
  severity*. Without calibration, weak models flag everything as HIGH. The examples
  pin the scale.
- **`confidence` field.** Each finding carries `high|medium|low` confidence separate
  from severity. The parser ignores invalid values, and the Robin skill uses confidence
  to decide how hard to verify a finding before acting on it. Severity orders effort;
  confidence gates trust.
- **"You only see the diff" guard.** The single-shot prompt reminds the model it sees
  changed lines only, not the whole file — so it doesn't invent bugs about code it can't
  see. The agent-mode prompt replaces this with "verify with the tools before flagging".
  The companion skill mirrors this: it treats findings as hypotheses to verify, not orders.
- **Bounded tool fallback.** On an explicit tool rejection, Robin attempts the single-shot
  prompt with the complete diff subject to `max-diff-size`. This does not detect weak
  reviews from a model that accepts tools, and the fallback can still fail. See
  [model compatibility](#model-compatibility-and-usage).

The parser (`src/review-parser.ts`) is deliberately forgiving — it normalizes severity,
drops unparseable findings, and falls back to a markdown review if JSON mode fails — so a
malformed response from a weak model degrades instead of crashing the run.

## Security and privacy

PR diffs are sent to **your** configured LLM endpoint. In agent mode, any repository file the model reads with its tools is sent there too.

| Setup | Where code goes |
| --- | --- |
| Hosted API (OpenAI, Groq, OpenRouter, …) | That provider |
| Self-hosted Ollama | Your server |
| Self-hosted runner + local model | Your infrastructure |

Practices:

- Store keys in GitHub Secrets only.
- Use `permissions: actions: read`, `contents: read`, and `pull-requests: write`.
- Do not use `pull_request_target` with this action.
- Keep slash commands at `min-command-permission: write` unless you accept cost/abuse risk.
- Fork PRs from outsiders may not receive secrets — use manual `/review` from a maintainer.
- Agent-mode tools are read-only and confined to the extracted snapshot: paths and symlinks that resolve outside it are rejected, and PR code is never executed.

## Limits

No daily quota from this action. Real limits:

- GitHub Actions minutes (while the job waits on the model).
- Provider rate limits and model context size.
- Configured diff caps (`max-diff-size`, `agent-max-diff-size`) on very large PRs: the run fails before the model request instead of reviewing a partial diff.

## Troubleshooting

| Problem | Likely cause | Fix |
| --- | --- | --- |
| Workflow can't resolve `@v0` | Wrong tag | Use `@main` |
| `Connection refused` | Runner can't reach LLM URL | Public URL, tunnel, or self-hosted runner |
| `Input required: model` | Missing secret | Add `LLM_MODEL` |
| `Input required: llm-base-url` | Missing secret | Add `LLM_BASE_URL` |
| `Empty response from LLM` | Provider returned no usable text or tool calls without an explicit length stop | Action retries with bounded backoff and retains the finish reason (`unknown` if absent) |
| `Incomplete LLM output (finish_reason=length...)` | Provider explicitly reported truncated generation; the reason alone does not identify the responsible limit | Robin discards partial text/tools and stops without unchanged retries or a diff-only fallback. Check output/reasoning generation limits and reduce scope. If input is too large, use smaller logically complete PRs (keep implementation/tests together) or larger effective context capacity; retry `/robin` after adjusting the cause. When the message adds `Reasoning used the whole output budget`, the model spent all output tokens on reasoning: raise `max-output-tokens` or lower `reasoning-effort`. Large generated or minified files (exclude them with `skip-paths`), a stale or unrelated `review-instructions` input, a low `max-output-tokens`, and a high `reasoning-effort` drive it; Robin does not lower effort on a retry because that would silently change a setting you chose |
| Provider context/input-limit error | Review input exceeds the model/provider’s effective capacity | Use smaller logically complete PRs (keep related implementation/tests together) or a model/provider with larger effective context capacity; retry `/robin` after adjusting input or capacity |
| `OpenRouter stall: no first response` | Auto-router hung, or failed before its first chunk, before picking a provider | Robin waits up to 45 s for the first chunk, then retries (up to 5 attempts, waiting 3, 6, 9 and 12 s between them) and the PR status comment updates each attempt. When the underlying failure was a provider 429, the stall text is only the wrapper: the native error is retained and the rate-limit row below applies, except that a permanent quota 429 (such as `insufficient_quota` or OpenRouter's free daily quota, `free-models-per-day`) keeps the ordinary 5 attempts |
| Job cancelled / 45 min with no review | Hung LLM or concurrency cancel while waiting | Status comment should say interrupted — comment `/robin` again; pin `@v2.0.4`+ for stall detect |
| `404 Provider returned error` | OpenRouter free route missed one provider | Keep `LLM_MODEL=openrouter/free` — action retries (5×) with provider fallbacks; no secret updates when models rotate |
| `LLM attempt N/M timed out after S s` | Large PR or slow free model: the attempt reached its limit before the provider's response started, or the response stalled | Lower `max-diff-size` or raise `llm-timeout-ms` (router models default to 2 minutes). It bounds only the wait for the response to start; a response that started and then stalled ends at the connection idle limit described in [LLM timeout and wait logging](#llm-timeout-and-wait-logging) |
| `LLM attempt N/M: still waiting for provider` repeats for many minutes | The provider accepted the request but has not answered | The attempt ends at the timeout above or at the agent deadline. Check the provider's status. Large generated or minified files in the diff make turns slower — exclude them with `skip-paths` |
| `Provider rate limit exceeded (HTTP 429)` | Provider capacity burst, often 10–30 s | Robin retries up to 6 attempts with 5/10/20/40/60 s waits and honors a longer `Retry-After` (capped at 60 s; a shorter hint never shortens the schedule). Router models (`openrouter/free`, `openrouter/auto`) surface a 429 as `OpenRouter stall: no first response ...` and still get this schedule. A permanent 429 such as `insufficient_quota`, `billing_hard_limit_reached`, or OpenRouter’s free daily quota (`free-models-per-day`) keeps the ordinary attempt count instead (3 for a fixed model, 5 for OpenRouter router models), with linear waits and no `Retry-After`. OpenRouter’s per-minute free limit keeps the rate-limit schedule. If a burst still fails, run `/robin` again after it passes. A permanent quota 429 will not clear by retrying: wait for the quota to reset (OpenRouter's free daily quota resets daily) or add credits or fix billing. |
| `temperature` / `max_tokens` / `response_format` rejected | Newer model refuses an optional parameter (OpenAI reasoning models, Kimi) | Action warns, retries once with the parameter renamed or omitted (`max_tokens` ↔ `max_completion_tokens`, `temperature` dropped), and keeps that shape for the run. If the endpoint rejects both token-cap spellings, the provider error surfaces instead of running uncapped. Set `llm-temperature` only to pin a specific value (Kimi: `1`) |
| `404` on `https://api.anthropic.com` | Base URL missing `/v1` on an older Robin | Use `https://api.anthropic.com/v1`; `@v2`/`@main` normalize it automatically |
| `reasoning-effort` rejected as unsupported or invalid | Provider/model does not accept the reasoning control or configured value | On official OpenCode Go, the error surfaces without dropping the configured effort. For other providers, the action warns and retries once with no reasoning override. If that succeeds, the review completes; a user-set value also gets a status-comment notice to update `.github/robin.yml` or the workflow `with:` block. Set `reasoning-effort: off` to stop sending it |
| `Resource not accessible by integration` | Missing permissions | Add `pull-requests: write` |
| Slash command ignored | Wrong format or permission | `/robin` or `/review` as first line; need write access |
| `/robin` does nothing on `@v1` | Stale `v1` tag before v1.4.0 | Use `/review`, pin `@v1.4.0`+, or `@v2`; floating `v1` tracks latest `1.x` on release |
| Shallow review | Small model, or files removed by `skip-paths`/built-in exclusions | Stronger model, or review the excluded paths separately |
| `Provider rejected request parameters (HTTP 422)` on Mistral with `reasoning-effort` set | Robin before this fix sent Mistral an unsupported `reasoning` object | Use `@main` or a later release, or set `reasoning-effort: off` |

## Comparison

| Option | Best when |
| --- | --- |
| Robin | You want any model/provider and no SaaS lock-in |
| GitHub Copilot review | You already pay for Copilot |
| Hosted review bots | You want a managed product |
| Custom scripts | You want full control and will maintain it |

## Roadmap

- `.github/robin.yml` config file
- Provider presets
- Large PR chunking by file
- GitHub App install flow


## Large pull requests: acquisition and coverage

Robin first requests the complete diff from GitHub's pull request API. If GitHub
returns its structured `406` / `PullRequest.diff: too_large` rejection, Robin uses
native Git to acquire the patch. Authentication, rate-limit, network, and other API
failures remain failures; they do not activate this fallback.

The native fallback supports Linux and macOS runners with Git and `ps` on `PATH`,
HTTPS access to the repository, and the same explicit `github-token` used by the
action with permission to fetch its Git objects. This also applies to self-hosted runners. GitHub Enterprise uses the
runner's `GITHUB_SERVER_URL`. Robin does not retry with an anonymous or alternate
identity. Fetch authentication is supplied through a private child environment;
no token is placed in command arguments, repository URLs, or saved Git config.
Inherited Git configuration, credentials helpers, tracing, hooks, external diff
commands, and text conversion helpers are disabled. The temporary repository is
bare and has a private directory. No PR code is checked out or executed. Other
platforms fail before native acquisition creates storage or starts Git; the
ordinary API diff path remains available.

Robin captures the PR base SHA, head SHA, and changed-file count, fetches those
objects with history, and compares their unique common merge base to the captured
head. It verifies the object identities and NUL-delimited path count, then checks
the PR metadata again before returning the patch. Renames count as one change.
The patch includes full object IDs, all text hunks, binary-file markers, deletions,
and mode changes. Robin omits encoded binary payloads from native patches so large
binary assets do not consume the patch output limit. Binary additions, changes,
deletions, and renames still contribute to the verified path count and patch metadata.
Missing history, ambiguous ancestry, changed metadata, invalid encoding, failed
cleanup, or incomplete acquisition aborts the review. Each Git command has a
120-second execution deadline and independent 32 MiB byte limits for stdout and
stderr; exceeding either fails rather than returning a patch prefix. Git runs
without a shell in its own POSIX process group. On failure or leader exit Robin
sends SIGKILL to that owned group, waits for the direct child's `close` event,
and confirms that no live group members remain before returning or removing
storage. Inactive zombies do not use the repository; reaping nonchild descendants
belongs to their OS parent, rather than Robin.

Shutdown confirmation has a separate five-second bound. When signal-based
existence checks still see a group, Robin uses `ps -A -o pgid= -o stat=` to
check for live members. The runner must permit process-group signals and process
status visibility; Linux needs a compatible procps-style `ps`, and macOS's system
`ps` is supported. Each status probe has a one-second deadline, a 1 MiB stdout
bound, a stripped environment, and fixed arguments without credentials or command
lines. A missing, restricted, or unusable probe cannot establish shutdown.

If child closure or group shutdown cannot be confirmed, acquisition fails with
`NATIVE_DIFF_LIFECYCLE_FAILED` and preserves its private `robin-diff-*` directory
under the OS temporary directory. An operator may remove that exceptional residue
after independently confirming its processes have stopped. A directory removal
failure instead reports `NATIVE_DIFF_CLEANUP_FAILED` and also leaves recovery to
the operator. Git, process, and cleanup diagnostics are replaced with fixed error
codes without raw causes.

Acquiring the complete patch does not raise the review's `max-diff-size` or
`agent-max-diff-size`. A filtered diff larger than the cap selected for that request path
fails the run before the model request, and the failed status reports the observed size,
the limit, and how to fix it; Robin never sends a truncated diff. Repository
configuration is loaded from the PR base, so a
configuration added only in the PR cannot enlarge that PR's review. Existing
`skip-paths` and generated-file exclusions still apply, including lockfiles and
`dist/`. Set a suitable base-branch cap and narrowly scoped exclusions when a
large patch must reach the model. Account for line annotations, prompt overhead,
and output reserve when checking the provider's context capacity. A changed-file
list does not prove that all file contents reached the outgoing request.

Generated lockfiles and rebuilt bundles need separate verification when filtered
out; do not describe them as model-reviewed. Verify dependency pins and resolved
versions with the package manager's reproducible install and CI. Rebuild committed
`dist/index.js` from the reviewed source and compare the artifact. Robin does not
visually review image contents through binary-file markers; inspect binary assets
with a separate visual or asset validation check. Local Git
and loopback-provider tests do not prove private GitHub fetch permissions or a
live provider's acceptance of a particular large request.
