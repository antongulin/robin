import { EstimatedRequestBudgetError, EstimatedRequestTokenBudget, assertRequestFits, parseEstimatedRequestTokenBudget, resolveOutputTokenCap } from "./request-budget";
import { UsageLedger, UsageAttempt, UsageContext, AttemptTrigger, CompatibilityAdjustment } from "./usage-report";
import { randomUUID } from "node:crypto";
import { OpenAI } from "openai";
import type { Headers } from "openai/core";
import { REVIEW_JSON_SCHEMA } from "./prompts/review-schema";
import {
  DEFAULT_LLM_COMPLETION_ATTEMPTS,
  DEFAULT_LLM_ROUTER_FIRST_CHUNK_MS,
  DEFAULT_LLM_TEMPERATURE,
  DEFAULT_LLM_TIMEOUT_MS,
  LLM_WAIT_LOG_INTERVAL_MS,
  LEASED_RATE_LIMIT_MAX_MS,
} from "./config";
import {
  accountRefusalStatus,
  has429Status,
  computeRateLimitRetryDelayMs,
  computeRetryDelayMs,
  delayMs,
  DroppableRequestParam,
  errorMessage,
  findUnsupportedRequestParam,
  getLlmCompletionAttemptCount,
  getLlmRateLimitAttemptCount,
  isCancellationError,
  isInvalidReasoningEffortError,
  isOpenRouterRouterModel,
  isContextLengthError,
  isRateLimitError,
  isRetriableLlmError,
  isToolCalledDespiteNone,
  isToolChoiceRejection,
  isToolsUnsupportedError,
  isUnsupportedReasoningEffortError,
  LlmRequestCancelledError,
  openRouterStallError,
  parseRetryAfterMs,
  requestTimeoutPhase,
  resolveLlmTimeoutMs,
  shouldUseJsonResponseMode,
  throwIfAborted,
} from "./llm-retry";
import {
  detectLlmProvider,
  isOpenCodeGoEndpoint,
  isOpenCodeZenEndpoint,
  isMistralEndpoint,
  normalizeMistralErrorBody,
  isOpenAIReasoningModel,
  LlmProvider,
  normalizeLlmBaseUrl,
} from "./llm-provider";
import { ReasoningFallbackReason } from "./reasoning-fallback";
import * as core from "@actions/core";

class MistralCompatibleOpenAI extends OpenAI {
  protected override makeStatusError(status: number | undefined, error: NonNullable<unknown> | undefined,
    message: string | undefined, headers: Headers | undefined) {
    return super.makeStatusError(status, normalizeMistralErrorBody(status, error) as NonNullable<unknown> | undefined, message, headers);
  }
}

function textFromContentParts(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  return content.filter(part => part && typeof part === "object" && part.type === "text" && typeof part.text === "string")
    .map(part => part.text as string).join("");
}

export type ChatMessage =
  | Exclude<OpenAI.Chat.Completions.ChatCompletionMessageParam, OpenAI.Chat.Completions.ChatCompletionAssistantMessageParam>
  | (OpenAI.Chat.Completions.ChatCompletionAssistantMessageParam & {
      /** Private provider metadata, replayed unchanged only on its own assistant message. */
      reasoning_content?: string;
      /** Private native content of this turn; valid only behind the unedited history that produced it. */
      native_content?: readonly unknown[];
    });
export type ToolDefinition = OpenAI.Chat.Completions.ChatCompletionTool;

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ChatCompletionResult {
  content: string;
  /** Private assistant replay metadata; never use as visible review or summary text. */
  reasoningContent?: string;
  /** Private native content for replay; never use as visible review or summary text. */
  nativeContent?: readonly unknown[];
  model?: string;
  toolCalls?: ToolCall[];
  finishReason?: string;
  usage?: CompletionUsage;
}

/** Safe token counts only; reasoning_tokens comes from completion_tokens_details. */
export interface CompletionUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  reasoning_tokens?: number;
  cached_input_tokens?: number;
}

/** An explicitly truncated completion must not be accepted or retried unchanged. */
export class CompletionLengthError extends Error {
  readonly finishReason = "length";

  constructor(readonly usage?: CompletionUsage) {
    const counts = usage
      ? Object.entries(usage).map(([key, value]) => `${key}=${value}`).join(", ")
      : "";
    // Only when the budget clearly went to reasoning: a count that is missing or below the
    // completion total cannot establish that, and the message must stay unchanged there.
    const reasoning = usage?.reasoning_tokens;
    const completion = usage?.completion_tokens;
    const reasoningExhausted =
      typeof reasoning === "number" && typeof completion === "number" &&
      completion > 0 && reasoning >= completion;
    const reasoningNote = reasoningExhausted
      ? ` Reasoning used the whole output budget (reasoning_tokens=${reasoning}, completion_tokens=${completion}), so no answer text was produced: raise max-output-tokens or lower reasoning-effort.`
      : "";
    super(
      `Incomplete LLM output (finish_reason=length${counts ? `; ${counts}` : ""}). Partial text and tool calls were discarded.${reasoningNote}`
    );
    this.name = "CompletionLengthError";
  }
}

/** The model declined to answer. The same request would be declined again, so it is not retried. */
export class CompletionRefusedError extends Error {
  constructor(category?: string) {
    super(`The model refused this request (stop_reason=refusal${category ? `, category=${category}` : ""}). Partial text and tool calls were discarded.`);
    this.name = "CompletionRefusedError";
  }
}

