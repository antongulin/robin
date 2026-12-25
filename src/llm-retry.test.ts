import { APIError } from "@anthropic-ai/sdk";
import { LLMRequestError } from "./llm-client";
import {
  computeRateLimitRetryDelayMs,
  computeRetryDelayMs,
  findUnsupportedRequestParam,
  getLlmCompletionAttemptCount,
  getLlmRateLimitAttemptCount,
  isInvalidReasoningEffortError,
  isOpenRouterRouterModel,
  isContextLengthError,
  isRateLimitError,
  isToolChoiceRejection,
  isRetriableLlmError,
  isToolsUnsupportedError,
  isUnsupportedReasoningEffortError,
  openRouterStallError,
  parseRetryAfterMs,
  resolveLlmTimeoutMs,
  shouldUseJsonResponseMode,
} from "./llm-retry";
import {
  DEFAULT_LLM_COMPLETION_ATTEMPTS,
  DEFAULT_LLM_RATE_LIMIT_COMPLETION_ATTEMPTS,
  DEFAULT_LLM_RATE_LIMIT_RETRY_DELAYS_MS,
  DEFAULT_LLM_ROUTER_COMPLETION_ATTEMPTS,
  DEFAULT_LLM_ROUTER_RETRY_DELAY_MS,
  DEFAULT_LLM_ROUTER_TIMEOUT_MS,
  DEFAULT_LLM_TIMEOUT_MS,
  MAX_LLM_RATE_LIMIT_RETRY_DELAY_MS,
  MIN_LLM_RATE_LIMIT_RETRY_DELAY_MS,
} from "./config";

describe("openRouterStallError", () => {
  it("produces a retriable stall message", () => {
    const error = openRouterStallError(45000);
    expect(error.message).toContain("OpenRouter stall");
    expect(isRetriableLlmError(error, { model: "openrouter/free" })).toBe(true);
  });

  it("keeps a native 429 cause visible to the rate-limit classifiers", () => {
    const native = Object.assign(new Error("429 inference_failed"), {
      status: 429,
      headers: new Headers({ "retry-after": "7" }),
    });
    const error = openRouterStallError(45000, native);

    expect(error.message).toBe("OpenRouter stall: no first response within 45000 ms");
    expect(isRateLimitError(error)).toBe(true);
    expect(parseRetryAfterMs(error)).toBe(7000);
    expect(isRetriableLlmError(error, { model: "openrouter/free" })).toBe(true);
    expect(isContextLengthError(error)).toBe(false);
    expect(isToolsUnsupportedError(error)).toBe(false);
  });

  it("leaves a non-429 stall on the ordinary retry path", () => {
    const native = Object.assign(new Error("503 service unavailable"), { status: 503 });
    const error = openRouterStallError(45000, native);

    expect(isRateLimitError(error)).toBe(false);
    expect(parseRetryAfterMs(error)).toBeUndefined();
    expect(isRetriableLlmError(error, { model: "openrouter/free" })).toBe(true);
    expect(isContextLengthError(error)).toBe(false);
    expect(isToolsUnsupportedError(error)).toBe(false);
  });
});

describe("resolveLlmTimeoutMs", () => {
  it("shortens the default timeout for OpenRouter routers", () => {
    expect(resolveLlmTimeoutMs("openrouter/free", DEFAULT_LLM_TIMEOUT_MS)).toBe(
      DEFAULT_LLM_ROUTER_TIMEOUT_MS
    );
    expect(resolveLlmTimeoutMs("gpt-4o", DEFAULT_LLM_TIMEOUT_MS)).toBe(DEFAULT_LLM_TIMEOUT_MS);
  });

  it("keeps an explicit consumer override", () => {
    expect(resolveLlmTimeoutMs("openrouter/free", 300000)).toBe(300000);
  });
});

describe("isOpenRouterRouterModel", () => {
  it("detects OpenRouter free and auto routers", () => {
    expect(isOpenRouterRouterModel("openrouter/free")).toBe(true);
    expect(isOpenRouterRouterModel("openrouter/auto")).toBe(true);
    expect(isOpenRouterRouterModel("gpt-4o")).toBe(false);
  });
});

