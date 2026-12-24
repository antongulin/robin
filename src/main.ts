import { positiveSafeInteger } from "./request-budget";
import { UsageLedger, UsageContext, publishUsageReport } from "./usage-report";
import { detectLlmProvider } from "./llm-provider";
import * as core from "@actions/core";
import * as github from "@actions/github";
import { CompletionLengthError, LLMClient, LLMRequestError, ToolsUnsupportedError } from "./llm-client";
import { createLLMClient } from "./llm-factory";
import { runAgentReview } from "./agent-review";
import { isCancellationError, isContextLengthError } from "./llm-retry";
import { createRepoSnapshot } from "./repo-snapshot";
import { ReviewToolbox } from "./review-tools";
import { StatusReporter } from "./status-reporter";
import { describeRobinVersion } from "./version";
import {
  buildReasoningFallbackNotice,
  ReasoningFallbackReason,
} from "./reasoning-fallback";
import { GitUtils } from "./git-utils";
import { ReviewParser, StructuredReview } from "./review-parser";
import { shouldRetryStructuredReview } from "./review-retry";
import { GitHubReviewer } from "./github-reviewer";
import { buildRobinHeader } from "./brand";
import {
  DEFAULT_LLM_TEMPERATURE,
  DEFAULT_LLM_TIMEOUT_MS,
  parseLLMTemperature,
  parseLLMTimeout,
} from "./config";
import { filterDiff, splitDiffIntoFiles } from "./diff-filter";
import { annotateDiffWithLineNumbers } from "./diff-annotate";
import { DiffInputLimit, DiffInputLimitError, assertDiffFits } from "./input-limit";
import {
  AgentMode,
  DEFAULT_CONFIG_FILE,
  RepoConfig,
  isReasoningEffortConfigured,
  parseRepoConfigYaml,
  resolveAgentMaxDiffSize,
  resolveAgentMaxTurns,
  resolveAgentMode,
  resolveJsonResponseMode,
  resolveMaxComments,
  resolveMaxDiffSize,
  resolveEstimatedRequestTokenBudget,
  resolveReasoningEffort,
  resolveRequestChanges,
  resolveBotReviewSettings,
  shouldReviewAuthor,
} from "./repo-config";
import { getReviewPrompt, getSummaryPrompt, getHelpMessage } from "./prompts/review-prompts";
import { ReviewerCommand, hasRequiredPermission, parseSlashCommand } from "./commands";
import { shouldSkipSynchronizeEvent } from "./trigger";
import { AccountQueue, LeaseOutcome, LlmAccount } from "./account-queue";