/** Unknown completion metadata must not become diagnostic text. */
function finishReasonLabel(reason: unknown): string {
  return typeof reason === "string" && ["stop", "length", "tool_calls", "content_filter", "function_call"].includes(reason)
    ? reason : "unknown";
}

/** Provider bodies can echo credentials and private replay. Only local labels leave this boundary. */
function providerFailureSummary(error: unknown): string {
  const value = error && typeof error === "object" ? (error as { status?: unknown }).status : undefined;
  const status = typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599
    ? value : undefined;
  const suffix = status === undefined ? "" : ` (HTTP ${status})`;
  if (isContextLengthError(error)) return `Provider context or payload limit exceeded${suffix}`;
  if (/^OpenRouter stall: no first response within \d+ ms$/.test(errorMessage(error))) {
    return "OpenRouter stall: no first response";
  }
  const category = status === 401 ? "Provider authentication failed"
    : status === 403 ? "Provider access denied"
      : status === 404 ? "Provider endpoint unavailable"
        : status === 429 ? "Provider rate limit exceeded"
          : status !== undefined && status >= 500 ? "Provider server error"
            : status === 400 || status === 422 ? "Provider rejected request parameters"
              : "Provider request failed";
  return category + suffix;
}

/** Identifies an LLM request failure while retaining its native provider cause internally. */
export class LLMRequestError extends Error {
  constructor(message: string, options: ErrorOptions) {
    super(message, options);
    this.name = "LLMRequestError";
  }
}

export function extractUsage(value: unknown): CompletionUsage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const details = raw.completion_tokens_details;
  const counts: Record<keyof CompletionUsage, unknown> = {
    prompt_tokens: raw.prompt_tokens,
    completion_tokens: raw.completion_tokens,
    total_tokens: raw.total_tokens,
    cached_input_tokens: raw.prompt_tokens_details && typeof raw.prompt_tokens_details === "object"
      ? (raw.prompt_tokens_details as Record<string, unknown>).cached_tokens : undefined,
    reasoning_tokens: details && typeof details === "object"
      ? (details as Record<string, unknown>).reasoning_tokens
      : undefined,
  };
  const usage: CompletionUsage = {};
  for (const key of Object.keys(counts) as (keyof CompletionUsage)[]) {
    const count = counts[key];
    if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) {
      usage[key] = count;
    }
  }
  return Object.keys(usage).length > 0 ? usage : undefined;
}

function extractReasoningContent(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const content = (value as { reasoning_content?: unknown }).reasoning_content;
  return typeof content === "string" ? content : undefined;
}

export interface ToolChatOptions {
  usageContext?: UsageContext;
  /** "none" asks for a final text answer while keeping the tool definitions the history needs. */
  toolChoice?: "auto" | "none";
  /**
   * Per-call cancellation. Additive: when omitted nothing changes. Aborting is terminal for
   * this call — no outer or compatibility retry — and the signal is never serialized.
   */
  signal?: AbortSignal;
}

/** Optional per-request controls; kept separate from `usageContext` so accounting stays intact. */
export interface RequestControl {
  /** Terminal per-call cancellation; never sent to the provider. */
  signal?: AbortSignal;
}

/** The provider or model cannot take `tools`; callers should fall back to a plain completion. */
export class ToolsUnsupportedError extends Error {
  constructor(cause: unknown) {
    super(`Model does not support tool calling: ${providerFailureSummary(cause)}`, { cause });
    this.name = "ToolsUnsupportedError";
  }
}

export interface CompletionOptions {
  usageContext?: UsageContext;
  jsonResponseMode: boolean;
  tools?: ToolDefinition[];
  toolChoice?: "auto" | "none";
  signal?: AbortSignal;
}

export type LlmProgressHandler = (detail: string) => void | Promise<void>;

type ReasoningRequest = {
  /** OpenRouter-style reasoning object (default shape). */
  reasoning?: { effort: string; exclude: boolean };
  /** OpenAI-native reasoning control, sent to OpenAI and the official OpenCode Go endpoint. */
  reasoning_effort?: string;
};

type ChatRequest = Omit<OpenAI.Chat.Completions.ChatCompletionCreateParams, "reasoning_effort"> &
  ReasoningRequest;

/** One provider request: the exact body to send, and the request facts the usage ledger records. */
export interface ProviderRequest {
  body: object;
  stream: boolean;
  effort?: { field: string; value: string };
  outputLimit?: { field: string; value: number };
}

type TokenLimitParam = "max_tokens" | "max_completion_tokens";

