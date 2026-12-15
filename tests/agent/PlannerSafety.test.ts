/**
 * Planner safety tests, ported from the node:test suite in
 * src/agent/__tests__/Planner.test.ts. Nothing here connects to Ollama or runs
 * a real tool: a mock provider returns scripted model replies.
 */
import { afterEach, describe, expect, it } from "vitest";
import { buildConfig, getConfig, setConfig } from "../../src/config.js";
import { FilesHandler } from "../../src/agent/handlers/files/FilesHandler.js";
import { ToolRegistry } from "../../src/agent/handlers/ToolRegistry.js";
import { Planner, type PlannerDecision } from "../../src/agent/Planner.js";
import { getMaxPlanSteps, validatePlan } from "../../src/agent/PlanValidator.js";
import {
  LLMProviderError,
  type LLMProvider,
  type LLMRequest,
  type LLMResponse,
  type LLMToolCall,
} from "../../src/llm/LLMProvider.js";

class MockProvider implements LLMProvider {
  readonly name = "mock";
  readonly requests: LLMRequest[] = [];
  constructor(private readonly respond: (request: LLMRequest, callNumber: number) => LLMResponse) {}
  async chat(request: LLMRequest): Promise<LLMResponse> {
    this.requests.push(request);
    return this.respond(request, this.requests.length);
  }
}

const registry = new ToolRegistry([new FilesHandler()]);
const tools = registry.definitions;
const input = { instruction: "List files in S:\\Axee", tools };

function response(calls: LLMToolCall[] = [], content = ""): LLMResponse {
  return { model: "test-model", message: { role: "assistant", content, toolCalls: calls }, finishReason: "stop" };
}

function call(name: string, args: unknown = { path: "S:\\Axee" }): LLMToolCall {
  return { function: { name, arguments: args } };
}

function expectError(decision: PlannerDecision, fragment: RegExp): void {
  expect(decision.kind).toBe("error");
  if (decision.kind === "error") expect(decision.message).toMatch(fragment);
}

const plan = (provider: LLMProvider, overrides: Partial<typeof input> = {}) =>
  new Planner("test-model", provider).plan({ ...input, ...overrides });

describe("Planner safety (no real tools executed)", () => {
  it("accepts a registered AI-selected tool", async () => {
    const provider = new MockProvider(() => response([call("file_list_files")]));
    const decision = await plan(provider);
    expect(decision).toMatchObject({
      kind: "plan",
      steps: [{ toolName: "file_list_files", arguments: { path: "S:\\Axee" } }],
    });
    expect(provider.requests[0].mode).toBe("planner");
    expect(provider.requests[0].tools?.some((tool) => tool.function.name === "file_list_files")).toBe(true);
  });

  it("rejects an AI-invented tool name", async () => {
    expectError(await plan(new MockProvider(() => response([call("delete_everything")]))), /unavailable tool/i);
  });

  it("rejects missing required arguments", async () => {
    expectError(await plan(new MockProvider(() => response([call("file_list_files", {})]))), /required arguments/i);
  });

  it("rejects malformed native tool arguments", async () => {
    const provider = new MockProvider(() => response([call("file_list_files", "{not valid json")]));
    expectError(await plan(provider), /invalid native tool call/i);
  });

  it("rejects plans exceeding the configured limit", async () => {
    const overLimit = Array.from({ length: getMaxPlanSteps() + 1 }, () => call("file_list_files"));
    expectError(await plan(new MockProvider(() => response(overLimit))), /step limit|number of proposed tool steps/i);
  });

  it("enforces the limit independently in PlanValidator", () => {
    const decision: PlannerDecision = {
      kind: "plan",
      goal: "List files",
      steps: Array.from({ length: getMaxPlanSteps() + 1 }, (_, index) => ({
        id: `step${index + 1}`,
        toolName: "file_list_files",
        arguments: { path: "S:\\Axee" },
        dependsOn: [],
      })),
    };
    const result = validatePlan(decision, tools, registry);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.message).toMatch(/plan must contain/i);
  });

  // Changed from the original: plain text on the retry is now accepted as a
  // conversational reply, so the JSON fallback only runs when the model keeps
  // writing a tool call out as text instead of making a real one.
  it("uses the structured JSON fallback when the model writes tool calls as text", async () => {
    const written = '<tool_call>{"name":"file_list_files","arguments":{"path":"S:\\\\Axee"}}</tool_call>';
    const provider = new MockProvider((request) =>
      request.options?.responseFormat === "json"
        ? response([], JSON.stringify({ kind: "plan", toolName: "file_list_files", arguments: { path: "S:\\Axee" } }))
        : response([], written),
    );
    expect((await plan(provider)).kind).toBe("plan");
    expect(provider.requests.some((request) => request.options?.responseFormat === "json")).toBe(true);
  });

  it("rejects malformed structured JSON", async () => {
    const provider = new MockProvider((request) =>
      request.options?.responseFormat === "json" ? response([], "This is not JSON") : response(),
    );
    expectError(await plan(provider), /invalid structured JSON/i);
  });

  it("handles an Ollama connection failure without leaking details", async () => {
    const provider = new MockProvider(() => {
      throw new LLMProviderError("CONNECTION_FAILED", "Simulated private connection failure", "mock");
    });
    const result = await plan(provider);
    expectError(result, /cannot connect/i);
    if (result.kind === "error") expect(result.message).not.toMatch(/private connection failure/i);
  });

  it("handles an AI model timeout safely", async () => {
    const provider = new MockProvider(() => {
      throw new LLMProviderError("TIMEOUT", "Test timeout", "mock");
    });
    expectError(await plan(provider), /timed out/i);
  });

  it("handles a conversational reply without executing tools", async () => {
    const provider = new MockProvider(() => response([call("nexa_planner_reply", { message: "Hello!" })]));
    expect(await plan(provider, { instruction: "Hello" })).toEqual({ kind: "response", message: "Hello!" });
  });
});