describe("isRetriableLlmError", () => {
  it("retries rate limits and server errors", () => {
    expect(isRetriableLlmError({ status: 429 })).toBe(true);
    expect(isRetriableLlmError({ status: 502 })).toBe(true);
  });

  it("does not retry client auth or validation errors", () => {
    expect(isRetriableLlmError({ status: 401 })).toBe(false);
    expect(isRetriableLlmError({ status: 400 })).toBe(false);
  });

  it("retries network and timeout messages", () => {
    expect(isRetriableLlmError(new Error("Request timed out"))).toBe(true);
    expect(isRetriableLlmError(new Error("ECONNRESET"))).toBe(true);
    expect(
      isRetriableLlmError(new Error("OpenRouter stall: no first response within 45000 ms"), {
        model: "openrouter/free",
      })
    ).toBe(true);
  });

  it("retries OpenRouter provider 404s for router models", () => {
    expect(
      isRetriableLlmError(new Error("404 Provider returned error"), {
        model: "openrouter/free",
      })
    ).toBe(true);
    expect(isRetriableLlmError({ status: 404 }, { model: "openrouter/free" })).toBe(true);
    expect(isRetriableLlmError({ status: 404 }, { model: "gpt-4o" })).toBe(false);
  });
});

describe("isUnsupportedReasoningEffortError", () => {
  it("detects 400/422 responses that report the reasoning/effort parameter as unknown", () => {
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "Unsupported parameter: 'reasoning' is not supported with this model",
      })
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError(
        Object.assign(new Error("reasoning_effort is not supported"), { status: 422 })
      )
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError({ status: 400, message: "Unknown parameter: effort" })
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "Unrecognized request argument supplied: reasoning",
      })
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "This model does not support reasoning",
      })
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "The reasoning effort control is not supported for this model",
      })
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "reasoning not supported by this model",
      })
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "The reasoning parameter is not allowed for this model",
      })
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError({
        status: 422,
        message: "reasoning: Extra inputs are not permitted",
      })
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: 'Unknown name "reasoning": Cannot bind field.',
      })
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message:
          "Invalid JSON payload received. Unknown name \"reasoning\" at 'reasoning': Cannot find field.",
      })
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError({
        status: 422,
        message: "reasoning: Input should be a valid string",
      })
    ).toBe(true);
  });

  it("lets an explicit parameter rejection win over value words elsewhere", () => {
    expect(
      isUnsupportedReasoningEffortError(
        {
          status: 400,
          message: "Unsupported parameter: reasoning; valid values are low, medium, high",
        },
        "low"
      )
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError(
        { status: 400, message: "This model does not support high-effort reasoning" },
        "high"
      )
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError(
        { status: 400, message: "reasoning is not supported with this model for effort high" },
        "high"
      )
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "reasoning is not one of the supported parameters",
      })
    ).toBe(true);
  });

  it("does not cross a comma from an unrelated rejected parameter", () => {
    expect(
      isUnsupportedReasoningEffortError(
        {
          status: 400,
          message: "Unsupported parameter: temperature, reasoning models require temperature 1",
        },
        "high"
      )
    ).toBe(false);
  });

  it("keeps a mixed invalid-value message on the value path", () => {
    const mixed = {
      status: 400,
      message: "Unsupported value for parameter reasoning: must be one of low, medium, high",
    };
    expect(isUnsupportedReasoningEffortError(mixed, "extreme")).toBe(false);
    expect(isUnsupportedReasoningEffortError(mixed, "low")).toBe(false);
  });

  it("keeps a structured-param value complaint on the value path", () => {
    expect(
      isUnsupportedReasoningEffortError(
        {
          status: 400,
          message: "Invalid value: 'extreme'. Supported values are: low, medium, high",
          param: "reasoning_effort",
        },
        "extreme"
      )
    ).toBe(false);
  });

  it("matches explicit parameter rejections with underscored and hyphenated names", () => {
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "Unsupported parameter: reasoning_effort",
      })
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError({
        status: 422,
        message: "reasoning-effort is not supported",
      })
    ).toBe(true);
  });

  it("matches an explicit rejection of reasoning controls", () => {
    expect(
      isUnsupportedReasoningEffortError({
        status: 422,
        message: "reasoning controls rejected by the selected provider",
      })
    ).toBe(true);
  });

  it("uses a structured param naming the reasoning field when message text is inconclusive", () => {
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "Request validation failed",
        param: "reasoning_effort",
      })
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "Invalid value for 'reasoning_effort': 'extreme'",
        param: "reasoning_effort",
      })
    ).toBe(false);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "Request validation failed",
        param: "temperature",
      })
    ).toBe(false);
  });

  it("treats a message repeating the configured effort value as a value complaint", () => {
    const valueRejection = {
      status: 400,
      message: "reasoning effort 'extreme' is not supported by this model",
    };
    expect(isUnsupportedReasoningEffortError(valueRejection, "extreme")).toBe(false);
    expect(
      isUnsupportedReasoningEffortError(
        { status: 400, message: "reasoning is not supported with this model" },
        "extreme"
      )
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError(
        { status: 400, message: "Unsupported parameter: reasoning; follow the docs" },
        "low"
      )
    ).toBe(true);
  });

  it("detects a rejected exclude sub-key of the reasoning request", () => {
    expect(
      isUnsupportedReasoningEffortError({ status: 400, message: "Unsupported parameter: exclude" })
    ).toBe(true);
    expect(
      isUnsupportedReasoningEffortError({ status: 400, message: "Invalid API key" })
    ).toBe(false);
  });

  it("ignores auth, rate-limit, server, timeout, and unrelated validation errors", () => {
    expect(
      isUnsupportedReasoningEffortError({ status: 401, message: "Invalid API key" })
    ).toBe(false);
    expect(
      isUnsupportedReasoningEffortError({ status: 429, message: "reasoning rate limit" })
    ).toBe(false);
    expect(
      isUnsupportedReasoningEffortError({ status: 500, message: "reasoning backend failed" })
    ).toBe(false);
    expect(
      isUnsupportedReasoningEffortError({ status: 400, message: "Invalid temperature" })
    ).toBe(false);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "temperature 2 is not supported; reasoning models require 1",
      })
    ).toBe(false);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "temperature 2 is not supported for reasoning models",
      })
    ).toBe(false);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "reasoning models do not support temperature 0.1",
      })
    ).toBe(false);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "Unknown parameter: temperature; reasoning models require temperature 1",
      })
    ).toBe(false);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "This model does not support temperature; reasoning models need 1",
      })
    ).toBe(false);
    expect(isUnsupportedReasoningEffortError(new Error("reasoning rejected"))).toBe(false);
    expect(isUnsupportedReasoningEffortError(undefined)).toBe(false);
  });

  it("does not treat invalid, out-of-range, or missing reasoning values as unsupported", () => {
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "reasoning effort must be one of low, medium, high",
      })
    ).toBe(false);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "reasoning effort should be one of low, medium, high",
      })
    ).toBe(false);
    expect(
      isUnsupportedReasoningEffortError({
        status: 422,
        message: "reasoning_effort: invalid value; expected one of low, medium, high",
      })
    ).toBe(false);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "Invalid value for 'reasoning_effort': 'extreme' is not one of [low, medium, high]",
      })
    ).toBe(false);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "reasoning_effort 'extreme' is not allowed; use low, medium, or high",
      })
    ).toBe(false);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "reasoning effort out of range: allowed values are low, medium, high",
      })
    ).toBe(false);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "Missing required parameter: reasoning_effort",
      })
    ).toBe(false);
    expect(
      isUnsupportedReasoningEffortError({
        status: 400,
        message: "reasoning effort is required",
      })
    ).toBe(false);
  });
});

