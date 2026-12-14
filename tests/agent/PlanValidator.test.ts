import { describe, expect, it } from "vitest";
import { FilesHandler } from "../../src/agent/handlers/files/FilesHandler.js";
import { GmailHandler } from "../../src/agent/handlers/gmail/GmailHandler.js";
import { TerminalHandler } from "../../src/agent/handlers/terminal/TerminalHandler.js";
import { ToolRegistry } from "../../src/agent/handlers/ToolRegistry.js";
import type { PlannedStep, PlannerDecision } from "../../src/agent/Planner.js";
import { validatePlan } from "../../src/agent/PlanValidator.js";

const registry = new ToolRegistry([new FilesHandler(), new GmailHandler(), new TerminalHandler(["S:\\"])]);
const tools = registry.definitions;

let counter = 0;
const step = (toolName: string, args: Record<string, unknown>, extra: Partial<PlannedStep> = {}): PlannedStep => ({
  id: `s${++counter}`,
  toolName,
  arguments: args,
  dependsOn: [],
  ...extra,
});
const plan = (...steps: PlannedStep[]): PlannerDecision => ({ kind: "plan", goal: "test goal", steps });

const accept = (decision: PlannerDecision) => {
  const result = validatePlan(decision, tools, registry);
  if (!result.valid) throw new Error(`expected plan to pass: ${result.message}`);
  return result.plan;
};
const reject = (decision: PlannerDecision) => {
  const result = validatePlan(decision, tools, registry);
  expect(result.valid, `expected plan to be rejected: ${JSON.stringify(decision)}`).toBe(false);
  return result.valid ? "" : result.message;
};

