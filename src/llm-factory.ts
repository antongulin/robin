import { AnthropicClient } from "./anthropic-client";
import { LLMClient } from "./llm-client";
import { isAnthropicEndpoint, isOpenAIEndpoint, needsResponsesApi } from "./llm-provider";
import { OpenAIResponsesClient } from "./openai-responses-client";

/** The client that speaks the API this endpoint and model need; everything else speaks chat completions. */
export function createLLMClient(...args: ConstructorParameters<typeof LLMClient>): LLMClient {
  const [baseUrl, , model] = args;
  if (isAnthropicEndpoint(baseUrl)) return new AnthropicClient(...args);
  if (isOpenAIEndpoint(baseUrl) && needsResponsesApi(model)) return new OpenAIResponsesClient(...args);
  return new LLMClient(...args);
}