describe("isInvalidReasoningEffortError", () => {
  it("detects clear reasoning-effort value rejections", () => {
    expect(
      isInvalidReasoningEffortError(
        { status: 400, message: "reasoning effort must be one of low, medium, high" },
        "extreme"
      )
    ).toBe(true);
    expect(
      isInvalidReasoningEffortError(
        {
          status: 422,
          message: "Invalid value: 'extreme'. Supported values are low, medium, high",
          param: "reasoning_effort",
        },
        "extreme"
      )
    ).toBe(true);
    expect(
      isInvalidReasoningEffortError(
        { status: 400, message: "reasoning effort 'extreme' is not supported by this model" },
        "extreme"
      )
    ).toBe(true);
  });

  it("does not mask unsupported parameters or unrelated failures", () => {
    expect(
      isInvalidReasoningEffortError(
        { status: 400, message: "Unsupported parameter: reasoning" },
        "high"
      )
    ).toBe(false);
    expect(
      isInvalidReasoningEffortError(
        { status: 400, message: "Invalid temperature: only 1 is allowed" },
        "high"
      )
    ).toBe(false);
    expect(
      isInvalidReasoningEffortError(
        { status: 401, message: "Invalid reasoning effort" },
        "high"
      )
    ).toBe(false);
  });
});

