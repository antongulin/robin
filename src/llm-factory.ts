import { AnthropicClient } from "./anthropic-client";
import { LLMClient } from "./llm-client";
import { isAnthropicEndpoint } from "./llm-provider";

/** The client that speaks the endpoint's own API; every other endpoint speaks chat completions. */
export function createLLMClient(...args: ConstructorParameters<typeof LLMClient>): LLMClient {
  return isAnthropicEndpoint(args[0]) ? new AnthropicClient(...args) : new LLMClient(...args);
}
