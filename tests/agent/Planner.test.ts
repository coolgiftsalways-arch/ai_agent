import { describe, expect, it } from "vitest";
import { FilesHandler } from "../../src/agent/handlers/files/FilesHandler.js";
import { looksLikeWrittenToolCall, Planner } from "../../src/agent/Planner.js";
import type { LLMProvider, LLMRequest, LLMResponse } from "../../src/llm/LLMProvider.js";

/** Returns scripted model responses and records each request. */
class ScriptedModel implements LLMProvider {
  readonly name = "scripted";
  readonly requests: LLMRequest[] = [];
  finish?: LLMResponse["finishReason"];
  constructor(private readonly replies: Array<Partial<LLMResponse["message"]>>) {}
  async chat(request: LLMRequest): Promise<LLMResponse> {
    this.requests.push(request);
    const reply = this.replies.shift() ?? { content: "" };
    return { model: "test", finishReason: this.finish, message: { role: "assistant", content: "", ...reply } };
  }
}

const tools = new FilesHandler().definitions;
const call = (name: string, args: Record<string, unknown>) => ({
  toolCalls: [{ function: { name, arguments: args } }],
});

describe("Planner", () => {
  it("turns a native tool call into a one-step plan", async () => {
    const model = new ScriptedModel([call("file_read_file", { path: "S:\\a.txt" })]);
    const decision = await new Planner("test", model).plan({ instruction: "read S:\\a.txt", tools });
    expect(decision).toMatchObject({ kind: "plan", steps: [{ toolName: "file_read_file", arguments: { path: "S:\\a.txt" } }] });
    expect(model.requests[0].tools?.map((t) => t.function.name)).toContain("file_read_file");
  });

  it("retries once, then accepts plain text as a conversational reply", async () => {
    const model = new ScriptedModel([{ content: "Hello!" }, { content: "<think>hmm</think>Hello there!" }]);
    const decision = await new Planner("test", model).plan({ instruction: "hi", tools });
    expect(decision).toEqual({ kind: "response", message: "Hello there!" });
    expect(model.requests).toHaveLength(2);
  });

  it("after tools ran, accepts a text reply at once, even a cut-off one", async () => {
    const model = new ScriptedModel([{ content: "DONE" }]);
    const decision = await new Planner("test", model).plan({ instruction: "list S:\\docs", tools, followUp: true });
    expect(decision).toEqual({ kind: "response", message: "DONE" });
    expect(model.requests).toHaveLength(1);

    const truncated = new ScriptedModel([{ content: "The folder contains" }]);
    truncated.finish = "length";
    const cut = await new Planner("test", truncated).plan({ instruction: "list S:\\docs", tools, followUp: true });
    expect(cut.kind).toBe("response");
    expect(truncated.requests).toHaveLength(1);
  });

  it("after tools ran, still uses a tool call and still refuses a written one", async () => {
    const next = new ScriptedModel([call("file_read_file", { path: "S:\\a.txt" })]);
    expect((await new Planner("test", next).plan({ instruction: "find and read a.txt", tools, followUp: true })).kind).toBe("plan");

    const written = '<tool_call>{"name":"file_delete_file","arguments":{"path":"S:\\\\a.txt"}}</tool_call>';
    const sneaky = new ScriptedModel([{ content: written }, { content: written }, { content: '{"kind":"response","message":"ok"}' }]);
    await new Planner("test", sneaky).plan({ instruction: "delete a.txt", tools, followUp: true });
    expect(sneaky.requests).toHaveLength(3);
  });

  it("keeps the system prompt identical across calls so Ollama can reuse it", async () => {
    const model = new ScriptedModel([{ content: "hi" }, { content: "hello" }, call("file_read_file", { path: "S:\\a.txt" })]);
    const planner = new Planner("test", model);
    await planner.plan({ instruction: "hi", tools, taskContext: "Task state: idle" });
    await planner.plan({ instruction: "read S:\\a.txt", tools, taskContext: "Task state: step 1 done", followUp: true });
    const systems = model.requests.map((r) => r.messages.filter((m) => m.role === "system").map((m) => m.content));
    // One system message, the same on the first call, the retry and a later round.
    expect(systems.every((s) => s.length === 1 && s[0] === systems[0][0])).toBe(true);
    const lastUser = (i: number) => model.requests[i].messages.at(-1)!;
    expect(lastUser(1).content).toContain("Reminder:");
    expect(lastUser(2)).toMatchObject({ role: "user" });
    expect(lastUser(2).content).toContain("Task state: step 1 done");
    expect(lastUser(2).content).toContain("read S:\\a.txt");
  });

  it("uses a tool call the model makes on the retry", async () => {
    const model = new ScriptedModel([{ content: "Done! I deleted it." }, call("file_delete_file", { path: "S:\\a.txt" })]);
    const decision = await new Planner("test", model).plan({ instruction: "delete S:\\a.txt", tools });
    expect(decision.kind).toBe("plan");
  });

  it("does not show a tool call written out as text to the user", async () => {
    const written = '<tool_call>{"name":"file_delete_file","arguments":{"path":"S:\\\\a.txt"}}</tool_call>';
    const model = new ScriptedModel([{ content: written }, { content: written }, { content: '{"kind":"response","message":"ok"}' }]);
    const decision = await new Planner("test", model).plan({ instruction: "delete S:\\a.txt", tools });
    // Falls through to the structured JSON fallback instead of returning the text.
    expect(model.requests).toHaveLength(3);
    expect(decision).toEqual({ kind: "response", message: "ok" });
  });

  it("rejects calls to tools that were not offered", async () => {
    const model = new ScriptedModel([call("terminal_run", { command: "format C:", cwd: "S:\\" })]);
    const decision = await new Planner("test", model).plan({ instruction: "x", tools });
    expect(decision.kind).toBe("error");
  });

  it("recognizes written tool calls", () => {
    const registered = new Map(tools.map((tool) => [tool.function.name!, tool]));
    expect(looksLikeWrittenToolCall('{"name":"x"}', registered)).toBe(true);
    expect(looksLikeWrittenToolCall("I'll call file_read_file now", registered)).toBe(true);
    expect(looksLikeWrittenToolCall('"arguments": {}', registered)).toBe(true);
    expect(looksLikeWrittenToolCall("I can read and write files for you.", registered)).toBe(false);
  });
});