describe("findUnsupportedRequestParam", () => {
  const sent = ["temperature", "max_tokens", "response_format"] as const;

  it("uses the structured param when the SDK provides one", () => {
    expect(
      findUnsupportedRequestParam(
        { status: 400, param: "temperature", message: "Unsupported value" },
        sent
      )
    ).toBe("temperature");
    expect(
      findUnsupportedRequestParam(
        {
          status: 400,
          param: "max_tokens",
          message:
            "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
        },
        sent
      )
    ).toBe("max_tokens");
  });

  it("matches Anthropic's deprecated-temperature rejection for newer Claude models", () => {
    expect(
      findUnsupportedRequestParam({ status: 400, message: "400 `temperature` is deprecated for this model." }, sent)
    ).toBe("temperature");
  });

  it("matches the live OpenAI messages without a structured param", () => {
    expect(
      findUnsupportedRequestParam(
        {
          status: 400,
          message:
            "400 Unsupported value: 'temperature' does not support 0.1 with this model. Only the default (1) value is supported.",
        },
        sent
      )
    ).toBe("temperature");
    expect(
      findUnsupportedRequestParam(
        {
          status: 400,
          message:
            "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
        },
        sent
      )
    ).toBe("max_tokens");
  });

  it("matches provider phrasing that names the parameter bare", () => {
    expect(
      findUnsupportedRequestParam(
        { status: 400, message: "temperature must be 1 for reasoning models" },
        sent
      )
    ).toBe("temperature");
    expect(
      findUnsupportedRequestParam(
        { status: 400, message: "Invalid temperature: only 1 is allowed" },
        sent
      )
    ).toBe("temperature");
    expect(
      findUnsupportedRequestParam(
        { status: 422, message: "response_format: Extra inputs are not permitted" },
        sent
      )
    ).toBe("response_format");
  });

  it("recognizes the OpenCode response_format type-unavailable validation message", () => {
    const message =
      "400 Upstream request failed: [invalid_request_error] This response_format type is unavailable now (request_id: test-request)";
    expect(findUnsupportedRequestParam({ status: 400, message }, sent)).toBe("response_format");
    for (const status of [401, 500]) {
      expect(findUnsupportedRequestParam({ status, message }, sent)).toBeUndefined();
    }
    expect(
      findUnsupportedRequestParam(
        { status: 400, message: "This response_format type could not be loaded" },
        sent
      )
    ).toBeUndefined();
    expect(
      findUnsupportedRequestParam(
        {
          status: 400,
          message: "response_format uses a supported type; the upstream service is unavailable",
        },
        sent
      )
    ).toBeUndefined();
    expect(
      findUnsupportedRequestParam(
        { status: 400, message },
        ["temperature", "max_tokens"]
      )
    ).toBeUndefined();
  });

  it("only reports parameters that were actually sent", () => {
    expect(
      findUnsupportedRequestParam(
        { status: 400, message: "Unsupported parameter: 'max_tokens'" },
        ["temperature"]
      )
    ).toBeUndefined();
    expect(
      findUnsupportedRequestParam(
        { status: 400, param: "max_completion_tokens", message: "Unknown parameter" },
        ["max_tokens"]
      )
    ).toBeUndefined();
    expect(findUnsupportedRequestParam({ status: 400, message: "Unsupported parameter: 'temperature'" }, [])).toBeUndefined();
  });

  it("does not match max_tokens inside max_completion_tokens", () => {
    expect(
      findUnsupportedRequestParam(
        { status: 400, message: "Unknown parameter: max_completion_tokens" },
        ["max_tokens"]
      )
    ).toBeUndefined();
  });

  it("treats a token-limit value complaint as invalid, not as an unsupported field", () => {
    const both = ["max_tokens", "max_completion_tokens"] as const;
    // Structured param + invalid-value code/message must surface rather than be dropped.
    expect(
      findUnsupportedRequestParam(
        {
          status: 400,
          param: "max_completion_tokens",
          code: "integer_below_min_value",
          message:
            "Invalid value for 'max_completion_tokens': Expected a value >= 16, but got 8 instead.",
        },
        both
      )
    ).toBeUndefined();
    expect(
      findUnsupportedRequestParam(
        { status: 422, param: "max_tokens", code: "invalid_value", message: "Invalid value for 'max_tokens'" },
        both
      )
    ).toBeUndefined();
    // Message-only value complaints (no structured param) must also surface.
    expect(
      findUnsupportedRequestParam(
        {
          status: 400,
          message: "Invalid value for 'max_tokens': Expected a value >= 16, but got 1 instead.",
        },
        both
      )
    ).toBeUndefined();
    expect(
      findUnsupportedRequestParam(
        { status: 400, message: "max_tokens must be at least 16" },
        both
      )
    ).toBeUndefined();
  });

  it("lets an explicit structured value code beat unsupported-sounding message wording", () => {
    const both = ["max_tokens", "max_completion_tokens"] as const;
    // `unsupported_value` is a value code, not an unknown field, even though the message says
    // "Unsupported value" / "is not supported".
    for (const param of both) {
      expect(
        findUnsupportedRequestParam(
          {
            status: 400,
            param,
            code: "unsupported_value",
            message: `Unsupported value for ${param}: must be at least 16.`,
          },
          both
        )
      ).toBeUndefined();
      expect(
        findUnsupportedRequestParam(
          {
            status: 400,
            param,
            code: "invalid_value",
            message: `${param} value 1 is not supported; must be at least 16.`,
          },
          both
        )
      ).toBeUndefined();
    }
    // Control: a genuine unknown-field code still routes to the rename/omit path.
    expect(
      findUnsupportedRequestParam(
        {
          status: 400,
          param: "max_tokens",
          code: "unsupported_parameter",
          message: "Invalid parameter: max_tokens is not supported with this model.",
        },
        both
      )
    ).toBe("max_tokens");
  });

  it("still recovers genuine unsupported token-limit fields", () => {
    const both = ["max_tokens", "max_completion_tokens"] as const;
    expect(
      findUnsupportedRequestParam(
        {
          status: 400,
          param: "max_tokens",
          code: "unsupported_parameter",
          message:
            "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
        },
        both
      )
    ).toBe("max_tokens");
    // A structured unsupported-field code wins over the "Invalid parameter:" wording: the cap is
    // enforceable via the other spelling, so this must not be read as a bad value.
    expect(
      findUnsupportedRequestParam(
        {
          status: 400,
          param: "max_tokens",
          code: "unsupported_parameter",
          message:
            "Invalid parameter: max_tokens is not supported with this model. Use max_completion_tokens instead.",
        },
        both
      )
    ).toBe("max_tokens");
    // Same wording without a structured code still resolves through the unambiguous phrase.
    expect(
      findUnsupportedRequestParam(
        {
          status: 400,
          message:
            "Invalid parameter: max_tokens is not supported with this model. Use max_completion_tokens instead.",
        },
        both
      )
    ).toBe("max_tokens");
    expect(
      findUnsupportedRequestParam(
        { status: 400, message: "Unknown parameter: max_completion_tokens" },
        both
      )
    ).toBe("max_completion_tokens");
  });

  it("ignores non-validation statuses and unrelated validation errors", () => {
    expect(
      findUnsupportedRequestParam({ status: 500, message: "temperature service failed" }, sent)
    ).toBeUndefined();
    expect(
      findUnsupportedRequestParam({ status: 401, message: "Invalid API key" }, sent)
    ).toBeUndefined();
    expect(
      findUnsupportedRequestParam({ status: 400, message: "Invalid API key" }, sent)
    ).toBeUndefined();
    expect(
      findUnsupportedRequestParam(
        {
          status: 400,
          message:
            "This model's maximum context length is 128000 tokens. However, your messages resulted in 130000 tokens.",
        },
        sent
      )
    ).toBeUndefined();
    expect(findUnsupportedRequestParam(new Error("temperature unsupported"), sent)).toBeUndefined();
    expect(findUnsupportedRequestParam(undefined, sent)).toBeUndefined();
  });
});