export class LLMClient {
  protected client: OpenAI;
  protected model: string;
  private provider: LlmProvider;
  private openCodeGo: boolean;
  private readonly openCodeZen: boolean;
  private readonly mistral: boolean;
  protected maxOutputTokens?: number;
  private maxAttempts: number;
  /** Attempts allowed for native 429s; equals `maxAttempts` when the caller configured one. */
  private rateLimitAttempts: number;
  private routerModel: boolean;
  private temperature: number;
  private onProgress?: LlmProgressHandler;
  protected reasoningEffort?: string;
  protected reasoningFallbackActive = false;
  private reasoningFallbackReason?: ReasoningFallbackReason;
  /** Request-shape compatibility state; adjusted once per rejected parameter and kept for the run. */
  private sendTemperature = true;
  /** JSON-mode shape: strict schema first, then plain JSON-object mode, then nothing. */
  private responseFormat: "json_schema" | "json_object" | "none" = "json_schema";
  private tokenLimitParam: TokenLimitParam | undefined = "max_tokens";
  private droppedParams: DroppableRequestParam[] = [];
  /** `tool_choice: "none"` failed at this provider; later no-tools requests omit `tools` instead. */
  private toolChoiceNoneRejected = false;
  /** Set once a leased account is refused; every later call repeats it without a request. */
  private refusal?: { status: number; error: LLMRequestError };
  /** Start of a leased account's 429 streak. It outlives a call, which a caller's deadline can cut short. */
  private first429At?: number;

  constructor(
    baseUrl: string,
    apiKey: string,
    model: string,
    maxOutputTokens?: number,
    timeoutMs = DEFAULT_LLM_TIMEOUT_MS,
    maxAttempts = DEFAULT_LLM_COMPLETION_ATTEMPTS,
    temperature = DEFAULT_LLM_TEMPERATURE,
    onProgress?: LlmProgressHandler,
    reasoningEffort?: string,
    protected readonly usageLedger?: UsageLedger,
    private readonly estimatedRequestTokenBudget: EstimatedRequestTokenBudget = "off",
    private readonly leasedAccount = false
  ) {
    this.model = model;
    this.temperature = temperature;
    this.routerModel = isOpenRouterRouterModel(model);
    this.onProgress = onProgress;
    this.reasoningEffort = reasoningEffort?.trim() || undefined;
    this.estimatedRequestTokenBudget = parseEstimatedRequestTokenBudget(estimatedRequestTokenBudget);
    this.maxOutputTokens = resolveOutputTokenCap(maxOutputTokens, this.estimatedRequestTokenBudget);
    this.maxAttempts = getLlmCompletionAttemptCount(maxAttempts, model);
    this.rateLimitAttempts = getLlmRateLimitAttemptCount(maxAttempts, model);
    const effectiveTimeoutMs = resolveLlmTimeoutMs(model, timeoutMs);

    const normalizedBaseUrl = normalizeLlmBaseUrl(baseUrl);
    this.provider = detectLlmProvider(normalizedBaseUrl);
    this.openCodeGo = isOpenCodeGoEndpoint(normalizedBaseUrl);
    this.openCodeZen = isOpenCodeZenEndpoint(normalizedBaseUrl);
    this.mistral = isMistralEndpoint(normalizedBaseUrl);
    if (normalizedBaseUrl !== baseUrl.trim()) {
      core.info(`Normalized LLM base URL: ${baseUrl} -> ${normalizedBaseUrl}`);
    }

    core.info(
      `Initializing LLM client: baseUrl=${normalizedBaseUrl}, provider=${this.provider}, model=${model}, timeout=${effectiveTimeoutMs} ms, maxAttempts=${this.maxAttempts}, rateLimitAttempts=${this.rateLimitAttempts}, temperature=${this.temperature}`
    );

    // ponytail: chatCompletion owns retries; SDK maxRetries × 10-min timeout burned whole job budgets
    const defaultHeaders = this.openCodeGo
      ? { "x-opencode-session": randomUUID(), "user-agent": "robin-review/2" }
      : undefined;
    const Client = this.mistral ? MistralCompatibleOpenAI : OpenAI;
    this.client = new Client({
      baseURL: normalizedBaseUrl,
      apiKey: apiKey || "ollama",
      maxRetries: 0,
      timeout: effectiveTimeoutMs,
      defaultHeaders,
    });

    if (this.mistral && this.reasoningEffort) {
      core.info("Mistral API detected — sending reasoning-effort as native reasoning_effort. Rejected values fall back once without reasoning; tool-calling turns may skip reasoning.");
    }

    if (this.routerModel) {
      core.info(
        `OpenRouter router model — ${DEFAULT_LLM_ROUTER_FIRST_CHUNK_MS / 1000}s first-chunk stall detect, ${effectiveTimeoutMs / 1000}s stream cap, provider fallbacks.`
      );
    }

    if (isOpenAIReasoningModel(model)) {
      // o-series / GPT-5 / codex reject sampling controls and the legacy token cap outright.
      this.sendTemperature = false;
      this.tokenLimitParam = "max_completion_tokens";
      core.info(
        `OpenAI reasoning model detected — omitting temperature and using max_completion_tokens.`
      );
    }

    // A subclass speaks the provider's native API, where this limit does not apply.
    if (this.provider === "anthropic" && new.target === LLMClient) {
      if (this.reasoningEffort) {
        core.info(
          "Anthropic's OpenAI-compatible endpoint ignores reasoning-effort controls; reasoning-effort is not sent. Claude decides its own thinking depth."
        );
      }
    }
  }

  /** Optional parameters the current request shape includes, in fallback-check order. */
  private sentDroppableParams(request: ChatRequest): DroppableRequestParam[] {
    const sent: DroppableRequestParam[] = [];
    if (request.temperature !== undefined) sent.push("temperature");
    if (request.max_tokens !== undefined) sent.push("max_tokens");
    if (request.max_completion_tokens !== undefined) sent.push("max_completion_tokens");
    if (request.response_format !== undefined) sent.push("response_format");
    return sent;
  }