describe("validatePlan", () => {
  describe("plan shape", () => {
    it("only accepts plans", () => {
      reject({ kind: "response", message: "hi" });
      reject({ kind: "clarification", question: "which file?" });
      reject({ kind: "error", message: "boom" });
    });

    it("needs a goal and 1-12 steps", () => {
      reject({ kind: "plan", goal: "   ", steps: [step("file_exists", { path: "S:\\a.txt" })] });
      reject(plan());
      const thirteen = Array.from({ length: 13 }, (_, i) => step("file_exists", { path: `S:\\f${i}.txt` }));
      expect(reject(plan(...thirteen))).toMatch(/between 1 and 12/);
      accept(plan(...thirteen.slice(0, 12)));
    });

    it("rejects duplicate IDs and dependencies on later or missing steps", () => {
      const a = step("file_exists", { path: "S:\\a.txt" }, { id: "same" });
      const b = step("file_exists", { path: "S:\\b.txt" }, { id: "same" });
      expect(reject(plan(a, b))).toMatch(/Duplicate step ID/);

      const first = step("file_exists", { path: "S:\\a.txt" }, { dependsOn: ["later"] });
      const later = step("file_exists", { path: "S:\\b.txt" }, { id: "later" });
      expect(reject(plan(first, later))).toMatch(/not an earlier step/);

      const self = step("file_exists", { path: "S:\\a.txt" }, { id: "loop", dependsOn: ["loop"] });
      reject(plan(self));
      const twice = step("file_exists", { path: "S:\\b.txt" }, { dependsOn: [] });
      reject(plan(twice, step("file_exists", { path: "S:\\c.txt" }, { dependsOn: [twice.id, twice.id] })));
    });

    it("rejects tools that are not offered, including prototype names", () => {
      expect(reject(plan(step("shell_exec", { command: "format C:" })))).toMatch(/Unknown or unavailable tool/);
      reject(plan(step("constructor", {})));
      reject(plan(step("__proto__", {})));
      // A known tool that is not in this turn's tool list is also rejected.
      const fileOnly = registry.definitions.filter((tool) => tool.function.name?.startsWith("file_"));
      const result = validatePlan(plan(step("gmail_send", { to: "a@b.co", subject: "s", body: "b" })), fileOnly, registry);
      expect(result.valid).toBe(false);
    });

    it("runs each step's argument validation", () => {
      expect(reject(plan(step("gmail_send", { to: "x@y.com\nBcc: z@evil.com", subject: "s", body: "b" })))).toMatch(
        /rejected/,
      );
    });
  });

  describe("Windows path policy", () => {
    const bad = [
      ["relative path", "notes.txt"],
      ["drive-relative path", "S:notes.txt"],
      ["traversal", "S:\\projects\\..\\Windows\\System32\\drivers\\etc\\hosts"],
      ["traversal with forward slashes", "S:/projects/../../Windows"],
      ["UNC share", "\\\\server\\share\\file.txt"],
      ["device namespace", "\\\\?\\C:\\Windows\\win.ini"],
      ["alternate data stream", "S:\\notes.txt:hidden"],
      ["reserved device name", "S:\\projects\\CON"],
      ["reserved device name with extension", "S:\\projects\\nul.txt"],
      ["COM port", "S:\\com1"],
      ["trailing dot", "S:\\projects\\evil."],
      ["trailing space in a folder name", "S:\\evil \\a.txt"],
      ["wildcard", "S:\\projects\\*.txt"],
      ["pipe", "S:\\projects\\a|b"],
      ["control character", "S:\\projects\\a\u0007.txt"],
      ["NUL byte", "S:\\projects\\a.txt\u0000.exe"],
      ["POSIX path", "/etc/passwd"],
    ] as const;

    for (const [label, path] of bad) {
      it(`rejects ${label}`, () => {
        reject(plan(step("file_read_file", { path })));
      });
    }

    it("normalizes forward slashes and redundant separators", () => {
      const validated = accept(plan(step("file_read_file", { path: "S:/projects//notes.txt" })));
      expect(validated.steps[0].arguments.path).toBe("S:\\projects\\notes.txt");
      expect(validated.steps[0].request).toEqual({
        tool: "file",
        action: "readFile",
        parameters: { path: "S:\\projects\\notes.txt" },
      });
    });

    it("allows reading a drive root but never changing it", () => {
      accept(plan(step("file_list_files", { path: "S:\\" })));
      accept(plan(step("file_search", { path: "S:\\", query: "budget" })));
      expect(reject(plan(step("file_delete_folder", { path: "S:\\" })))).toMatch(/drive root/);
      reject(plan(step("file_delete_folder", { path: "S:/" })));
      reject(plan(step("file_write_file", { path: "C:\\", content: "x" })));
    });

    it("checks both paths of two-path tools", () => {
      reject(plan(step("file_move", { oldPath: "S:\\a.txt", newPath: "..\\b.txt" })));
      reject(plan(step("file_copy_file", { oldPath: "\\\\srv\\x", newPath: "S:\\b.txt" })));
    });

    it("rejects moving onto itself, even with different case", () => {
      expect(reject(plan(step("file_rename", { oldPath: "S:\\a.txt", newPath: "s:\\A.TXT" })))).toMatch(/identical/);
    });

    it("rejects moving or copying a folder into itself", () => {
      reject(plan(step("file_move", { oldPath: "S:\\projects", newPath: "S:\\projects\\archive" })));
      reject(plan(step("file_copy_folder", { oldPath: "S:\\projects", newPath: "S:\\projects\\copy" })));
      // Similar prefixes are different folders.
      accept(plan(step("file_move", { oldPath: "S:\\projects", newPath: "S:\\projects-old" })));
    });
  });

  it("does not modify the planner's original arguments", () => {
    const original = step("file_read_file", { path: "S:/projects/notes.txt", extra: "dropped" });
    const before = JSON.stringify(original);
    accept(plan(original));
    expect(JSON.stringify(original)).toBe(before);
  });

  it("maps each tool to its handler's executable action", () => {
    const validated = accept(
      plan(
        step("gmail_search", { query: "from:priya" }),
        step("terminal_run", { command: "npm test", cwd: "S:\\project" }),
      ),
    );
    expect(validated.steps.map((s) => s.request.tool + "." + s.request.action)).toEqual([
      "gmail.search",
      "terminal.run",
    ]);
  });
});
