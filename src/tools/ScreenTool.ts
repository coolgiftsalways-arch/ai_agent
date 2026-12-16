import {
  powershellRunner,
  ScreenReadError,
  type UiaRunner,
  type UiElement,
  type WindowContents,
  type WindowInfo,
} from "../screen/WindowsUIAutomation.js";
import type { Tool, ToolResult } from "./Tool.js";

export const DEFAULT_MAX_ELEMENTS = 150;
export const MAX_ELEMENTS = 400;

/**
 * Reads what is on screen. It has no action that clicks, types or changes
 * anything; those come later, behind approvals.
 */
export class ScreenTool implements Tool {
  name = "screen";

  constructor(
    private readonly runner: UiaRunner = powershellRunner,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  async execute(action: string, parameters: Record<string, unknown>): Promise<ToolResult> {
    if (this.platform !== "win32") {
      return { success: false, message: "Screen reading works on Windows only." };
    }
    try {
      switch (action) {
        case "listWindows":
          return await this.listWindows();
        case "readWindow":
          return await this.readWindow(parameters);
        default:
          return { success: false, message: `Unknown screen action: ${action}` };
      }
    } catch (error) {
      const message = error instanceof ScreenReadError ? error.message : "Reading the screen failed.";
      return { success: false, message };
    }
  }

  private async listWindows(): Promise<ToolResult> {
    const output = (await this.runner({ mode: "list" })) as { windows?: unknown };
    const windows = toWindows(output?.windows);
    return {
      success: true,
      message: windows.length ? `${windows.length} open windows.` : "No open windows were found.",
      data: { windows },
    };
  }

  private async readWindow(parameters: Record<string, unknown>): Promise<ToolResult> {
    const title = String(parameters.title ?? "").trim();
    const maxElements = Math.min(
      MAX_ELEMENTS,
      Math.max(1, Math.floor(Number(parameters.maxElements ?? DEFAULT_MAX_ELEMENTS)) || DEFAULT_MAX_ELEMENTS),
    );
    if (!title) return { success: false, message: "Say which window to read." };

    const output = (await this.runner({ mode: "read", title, maxElements })) as Record<string, unknown>;
    if (output?.error) {
      const candidates = toWindows(output.candidates);
      if (output.error === "ambiguous") {
        return {
          success: false,
          message: `More than one window matches "${title}": ${candidates.map((w) => `"${w.title}"`).join(", ")}. Which one?`,
          data: { candidates },
        };
      }
      return { success: false, message: `No open window matches "${title}".` };
    }

    const contents: WindowContents = {
      window: toWindows([output.window])[0] ?? { title, app: "" },
      elements: toElements(output.elements),
      truncated: output.truncated === true,
    };
    return {
      success: true,
      message:
        `Read ${contents.elements.length} elements from "${contents.window.title}"` +
        (contents.truncated ? ` (stopped at ${maxElements}).` : "."),
      data: contents,
    };
  }
}

function toWindows(value: unknown): WindowInfo[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    .map((item) => ({ title: String(item.title ?? ""), app: String(item.app ?? "") }))
    .filter((window) => window.title);
}

function toElements(value: unknown): UiElement[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    .map((item) => {
      const element: UiElement = {
        type: String(item.type ?? ""),
        name: String(item.name ?? ""),
        depth: Number(item.depth) || 0,
        enabled: item.enabled !== false,
      };
      if (typeof item.id === "string" && item.id) element.id = item.id;
      if (typeof item.value === "string" && item.value) element.value = item.value;
      if (Array.isArray(item.rect) && item.rect.length === 4 && item.rect.every((n) => Number.isFinite(Number(n)))) {
        element.rect = item.rect.map(Number) as UiElement["rect"];
      }
      return element;
    });
}