  /**
   * Adjust the request shape once for a parameter the provider rejected. Returns true when
   * the request should be rebuilt and re-sent. Each parameter can trigger at most one
   * adjustment per client so normal retries are not multiplied. Token-limit rejections are
   * handled asymmetrically: the cap is never silently removed while the other field name
   * has not been tried, and if both field names are rejected the provider error surfaces.
   */
  private applyParameterFallback(error: unknown, request: ChatRequest): boolean {
    const param = findUnsupportedRequestParam(error, this.sentDroppableParams(request));
    if (!param) return false;
    // Anthropic's OpenAI-compatible endpoint ignores response_format, so there is no plain JSON
    // mode to step down to; rely on the prompt and the markdown fallback parser instead.
    if (param === "response_format" && this.responseFormat === "json_schema" && this.provider !== "anthropic") {
      this.responseFormat = "json_object";
      core.warning(
        `Provider rejected the JSON schema response_format (${providerFailureSummary(error)}). Retrying once with plain JSON-object mode and keeping that shape for the rest of this run.`
      );
      return true;
    }
    if (this.droppedParams.includes(param)) return false;

    let action: string;
    switch (param) {
      case "temperature":
        this.droppedParams.push(param);
        this.sendTemperature = false;
        action = "omitting temperature (the model uses its default)";
        break;
      case "max_tokens":
      case "max_completion_tokens": {
        // Preserve the configured cap by trying the other field name before ever giving up.
        const other: TokenLimitParam =
          param === "max_tokens" ? "max_completion_tokens" : "max_tokens";
        this.droppedParams.push(param);
        if (this.droppedParams.includes(other)) {
          // Both spellings have now been rejected. Never fall back to an uncapped request for a
          // configured cap — surface the provider's error instead.
          core.error(
            `Provider rejected both max_tokens and max_completion_tokens (${providerFailureSummary(error)}). ` +
              "The configured max-output-tokens cap cannot be enforced on this endpoint, so the request is not sent uncapped."
          );
          return false;
        }
        this.tokenLimitParam = other;
        action = `sending ${other} instead of ${param}`;
        break;
      }
      case "response_format":
        this.droppedParams.push(param);
        this.responseFormat = "none";
        action = "omitting response_format (the review parser falls back to markdown)";
        break;
    }

    core.warning(
      `Provider rejected the ${param} parameter (${providerFailureSummary(error)}). Retrying once ${action} and keeping that shape for the rest of this run.`
    );
    return true;
  }

  private retryContext() {
    return { model: this.model };
  }

  getReasoningFallbackReason(): ReasoningFallbackReason | undefined {
    return this.reasoningFallbackReason;
  }

  /** The status with which the provider refused a leased account; undefined otherwise. */
  get refusedStatus(): number | undefined {
    return this.refusal?.status;
  }

  private async progress(detail: string): Promise<void> {
    if (!this.onProgress) return;
    try {
      await this.onProgress(detail);
    } catch (error) {
      core.warning(`LLM progress update failed (non-fatal): ${error}`);
    }
  }