async function run(): Promise<void> {
  let usage: UsageLedger | undefined;
  let octokit: ReturnType<typeof github.getOctokit> | undefined;
  let statusOwner = "";
  let statusRepo = "";
  let statusCommentId: number | undefined;
  let statusCommand: "review" | "summary" = "review";
  let statusModel = "not configured";
  let reporter: StatusReporter | undefined;
  let onJobCancelled: (() => Promise<void>) | undefined;
  let queue: AccountQueue | undefined;
  let client: LLMClient | undefined;
  let outcome: LeaseOutcome = "failed";
  let httpStatus: number | null = null;

  try {
    const eventName = github.context.eventName;
    const payload = github.context.payload;
    const token = core.getInput("github-token", { required: true });
    octokit = github.getOctokit(token);
    const minCommandPermission = core.getInput("min-command-permission") || "write";
    const reviewOnSynchronize = core.getBooleanInput("review-on-synchronize");

    core.info(`Event: ${eventName}`);

    const owner = github.context.repo.owner;
    const repo = github.context.repo.repo;
    statusOwner = owner;
    statusRepo = repo;

    let shouldRun = false;
    let prNumber: number | undefined;
    let command: ReviewerCommand = "review"; // default command for PR events

    if (eventName === "pull_request_target") {
      core.warning("pull_request_target is intentionally not supported because it can expose secrets to untrusted PR code. Use pull_request or maintainer-only issue_comment commands instead.");
      return;
    }

    if (eventName === "pull_request") {
      if (shouldSkipSynchronizeEvent(payload.action, reviewOnSynchronize)) {
        core.info(
          "Skipping pull_request synchronize event. Pushes to an existing PR are reviewed manually with /review unless review-on-synchronize is true."
        );
        return;
      }

      shouldRun = true;
      prNumber = payload.pull_request?.number;
    } else if (eventName === "issue_comment") {
      const commentBody: string = payload.comment?.body || "";

      if (!payload.issue?.pull_request) {
        core.info("Issue comment is not on a pull request. Skipping.");
        return;
      }

      if (payload.comment?.user?.type === "Bot") {
        core.info("Ignoring bot comment.");
        return;
      }

      const parsedCommand = parseSlashCommand(commentBody);
      if (!parsedCommand) {
        core.info("No supported slash command found. Skipping.");
        return;
      }

      const commentAuthor = payload.comment?.user?.login;
      const authorized = await isAuthorizedCommenter(
        octokit,
        owner,
        repo,
        commentAuthor,
        minCommandPermission
      );

      if (!authorized) {
        core.warning(
          `Ignoring /${parsedCommand} from ${commentAuthor || "unknown user"}; minimum permission is ${minCommandPermission}.`
        );
        return;
      }

      await addEyesReaction(octokit, owner, repo, payload.comment?.id);

      command = parsedCommand;
      prNumber = payload.issue.number;

      if (command === "help") {
        await postHelpComment(octokit, payload);
        return;
      }

      shouldRun = true;
    }

    if (!shouldRun || !prNumber) {
      core.info("No matching trigger found. Skipping.");
      return;
    }

    const suppliedApiKey = core.getInput("llm-api-key");
    const apiKey = suppliedApiKey || "ollama";
    const baseUrl = core.getInput("llm-base-url") || "";
    const model = core.getInput("model") || "";
    const queueUrl = core.getInput("llm-queue-url") || "";
    usage = new UsageLedger([suppliedApiKey, token]);
    usage.configure({ repository: `${owner}/${repo}`, pr_number: prNumber, command,
      head_sha: eventName === "pull_request" ? payload.pull_request?.head?.sha ?? null : null,
      head_provenance: eventName === "pull_request" ? "event" : null,
      run_id: process.env.GITHUB_RUN_ID ?? null, run_attempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
      requested_model: model, provider: detectLlmProvider(baseUrl) });
    // Created this early so that a cancel at any later point keeps it from asking.
    if (queueUrl && !suppliedApiKey) {
      core.info("Account queue: llm-queue-url is set without llm-api-key, which signs its requests; using the configured LLM inputs.");
    } else if (queueUrl) {
      queue = new AccountQueue(queueUrl, suppliedApiKey, {
        repository: `${owner}/${repo}`, prNumber, command: command === "summary" ? "summary" : "review",
        runId: process.env.GITHUB_RUN_ID ?? "", runAttempt: process.env.GITHUB_RUN_ATTEMPT ?? "",
      }, usage);
    }
    const failOnHigh = core.getInput("fail-on-high") === "true";
    const maxDiffSizeInput = core.getInput("max-diff-size") || "";
    const maxCommentsInput = core.getInput("max-comments") || "25";
    const maxOutputTokensInput = core.getInput("max-output-tokens") || "";
    const maxOutputTokens = maxOutputTokensInput.trim() ? positiveSafeInteger(maxOutputTokensInput, "max-output-tokens") : undefined;
    const reasoningEffortInput = core.getInput("reasoning-effort") || "";
    const llmTimeoutMsInput = core.getInput("llm-timeout-ms") || "";
    const { value: llmTimeoutMs, valid: llmTimeoutValid } = parseLLMTimeout(llmTimeoutMsInput);
    if (!llmTimeoutValid) {
      core.warning(`Invalid llm-timeout-ms value "${llmTimeoutMsInput}", using default ${DEFAULT_LLM_TIMEOUT_MS}`);
    }
    const llmTemperatureInput = core.getInput("llm-temperature") || "";
    const { value: llmTemperature, valid: llmTemperatureValid } =
      parseLLMTemperature(llmTemperatureInput);
    if (!llmTemperatureValid) {
      core.warning(
        `Invalid llm-temperature value "${llmTemperatureInput}", using default ${DEFAULT_LLM_TEMPERATURE}`
      );
    }
    const inlineReviewInstructions = core.getInput("review-instructions") || "";
    const reviewInstructionsFile = core.getInput("review-instructions-file") || "";
    const configFile = core.getInput("config-file") || DEFAULT_CONFIG_FILE;
    const jsonResponseModeInput = core.getInput("use-json-response-mode") || "";
    const requestChangesInput = core.getInput("request-changes") || "";
    const agentModeInput = core.getInput("agent-mode") || "";
    const agentMaxTurnsInput = core.getInput("agent-max-turns") || "";
    const agentMaxDiffSizeInput = core.getInput("agent-max-diff-size") || "";

    const gitUtils = new GitUtils(octokit as any, token);
    const baseRef = payload.pull_request?.base?.sha;
    let observedHead = payload.pull_request?.head?.sha as string | undefined;
    const repoConfig = await loadRepoConfig(
      octokit, gitUtils, owner, repo, prNumber, configFile, baseRef,
      head => {
        if (eventName === "issue_comment") {
          observedHead = head;
          usage?.configure({ head_sha: head, head_provenance: "observed" });
        }
      }
    );
    if (eventName === "pull_request") {
      const botSettings = resolveBotReviewSettings(
        core.getInput("bot-review-policy"), core.getInput("bot-allowlist"), repoConfig
      );
      for (const error of botSettings.errors) core.warning(error);
      if (!shouldReviewAuthor(payload.pull_request?.user, botSettings)) {
        core.info(`Skipping automatic review of bot-authored PR #${prNumber} (${payload.pull_request?.user?.login || "unknown bot"}); bot-review-policy: ${botSettings.policy}. Authorized maintainers can request /review.`);
        return;
      }
    }

    core.info(`Model: ${model || "(not configured)"}`);

    core.info(`Running /${command} on PR #${prNumber} in ${owner}/${repo}`);
    statusCommand = command === "summary" ? "summary" : "review";
    statusModel = model || "not configured";
    robinVersion = await describeRobinVersion(octokit as any);
    core.info(`Robin ${robinVersion}`);
    statusCommentId = await postStatusComment(octokit, owner, repo, prNumber, command, statusModel);
    const commentId = statusCommentId;
    reporter = new StatusReporter(
      (body) => updateStatusComment(octokit!, owner, repo, commentId, body),
      {
        model: statusModel,
        mode: command === "summary" ? "summary" : "code review",
        version: () => robinVersion,
      }
    );
    onJobCancelled = async () => {
      await Promise.race([reporter?.close(), new Promise((resolve) => setTimeout(resolve, 1000).unref())]);
      if (octokit && statusCommentId) {
        // The SIGTERM grace period is short — never let the superseded check
        // delay the status update past it. On timeout the check is abandoned
        // fire-and-forget; its own try/catch swallows any late rejection.
        const superseded = await Promise.race([
          isSupersededByNewerRun(octokit, statusOwner, statusRepo),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000).unref()),
        ]);
        await updateStatusComment(
          octokit,
          statusOwner,
          statusRepo,
          statusCommentId,
          superseded
            ? buildSupersededStatusBody(statusCommand)
            : buildCancelledStatusBody(statusCommand)
        );
      }
    };
    registerJobCancelHandler(async () => {
      // Together, so the queue report does not wait for the status comment.
      await Promise.allSettled([queue?.cancel(), onJobCancelled?.()]);
    });

    if (!baseUrl) {
      throw new Error("Input required and not supplied: llm-base-url");
    }
    if (!model) {
      throw new Error("Input required and not supplied: model");
    }

    const estimatedRequestTokenBudget = resolveEstimatedRequestTokenBudget(core.getInput("estimated-request-token-budget"), repoConfig);
    const maxDiffSize = resolveMaxDiffSize(maxDiffSizeInput, repoConfig);
    const maxComments = resolveMaxComments(maxCommentsInput, repoConfig);
    const jsonResponseMode = resolveJsonResponseMode(jsonResponseModeInput, repoConfig);
    const requestChanges = resolveRequestChanges(requestChangesInput, repoConfig);
    const reasoningEffort = resolveReasoningEffort(reasoningEffortInput, repoConfig);
    const reasoningEffortConfigured = isReasoningEffortConfigured(reasoningEffortInput, repoConfig);
    const agentMode = resolveAgentMode(agentModeInput, repoConfig);
    const agentMaxTurns = resolveAgentMaxTurns(agentMaxTurnsInput, repoConfig);
    const agentMaxDiffSize = resolveAgentMaxDiffSize(agentMaxDiffSizeInput, repoConfig);
    if (reasoningEffort) {
      core.info(`Reasoning effort: ${reasoningEffort}`);
    } else if (reasoningEffortConfigured) {
      core.info("Reasoning effort: off (no reasoning configuration sent)");
    } else {
      core.info(
        "Reasoning effort: not set (using the provider/model default; no reasoning configuration sent)"
      );
    }

    usage.configure({ requested_effort: requestedEffort(reasoningEffort, reasoningEffortConfigured) });
    if (eventName === "issue_comment" && !observedHead) {
      try {
        observedHead = await fetchHeadSha(octokit, owner, repo, prNumber);
        usage.configure({ head_sha: observedHead, head_provenance: "observed" });
      } catch { /* Correlation is best effort; never use github.sha as the PR head. */ }
    }

    const diff = await gitUtils.getPullRequestDiff(owner, repo, prNumber);
    
    if (!diff || diff.trim().length === 0) {
      core.warning("No diff found for this PR.");
      await updateStatusComment(
        octokit,
        owner,
        repo,
        statusCommentId,
        buildFailedStatusBody("No diff found for this pull request.", statusCommand)
      );
      return;
    }

    const diffFiles = splitDiffIntoFiles(diff);
    const { filtered: filteredDiff, removedFiles } = filterDiff(diff, repoConfig.skipPaths || []);
    if (removedFiles.length > 0) {
      core.info(`Skipped ${removedFiles.length} file(s) before review: ${removedFiles.join(", ")}`);
    }

    if (diffFiles.length > 0 && !filteredDiff.trim()) {
      core.info("All changed files were skipped by diff filters; no LLM review needed.");
      await updateStatusComment(
        octokit,
        owner,
        repo,
        statusCommentId,
        buildSkippedFilterStatusBody(removedFiles)
      );
      return;
    }

    const reviewDiff = filteredDiff.trim() ? filteredDiff : diff;
    if (!reviewDiff.trim()) {
      core.warning("No reviewable diff remained after filtering skipped paths.");
      await updateStatusComment(
        octokit,
        owner,
        repo,
        statusCommentId,
        buildFailedStatusBody("No reviewable diff remained after filtering skipped paths.", statusCommand)
      );
      return;
    }

    core.info(
      `Diff size: ${reviewDiff.length} chars (single-shot limit ${maxDiffSize}${reviewDiff.length > maxDiffSize ? ", too large for a single-shot request" : ""}; agent limit ${agentMaxDiffSize}${reviewDiff.length > agentMaxDiffSize ? ", too large for an agent request" : ""})${removedFiles.length > 0 ? ` (${removedFiles.length} file(s) filtered)` : ""}`
    );
    const reviewInstructions = command === "review"
      ? await loadReviewInstructions(
        octokit,
        gitUtils,
        owner,
        repo,
        prNumber,
        inlineReviewInstructions,
        reviewInstructionsFile,
        baseRef
      )
      : "";

    const useJsonMode = command === "review" && jsonResponseMode;
    // A lease's effort takes the place of the input, through the same resolvers.
    const effortFor = (leaseEffort?: string) => {
      const input = leaseEffort || reasoningEffortInput;
      return { value: resolveReasoningEffort(input, repoConfig), configured: isReasoningEffortConfigured(input, repoConfig) };
    };
    // Everything that talks to the model, so that a refused account restarts all of it.
    const runModel = async (account: LlmAccount & { reasoningEffort?: string }, leased: boolean) => {
      const effort = effortFor(account.reasoningEffort);
      const llm = client = createLLMClient(
        account.baseUrl,
        account.apiKey,
        account.model,
        maxOutputTokens,
        llmTimeoutMs,
        undefined,
        llmTemperature,
        (detail) => reporter?.setProvider(detail),
        effort.value,
        usage,
        estimatedRequestTokenBudget,
        leased
      );

      let reviewText: string;
      let reviewStats: string | undefined;
      let findings: StructuredReview | undefined;
      if (command === "summary") {
        reviewText = (await runSummary(llm, reviewDiff, maxDiffSize)).content;
      } else {
        ({ content: reviewText, stats: reviewStats } = await runAgentOrSingleShotReview({
          octokit: octokit!,
          owner,
          repo,
          prNumber,
          headSha: observedHead,
          llm,
          diff: reviewDiff,
          maxDiffSize,
          agentDiff: reviewDiff,
          agentMaxDiffSize,
          changedFiles: splitDiffIntoFiles(reviewDiff).map((file) => file.path),
          reviewInstructions,
          useJsonMode,
          agentMode,
          agentMaxTurns,
          reporter: reporter!,
          usage,
        }));

        core.info("Parsing review response...");
        let parsedReview = ReviewParser.parseDetailed(reviewText);
        findings = parsedReview.findings;

        if (shouldRetryStructuredReview(findings, parsedReview.usedJson)) {
          core.warning("Structured review parse was empty; retrying once with JSON-only instructions.");
          reporter!.setStep("First pass returned no parseable findings — retrying with JSON-only instructions…");
          const retryText = (
            await runReview(
              llm,
              reviewDiff,
              `${reviewInstructions}\n\nReturn ONLY a single valid JSON object. Do not use markdown.`,
              true,
              {
                mode: "single-shot review",
                setting: "max-diff-size",
                limit: maxDiffSize,
                detail: "structured JSON retry",
              },
              { phase: "structured-retry" }
            )
          ).content;
          parsedReview = ReviewParser.parseDetailed(retryText);
          findings = parsedReview.findings;
        }
      }
      return { llm, reviewText, reviewStats, findings, effortConfigured: effort.configured };
    };

    const ownAccount: LlmAccount = { baseUrl, apiKey, model };
    const useAccount = (account: LlmAccount & { reasoningEffort?: string }) => {
      const effort = effortFor(account.reasoningEffort);
      usage?.configure({ requested_model: account.model, provider: detectLlmProvider(account.baseUrl),
        requested_effort: requestedEffort(effort.value, effort.configured) });
      reporter?.setModel(account.model);
    };
    // A diff over this cap stops the run before its first request, so it takes no account.
    const diffCap = command === "summary" || agentMode === "off" ? maxDiffSize : agentMaxDiffSize;
    const lease = reviewDiff.length <= diffCap ? await queue?.lease() : undefined;
    if (queue?.cancelled) return;
    if (lease) useAccount(lease);

    let result: Awaited<ReturnType<typeof runModel>>;
    try {
      result = await runModel(lease ?? ownAccount, lease !== undefined);
    } catch (error) {
      // Only a leased client has a refused status. The second run is outside this block: one move per run.
      const refused = client?.refusedStatus;
      if (!queue || refused === undefined) throw error;
      core.warning(`Account queue: the leased account was refused (HTTP ${refused}); starting again.`);
      await queue.release("refused", refused);
      reporter.setStep("The account from the queue was refused — starting again…");
      const next = await queue.lease();
      if (queue.cancelled) return;
      useAccount(next ?? ownAccount);
      result = await runModel(next ?? ownAccount, next !== undefined);
    }
    const { llm, reviewText, reviewStats, effortConfigured } = result;
    const findings = result.findings!; // set for every review; the summary path never reads it
    // Only a user-configured effort earns a PR-visible "fix your config" notice; a rejected
    // default falls back quietly in the logs.
    const reasoningNoticeReason = (): ReasoningFallbackReason | undefined =>
      effortConfigured ? llm.getReasoningFallbackReason() : undefined;

    usage.state = "completed";
    if (command === "summary") {
      // Post summary as a regular comment
      await octokit.rest.issues.createComment({
        owner,
        repo,
        issue_number: prNumber,
        body: [buildRobinHeader(" · Summary"), "", reviewText].join("\n"),
      });
      await reporter.close();
      await updateStatusComment(
        octokit,
        owner,
        repo,
        statusCommentId,
        buildCompletedStatusBody("summary", undefined, reasoningNoticeReason())
      );
    } else {
      // Full review parsed and posted as a review
      core.info(`Found ${findings.high.length} high, ${findings.medium.length} medium, ${findings.low.length} low, ${findings.suggestions.length} suggestions`);

      const reviewer = new GitHubReviewer(octokit as any, maxComments);
      await reviewer.postReview(owner, repo, prNumber, findings, requestChanges);
      await reporter.close();
      await updateStatusComment(
        octokit,
        owner,
        repo,
        statusCommentId,
        buildCompletedStatusBody("review", findings, reasoningNoticeReason(), reviewStats)
      );

      if (findings.high.length > 0 && failOnHigh) {
        usage.state = "failed";
        core.setFailed(`Found ${findings.high.length} high severity issue(s). Failing check.`);
      }
    }

    onJobCancelled = undefined;
    outcome = "completed";
    core.info("Done.");

  } catch (error) {
    if (usage) usage.state = "failed";
    const refused = client?.refusedStatus;
    outcome = refused === undefined ? "failed" : "refused";
    httpStatus = refused ?? providerStatus(error);
    const message = error instanceof Error ? error.message : String(error);
    await reporter?.close();
    if (octokit && statusOwner && statusRepo && statusCommentId) {
      await updateStatusComment(octokit, statusOwner, statusRepo, statusCommentId, buildFailedStatusBody(error, statusCommand));
    }
    core.setFailed(message);
  } finally {
    onJobCancelled = undefined;
    try { await reporter?.close(); }
    finally {
      await queue?.release(outcome, httpStatus);
      if (usage) {
        try { await publishUsageReport(usage); } catch { /* Reporting must preserve the original result. */ }
      }
    }
  }
}