describe("shouldUseJsonResponseMode", () => {
  it("uses JSON only on the first attempt", () => {
    expect(shouldUseJsonResponseMode(1, true)).toBe(true);
    expect(shouldUseJsonResponseMode(2, true)).toBe(false);
    expect(shouldUseJsonResponseMode(1, false)).toBe(false);
  });
});

describe("computeRetryDelayMs", () => {
  it("backs off linearly by attempt", () => {
    expect(computeRetryDelayMs(1, {}, 1000)).toBe(1000);
    expect(computeRetryDelayMs(2, {}, 1000)).toBe(2000);
  });

  it("uses longer base delay for router models", () => {
    expect(computeRetryDelayMs(1, { model: "openrouter/free" })).toBe(
      DEFAULT_LLM_ROUTER_RETRY_DELAY_MS
    );
  });
});

describe("getLlmCompletionAttemptCount", () => {
  it("clamps invalid values to at least one", () => {
    expect(getLlmCompletionAttemptCount(0)).toBe(1);
    expect(getLlmCompletionAttemptCount(2.7)).toBe(2);
  });

  it("uses more attempts for OpenRouter router models by default", () => {
    expect(getLlmCompletionAttemptCount(DEFAULT_LLM_COMPLETION_ATTEMPTS, "openrouter/free")).toBe(
      DEFAULT_LLM_ROUTER_COMPLETION_ATTEMPTS
    );
    expect(getLlmCompletionAttemptCount(DEFAULT_LLM_COMPLETION_ATTEMPTS, "gpt-4o")).toBe(
      DEFAULT_LLM_COMPLETION_ATTEMPTS
    );
  });
});

describe("getLlmRateLimitAttemptCount", () => {
  it("gives the default attempt count the longer rate-limit schedule", () => {
    expect(getLlmRateLimitAttemptCount(DEFAULT_LLM_COMPLETION_ATTEMPTS, "gpt-4o")).toBe(
      DEFAULT_LLM_RATE_LIMIT_COMPLETION_ATTEMPTS
    );
    expect(getLlmRateLimitAttemptCount(DEFAULT_LLM_COMPLETION_ATTEMPTS, "openrouter/free")).toBe(
      DEFAULT_LLM_RATE_LIMIT_COMPLETION_ATTEMPTS
    );
  });

  it("keeps an explicitly configured attempt count", () => {
    expect(getLlmRateLimitAttemptCount(2)).toBe(2);
    expect(getLlmRateLimitAttemptCount(7)).toBe(7);
  });
});

