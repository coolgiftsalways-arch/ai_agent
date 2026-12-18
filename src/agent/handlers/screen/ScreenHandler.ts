import type { Tool as ToolDefinition } from "ollama";
import { z } from "zod";
import { getConfig } from "../../../config.js";
import { getPythonHelper } from "../../../helper/PythonHelper.js";
import type { HelperClient } from "../../../tools/ScreenTool.js";
import { DEFAULT_MAX_ELEMENTS, MAX_ELEMENTS, ScreenTool } from "../../../tools/ScreenTool.js";
import type { Tool } from "../../../tools/Tool.js";
import type { UiaRunner, WindowInfo } from "../../../screen/WindowsUIAutomation.js";
import type { ValidatedStep } from "../../PlanValidator.js";
import type { StepExecutionResult } from "../../TaskRunner.js";
import { actionTable, type ReviewOutcome, type ToolHandler, type ToolValidationResult } from "../ToolHandler.js";

const title = {
  type: "string",
  description: "The window title, or a distinctive part of it, as listed by screen_list_windows.",
};
const element = {
  type: "string",
  description: "The element's name exactly as screen_read_window listed it, e.g. \"Save\" or \"File\".",
};
const controlType = { type: "string", description: "Optional element type from screen_read_window, e.g. Button, MenuItem, Edit." };
const index = { type: "number", description: "Optional: which match to use when several have the same name (1 = first)." };

type Props = NonNullable<ToolDefinition["function"]["parameters"]>["properties"];
const fn = (name: string, description: string, properties: Props, required: string[]): ToolDefinition => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});

const definitions: ToolDefinition[] = [
  fn("screen_list_windows", "List the windows open on the user's screen (title and app). Read-only.", {}, []),
  fn(
    "screen_read_window",
    "Read the buttons, menus, text boxes and other elements inside one open window. Read-only.",
    {
      title,
      maxElements: { type: "number", description: `How many elements to read, 1-${MAX_ELEMENTS} (default ${DEFAULT_MAX_ELEMENTS}).` },
    },
    ["title"],
  ),
  fn(
    "screen_ocr_window",
    "Read the visible text in a window from its pixels (OCR). Use when screen_read_window shows little text, " +
      "e.g. images, games or canvas pages. Read-only. Slow the first time.",
    { title },
    ["title"],
  ),
  fn(
    "screen_click",
    "Click a button, menu item, link or other element in a window, by its name from screen_read_window.",
    { title, element, controlType, index },
    ["title", "element"],
  ),
  fn(
    "screen_type",
    "Type text into a window. Give element to type into a specific text box, or leave it out to type where the cursor is.",
    { title, text: { type: "string", description: "The exact text to type (up to 2000 characters)." }, element, controlType, index },
    ["title", "text"],
  ),
  fn(
    "screen_press_keys",
    "Press a key or shortcut in a window, e.g. \"enter\", \"ctrl+s\", \"ctrl+shift+t\", \"alt+f4\". The Windows key is not allowed.",
    { title, keys: { type: "string", description: "Keys joined with +, e.g. ctrl+s." } },
    ["title", "keys"],
  ),
  fn(
    "screen_mouse_click",
    "Click a point inside a window, in pixels from the window's top-left corner. Prefer screen_click when the element has a name.",
    {
      title,
      x: { type: "number", description: "Pixels from the window's left edge." },
      y: { type: "number", description: "Pixels from the window's top edge." },
      button: { type: "string", enum: ["left", "right"] },
      double: { type: "boolean", description: "Double-click." },
    },
    ["title", "x", "y"],
  ),
  fn(
    "screen_scroll",
    "Scroll inside a window. Positive amounts scroll up, negative down (-20 to 20).",
    { title, amount: { type: "number" } },
    ["title", "amount"],
  ),
];

const titleSchema = z.string().trim().min(1).max(300);
const elementFields = {
  element: z.string().trim().min(1).max(300),
  controlType: z.string().trim().min(1).max(50).optional(),
  index: z.number().int().min(1).max(50).optional(),
};