function requestedEffort(effort: string | undefined, configured: boolean) {
  return { state: effort ? "configured" as const : configured ? "off" as const : "unset" as const, value: effort ?? null };
}

async function addEyesReaction(
  octokit: any,
  owner: string,
  repo: string,
  commentId: number | undefined
): Promise<void> {
  if (!commentId) return;

  try {
    await octokit.rest.reactions.createForIssueComment({
      owner,
      repo,
      comment_id: commentId,
      content: "eyes",
    });
  } catch (error) {
    core.warning(`Could not add eyes reaction to trigger comment: ${error}`);
  }
}

async function postStatusComment(
  octokit: any,
  owner: string,
  repo: string,
  issueNumber: number,
  command: ReviewerCommand,
  model: string
): Promise<number | undefined> {
  try {
    const { data } = await octokit.rest.issues.createComment({
      owner,
      repo,
      issue_number: issueNumber,
      body: [
        buildRobinHeader(),
        "",
        ":eyes: On it — taking a look at this pull request.",
        "",
        `Mode: ${command === "summary" ? "summary" : "code review"}`,
        `Model: ${model}`,
        `Robin: ${robinVersion}`,
      ].join("\n"),
    });
    return data.id;
  } catch (error) {
    core.warning(`Could not post status comment: ${error}`);
    return undefined;
  }
}