describe("isRateLimitError", () => {
  const withStatus = (status: number, message: string) => Object.assign(new Error(message), { status });

  it("recognizes a native 429, including through wrapper causes", () => {
    expect(isRateLimitError(withStatus(429, "429 inference_failed"))).toBe(true);
    const native = withStatus(429, "429 inference_failed");
    expect(isRateLimitError(new Error("wrapper", { cause: native }))).toBe(true);
    expect(isRateLimitError(new Error("outer", { cause: new Error("inner", { cause: native }) }))).toBe(true);
  });

  it("keeps non-429 failures on the ordinary retry path", () => {
    expect(isRateLimitError(withStatus(500, "rate limit exceeded"))).toBe(false);
    expect(isRateLimitError(new Error("rate limit exceeded"))).toBe(false);
    expect(isRateLimitError(undefined)).toBe(false);
  });

  it("stops on cyclic cause chains", () => {
    const first: Error & { cause?: unknown } = new Error("first");
    const second = new Error("second", { cause: first });
    first.cause = second;
    expect(isRateLimitError(second)).toBe(false);
  });

  it("keeps a transient 429 on the rate-limit schedule", () => {
    expect(isRateLimitError(withStatus(429, "429 inference_failed"))).toBe(true);
    expect(
      isRateLimitError(Object.assign(withStatus(429, "rate limit"), { code: "rate_limit_exceeded" }))
    ).toBe(true);
    expect(
      isRateLimitError(Object.assign(withStatus(429, "rate limit"), { type: "requests" }))
    ).toBe(true);
  });

  it("treats a permanent quota/billing 429 as an ordinary failure", () => {
    const quota = Object.assign(withStatus(429, "429 insufficient_quota"), {
      code: "insufficient_quota",
    });
    expect(isRateLimitError(quota)).toBe(false);
    expect(
      isRateLimitError(
        Object.assign(withStatus(429, "billing"), { type: "billing_hard_limit_reached" })
      )
    ).toBe(false);
    expect(
      isRateLimitError(
        Object.assign(withStatus(429, "billing"), {
          error: { code: "billing_not_active", type: "insufficient_quota" },
        })
      )
    ).toBe(false);
    expect(isRateLimitError(new Error("wrapper", { cause: quota }))).toBe(false);
  });

  // https://platform.claude.com/docs/en/api/rate-limits
  it("treats Anthropic's used-up monthly spend cap as permanent, as the SDK reports it", () => {
    const native = (details?: { error_code: string }) => APIError.generate(429, { type: "error",
      error: { type: "rate_limit_error", message: "synthetic", ...(details ? { details } : {}) } }, undefined, new Headers());
    const cap = native({ error_code: "enforced_spend_limit_reached" });

    expect(isRateLimitError(cap)).toBe(false);
    expect(isRateLimitError(new LLMRequestError("failure", { cause: cap }))).toBe(false);
    expect(isRateLimitError(native())).toBe(true);
    expect(isRateLimitError(native({ error_code: "another_code" }))).toBe(true);
  });
});

describe("OpenRouter daily quota classification", () => {
  /** The SDK's RateLimitError shape for an OpenRouter free-model 429 (numeric `code`). */
  const native = (identifier: string) => {
    const message = `Rate limit exceeded: ${identifier}. Add 10 credits`;
    return Object.assign(new Error(`429 ${message}`), {
      status: 429,
      code: 429,
      error: { message, code: 429, metadata: { headers: { "X-RateLimit-Limit": "50" } } },
    });
  };

  it("treats the daily quota as permanent, directly, in the nested message and when wrapped", () => {
    const quota = native("FREE-models-per-day");
    expect(isRateLimitError(quota)).toBe(false);
    expect(
      isRateLimitError(Object.assign(native("free-models-per-day"), { message: "429 status code" }))
    ).toBe(false);
    expect(isRateLimitError(new LLMRequestError("failure", { cause: quota }))).toBe(false);
    expect(isRateLimitError(openRouterStallError(45000, quota))).toBe(false);
  });

  it.each(["free-models-per-min", "free-models-per-day-x", "xfree-models-per-day"])(
    "keeps the rate-limit schedule for %s",
    (identifier) => {
      expect(isRateLimitError(native(identifier))).toBe(true);
    }
  );

  it("keeps an advisory mention of the daily quota on the burst schedule", () => {
    expect(isRateLimitError({
      status: 429,
      message: "Rate limit exceeded: free-models-per-min. Upgrade to raise free-models-per-day too",
    })).toBe(true);
  });
});

