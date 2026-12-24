export const DEFAULT_LLM_TIMEOUT_MS = 600000; // 10 minutes
/** How often an in-flight attempt repeats a "still waiting for provider" log line. Not configurable. */
export const LLM_WAIT_LOG_INTERVAL_MS = 60_000;
export const DEFAULT_LLM_ROUTER_TIMEOUT_MS = 120000; // 2 minutes — openrouter/free happy path is ~60-90s
export const DEFAULT_LLM_ROUTER_FIRST_CHUNK_MS = 45000; // no SSE = stacked router; fail fast and retry
export const DEFAULT_LLM_COMPLETION_ATTEMPTS = 3;
export const DEFAULT_LLM_ROUTER_COMPLETION_ATTEMPTS = 5;
export const DEFAULT_LLM_RETRY_DELAY_MS = 2000;
export const DEFAULT_LLM_ROUTER_RETRY_DELAY_MS = 3000;
/**
 * A provider 429 is usually a short upstream capacity burst, so it gets its own bounded,
 * longer schedule instead of the ordinary three-attempt backoff. A non-default caller attempt
 * count still wins; see `getLlmRateLimitAttemptCount`.
 */
export const DEFAULT_LLM_RATE_LIMIT_COMPLETION_ATTEMPTS = 6;
/** Waits after rate-limited attempts 1..5; the last value is the cap for any later wait. */
export const DEFAULT_LLM_RATE_LIMIT_RETRY_DELAYS_MS = [5000, 10000, 20000, 40000, 60000] as const;
/** A provider `Retry-After` hint is honored only inside this bounded window. */
export const MIN_LLM_RATE_LIMIT_RETRY_DELAY_MS = 1000;
export const MAX_LLM_RATE_LIMIT_RETRY_DELAY_MS = 60000;
/** An account from the queue is given back when its 429s last longer than this. */
export const LEASED_RATE_LIMIT_MAX_MS = 120_000;
export const DEFAULT_LLM_TEMPERATURE = 0.1; // near-deterministic reviews
/** OpenAI-compatible upper bound; some models (e.g. Kimi) only accept 1. */
export const MAX_LLM_TEMPERATURE = 2;

export function parseLLMTimeout(input: string): { value: number; valid: boolean } {
  if (!input) return { value: DEFAULT_LLM_TIMEOUT_MS, valid: true };
  const parsed = Number(input);
  if (Number.isFinite(parsed) && parsed > 0) {
    return { value: parsed, valid: true };
  }
  return { value: DEFAULT_LLM_TIMEOUT_MS, valid: false };
}

export function parseLLMTemperature(input: string): { value: number; valid: boolean } {
  const trimmed = input.trim();
  if (!trimmed) return { value: DEFAULT_LLM_TEMPERATURE, valid: true };
  const parsed = Number(trimmed);
  // 0 is a legitimate value, so range-check instead of truthiness.
  if (Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_LLM_TEMPERATURE) {
    return { value: parsed, valid: true };
  }
  return { value: DEFAULT_LLM_TEMPERATURE, valid: false };
}