async function updateStatusComment(
  octokit: any,
  owner: string,
  repo: string,
  commentId: number | undefined,
  body: string
): Promise<void> {
  if (!commentId) return;

  try {
    await octokit.rest.issues.updateComment({
      owner,
      repo,
      comment_id: commentId,
      body,
    });
  } catch (error) {
    core.warning(`Could not update status comment: ${error}`);
  }
}

function buildCompletedStatusBody(
  command: "review" | "summary",
  findings?: StructuredReview,
  reasoningFallbackReason?: ReasoningFallbackReason,
  reviewStats?: string
): string {
  const fallbackNotice = buildReasoningFallbackNotice(reasoningFallbackReason);
  if (command === "summary") {
    return [
      buildRobinHeader(),
      "",
      ":white_check_mark: Summary's ready above.",
      ...(fallbackNotice ? ["", fallbackNotice] : []),
      "",
      "Want the full review? Comment `/robin`.",
      ...versionFooter(),
    ].join("\n");
  }

  const totalFindings = findings
    ? findings.high.length + findings.medium.length + findings.low.length + findings.suggestions.length
    : 0;
  const result = totalFindings === 0
    ? "Nothing worth flagging — looks clean to me."
    : `I flagged ${totalFindings} thing${totalFindings === 1 ? "" : "s"} worth a look.`;

  return [
    buildRobinHeader(),
    "",
    `:white_check_mark: Review done. ${result}`,
    ...(fallbackNotice ? ["", fallbackNotice] : []),
    "",
    "Push fixes whenever you like, then comment `/robin` for another pass.",
    ...versionFooter(reviewStats),
  ].join("\n");
}

