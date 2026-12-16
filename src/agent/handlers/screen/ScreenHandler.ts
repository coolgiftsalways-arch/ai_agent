import type { Tool as ToolDefinition } from "ollama";
import { z } from "zod";
import { DEFAULT_MAX_ELEMENTS, MAX_ELEMENTS, ScreenTool } from "../../../tools/ScreenTool.js";
import type { Tool } from "../../../tools/Tool.js";
import type { UiaRunner, WindowInfo } from "../../../screen/WindowsUIAutomation.js";
import type { StepExecutionResult } from "../../TaskRunner.js";
import { actionTable, type ToolHandler, type ToolValidationResult } from "../ToolHandler.js";

const definitions: ToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "screen_list_windows",
      description: "List the windows open on the user's screen (title and app). Read-only.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "screen_read_window",
      description:
        "Read the buttons, menus, text boxes and other elements inside one open window. " +
        "Read-only: it cannot click or type.",
      parameters: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description: "The window title, or a distinctive part of it, as listed by screen_list_windows.",
          },
          maxElements: {
            type: "number",
            description: `How many elements to read, 1-${MAX_ELEMENTS} (default ${DEFAULT_MAX_ELEMENTS}).`,
          },
        },
        required: ["title"],
      },
    },
  },
];

const schemas: Record<string, z.ZodType<Record<string, unknown>>> = {
  screen_list_windows: z.object({}).strict(),
  screen_read_window: z
    .object({
      title: z.string().trim().min(1).max(300),
      maxElements: z.number().int().min(1).max(MAX_ELEMENTS).optional(),
    })
    .strict(),
};

/**
 * Lets the agent see what is on screen through Windows UI Automation.
 * Read-only for now: there is no tool that clicks, types or focuses.
 * Screen contents can be private (chats, emails), so results are never
 * written to long-term memory.
 */
export class ScreenHandler implements ToolHandler {
  readonly name = "screen";
  readonly capability = "see which windows are open and read the buttons, menus and text inside a window (read-only)";
  readonly definitions = definitions;
  readonly readOnlyTools = new Set(["screen_list_windows", "screen_read_window"]);
  readonly interpretTools = new Set(["screen_read_window"]);
  readonly privateResults = true;
  readonly toRequest = actionTable("screen", {
    screen_list_windows: "listWindows",
    screen_read_window: "readWindow",
  });

  constructor(private readonly runner?: UiaRunner) {}

  createTools(): Tool[] {
    return [new ScreenTool(this.runner)];
  }

  validate(toolName: string, rawArgs: unknown): ToolValidationResult {
    const schema = Object.hasOwn(schemas, toolName) ? schemas[toolName] : undefined;
    if (!schema) return { success: false, message: `Unknown screen tool: ${toolName}` };
    const parsed = schema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return { success: false, message: `Invalid ${issue?.path.join(".") || "arguments"} for ${toolName}.` };
    }
    return { success: true, args: parsed.data };
  }

  plannerNotes(): string[] {
    return [
      "Screen tools only read. You cannot click, type or open apps yet; say so if asked.",
      "If you do not know a window's exact title, call screen_list_windows first.",
    ];
  }

  format(result: StepExecutionResult): string | null {
    if (!result.success || result.toolName !== "screen_list_windows") return null;
    const windows = ((result.data ?? {}) as { windows?: WindowInfo[] }).windows ?? [];
    if (!windows.length) return result.message;
    return [`Open windows (${windows.length}):`, ...windows.map((w) => `• ${w.title}${w.app ? ` (${w.app})` : ""}`)].join("\n");
  }
}