describe("computeRateLimitRetryDelayMs", () => {
  it("backs off 5/10/20/40/60 s and stays capped at 60 s", () => {
    expect(DEFAULT_LLM_RATE_LIMIT_RETRY_DELAYS_MS).toEqual([5000, 10000, 20000, 40000, 60000]);
    expect([1, 2, 3, 4, 5, 6, 100].map((attempt) => computeRateLimitRetryDelayMs(attempt))).toEqual([
      5000, 10000, 20000, 40000, 60000, 60000, 60000,
    ]);
  });

  it("honors a longer provider Retry-After inside [1 s, 60 s] but never shortens the schedule", () => {
    expect(computeRateLimitRetryDelayMs(1, 7000)).toBe(7000);
    expect(computeRateLimitRetryDelayMs(2, 7000)).toBe(10000);
    expect(computeRateLimitRetryDelayMs(2, 0)).toBe(10000);
    expect(computeRateLimitRetryDelayMs(2, 600000)).toBe(MAX_LLM_RATE_LIMIT_RETRY_DELAY_MS);
    expect(computeRateLimitRetryDelayMs(4, 5000)).toBe(40000);
    expect(computeRateLimitRetryDelayMs(2, Number.NaN)).toBe(10000);
  });
});

describe("parseRetryAfterMs", () => {
  it("reads seconds from SDK Headers and plain header objects", () => {
    expect(parseRetryAfterMs({ status: 429, headers: new Headers({ "retry-after": "7" }) })).toBe(7000);
    expect(parseRetryAfterMs({ status: 429, headers: { "Retry-After": "12" } })).toBe(12000);
  });

  it("reads an HTTP-date", () => {
    jest.useFakeTimers();
    try {
      const now = 1_700_000_000_000;
      jest.setSystemTime(now);
      const date = new Date(now + 30_000).toUTCString();
      expect(parseRetryAfterMs({ status: 429, headers: { "retry-after": date } })).toBe(30_000);
    } finally {
      jest.useRealTimers();
    }
  });

  it("clamps out-of-range and past hints", () => {
    expect(parseRetryAfterMs({ status: 429, headers: { "retry-after": "0" } })).toBe(
      MIN_LLM_RATE_LIMIT_RETRY_DELAY_MS
    );
    expect(parseRetryAfterMs({ status: 429, headers: { "retry-after": "600" } })).toBe(
      MAX_LLM_RATE_LIMIT_RETRY_DELAY_MS
    );
    expect(parseRetryAfterMs({ status: 429, headers: { "retry-after": "Wed, 21 Oct 2015 07:28:00 GMT" } })).toBe(
      MIN_LLM_RATE_LIMIT_RETRY_DELAY_MS
    );
    expect(parseRetryAfterMs({ status: 429, headers: { "retry-after": "not-a-date" } })).toBeUndefined();
  });

  it("finds the hint on a wrapped provider error", () => {
    const native = { status: 429, headers: new Headers({ "retry-after": "9" }) };
    expect(parseRetryAfterMs(new Error("LLMRequestError", { cause: native }))).toBe(9000);
  });
});

describe("isToolsUnsupportedError", () => {
  const withStatus = (status: number, message: string, extra: Record<string, unknown> = {}) =>
    Object.assign(new Error(message), { status, ...extra });

  it.each([
    withStatus(404, "404 No endpoints found that support tool use. Try disabling \"read_file\"."),
    withStatus(400, "registry.ollama.ai/library/llama2:latest does not support tools"),
    withStatus(400, "\"auto\" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set"),
    withStatus(400, "Function calling is not supported by this model"),
    withStatus(422, "Extra inputs are not permitted: tools"),
    withStatus(400, "Invalid request", { param: "tool_choice" }),
  ])("detects %s", (error) => {
    expect(isToolsUnsupportedError(error)).toBe(true);
  });

  it.each([
    withStatus(429, "Rate limit exceeded while using tools"),
    withStatus(500, "tools not available right now"),
    withStatus(400, "temperature must be 1"),
    withStatus(404, "Provider returned error"),
    withStatus(401, "Invalid API key"),
  ])("ignores unrelated error %s", (error) => {
    expect(isToolsUnsupportedError(error)).toBe(false);
  });
});