function buildSkippedFilterStatusBody(removedFiles: string[]): string {
  const preview = removedFiles.slice(0, 8).join(", ");
  const suffix = removedFiles.length > 8 ? `, and ${removedFiles.length - 8} more` : "";

  return [
    buildRobinHeader(),
    "",
    ":white_check_mark: Nothing to review here — only ignored paths changed.",
    "",
    `Skipped: ${preview}${suffix}`,
    "",
    "Add `skip-paths` in `.github/robin.yml` if that's not what you expected.",
    ...versionFooter(),
  ].join("\n");
}

/**
 * The agent review failed and its diff-only fallback then failed too. The primary agent
 * review error stays reachable through `cause`, so diagnostics keep the original reason
 * instead of reporting only the fallback's refusal. `fallbackCause` carries the retry's
 * own error so status advice can still explain how to unblock the fallback path.
 */
class AgentReviewFallbackError extends Error {
  readonly fallbackCause: unknown;

  constructor(primaryCause: unknown, fallbackCause: unknown) {
    const primaryMessage = primaryCause instanceof Error ? primaryCause.message : String(primaryCause);
    const fallbackMessage = fallbackCause instanceof Error ? fallbackCause.message : String(fallbackCause);
    super(
      `Agent review failed (${primaryMessage}) and the diff-only fallback failed too (${fallbackMessage})`,
      { cause: primaryCause }
    );
    this.name = "AgentReviewFallbackError";
    this.fallbackCause = fallbackCause;
  }
}