const schemas: Record<string, z.ZodType<Record<string, unknown>>> = {
  screen_list_windows: z.object({}).strict(),
  screen_read_window: z.object({ title: titleSchema, maxElements: z.number().int().min(1).max(MAX_ELEMENTS).optional() }).strict(),
  screen_ocr_window: z.object({ title: titleSchema }).strict(),
  screen_click: z.object({ title: titleSchema, ...elementFields }).strict(),
  screen_type: z
    .object({
      title: titleSchema,
      text: z.string().min(1).max(2000),
      element: elementFields.element.optional(),
      controlType: elementFields.controlType,
      index: elementFields.index,
    })
    .strict(),
  screen_press_keys: z.object({ title: titleSchema, keys: z.string().trim().min(1).max(60) }).strict(),
  screen_mouse_click: z
    .object({
      title: titleSchema,
      x: z.number().int().min(0).max(20000),
      y: z.number().int().min(0).max(20000),
      button: z.enum(["left", "right"]).optional(),
      double: z.boolean().optional(),
    })
    .strict(),
  screen_scroll: z.object({ title: titleSchema, amount: z.number().int().min(-20).max(20).refine((n) => n !== 0) }).strict(),
};

const READ_ONLY = ["screen_list_windows", "screen_read_window", "screen_ocr_window"];
const ACTION_TOOLS = new Set(["screen_click", "screen_type", "screen_press_keys", "screen_mouse_click", "screen_scroll"]);

/**
 * Sees and controls the screen through Windows UI Automation (Python helper).
 *
 * Reading never asks. Every click, keystroke and scroll asks for approval,
 * only works in apps listed in screen.allowedApps, and stops when you press
 * Esc twice. Screen contents can be private (chats, email), so results are
 * never written to long-term memory.
 */
export class ScreenHandler implements ToolHandler {
  readonly name = "screen";
  readonly capability =
    "see open windows, read their buttons, menus and text (also by OCR), and click, type, press keys and scroll in allowed apps";
  readonly definitions = definitions;
  readonly readOnlyTools = new Set(READ_ONLY);
  readonly interpretTools = new Set(["screen_read_window", "screen_ocr_window"]);
  readonly privateResults = true;
  readonly toRequest = actionTable("screen", {
    screen_list_windows: "listWindows",
    screen_read_window: "readWindow",
    screen_ocr_window: "ocrWindow",
    screen_click: "click",
    screen_type: "typeText",
    screen_press_keys: "pressKeys",
    screen_mouse_click: "mouseClick",
    screen_scroll: "scroll",
  });

  private readonly helper: HelperClient | null;

  constructor(
    private readonly runner?: UiaRunner,
    private readonly allowedApps: string[] = getConfig().screen.allowedApps,
    helper?: HelperClient | null,
  ) {
    this.helper = helper === undefined ? getPythonHelper() : helper;
  }

  createTools(): Tool[] {
    return [new ScreenTool(this.runner, undefined, this.helper)];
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
    const apps = this.allowedApps.length ? this.allowedApps.join(", ") : "none (screen control is off)";
    return [
      `Screen control works only in these apps: ${apps}. Reading works in any window.`,
      "Before clicking or typing, read the window with screen_read_window and use element names exactly as listed.",
      "Do one screen action per step and read the window again before the next, because the screen changes.",
      "If you do not know a window's exact title, call screen_list_windows first.",
    ];
  }

  /** Refuse screen actions up front when none are allowed, so the user is not asked to approve something that will fail. */
  review(steps: ValidatedStep[]): ReviewOutcome {
    if (this.allowedApps.length === 0 && steps.some((step) => ACTION_TOOLS.has(step.toolName))) {
      return {
        kind: "reject",
        message:
          'Screen control is off. To let NEXA click and type, add the apps to "screen.allowedApps" in nexa.config.json, ' +
          'for example ["notepad"], and restart NEXA.',
      };
    }
    return { kind: "proceed" };
  }

  /** A new request clears the Esc-Esc stop. */
  async beginTurn(): Promise<void> {
    const helper = this.helper;
    if (helper?.running) await helper.call("reset_stop").catch(() => undefined);
  }

  format(result: StepExecutionResult): string | null {
    if (!result.success || result.toolName !== "screen_list_windows") return null;
    const windows = ((result.data ?? {}) as { windows?: WindowInfo[] }).windows ?? [];
    if (!windows.length) return result.message;
    return [`Open windows (${windows.length}):`, ...windows.map((w) => `• ${w.title}${w.app ? ` (${w.app})` : ""}`)].join("\n");
  }
}
