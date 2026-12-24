import Anthropic, { AnthropicError, APIConnectionTimeoutError } from "@anthropic-ai/sdk";
import * as core from "@actions/core";
import { DEFAULT_LLM_TIMEOUT_MS } from "./config";
import {
  ChatCompletionResult,
  ChatMessage,
  CompletionOptions,
  CompletionRefusedError,
  extractUsage,
  LLMClient,
  ProviderRequest,
} from "./llm-client";
import { normalizeLlmBaseUrl } from "./llm-provider";
import { errorMessage, isCancellationError, isUnsupportedReasoningEffortError } from "./llm-retry";
import type { CompatibilityAdjustment, UsageAttempt } from "./usage-report";

/** `max_tokens` is required here. Every current Claude model accepts this value. */
const DEFAULT_MAX_TOKENS = 64_000;
const CACHE = { cache_control: { type: "ephemeral" as const } };

/** Claude stop reasons in the finish reasons the shared client and the usage report know. */
const FINISH_REASONS: Partial<Record<Anthropic.StopReason, string>> = {
  end_turn: "stop",
  stop_sequence: "stop",
  tool_use: "tool_calls",
  max_tokens: "length",
  model_context_window_exceeded: "length",
  refusal: "content_filter",
};

type Turn = { role: "user" | "assistant"; content: Anthropic.ContentBlockParam[] };

/** Claude through Anthropic's Messages API. Retries, logs, budget and usage stay with `LLMClient`. */
export class AnthropicClient extends LLMClient {
  private readonly anthropic: Anthropic;

  constructor(...args: ConstructorParameters<typeof LLMClient>) {
    super(...args);
    const [baseUrl, apiKey, , , timeout = DEFAULT_LLM_TIMEOUT_MS] = args;
    this.anthropic = new Anthropic({
      // The SDK adds /v1 itself. Both values are explicit, so ANTHROPIC_* variables are never read.
      baseURL: normalizeLlmBaseUrl(baseUrl).replace(/\/v1$/, ""),
      apiKey,
      maxRetries: 0,
      timeout,
    });
    core.info("Using Anthropic's Messages API. llm-temperature is not sent: the API rejects it.");
  }

  protected override prepareRequest(messages: ChatMessage[], options: CompletionOptions): ProviderRequest {
    const effort = this.reasoningFallbackActive ? undefined : this.reasoningEffort;
    const maxTokens = this.maxOutputTokens ?? DEFAULT_MAX_TOKENS;
    const { system, turns } = toTurns(messages);
    // Only a tool conversation sends its input again. The markers cover the tools and system
    // prompt, the diff, and everything so far, so an edited history still finds the first two.
    const cache = options.tools?.length ? CACHE : {};
    Object.assign(system[system.length - 1] ?? {}, cache);
    Object.assign(turns[0].content[turns[0].content.length - 1], cache);
    const body: Anthropic.MessageCreateParamsStreaming = {
      model: this.model,
      max_tokens: maxTokens,
      stream: true,
      ...cache,
      system,
      messages: turns,
      ...(options.tools?.length ? {
        tools: options.tools.map(({ function: tool }) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.parameters as Anthropic.Tool.InputSchema,
        })),
      } : {}),
      ...(options.toolChoice === "none" ? { tool_choice: { type: "none" as const } } : {}),
      ...(effort ? { output_config: { effort: effort as Anthropic.OutputConfig["effort"] } } : {}),
    };
    return {
      body,
      stream: true,
      ...(effort ? { effort: { field: "output_config.effort", value: effort } } : {}),
      outputLimit: { field: "max_tokens", value: maxTokens },
    };
  }

  /** Always streamed: a long answer must not run into the HTTP client's wait for response headers. */
  protected override async sendRequest(
    request: ProviderRequest, record?: UsageAttempt, signal?: AbortSignal
  ): Promise<ChatCompletionResult> {
    const stream = this.anthropic.messages.stream(request.body as Anthropic.MessageStreamParams, { signal });
    let message: Anthropic.Message;
    try {
      message = await stream.finalMessage();
    } catch (error) {
      const partial = stream.currentMessage;
      if (partial) this.usageLedger?.capture(record, { model: partial.model, usage: toChatUsage(partial.usage) });
      throw toSharedError(error, partial !== undefined);
    }
    const finishReason = message.stop_reason ? FINISH_REASONS[message.stop_reason] : undefined;
    const usage = toChatUsage(message.usage);
    this.usageLedger?.capture(record, { model: message.model, usage, choices: [{ finish_reason: finishReason }] });
    this.usageLedger?.received(record);
    if (message.stop_reason === "refusal") throw new CompletionRefusedError(message.stop_details?.category ?? undefined);

    const toolCalls = message.content
      .filter((block): block is Anthropic.ToolUseBlock => block.type === "tool_use")
      .map((block) => ({ id: block.id, name: block.name, arguments: JSON.stringify(block.input) }));
    return {
      content: message.content.map((block) => (block.type === "text" ? block.text : "")).join(""),
      nativeContent: message.content,
      model: message.model,
      finishReason,
      usage: extractUsage(usage),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
    };
  }

  /** Effort is the only optional field, so a 400 that names it is always about its value or the model. */
  protected override async adjustRequest(error: unknown): Promise<CompatibilityAdjustment | null> {
    if ((error as { status?: unknown } | null)?.status !== 400 || !/\beffort\b/i.test(errorMessage(error))) return null;
    const reason = isUnsupportedReasoningEffortError(error, this.reasoningEffort) ? "unsupported" : "invalid-value";
    return (await this.applyReasoningFallback(error, reason)) ? "reasoning" : null;
  }
}

