
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Tool } from "ollama";

import { Planner, type PlannerDecision } from "../Planner.js";
import { getMaxPlanSteps, validatePlan } from "../PlanValidator.js";
import {
  LLMProviderError,
  type LLMProvider,
  type LLMRequest,
  type LLMResponse,
  type LLMToolCall,
} from "../../llm/LLMProvider.js";

/**
 * In-memory mock AI provider.
 * Never connects to Ollama or executes actual tools.
 */
class MockProvider implements LLMProvider {
  readonly name = "mock";
  readonly requests: LLMRequest[] = [];

  constructor(
    private readonly respond: (
      request: LLMRequest,
      callNumber: number
    ) => LLMResponse | Promise<LLMResponse>
  ) {}

  async chat(request: LLMRequest): Promise<LLMResponse> {
    this.requests.push(request);
    return this.respond(request, this.requests.length);
  }
}

const listTool: Tool = {
  type: "function",
  function: {
    name: "file_list_files",
    description: "List files inside a Windows folder.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
      },
      required: ["path"],
    },
  },
};

const input = {
  instruction: "List files in S:\\Axee",
  tools: [listTool],
};

function response(
  calls: LLMToolCall[] = [],
  content = ""
): LLMResponse {
  return {
    model: "test-model",
    message: {
      role: "assistant",
      content,
      toolCalls: calls,
    },
    finishReason: "stop",
  };
}

function call(
  name: string,
  args: unknown = { path: "S:\\Axee" }
): LLMToolCall {
  return {
    function: {
      name,
      arguments: args,
    },
  };
}

function expectError(
  decision: PlannerDecision,
  fragment: RegExp
): void {
  assert.equal(decision.kind, "error");

  if (decision.kind === "error") {
    assert.match(decision.message, fragment);
  }
}

describe("NEXA Planner — no real tools executed", () => {
  it("accepts a registered AI-selected tool", async () => {
    const provider = new MockProvider(() =>
      response([call("file_list_files")])
    );

    const decision = await new Planner(
      "test-model",
      provider
    ).plan(input);

    assert.equal(decision.kind, "plan");

    if (decision.kind === "plan") {
      assert.equal(decision.steps.length, 1);
      assert.equal(
        decision.steps[0].toolName,
        "file_list_files"
      );
      assert.deepEqual(
        decision.steps[0].arguments,
        { path: "S:\\Axee" }
      );
    }

    assert.equal(provider.requests[0].mode, "planner");
    assert.ok(
      provider.requests[0].tools?.some(
        (tool) => tool.function.name === "file_list_files"
      )
    );
  });

  it("rejects an AI-invented tool name", async () => {
    const provider = new MockProvider(() =>
      response([call("delete_everything")])
    );

    const result = await new Planner(
      "test-model",
      provider
    ).plan(input);

    expectError(result, /unavailable tool/i);
  });

  it("rejects missing required arguments", async () => {
    const provider = new MockProvider(() =>
      response([call("file_list_files", {})])
    );

    const result = await new Planner(
      "test-model",
      provider
    ).plan(input);

    expectError(result, /required arguments/i);
  });

  it("rejects malformed native tool arguments", async () => {
    const provider = new MockProvider(() =>
      response([
        call("file_list_files", "{not valid json"),
      ])
    );

    const result = await new Planner(
      "test-model",
      provider
    ).plan(input);

    expectError(result, /invalid native tool call/i);
  });

  it("rejects plans exceeding the configured limit", async () => {
    const overLimit = Array.from(
      { length: getMaxPlanSteps() + 1 },
      () => call("file_list_files")
    );

    const provider = new MockProvider(() =>
      response(overLimit)
    );

    const result = await new Planner(
      "test-model",
      provider
    ).plan(input);

    expectError(
      result,
      /step limit|number of proposed tool steps/i
    );
  });

  it("enforces the limit independently in PlanValidator", () => {
    const decision: PlannerDecision = {
      kind: "plan",
      goal: "List files",
      steps: Array.from(
        { length: getMaxPlanSteps() + 1 },
        (_, index) => ({
          id: `step${index + 1}`,
          toolName: "file_list_files",
          arguments: { path: "S:\\Axee" },
          dependsOn: [],
        })
      ),
    };

    const result = validatePlan(decision, [listTool]);

    assert.equal(result.valid, false);

    if (!result.valid) {
      assert.match(result.message, /plan must contain/i);
    }
  });

  it("uses structured JSON fallback", async () => {
    const provider = new MockProvider((request) => {
      if (request.options?.responseFormat === "json") {
        return response(
          [],
          JSON.stringify({
            kind: "plan",
            toolName: "file_list_files",
            arguments: { path: "S:\\Axee" },
          })
        );
      }

      return response(
        [],
        "Model replied without calling a tool."
      );
    });

    const result = await new Planner(
      "test-model",
      provider
    ).plan(input);

    assert.equal(result.kind, "plan");

    assert.ok(
      provider.requests.some(
        (request) =>
          request.options?.responseFormat === "json"
      )
    );
  });

  it("rejects malformed structured JSON", async () => {
    const provider = new MockProvider((request) =>
      request.options?.responseFormat === "json"
        ? response([], "This is not JSON")
        : response()
    );

    const result = await new Planner(
      "test-model",
      provider
    ).plan(input);

    expectError(result, /invalid structured JSON/i);
  });

  it("handles an Ollama connection failure safely", async () => {
    const provider = new MockProvider(() => {
      throw new LLMProviderError(
        "CONNECTION_FAILED",
        "Simulated private connection failure",
        "mock"
      );
    });

    const result = await new Planner(
      "test-model",
      provider
    ).plan(input);

    expectError(result, /cannot connect/i);

    if (result.kind === "error") {
      assert.doesNotMatch(
        result.message,
        /private connection failure/i
      );
    }
  });

  it("handles an AI model timeout safely", async () => {
    const provider = new MockProvider(() => {
      throw new LLMProviderError(
        "TIMEOUT",
        "Test timeout",
        "mock"
      );
    });

    const result = await new Planner(
      "test-model",
      provider
    ).plan(input);

    expectError(result, /timed out/i);
  });

  it("handles a conversational reply without executing tools", async () => {
    const provider = new MockProvider(() =>
      response([
        call("nexa_planner_reply", {
          message: "Hello!",
        }),
      ])
    );

    const result = await new Planner(
      "test-model",
      provider
    ).plan({
      instruction: "Hello",
      tools: [listTool],
    });

    assert.deepEqual(result, {
      kind: "response",
      message: "Hello!",
    });
  });
});
