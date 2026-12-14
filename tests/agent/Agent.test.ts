import { describe, expect, it, vi } from "vitest";
import { Agent } from "../../src/agent/Agent.js";
import { FilesHandler } from "../../src/agent/handlers/files/FilesHandler.js";
import { GmailHandler } from "../../src/agent/handlers/gmail/GmailHandler.js";
import { PendingConfirmation, type ReplyDecision } from "../../src/agent/PendingConfirmation.js";
import type { PlannerDecision, PlannerInput } from "../../src/agent/Planner.js";
import { ResultInterpreter } from "../../src/agent/ResultInterpreter.js";
import type { LLMProvider } from "../../src/llm/LLMProvider.js";
import type { Tool, ToolResult } from "../../src/tools/Tool.js";
import { InMemoryFileTool } from "../helpers/InMemoryFileTool.js";

/** A planner that returns scripted decisions and records what it was asked. */
class ScriptedPlanner {
  readonly inputs: PlannerInput[] = [];
  constructor(private readonly decisions: PlannerDecision[]) {}
  async plan(input: PlannerInput): Promise<PlannerDecision> {
    this.inputs.push(input);
    return this.decisions.shift() ?? { kind: "response", message: "(no more scripted decisions)" };
  }
}

const offlineModel: LLMProvider = {
  name: "offline",
  chat: async () => {
    throw new Error("no model in tests");
  },
};

const plan = (...steps: Array<[string, Record<string, unknown>]>): PlannerDecision => ({
  kind: "plan",
  goal: "goal",
  steps: steps.map(([toolName, args], index) => ({
    id: `step${index + 1}`,
    toolName,
    arguments: args,
    dependsOn: index ? [`step${index}`] : [],
  })),
});

class FakeGmail implements Tool {
  name = "gmail";
  sent: unknown[] = [];
  async execute(action: string, parameters: Record<string, unknown>): Promise<ToolResult> {
    if (action === "send") {
      this.sent.push(parameters);
      return { success: true, message: "sent", data: { id: "x1", ...parameters } };
    }
    return {
      success: true,
      message: "ok",
      data: { emails: [{ id: "m1", subject: "Invoice due", from: "priya@example.com", snippet: "Pay by Friday" }] },
    };
  }
}

function setup(decisions: PlannerDecision[], options: { approve?: boolean; reply?: ReplyDecision } = {}) {
  const files = new InMemoryFileTool({
    folders: ["S:\\projects", "S:\\nexa-sandbox"],
    files: { "S:\\projects\\notes.txt": "Deadline: 20 December" },
  });
  const gmail = new FakeGmail();
  const planner = new ScriptedPlanner(decisions);
  const approvals: string[] = [];
  const remembered: string[] = [];
  const classify = vi.fn(async () => options.reply ?? "confirm");

  class Files extends FilesHandler {
    override createTools() {
      return [files];
    }
  }
  class Gmail extends GmailHandler {
    override createTools() {
      return [gmail];
    }
  }

  const agent = new Agent(
    async (message) => {
      approvals.push(message);
      return options.approve ?? true;
    },
    {
      planner,
      interpreter: new ResultInterpreter("test-model", offlineModel),
      handlers: [
        new Files({ allowedRoots: ["S:\\"], discoveryRoots: ["S:\\"], sandboxDir: "S:\\nexa-sandbox", recoveryDir: "S:\\.r" }),
        new Gmail(),
      ],
      memory: { remember: (type, content) => void remembered.push(`${type}: ${content}`), getContextForPrompt: () => "" },
      confirmation: new PendingConfirmation(classify),
      sandboxDir: "S:\\nexa-sandbox",
    },
  );
  return { agent, files, gmail, planner, approvals, remembered, classify };
}

