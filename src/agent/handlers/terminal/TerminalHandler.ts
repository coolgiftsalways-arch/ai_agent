import { getConfig } from "../../../config.js";
import { validateNativeToolCall } from "../../../security/NativeToolValidator.js";
import { TerminalTool } from "../../../tools/TerminalTool.js";
import type { Tool } from "../../../tools/Tool.js";
import type { StepExecutionResult } from "../../TaskRunner.js";
import { actionTable, type ToolHandler } from "../ToolHandler.js";
import { terminalToolDefinitions } from "./terminalToolDefinitions.js";

export class TerminalHandler implements ToolHandler {
  readonly name = "terminal";
  readonly capability = "run developer commands (npm, node, git, builds, tests) in allowed folders";
  readonly definitions = terminalToolDefinitions;
  readonly readOnlyTools = new Set<string>();
  readonly toRequest = actionTable("terminal", { terminal_run: "run" });

  constructor(private readonly allowedRoots: string[] = getConfig().files.allowedRoots) {}

  createTools(): Tool[] {
    return [new TerminalTool(this.allowedRoots)];
  }

  validate(toolName: string, rawArgs: unknown) {
    return validateNativeToolCall(toolName, rawArgs);
  }

  plannerNotes(): string[] {
    return [
      `terminal_run needs a cwd inside: ${this.allowedRoots.join(", ")}.`,
      "Never use terminal_run for something a file, Gmail or browser tool can do.",
    ];
  }

  format(result: StepExecutionResult): string | null {
    if (!result.success) return null;
    const data = (result.data ?? {}) as { stdout?: unknown; stderr?: unknown };
    const output = [data.stdout, data.stderr].filter((part) => typeof part === "string" && part.trim()).join("\n");
    return output ? `${result.message}\n\n${String(output).slice(0, 4000)}` : result.message;
  }
}