  async chatCompletion(
    systemPrompt: string,
    userContent: string,
    jsonResponseMode = false,
    usageContext?: UsageContext,
    control?: RequestControl
  ): Promise<ChatCompletionResult> {
    return this.complete(
      [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
      { jsonResponseMode, usageContext, signal: control?.signal }
    );
  }

  /**
   * One turn of a tool-calling conversation. Returns the assistant text and any tool calls.
   * Throws ToolsUnsupportedError (without retrying) when the provider rejects `tools`.
   */
  async chatWithTools(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    options: ToolChatOptions = {}
  ): Promise<ChatCompletionResult> {
    return this.complete(messages, {
      jsonResponseMode: false,
      tools,
      toolChoice: options.toolChoice,
      usageContext: options.usageContext,
      signal: options.signal,
    });
  }

  private async complete(
    messages: ChatMessage[],
    options: CompletionOptions
  ): Promise<ChatCompletionResult> {
    if (this.refusal) throw this.refusal.error;
    const logicalCall = this.usageLedger?.startCall() ?? 0;
    let trigger: AttemptTrigger = "initial";
    let lastFinishReason = "unknown";
    let lastError: unknown;
    // The cap applied to the current attempt. A native 429 raises it to the longer rate-limit
    // schedule; any other failure falls back to the ordinary count, so non-429 behavior is
    // unchanged and a mixed sequence stays bounded. Each warning is logged against the limit that
    // governed that attempt, before the next limit is chosen.
    let attemptLimit = this.maxAttempts;
    // Never truncate ordinary retries: the ceiling covers both caps and each iteration still
    // stops at `attemptLimit`.
    const attemptCeiling = Math.max(this.maxAttempts, this.rateLimitAttempts);
    let attemptsMade = 0;
    const timeLeftOn429 = () => this.first429At! + LEASED_RATE_LIMIT_MAX_MS - Date.now();

    for (let attempt = 1; attempt <= attemptCeiling; attempt++) {
      attemptsMade = attempt;
      throwIfAborted(options.signal);
      const useJson = shouldUseJsonResponseMode(attempt, options.jsonResponseMode);
      let rateLimited = false;
      let attemptStartedAt = Date.now();
      let waitTimer: ReturnType<typeof setInterval> | undefined;

      try {
        core.info(`LLM attempt ${attempt}/${attemptLimit}: waiting for provider...`);
        await this.progress(
          `Waiting for provider (attempt ${attempt}/${attemptLimit})…`
        );
        attemptStartedAt = Date.now();
        // Visibility only: a stalled attempt must not look identical to a slow one. The status
        // comment keeps its own heartbeat, so this never calls `progress`.
        waitTimer = setInterval(() => {
          const seconds = Math.round((Date.now() - attemptStartedAt) / 1000);
          core.info(`LLM attempt ${attempt}/${attemptLimit}: still waiting for provider (${seconds} s elapsed)`);
        }, LLM_WAIT_LOG_INTERVAL_MS);
        waitTimer.unref?.();
        const result = await this.performRequest(messages, { ...options, jsonResponseMode: useJson }, logicalCall, attempt, trigger);
        this.first429At = undefined;
        // An aborted caller discards any late result: cancellation is terminal, never a success.
        throwIfAborted(options.signal);

        if (result.finishReason === "length") {
          throw new CompletionLengthError(result.usage);
        }
        if (result.content || result.toolCalls?.length) {
          if (!this.routerModel) {
            this.logResolvedModel(result.model || this.model);
          }
          return result;
        }

        trigger = "outer-empty-retry";
        lastFinishReason = finishReasonLabel(result.finishReason);
        core.warning(
          `LLM attempt ${attempt}/${attemptLimit}: empty content${useJson ? " (json mode)" : ""}`
        );
        // Empty content is not a rate-limit path, so an earlier 429 must not keep the longer cap.
        // The last error is deliberately kept: a retriable failure followed by empty replies still
        // reports that provider failure, exactly as before the rate-limit schedule existed.
        attemptLimit = this.maxAttempts;
      } catch (error) {
        // Cancellation is terminal: no retry, no compatibility step, no stall reclassification.
        if (options.signal?.aborted || isCancellationError(error)) throw new LlmRequestCancelledError();
        const limited = this.leasedAccount && has429Status(error);
        this.first429At = limited ? this.first429At ?? Date.now() : undefined;
        if (error instanceof CompletionLengthError || error instanceof CompletionRefusedError ||
          error instanceof EstimatedRequestBudgetError) throw error;
        trigger = "outer-error-retry";
        lastError = error;
        if (options.tools && isToolsUnsupportedError(error)) {
          throw new ToolsUnsupportedError(error);
        }
        rateLimited = isRateLimitError(error);
        const timeoutPhase = requestTimeoutPhase(error);
        if (timeoutPhase) {
          const seconds = Math.round((Date.now() - attemptStartedAt) / 1000);
          core.warning(
            timeoutPhase === "before-response"
              ? `LLM attempt ${attempt}/${attemptLimit} timed out after ${seconds} s with no response from the provider.`
              : `LLM attempt ${attempt}/${attemptLimit} timed out after ${seconds} s: the provider started a response, then stopped sending data.`
          );
        }
        core.warning(`LLM attempt ${attempt}/${attemptLimit} failed: ${providerFailureSummary(error)}`);
        attemptLimit = rateLimited ? this.rateLimitAttempts : this.maxAttempts;
        const refused = this.leasedAccount ? accountRefusalStatus(error) : undefined;

        if (refused !== undefined || (limited && timeLeftOn429() <= 0) ||
          !isRetriableLlmError(error, this.retryContext()) || attempt >= attemptLimit) {
          const attempts = `${attempt} attempt${attempt === 1 ? "" : "s"}`;
          core.error(`LLM API error after ${attempts}: ${providerFailureSummary(error)}`);
          const failure = new LLMRequestError(`Failed to get response from LLM: ${providerFailureSummary(error)}`, { cause: error });
          const status = refused ?? (limited ? 429 : undefined);
          if (status !== undefined) this.refusal = { status, error: failure };
          throw failure;
        }
      } finally {
        // Stops on success, failure, length error, budget error and cancellation.
        if (waitTimer) clearInterval(waitTimer);
      }

      // The loop ceiling covers the longer rate-limit schedule; stop at this attempt's cap.
      if (attempt >= attemptLimit) break;

      let waitMs = rateLimited
        ? computeRateLimitRetryDelayMs(attempt, parseRetryAfterMs(lastError))
        : computeRetryDelayMs(attempt, this.retryContext());
      if (this.first429At !== undefined) waitMs = Math.min(waitMs, timeLeftOn429());
      const reason = lastError === undefined ? "empty response" : providerFailureSummary(lastError);
      core.info(`Retrying LLM request in ${waitMs} ms (attempt ${attempt + 1}/${attemptLimit})...`);
      await this.progress(
        `Attempt ${attempt} did not succeed (${reason}). Retrying in ${Math.round(waitMs / 1000)}s…`
      );
      await delayMs(waitMs, options.signal);
    }

    if (lastError && isRetriableLlmError(lastError, this.retryContext())) {
      core.error(`LLM API error after ${attemptsMade} attempts: ${providerFailureSummary(lastError)}`);
      throw new LLMRequestError(
        `Failed to get response from LLM after ${attemptsMade} attempts: ${providerFailureSummary(lastError)}`,
        { cause: lastError }
      );
    }

    throw new Error(
      `Empty response from LLM after ${attemptsMade} attempts (finish_reason=${lastFinishReason})`
    );
  }

  /**
   * One completion request. If the provider rejects an optional part of the request —
   * the reasoning control (unsupported or invalid value) or a parameter such as
   * `temperature` / `max_tokens` that newer models refuse — warn, adjust the request
   * shape once, and re-send. OpenCode Go keeps every configured effort and surfaces
   * its rejection instead of omitting it. Every adjustment is one-shot and sticks for
   * the rest of the run, so the loop is bounded and normal retries are not multiplied.
   */
  private async performRequest(
    messages: ChatMessage[],
    options: CompletionOptions,
    logicalCall: number,
    outerAttempt: number,
    trigger: AttemptTrigger
  ): Promise<ChatCompletionResult> {
    let compatibility = 0;
    for (;;) {
      // Checked before the physical ledger row and dispatch, and again after any awaited
      // progress or compatibility work above.
      throwIfAborted(options.signal);
      // Here, so that it holds for every client's own request format. Leaving out both, not only
      // `tool_choice`, keeps the model from calling a tool instead.
      const request = this.prepareRequest(messages, this.toolChoiceNoneRejected && options.toolChoice === "none"
        ? { ...options, tools: undefined, toolChoice: undefined } : options);
      assertRequestFits(request.body, this.estimatedRequestTokenBudget, request.outputLimit?.value);
      const record = this.usageLedger?.begin(options.usageContext, logicalCall, outerAttempt, ++compatibility,
        compatibility > 1 ? "compatibility-retry" : trigger, {
          model: this.model, stream: request.stream,
          effort: request.effort?.value, effortField: request.effort?.field,
          effortRemoved: this.reasoningFallbackActive,
          output: request.outputLimit?.value, outputField: request.outputLimit?.field,
        });
      let outcome: "accepted" | "empty" | "length" | "error" = "error";
      let adjustment: CompatibilityAdjustment | null = null;
      try {
        const result = await this.sendRequest(request, record, options.signal);
        throwIfAborted(options.signal);
        outcome = result.finishReason === "length" ? "length" : result.content || result.toolCalls?.length ? "accepted" : "empty";
        return result;
      } catch (error) {
        this.usageLedger?.captureError(record, error);
        if (options.signal?.aborted || isCancellationError(error)) throw new LlmRequestCancelledError();
        adjustment = await this.adjustRequest(error, request);
        if (!adjustment) throw error;
      } finally {
        this.usageLedger?.finish(record, outcome, adjustment);
      }
    }
  }

  /** Build one request in the provider's wire format. A native client overrides this, `sendRequest` and `adjustRequest`. */
  protected prepareRequest(messages: ChatMessage[], options: CompletionOptions): ProviderRequest {
    const body = this.buildMessagesRequest(messages, options);
    const effort = body.reasoning?.effort ?? body.reasoning_effort;
    const outputLimit = body.max_tokens ?? body.max_completion_tokens;
    return {
      body,
      stream: this.routerModel,
      ...(effort !== undefined ? { effort: { field: body.reasoning ? "reasoning" : "reasoning_effort", value: effort } } : {}),
      ...(typeof outputLimit === "number"
        ? { outputLimit: { field: body.max_tokens !== undefined ? "max_tokens" : "max_completion_tokens", value: outputLimit } } : {}),
    };
  }

  protected sendRequest(request: ProviderRequest, record?: UsageAttempt, signal?: AbortSignal): Promise<ChatCompletionResult> {
    return this.dispatch(request.body as ChatRequest, record, signal);
  }

  /** Change the request shape after a rejection; null means the error surfaces as it is. */
  protected async adjustRequest(error: unknown, request: ProviderRequest): Promise<CompatibilityAdjustment | null> {
    if (!this.openCodeGo && this.provider !== "anthropic") {
      const reason = isUnsupportedReasoningEffortError(error, this.reasoningEffort)
        ? "unsupported"
        : isInvalidReasoningEffortError(error, this.reasoningEffort)
          ? "invalid-value"
          : undefined;
      if (reason && await this.applyReasoningFallback(error, reason)) return "reasoning";
    }
    const body = request.body as ChatRequest;
    if (!this.applyParameterFallback(error, body)) {
      return this.applyToolChoiceFallback(error, body) ? "tool-choice" : null;
    }
    const param = findUnsupportedRequestParam(error, this.sentDroppableParams(body));
    return param === "temperature" ? "temperature" : param === "response_format" ? "response-format" : "output-limit";
  }

  /** One-shot: the rebuilt request has no `tool_choice`. */
  private applyToolChoiceFallback(error: unknown, request: ChatRequest): boolean {
    if (request.tool_choice !== "none" || !isToolChoiceRejection(error)) return false;
    this.toolChoiceNoneRejected = true;
    const refused = isToolCalledDespiteNone(error)
      ? `The model called a tool although tool_choice was "none", and the provider refused the answer (${providerFailureSummary(error)}).`
      : `Provider rejected the tool_choice parameter (${providerFailureSummary(error)}).`;
    core.warning(
      `${refused} Retrying once without tools and tool_choice and keeping that shape for later no-tools requests of this run.`
    );
    return true;
  }

  protected async applyReasoningFallback(error: unknown, fallbackReason: ReasoningFallbackReason): Promise<boolean> {
    if (this.reasoningFallbackActive || !this.reasoningEffort) return false;

    this.reasoningFallbackActive = true;
    this.reasoningFallbackReason = fallbackReason;
    core.warning(
      `Provider rejected the configured reasoning effort as ${fallbackReason === "invalid-value" ? "invalid" : "unsupported"} (${providerFailureSummary(error)}). ` +
        "Retrying once without the reasoning parameter and continuing this run without reasoning controls."
    );
    await this.progress(
      fallbackReason === "invalid-value"
        ? "Provider rejected the configured reasoning effort — retrying without it…"
        : "Provider rejected reasoning controls — retrying without them…"
    );
    return true;
  }

  private async dispatch(request: ChatRequest, record?: UsageAttempt, signal?: AbortSignal): Promise<ChatCompletionResult> {
    return this.routerModel
      ? await this.streamChatCompletion(request, record, signal)
      : await this.blockingChatCompletion(request, record, signal);
  }

  private async blockingChatCompletion(request: ChatRequest, record?: UsageAttempt, signal?: AbortSignal): Promise<ChatCompletionResult> {
    const response = await this.client.chat.completions.create({
      ...(request as OpenAI.Chat.Completions.ChatCompletionCreateParams),
      stream: false,
    }, signal ? { signal } : undefined);
    this.usageLedger?.capture(record, response);
    this.usageLedger?.received(record);
    const toolCalls = this.extractToolCalls(response);
    const reasoningContent = extractReasoningContent(response.choices?.[0]?.message);
    return {
      content: this.extractMessageContent(response, toolCalls.length > 0),
      ...(reasoningContent !== undefined ? { reasoningContent } : {}),
      model: response.model || this.model,
      finishReason: response.choices?.[0]?.finish_reason ?? undefined,
      usage: extractUsage(response.usage),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
    };
  }

  /** Stream so the first SSE chunk (model id) proves OpenRouter routed; abort if none arrives. */
  private async streamChatCompletion(
    request: ChatRequest,
    record?: UsageAttempt,
    signal?: AbortSignal
  ): Promise<ChatCompletionResult> {
    const firstChunkMs = DEFAULT_LLM_ROUTER_FIRST_CHUNK_MS;
    const controller = new AbortController();
    let gotFirstChunk = false;
    let finishReason: string | undefined;
    let usage: CompletionUsage | undefined;
    // ponytail: timer starts before create() so a hung TCP/connect also fails at firstChunkMs
    let stallTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
      controller.abort();
    }, firstChunkMs);