/**
 * Bounded, cycle-safe traversal of nested errors. Follows the standard `cause` chain plus
 * the explicit `fallbackCause` link so a preserved primary error and the fallback that
 * refused it are both considered, without unbounded walking of cyclic chains.
 */
function errorCauseChain(error: unknown, maxNodes = 8): unknown[] {
  const chain: unknown[] = [];
  const seen = new Set<unknown>();
  const pending: unknown[] = [error];
  while (pending.length > 0 && chain.length < maxNodes) {
    const current = pending.shift();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    chain.push(current);
    const { cause, fallbackCause } = current as { cause?: unknown; fallbackCause?: unknown };
    if (cause) pending.push(cause);
    if (fallbackCause) pending.push(fallbackCause);
  }
  return chain;
}

/** The model provider's HTTP status behind a failed run; a GitHub status never counts. */
function providerStatus(error: unknown): number | null {
  const failure = errorCauseChain(error).find((entry) => entry instanceof LLMRequestError);
  const statuses = errorCauseChain(failure).map((entry) => (entry as { status?: unknown }).status);
  return statuses.find((status): status is number => typeof status === "number") ?? null;
}

function buildFailedStatusBody(error: unknown, command: "review" | "summary"): string {
  const errorMessage = error instanceof Error ? error.message : String(error);
  const chain = errorCauseChain(error);
  let advice = "Check the error above and resolve its cause, then comment `/robin` to try again.";
  const completionLength = chain.find((entry) => entry instanceof CompletionLengthError);
  const diffLimit = chain.find((entry) => entry instanceof DiffInputLimitError);
  const contextPressure = chain.some(
    (entry) => entry instanceof LLMRequestError && isContextLengthError(entry.cause ?? entry)
  );
  if (completionLength instanceof CompletionLengthError) {
    advice = "Check the model/provider's output and reasoning generation limits and reduce the review scope. " +
      "If the input is too large, split the change into smaller logically complete PRs " +
      "(keep related implementation and tests together), or select a model/provider with larger effective context capacity. " +
      "After adjusting the cause, comment `/robin` to try again.";
  } else if (diffLimit instanceof DiffInputLimitError) {
    advice = `Raise \`${diffLimit.setting}\` (currently ${diffLimit.limit} characters) in the workflow/action input or ` +
      "applicable base-branch repo configuration so it includes the " +
      `${diffLimit.observedChars} characters of changed files still under review, or split the change into smaller ` +
      "logically complete PRs (keep related implementation and tests together). Robin stops before sending a partial diff, " +
      `so an unchanged retry cannot succeed. After adjusting the cause, comment \`/${command === "summary" ? "summary" : "robin"}\` to try again.`;
  } else if (contextPressure) {
    advice = "Split the change into smaller logically complete PRs (keep related implementation and tests together), " +
      "or select a model/provider with larger effective context capacity. " +
      "After adjusting the input or capacity, comment `/robin` to try again.";
  }
  return [
    buildRobinHeader(),
    "",
    `:warning: I couldn't finish the ${command === "summary" ? "summary" : "review"} this time.`,
    "",
    `Reason: ${errorMessage}`,
    "",
    advice,
    ...versionFooter(),
  ].join("\n");
}

let robinVersion = "version unknown";

function versionFooter(stats?: string): string[] {
  return ["", `<sub>Robin ${robinVersion}${stats ? ` · ${stats}` : ""}</sub>`];
}

/**
 * True when a newer run of this same workflow exists — i.e. this run was
 * cancelled by concurrency `cancel-in-progress`, not by a human or a timeout.
 * Note: runs are matched per workflow, not per PR — a newer run on a different
 * PR can also count. Acceptable: this only softens the cancel-notice wording.
 * Best-effort: any API failure returns false.
 */
async function isSupersededByNewerRun(octokit: any, owner: string, repo: string): Promise<boolean> {
  try {
    const runId = Number(process.env.GITHUB_RUN_ID);
    const runNumber = Number(process.env.GITHUB_RUN_NUMBER);
    if (!runId || !runNumber) return false;

    const { data: currentRun } = await octokit.rest.actions.getWorkflowRun({
      owner,
      repo,
      run_id: runId,
    });

    const { data } = await octokit.rest.actions.listWorkflowRuns({
      owner,
      repo,
      workflow_id: currentRun.workflow_id,
      per_page: 10,
    });

    const superseded = data.workflow_runs.some(
      (run: { id: number; run_number: number }) => run.id !== runId && run.run_number > runNumber
    );
    core.info(
      superseded
        ? `Superseded by a newer workflow run (this is #${runNumber})`
        : `No newer workflow run found (this is #${runNumber})`
    );
    return superseded;
  } catch (error) {
    core.warning(`Could not check for a superseding run: ${error}`);
  }
  return false;
}

function buildSupersededStatusBody(command: "review" | "summary"): string {
  return [
    buildRobinHeader(),
    "",
    `:arrows_counterclockwise: This ${command === "summary" ? "summary" : "review"} run was replaced by a newer Robin run.`,
    "",
    "No action needed — the newer run posts its own result when it finishes.",
    ...versionFooter(),
  ].join("\n");
}