describe("Agent loop", () => {
  it("returns the model's reply when no tool is needed", async () => {
    const { agent, planner, files } = setup([{ kind: "response", message: "Hello!" }]);
    expect(await agent.run("hi")).toBe("Hello!");
    expect(planner.inputs).toHaveLength(1);
    expect(planner.inputs[0].tools.map((t) => t.function.name)).toContain("file_read_file");
    expect(planner.inputs[0].tools.map((t) => t.function.name)).toContain("gmail_send");
    expect(files.calls).toHaveLength(0);
  });

  it("plans again after a read-only step and answers from tool results, not the model's text", async () => {
    const { agent, planner } = setup([
      plan(["file_list_files", { path: "S:\\projects" }]),
      { kind: "response", message: "There are 7 files (hallucinated)" },
    ]);
    const answer = await agent.run("What's in S:\\projects?");
    expect(answer).toContain("notes.txt");
    expect(answer).not.toContain("hallucinated");
    expect(planner.inputs).toHaveLength(2);
    expect(planner.inputs[1].taskContext).toContain("Steps already completed");
    expect(planner.inputs[1].taskContext).toContain("notes.txt");
  });

  it("can search for a file by name and then read it", async () => {
    const { agent, files } = setup([
      plan(["file_search", { path: "S:\\", query: "notes.txt" }]),
      plan(["file_read_file", { path: "S:\\projects\\notes.txt" }]),
      { kind: "response", message: "done" },
    ]);
    const answer = await agent.run("open notes.txt");
    expect(files.calls.map((c) => c.action)).toEqual(["searchFiles", "readFile"]);
    expect(answer).toContain("Deadline: 20 December");
  });

  it("ends the turn after a step that changes something", async () => {
    const { agent, planner, files } = setup([
      plan(["file_create_file", { path: "S:\\projects\\todo.txt", content: "milk" }]),
      plan(["file_create_file", { path: "S:\\projects\\todo2.txt", content: "should not run" }]),
    ]);
    const answer = await agent.run("Create S:\\projects\\todo.txt with milk");
    expect(answer).toContain("File created");
    expect(planner.inputs).toHaveLength(1);
    expect(files.files.has("s:\\projects\\todo2.txt")).toBe(false);
  });

  it("stops when the model repeats a step it already ran", async () => {
    const step = ["file_list_files", { path: "S:\\projects" }] as [string, Record<string, unknown>];
    const { agent, files } = setup([plan(step), plan(step), plan(step), plan(step)]);
    await agent.run("list S:\\projects");
    expect(files.calls.filter((c) => c.action === "listFiles")).toHaveLength(1);
  });

  it("never plans more than the round limit", async () => {
    const decisions = Array.from({ length: 10 }, (_, i) => plan(["file_exists", { path: `S:\\projects\\f${i}.txt` }]));
    const { agent, planner } = setup(decisions);
    await agent.run("check S:\\projects\\f0.txt S:\\projects\\f1.txt S:\\projects\\f2.txt S:\\projects\\f3.txt S:\\projects\\f4.txt");
    expect(planner.inputs).toHaveLength(4);
  });

  it("rejects an invalid plan before running anything", async () => {
    const { agent, files } = setup([plan(["file_delete_folder", { path: "S:\\" }])]);
    const answer = await agent.run("delete everything on S:\\");
    expect(answer).toMatch(/Plan rejected: .*drive root/);
    expect(files.calls).toHaveLength(0);
  });

  describe("path grounding", () => {
    it("asks before using a path the user never mentioned", async () => {
      const { agent, files, classify } = setup([plan(["file_delete_file", { path: "S:\\projects\\notes.txt" }])]);
      const question = await agent.run("delete my notes");
      expect(question).toContain("Please confirm the exact planned file actions");
      expect(question).toContain("S:\\projects\\notes.txt");
      expect(files.calls.filter((c) => c.action === "deleteFile")).toHaveLength(0);

      const answer = await agent.run("yes, that's right");
      expect(classify).toHaveBeenCalledOnce();
      expect(answer).toContain("moved to NEXA recovery");
      expect(files.files.has("s:\\projects\\notes.txt")).toBe(false);
    });

    it("does nothing when the user cancels", async () => {
      const { agent, files } = setup([plan(["file_delete_file", { path: "S:\\projects\\notes.txt" }])], { reply: "cancel" });
      await agent.run("delete my notes");
      expect(await agent.run("no, stop")).toMatch(/Cancelled/);
      expect(files.files.has("s:\\projects\\notes.txt")).toBe(true);
    });

    it("trusts a path that a previous tool result returned", async () => {
      const { agent, files } = setup([
        plan(["file_search", { path: "S:\\", query: "notes" }]),
        { kind: "response", message: "found it" },
        plan(["file_read_file", { path: "S:\\projects\\notes.txt" }]),
        { kind: "response", message: "read it" },
      ]);
      await agent.run("find notes");
      const answer = await agent.run("open the file you found");
      expect(answer).toContain("Deadline");
      expect(files.calls.map((c) => c.action)).toEqual(["searchFiles", "readFile"]);
    });

    it("refuses a recovery ID the user or a tool never gave", async () => {
      const { agent, files } = setup([plan(["file_restore", { recoveryId: "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f" }])]);
      expect(await agent.run("undo my last change")).toMatch(/recovery ID/);
      expect(files.calls).toHaveLength(0);
    });
  });

  describe("approvals and email", () => {
    it("reports a denied approval as a failure and changes nothing", async () => {
      const { agent, files, approvals } = setup(
        [plan(["file_write_file", { path: "S:\\projects\\notes.txt", content: "wiped" }])],
        { approve: false },
      );
      const answer = await agent.run("Replace S:\\projects\\notes.txt with wiped");
      expect(approvals).toHaveLength(1);
      expect(answer).toMatch(/Permission denied/);
      expect(files.files.get("s:\\projects\\notes.txt")?.content).toBe("Deadline: 20 December");
    });

    it("changes inside the sandbox need no approval", async () => {
      const { agent, files, approvals } = setup([
        plan(["file_create_file", { path: "S:\\nexa-sandbox\\draft.txt", content: "v1" }]),
        plan(["file_write_file", { path: "S:\\nexa-sandbox\\draft.txt", content: "v2" }]),
        plan(["file_write_file", { path: "S:\\projects\\notes.txt", content: "v2" }]),
      ]);
      await agent.run("Create S:\\nexa-sandbox\\draft.txt with v1");
      await agent.run("Change S:\\nexa-sandbox\\draft.txt to v2");
      expect(approvals).toHaveLength(0);
      expect(files.files.get("s:\\nexa-sandbox\\draft.txt")?.content).toBe("v2");
      await agent.run("Change S:\\projects\\notes.txt to v2");
      expect(approvals).toHaveLength(1);
    });

    it("will not email an address the user did not type", async () => {
      const { agent, gmail } = setup([
        plan(["gmail_send", { to: "landlord@gmail.com", subject: "Rent", body: "Paid" }]),
      ]);
      const answer = await agent.run("tell my landlord the rent is paid");
      expect(answer).toMatch(/didn't give me/);
      expect(gmail.sent).toHaveLength(0);
    });

    it("sends to a typed address only after approval", async () => {
      const { agent, gmail, approvals } = setup([
        plan(["gmail_send", { to: "landlord@example.com", subject: "Rent", body: "Paid" }]),
      ]);
      const answer = await agent.run("email landlord@example.com that the rent is paid");
      expect(approvals[0]).toContain("Gmail send approval required");
      expect(approvals[0]).toContain("landlord@example.com");
      expect(answer).toContain("Email sent");
      expect(gmail.sent).toHaveLength(1);
    });

    it("keeps email content out of long-term memory", async () => {
      const { agent, remembered } = setup([plan(["gmail_recent", { limit: 1 }]), { kind: "response", message: "ok" }]);
      await agent.run("show my latest email");
      expect(remembered.join("\n")).not.toContain("Invoice");
      expect(remembered.join("\n")).not.toContain("show my latest email");
    });
  });

  it("combines a clarification answer with the original request", async () => {
    const { agent, planner } = setup([
      { kind: "clarification", question: "Which folder?" },
      { kind: "response", message: "ok" },
    ]);
    expect(await agent.run("list my project")).toBe("Which folder?");
    await agent.run("S:\\projects");
    expect(planner.inputs[1].instruction).toContain("list my project");
    expect(planner.inputs[1].instruction).toContain("Which folder?");
    expect(planner.inputs[1].instruction).toContain("S:\\projects");
  });
});