    const clearStallTimer = () => {
      if (stallTimer) {
        clearTimeout(stallTimer);
        stallTimer = undefined;
      }
    };

    // The parent signal joins the first-chunk stall controller; the listener and timer are
    // always removed, and the parent signal itself is never serialized.
    const onParentAbort = () => controller.abort();
    if (signal) signal.addEventListener("abort", onParentAbort, { once: true });

    try {
      throwIfAborted(signal);
      const stream = await this.client.chat.completions.create(
        { ...(request as OpenAI.Chat.Completions.ChatCompletionCreateParams), stream: true },
        { signal: controller.signal }
      );

      const parts: string[] = [];
      const contentParts: string[] = [];
      const reasoningParts: string[] = [];
      const toolCallParts = new Map<number, ToolCall>();
      let resolvedModel = this.model;

      for await (const chunk of stream) {
        this.usageLedger?.capture(record, chunk);
        if (!gotFirstChunk) {
          gotFirstChunk = true;
          clearStallTimer();
          resolvedModel = chunk.model || resolvedModel;
          if (chunk.model && chunk.model !== this.model) {
            core.info(`LLM resolved model: ${chunk.model} (requested: ${this.model})`);
            await this.progress(`Routed to \`${chunk.model}\` — generating review…`);
          } else {
            core.info("OpenRouter stream started — provider accepted the request.");
            await this.progress("Provider accepted the request — generating review…");
          }
        }

        const choice = chunk.choices?.[0];
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        usage = extractUsage(chunk.usage) ?? usage;
        const delta = choice?.delta;
        const reasoningDelta = extractReasoningContent(delta);
        if (reasoningDelta !== undefined) reasoningParts.push(reasoningDelta);
        if (typeof delta?.content === "string" && delta.content) {
          parts.push(delta.content);
        }
        const arrayText = textFromContentParts(delta?.content);
        if (arrayText !== undefined) contentParts.push(arrayText);
        for (const toolDelta of delta?.tool_calls ?? []) {
          const index = toolDelta.index ?? 0;
          const current = toolCallParts.get(index) ?? { id: "", name: "", arguments: "" };
          if (toolDelta.id) current.id = toolDelta.id;
          if (toolDelta.function?.name) current.name += toolDelta.function.name;
          if (toolDelta.function?.arguments) current.arguments += toolDelta.function.arguments;
          toolCallParts.set(index, current);
        }
        if (chunk.model) {
          resolvedModel = chunk.model;
        }
      }

      // The SDK can end iteration on abort without throwing. Preserve observed usage as
      // nonfinal instead of marking a partial stream complete.
      throwIfAborted(signal);
      this.usageLedger?.received(record);
      const toolCalls = [...toolCallParts.entries()]
        .sort(([a], [b]) => a - b)
        .map(([index, call]) => ({ ...call, id: call.id || `call_${index}` }))
        .filter((call) => call.name);
      const stringContent = parts.join("");
      const arrayContent = contentParts.join("");
      return {
        content: stringContent.trim() === "" && !toolCalls.length && arrayContent.trim() ? arrayContent : stringContent,
        ...(reasoningParts.length > 0 ? { reasoningContent: reasoningParts.join("") } : {}),
        model: resolvedModel,
        finishReason,
        usage,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
      };
    } catch (error) {
      this.usageLedger?.captureError(record, error);
      clearStallTimer();
      // A caller abort is terminal and must not be reclassified as a router stall.
      if (signal?.aborted) throw new LlmRequestCancelledError();
      if (finishReason === "length") throw new CompletionLengthError(usage);
      if (!gotFirstChunk) {
        if ((request.tools && isToolsUnsupportedError(error)) || isContextLengthError(error) ||
          (request.tool_choice === "none" && isToolChoiceRejection(error))) {
          throw error;
        }
        // A 400/422 mentioning a reasoning request key or rejecting a parameter we sent is a
        // definitive client response, not a stalled router. Surface it even when the stricter
        // fallback classifiers reject it, so the provider's real validation error is not
        // replaced by a stall. Other failures keep the stall retry path.
        const status = Number((error as { status?: unknown })?.status);
        const mentionsReasoningObject = /\breasoning(?:[_-][\w.-]*)?\b/i.test(
          errorMessage(error)
        );
        const sentEffort = request.reasoning?.effort ?? request.reasoning_effort;
        if (
          sentEffort !== undefined &&
          (isUnsupportedReasoningEffortError(error, sentEffort) ||
            isInvalidReasoningEffortError(error, sentEffort) ||
            ((status === 400 || status === 422) && mentionsReasoningObject))
        ) {
          throw error;
        }
        if (findUnsupportedRequestParam(error, this.sentDroppableParams(request))) {
          throw error;
        }
        throw openRouterStallError(firstChunkMs, error);
      }
      throw error;
    } finally {
      if (signal) signal.removeEventListener("abort", onParentAbort);
      clearStallTimer();
    }
  }

  private buildRequest(
    systemPrompt: string,
    userContent: string,
    jsonResponseMode: boolean
  ): ChatRequest {
    return this.buildMessagesRequest(
      [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
      { jsonResponseMode }
    );
  }

  private buildMessagesRequest(messages: ChatMessage[], options: CompletionOptions): ChatRequest {
    const request: ChatRequest = {
      model: this.model,
      messages,
      stream: this.routerModel,
    };

    if (this.sendTemperature) {
      request.temperature = this.temperature;
    }

    if (this.maxOutputTokens && this.tokenLimitParam) {
      request[this.tokenLimitParam] = this.maxOutputTokens;
    }

    if (options.tools?.length) {
      request.tools = options.tools;
      if (options.toolChoice) {
        request.tool_choice = options.toolChoice;
      }
    } else if (options.jsonResponseMode && this.responseFormat !== "none") {
      // Many providers reject response_format combined with tools, so JSON mode is single-shot only.
      request.response_format =
        this.responseFormat === "json_schema"
          ? {
              type: "json_schema",
              json_schema: { name: "robin_review", strict: true, schema: REVIEW_JSON_SCHEMA },
            }
          : { type: "json_object" };
    }

    if (this.reasoningEffort && !this.reasoningFallbackActive) {
      if (this.provider === "openai" || this.openCodeGo || this.openCodeZen || this.mistral) {
        // These endpoints use the native top-level field.
        request.reasoning_effort = this.reasoningEffort;
      } else if (this.provider !== "anthropic") {
        // OpenRouter-style shape, also understood by many OpenAI-compatible gateways.
        // Anthropic's compatibility layer ignores reasoning controls, so nothing is sent there.
        request.reasoning = {
          effort: this.reasoningEffort,
          exclude: true,
        };
      }
    }

    if (this.routerModel) {
      // OpenRouter extension: try other providers when the first free route 404s.
      (request as ChatRequest & {
        provider?: { allow_fallbacks: boolean };
      }).provider = { allow_fallbacks: true };
    }

    return request;
  }

  private logResolvedModel(resolvedModel: string): void {
    if (resolvedModel && resolvedModel !== this.model) {
      core.info(`LLM resolved model: ${resolvedModel} (requested: ${this.model})`);
    } else {
      core.info(`LLM response model: ${resolvedModel}`);
    }
  }

  private extractToolCalls(response: OpenAI.Chat.Completions.ChatCompletion): ToolCall[] {
    const calls = response.choices?.[0]?.message?.tool_calls ?? [];
    return calls
      .filter((call) => call?.function?.name)
      .map((call, index) => ({
        id: call.id || `call_${index}`,
        name: call.function.name,
        arguments: call.function.arguments || "",
      }));
  }

  private extractMessageContent(
    response: OpenAI.Chat.Completions.ChatCompletion,
    hasToolCalls = false
  ): string {
    const choice = response.choices?.[0];
    if (!choice) {
      core.warning("LLM response has no choices array.");
      return "";
    }

    const content = choice.message?.content;
    if (typeof content === "string" && content.trim()) {
      return content;
    }
    if (hasToolCalls) {
      return "";
    }

    const arrayContent = textFromContentParts(content);
    if (arrayContent?.trim()) return arrayContent;

    core.warning(
      `LLM choice has no text content (finish_reason=${finishReasonLabel(choice.finish_reason)}).`
    );
    return "";
  }
}