function buildCancelledStatusBody(command: "review" | "summary"): string {
  return [
    buildRobinHeader(),
    "",
    `:warning: The ${command === "summary" ? "summary" : "review"} was interrupted before it finished.`,
    "",
    "This usually means the GitHub Actions job was cancelled or hit its time limit while waiting on the model.",
    "",
    "Comment `/robin` to run again.",
    ...versionFooter(),
  ].join("\n");
}

function registerJobCancelHandler(onCancel: () => Promise<void>): void {
  let handled = false;
  const run = () => {
    if (handled) return;
    handled = true;
    void onCancel().finally(() => process.exit(143));
  };
  process.once("SIGTERM", run);
  process.once("SIGINT", run);
}

async function loadRepoConfig(
  octokit: any,
  gitUtils: GitUtils,
  owner: string,
  repo: string,
  prNumber: number,
  configFile: string,
  baseRef?: string,
  onObservedHead?: (head: string) => void
): Promise<RepoConfig> {
  const filePath = configFile.trim();
  if (!filePath) return {};

  try {
    let ref = baseRef;
    if (!ref) {
      const { data: pullRequest } = await octokit.rest.pulls.get({
        owner,
        repo,
        pull_number: prNumber,
      });
      if (typeof pullRequest.head?.sha === "string") onObservedHead?.(pullRequest.head.sha);
      ref = pullRequest.base.sha;
    }

    if (!ref) return {};

    const fileContent = await gitUtils.getFileContent(owner, repo, filePath, ref);
    if (!fileContent.trim()) return {};

    core.info(`Loaded repo config from ${filePath}`);
    return parseRepoConfigYaml(fileContent);
  } catch (error) {
    core.info(`No repo config at ${filePath} (${error})`);
    return {};
  }
}

async function loadReviewInstructions(
  octokit: any,
  gitUtils: GitUtils,
  owner: string,
  repo: string,
  prNumber: number,
  inlineInstructions: string,
  instructionsFile: string,
  baseRef?: string
): Promise<string> {
  const instructions = inlineInstructions.trim() ? [inlineInstructions.trim()] : [];
  const filePath = instructionsFile.trim();

  if (!filePath) {
    return instructions.join("\n\n");
  }

  try {
    let ref: string;
    if (baseRef) {
      ref = baseRef;
    } else {
      const { data: pullRequest } = await octokit.rest.pulls.get({
        owner,
        repo,
        pull_number: prNumber,
      });
      ref = pullRequest.base.sha;
    }

    const fileInstructions = await gitUtils.getFileContent(owner, repo, filePath, ref);
    if (fileInstructions.trim()) {
      core.info(`Loaded reviewer instructions from ${filePath}`);
      instructions.push(`Instructions from ${filePath}:\n${fileInstructions.trim()}`);
    }
  } catch (error) {
    core.warning(`Could not load review instructions from ${filePath}: ${error}`);
  }

  return instructions.join("\n\n");
}

async function isAuthorizedCommenter(
  octokit: any,
  owner: string,
  repo: string,
  username: string | undefined,
  minCommandPermission: string
): Promise<boolean> {
  if (!username) return false;

  try {
    const { data } = await octokit.rest.repos.getCollaboratorPermissionLevel({
      owner,
      repo,
      username,
    });

    return hasRequiredPermission(data.permission, minCommandPermission);
  } catch (error) {
    core.warning(`Could not verify permissions for ${username}: ${error}`);
    return false;
  }
}

async function postHelpComment(octokit: any, payload: any): Promise<void> {
  const owner = github.context.repo.owner;
  const repo = github.context.repo.repo;
  const issueNumber = payload.issue?.number;

  if (!issueNumber) return;

  const helpBody = getHelpMessage();
  
  await octokit.rest.issues.createComment({
    owner,
    repo,
    issue_number: issueNumber,
    body: helpBody,
  });

  core.info("Posted help comment.");
}

async function runReview(
  llm: LLMClient,
  diff: string,
  reviewInstructions: string,
  jsonResponseMode: boolean,
  inputLimit: DiffInputLimit,
  usageContext: UsageContext = { phase: "single-shot-initial" }
) {
  assertDiffFits(diff, inputLimit);
  const systemPrompt = getReviewPrompt(reviewInstructions);
  const userContent = buildReviewInput(diff);
  core.info("Getting full code review...");
  return await llm.chatCompletion(systemPrompt, userContent, jsonResponseMode, usageContext);
}

interface AgentOrSingleShotParams {
  octokit: ReturnType<typeof github.getOctokit>;
  owner: string;
  repo: string;
  prNumber: number;
  headSha?: string;
  llm: LLMClient;
  /** Complete filtered diff; a selected path whose cap cannot include it fails before its request. */
  diff: string;
  /** Cap applied to the single-shot review and its structured retry. */
  maxDiffSize: number;
  /** Complete filtered diff for agent mode; the cap below decides eligibility. */
  agentDiff: string;
  /** Cap applied to the agent review input. */
  agentMaxDiffSize: number;
  changedFiles: string[];
  reviewInstructions: string;
  useJsonMode: boolean;
  agentMode: AgentMode;
  agentMaxTurns: number;
  reporter: StatusReporter;
  usage?: UsageLedger;
}

/**
 * Multi-turn review with repository tools when possible; failures to set it up or run it
 * (no tool support, snapshot download error, provider error mid-loop) fall back to the
 * single-shot diff review, except explicit completion truncation. Every path either sends the
 * complete filtered diff or fails before its request; `stats` describes how the review ran.
 */