/** System text goes to its own field; tool results and the user text after them share one user turn. */
function toTurns(messages: ChatMessage[]): { system: Anthropic.TextBlockParam[]; turns: Turn[] } {
  const system: Anthropic.TextBlockParam[] = [];
  const turns: Turn[] = [];
  const add = (role: Turn["role"], ...content: Anthropic.ContentBlockParam[]) => {
    const last = turns[turns.length - 1];
    if (last?.role === role) last.content.push(...content);
    else turns.push({ role, content });
  };
  for (const message of messages) {
    const text = message.content as string | null | undefined;
    if (message.role === "system") {
      system.push({ type: "text", text: text ?? "" });
    } else if (message.role === "tool") {
      add("user", { type: "tool_result", tool_use_id: message.tool_call_id, content: text ?? "" });
    } else if (message.role !== "assistant") {
      add("user", { type: "text", text: text ?? "" });
    } else if (message.native_content) {
      add("assistant", ...(message.native_content as Anthropic.ContentBlockParam[]));
    } else {
      add("assistant",
        ...(text?.trim() ? [{ type: "text" as const, text }] : []),
        ...(message.tool_calls ?? []).map((call) => ({
          type: "tool_use" as const, id: call.id, name: call.function.name, input: JSON.parse(call.function.arguments),
        })));
    }
  }
  return { system, turns };
}

/** The chat-completions usage shape, in which `prompt_tokens` is all input, cache reads and writes included. */
function toChatUsage(usage: Anthropic.Usage) {
  const read = usage.cache_read_input_tokens ?? 0;
  const write = usage.cache_creation_input_tokens ?? 0;
  const prompt = usage.input_tokens + read + write;
  return {
    prompt_tokens: prompt,
    completion_tokens: usage.output_tokens,
    total_tokens: prompt + usage.output_tokens,
    prompt_tokens_details: { cached_tokens: read, cache_write_tokens: write },
    completion_tokens_details: { reasoning_tokens: usage.output_tokens_details?.thinking_tokens },
  };
}

/**
 * The SDK reports timeouts, dropped connections and errors inside a started stream without an HTTP
 * status. Give those the shape the shared retry rules read; everything else passes unchanged.
 */
function toSharedError(error: unknown, started: boolean): unknown {
  if (!(error instanceof AnthropicError) || isCancellationError(error)) return error;
  const { status, type } = error as { status?: number; type?: string | null };
  if (status !== undefined) return error;
  if (error instanceof APIConnectionTimeoutError) {
    return started
      ? Object.assign(new Error("Response timed out.", { cause: error }), { code: "ERR_SOCKET_TIMEOUT" })
      : new Error("Request timed out.", { cause: error });
  }
  if (type) {
    const known: Record<string, number> = { rate_limit_error: 429, timeout_error: 504, overloaded_error: 529 };
    return Object.assign(new Error(error.message, { cause: error }), { status: known[type] ?? 500 });
  }
  return new Error("Provider network connection failed.", { cause: error });
}