describe("isContextLengthError", () => {
  const withStatus = (status: number, message: string) => Object.assign(new Error(message), { status });

  it.each([
    withStatus(400, "This model's maximum context length is 128000 tokens. However, your messages resulted in 130000 tokens."),
    withStatus(400, "prompt is too long: 210000 tokens > 200000 maximum"),
    withStatus(400, "context_length_exceeded"),
    withStatus(413, "Request Entity Too Large"),
    new Error("Failed to get response from LLM: Error: 400 Input is too long for requested model."),
  ])("detects %s", (error) => {
    expect(isContextLengthError(error)).toBe(true);
  });

  it.each([
    withStatus(429, "Too many requests"),
    withStatus(400, "temperature must be 1"),
    withStatus(500, "maximum context length exceeded"),
  ])("ignores %s", (error) => {
    expect(isContextLengthError(error)).toBe(false);
  });

  it("recognizes a native context rejection through nested wrapper causes", () => {
    const native = withStatus(413, "Request rejected");
    const wrapped = new Error("Failed to get response from LLM: 413 Request rejected", { cause: native });
    expect(isContextLengthError(wrapped)).toBe(true);
    expect(isContextLengthError(new Error("outer failure", { cause: wrapped }))).toBe(true);
    expect(isContextLengthError(new Error("outer", {
      cause: withStatus(400, "prompt is too long: 210000 tokens > 200000 maximum"),
    }))).toBe(true);
  });

  it("does not resurrect auth, rate-limit, or unrelated validation failures from a cause", () => {
    expect(isContextLengthError(new Error("Recovery after context length error", {
      cause: withStatus(422, "temperature must be 1"),
    }))).toBe(false);
    expect(isContextLengthError(new Error("wrapped", {
      cause: withStatus(401, "Unauthorized: context window access denied"),
    }))).toBe(false);
    expect(isContextLengthError(new Error("wrapped", { cause: withStatus(429, "Too many requests") }))).toBe(false);
    expect(isContextLengthError(new Error("wrapped", { cause: withStatus(422, "Request rejected") }))).toBe(false);
    expect(isContextLengthError(new Error("wrapped", { cause: withStatus(500, "maximum context length exceeded") }))).toBe(false);
  });

  it("preserves context detection for message-only string errors", () => {
    expect(isContextLengthError("maximum context length exceeded")).toBe(true);
    expect(isContextLengthError("Request rejected")).toBe(false);
  });

  it("stops on cyclic and self-referencing cause chains", () => {
    const first: Error & { cause?: unknown } = new Error("Request rejected");
    const second = new Error("outer", { cause: first });
    first.cause = second;
    expect(isContextLengthError(second)).toBe(false);
    const self: Error & { cause?: unknown } = new Error("self");
    self.cause = self;
    expect(isContextLengthError(self)).toBe(false);
    expect(isContextLengthError(new Error("wrapped", { cause: withStatus(413, "Request rejected") }))).toBe(true);
  });
});

describe("isToolChoiceRejection", () => {
  const message =
    'only `"auto"` is supported for `tool_choice`. `"none"`, `"required"`, and named function choices are not currently supported';
  const failure = (status: number, text: string, param?: string) =>
    Object.assign(new Error(text), { status, ...(param ? { param } : {}) });

  it("accepts a 400 or 422 that names tool_choice in the message or param", () => {
    expect(isToolChoiceRejection(failure(400, message))).toBe(true);
    expect(isToolChoiceRejection(failure(422, message))).toBe(true);
    expect(isToolChoiceRejection(failure(400, "Invalid value", "tool_choice"))).toBe(true);
  });

  it("rejects other statuses and errors that do not name tool_choice", () => {
    for (const status of [404, 429, 500]) expect(isToolChoiceRejection(failure(status, message))).toBe(false);
    expect(isToolChoiceRejection(failure(400, "Request rejected"))).toBe(false);
    expect(isToolChoiceRejection(failure(400, "unknown field tool_choices"))).toBe(false);
  });

  it("is not a tools-unsupported error for the real message", () => {
    expect(isToolsUnsupportedError(failure(400, message))).toBe(false);
  });

  // Groq's answer when the model calls a tool although the request said "none".
  const calledTool = "400 Tool choice is none, but model called a tool";

  it("accepts a 400 or 422 that says the model called a tool although the tool choice is none", () => {
    expect(isToolChoiceRejection(failure(400, calledTool))).toBe(true);
    expect(isToolChoiceRejection(failure(422, calledTool))).toBe(true);
  });

  it("does not accept that wording with another status, or tool_use_failed alone", () => {
    for (const status of [404, 429, 500]) expect(isToolChoiceRejection(failure(status, calledTool))).toBe(false);
    expect(isToolChoiceRejection(Object.assign(
      failure(400, "400 Failed to call a function. Please adjust your prompt."), { code: "tool_use_failed" }
    ))).toBe(false);
  });

  it("is not a tools-unsupported error for Groq's message", () => {
    expect(isToolsUnsupportedError(failure(400, calledTool))).toBe(false);
  });
});