async function runAgentOrSingleShotReview(
  params: AgentOrSingleShotParams
): Promise<{ content: string; stats: string }> {
  const { reporter } = params;
  const singleShot = async (why: string) => {
    reporter.setMode("code review (diff only)");
    const { content } = await runReview(
      params.llm,
      params.diff,
      params.reviewInstructions,
      params.useJsonMode,
      {
        mode: "single-shot review",
        setting: "max-diff-size",
        limit: params.maxDiffSize,
        detail: why,
      },
      { phase: params.agentMode === "off" ? "single-shot-initial" : "diff-only-fallback" }
    );
    return { content, stats: `diff-only review (${why})` };
  };
  const fallback = async (primaryError: unknown, why: string) => {
    if (isCancellationError(primaryError)) throw primaryError;
    try {
      return await singleShot(why);
    } catch (fallbackError) {
      if (isCancellationError(fallbackError)) throw fallbackError;
      throw new AgentReviewFallbackError(primaryError, fallbackError);
    }
  };

  if (params.agentMode === "off") {
    core.info("Agent mode is off; running single-shot diff review.");
    return singleShot("agent mode off");
  }

  assertDiffFits(params.agentDiff, {
    mode: "agent review",
    setting: "agent-max-diff-size",
    limit: params.agentMaxDiffSize,
  });

  let snapshot: Awaited<ReturnType<typeof createRepoSnapshot>>;
  try {
    const headSha = params.headSha || (await fetchHeadSha(params.octokit, params.owner, params.repo, params.prNumber));
    if (!params.headSha) params.usage?.configure({ head_sha: headSha, head_provenance: "observed" });
    reporter.setMode("code review (agent)");
    reporter.setStep("Downloading the repository snapshot for context…");
    snapshot = await createRepoSnapshot(params.octokit as any, params.owner, params.repo, headSha);
  } catch (error) {
    core.warning(`Could not prepare repository snapshot (${error}); running single-shot diff review.`);
    reporter.setStep("Couldn't download the repository — running a diff-only review…");
    return fallback(error, "repository snapshot unavailable");
  }

  try {
    core.info(`Running agent review (max ${params.agentMaxTurns} turns)...`);
    const result = await runAgentReview({
      llm: params.llm,
      toolbox: new ReviewToolbox(snapshot.root),
      annotatedDiff: annotateDiffWithLineNumbers(params.agentDiff),
      changedFiles: params.changedFiles,
      instructions: params.reviewInstructions,
      budgets: { maxTurns: params.agentMaxTurns },
      onProgress: (progress) => reporter.setAgentProgress(progress),
    });
    params.usage?.recordAgentActivity(result.turns, result.toolCalls, result.compactions);
    const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
    const compactions = result.compactions ? ` · ${plural(result.compactions, "compaction")}` : "";
    return {
      content: result.content,
      stats: `agent review: ${plural(result.turns, "turn")} · ${plural(result.toolCalls, "tool call")}${compactions}`,
    };
  } catch (error) {
    if (error instanceof CompletionLengthError) throw error;
    // Cancellation is terminal: a caller abort must not start another physical request.
    if (isCancellationError(error)) throw error;
    // A refused account would refuse the diff-only review too; the caller moves to another one.
    if (params.llm.refusedStatus !== undefined) throw error;
    // Handle fallback rejection before the asynchronous snapshot cleanup in finally.
    if (error instanceof ToolsUnsupportedError) {
      core.warning(`${error.message}. Running single-shot diff review instead.`);
      reporter.setStep("Model doesn't support tool calling — running a diff-only review…");
      return await fallback(error, "model has no tool support");
    }
    core.warning(`Agent review failed (${error}); running single-shot diff review instead.`);
    reporter.setStep("Agent review failed — retrying as a diff-only review…");
    return await fallback(error, "agent review failed");
  } finally {
    await snapshot.cleanup();
  }
}

async function fetchHeadSha(
  octokit: ReturnType<typeof github.getOctokit>,
  owner: string,
  repo: string,
  prNumber: number
): Promise<string> {
  const { data } = await octokit.rest.pulls.get({ owner, repo, pull_number: prNumber });
  return data.head.sha;
}

async function runSummary(llm: LLMClient, diff: string, maxDiffSize: number) {
  assertDiffFits(diff, { mode: "summary", setting: "max-diff-size", limit: maxDiffSize });
  const systemPrompt = getSummaryPrompt();
  const userContent = buildSummaryInput(diff);
  core.info("Getting PR summary...");
  return await llm.chatCompletion(systemPrompt, userContent, false, { phase: "summary" });
}

function buildReviewInput(diff: string): string {
  const annotated = annotateDiffWithLineNumbers(diff);
  return [
    "Review the following code diff and return only the strict JSON object described in the system prompt.",
    "Each line is prefixed with its line number in the NEW file (blank for removed lines and headers).",
    "For any line-specific finding, copy that exact number into the `line` field. Do not guess or recount.",
    "---",
    "CODE DIFF:",
    "```diff",
    annotated,
    "```",
  ].join("\n");
}

function buildSummaryInput(diff: string): string {
  return [
    "Summarize the following pull request diff. Provide:",
    "1. High-level overview of what changed",
    "2. Key files affected",
    "3. Any notable patterns or patterns that could be improved",
    "Be concise but informative.",
    "---",
    "CODE DIFF:",
    "```diff",
    diff,
    "```",
  ].join("\n");
}

export const actionCompletion = run();