describe("configurable limits", () => {
  const saved = { ...process.env };
  const original = getConfig();
  afterEach(() => {
    process.env = { ...saved };
    setConfig(original);
  });

  const withConfig = (file: object, environment: Record<string, string> = {}) => {
    Object.assign(process.env, environment);
    setConfig(buildConfig(file, process.cwd()));
  };

  it("defaults to 12 steps, 1 retry and 4 rounds", () => {
    withConfig({});
    expect(getConfig().limits).toEqual({ maxPlanSteps: 12, plannerRetries: 1, maxAgentRounds: 4 });
  });

  it("reads the config file, and environment variables win", () => {
    withConfig({ limits: { maxPlanSteps: 5, plannerRetries: 0, maxAgentRounds: 2 } }, { NEXA_MAX_PLANNER_STEPS: "7" });
    expect(getConfig().limits).toEqual({ maxPlanSteps: 7, plannerRetries: 0, maxAgentRounds: 2 });
  });

  it.each(["0", "31", "-1", "1.5", "12abc", "99999999999999999999"])(
    "ignores NEXA_MAX_PLANNER_STEPS=%s",
    (value) => {
      withConfig({}, { NEXA_MAX_PLANNER_STEPS: value });
      expect(getMaxPlanSteps()).toBe(12);
    },
  );

  it("refuses out-of-range values in the config file", () => {
    expect(() => buildConfig({ limits: { maxPlanSteps: 100 } }, process.cwd())).toThrow(/maxPlanSteps/);
    expect(() => buildConfig({ limits: { plannerRetries: 4 } }, process.cwd())).toThrow(/plannerRetries/);
    expect(() => buildConfig({ limits: { typo: 1 } }, process.cwd())).toThrow();
  });

  it("the Planner and PlanValidator both follow a lowered limit", async () => {
    withConfig({ limits: { maxPlanSteps: 2 } });
    const three = new MockProvider(() => response([call("file_list_files"), call("file_list_files"), call("file_list_files")]));
    expectError(await plan(three), /step limit|number of proposed tool steps/i);
    const decision: PlannerDecision = {
      kind: "plan",
      goal: "g",
      steps: ["a", "b", "c"].map((id) => ({ id, toolName: "file_list_files", arguments: { path: "S:\\Axee" }, dependsOn: [] })),
    };
    expect(validatePlan(decision, tools, registry)).toMatchObject({ valid: false, message: expect.stringMatching(/between 1 and 2/) });
  });

  it("NEXA_PLANNER_RETRIES sets how often the planner asks again", async () => {
    withConfig({}, { NEXA_PLANNER_RETRIES: "0" });
    const once = new MockProvider(() => response([], "Hello"));
    // No retry: the first text answer is the reply, with no second call.
    expect(await plan(once, { instruction: "hi" })).toEqual({ kind: "response", message: "Hello" });
    expect(once.requests).toHaveLength(1);

    withConfig({}, { NEXA_PLANNER_RETRIES: "3" });
    const written = '<tool_call>{"name":"file_list_files"}</tool_call>';
    const many = new MockProvider(() => response([], written));
    await plan(many, { instruction: "hi" });
    expect(many.requests.filter((r) => r.options?.responseFormat !== "json")).toHaveLength(4);
  });
});
