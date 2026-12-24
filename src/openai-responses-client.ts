import type { OpenAI } from "openai";
import * as core from "@actions/core";
import { REVIEW_JSON_SCHEMA } from "./prompts/review-schema";
import {
  ChatCompletionResult,
  ChatMessage,
  CompletionOptions,
  CompletionRefusedError,
  extractUsage,
  LLMClient,
  ProviderRequest,
} from "./llm-client";
import { PERMANENT_RATE_LIMIT_CONDITIONS } from "./llm-retry";
import type { UsageAttempt } from "./usage-report";

type InputItem = OpenAI.Responses.ResponseInputItem;
/** The installed SDK sends this field but does not type it yet. */
type ResponsesRequest = OpenAI.Responses.ResponseCreateParamsNonStreaming & { prompt_cache_options?: { mode: "explicit" } };
/** Newer than the installed SDK's types: marks text that is not the final answer. */
type Phase = { phase?: "commentary" | "final_answer" | null };

/** GPT-6 and later through OpenAI's Responses API. Retries, logs, budget and usage stay with `LLMClient`. */
export class OpenAIResponsesClient extends LLMClient {
  constructor(...args: ConstructorParameters<typeof LLMClient>) {
    super(...args);
    core.info("Using OpenAI's Responses API. llm-temperature is not sent: these models reject it.");
  }

  protected override prepareRequest(messages: ChatMessage[], options: CompletionOptions): ProviderRequest {
    const effort = this.reasoningFallbackActive ? undefined : this.reasoningEffort;
    const body: ResponsesRequest = {
      model: this.model,
      // OpenAI keeps no response to continue from, so each reply carries its reasoning, encrypted, by default:
      // https://developers.openai.com/api/docs/guides/reasoning#preserve-reasoning-without-stored-responses
      store: false,
      input: toInput(messages),
      ...(effort ? { reasoning: { effort: effort as OpenAI.ReasoningEffort } } : {}),
      ...(this.maxOutputTokens ? { max_output_tokens: this.maxOutputTokens } : {}),
      ...(options.tools?.length ? {
        tools: options.tools.map(({ function: tool }) => ({
          type: "function" as const,
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters ?? null,
          // Chat Completions' default. Unset, this API rewrites the schema to its strict form.
          strict: false,
        })),
        ...(options.toolChoice ? { tool_choice: options.toolChoice } : {}),
      } : {
        // Only a tool conversation sends its input again; without this, one-off input is billed as a cache write.
        prompt_cache_options: { mode: "explicit" as const },
        ...(options.jsonResponseMode
          ? { text: { format: { type: "json_schema" as const, name: "robin_review", strict: true, schema: REVIEW_JSON_SCHEMA } } }
          : {}),
      }),
    };
    return {
      body,
      stream: false,
      ...(effort ? { effort: { field: "reasoning.effort", value: effort } } : {}),
      ...(this.maxOutputTokens ? { outputLimit: { field: "max_output_tokens", value: this.maxOutputTokens } } : {}),
    };
  }

  protected override async sendRequest(
    request: ProviderRequest, record?: UsageAttempt, signal?: AbortSignal
  ): Promise<ChatCompletionResult> {
    const response = await this.client.responses.create(request.body as ResponsesRequest, signal ? { signal } : undefined);
    const calls = response.output.filter((item): item is OpenAI.Responses.ResponseFunctionToolCall => item.type === "function_call");
    const messages = response.output.filter((item): item is OpenAI.Responses.ResponseOutputMessage & Phase => item.type === "message");
    const filtered = response.incomplete_details?.reason === "content_filter";
    const refused = filtered || messages.some(({ content }) => content.some(({ type }) => type === "refusal"));
    const finishReason = refused ? "content_filter"
      : response.status === "incomplete" ? "length"
        : response.status === "completed" ? (calls.length > 0 ? "tool_calls" : "stop") : undefined;
    const usage = toChatUsage(response.usage);
    this.usageLedger?.capture(record, { model: response.model, usage, choices: [{ finish_reason: finishReason }] });
    this.usageLedger?.received(record);
    // Text or tool calls of a reply that never finished are not an answer.
    if (response.status !== "completed" && response.status !== "incomplete") throw toStatusError(response.error);
    if (refused) throw new CompletionRefusedError(filtered ? "content_filter" : undefined);

    // Commentary is never the answer. Beside tool calls it is all the text there is.
    const spoken = calls.length > 0 ? messages : messages.filter(({ phase }) => phase !== "commentary");
    const content = spoken.flatMap(message => message.content)
      .map(part => (part.type === "output_text" ? part.text : "")).join("");
    return {
      content,
      nativeContent: response.output,
      model: response.model,
      finishReason,
      usage: extractUsage(usage),
      ...(calls.length > 0
        ? { toolCalls: calls.map(call => ({ id: call.call_id, name: call.name, arguments: call.arguments })) } : {}),
    };
  }
}

/** The system prompt is the first developer message: `instructions` go behind the input and are never cached. */
function toInput(messages: ChatMessage[]): InputItem[] {
  return messages.flatMap((message): InputItem[] => {
    const text = (message.content as string | null | undefined) ?? "";
    if (message.role === "system") return [{ role: "developer", content: text }];
    if (message.role === "tool") return [{ type: "function_call_output", call_id: message.tool_call_id, output: text }];
    if (message.role !== "assistant") return [{ role: "user", content: text }];
    // Every output item, in its order: reasoning belongs to the calls and text behind it.
    if (message.native_content) return message.native_content as InputItem[];
    const calls = message.tool_calls ?? [];
    const spoken: OpenAI.Responses.EasyInputMessage & Phase =
      { role: "assistant", content: text, phase: calls.length > 0 ? "commentary" : "final_answer" };
    return [
      ...(text.trim() ? [spoken] : []),
      ...calls.map(call => ({
        type: "function_call" as const, call_id: call.id, name: call.function.name, arguments: call.function.arguments,
      })),
    ];
  });
}

/** The chat-completions usage shape. `input_tokens` is already all input, cache reads and writes included. */
function toChatUsage(usage: OpenAI.Responses.ResponseUsage | null | undefined) {
  return usage ? {
    prompt_tokens: usage.input_tokens,
    completion_tokens: usage.output_tokens,
    total_tokens: usage.total_tokens,
    prompt_tokens_details: usage.input_tokens_details,
    completion_tokens_details: usage.output_tokens_details,
  } : undefined;
}

/**
 * A reply can fail after it was accepted, with the error in a 200 body. Give it the status the shared
 * retry rules read. Any other code is about the request or a policy, which a retry would not change.
 */
function toStatusError(error: OpenAI.Responses.ResponseError | null): Error {
  const code: string = error?.code ?? "server_error";
  const status = code === "server_error" || code === "server_is_overloaded" ? 500
    : code === "rate_limit_exceeded" || code === "slow_down" || PERMANENT_RATE_LIMIT_CONDITIONS.has(code) ? 429 : 400;
  return Object.assign(new Error(error?.message ?? "The response failed."), { status, code });
}
