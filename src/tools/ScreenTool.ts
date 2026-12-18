import { getPythonHelper, HelperError, type HelperMethod } from "../helper/PythonHelper.js";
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

/** The part of PythonHelper the tool needs; tests pass a fake. */
export type HelperClient = {
  /** True once the helper process is up. */
  readonly running?: boolean;
  call<T = unknown>(method: HelperMethod, params?: Record<string, unknown>): Promise<T>;
};

/** Helper errors that mean "Python is not set up": reading falls back to PowerShell. */
const FALLBACK_CODES = new Set(["unavailable", "not_installed"]);

/** Actions that change something on screen. Each one needs your approval. */
const ACTIONS: Record<string, HelperMethod> = {
  click: "click",
  typeText: "type_text",
  pressKeys: "press_keys",
  mouseClick: "mouse_click",
  scroll: "scroll",
};

/**
 * Sees and (through the Python helper) controls the screen.
 *
 * Reading uses the Python helper when it is installed, otherwise the
 * built-in PowerShell reader. Clicking, typing, OCR and keys need the Python
 * helper. The helper itself refuses apps that are not in screen.allowedApps
 * and stops when you press Esc twice.
 */
export class ScreenTool implements Tool {
  name = "screen";
  private helperBroken = false;

  constructor(
    private readonly runner: UiaRunner = powershellRunner,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly helper: HelperClient | null = getPythonHelper(),
  ) {}

  async execute(action: string, parameters: Record<string, unknown>): Promise<ToolResult> {
    if (this.platform !== "win32") {
      return { success: false, message: "Screen reading and control work on Windows only." };
    }
    try {
      switch (action) {
        case "listWindows":
          return await this.listWindows();
        case "readWindow":
          return await this.readWindow(parameters);
        case "ocrWindow":
          return await this.ocrWindow(parameters);
        default:
          if (Object.hasOwn(ACTIONS, action)) return await this.act(ACTIONS[action], parameters);
          return { success: false, message: `Unknown screen action: ${action}` };
      }
    } catch (error) {
      if (error instanceof ScreenReadError || error instanceof HelperError) {
        return { success: false, message: error.message };
      }
      return { success: false, message: "Reading the screen failed." };
    }
  }

  /** Read through the Python helper, or the PowerShell reader if Python is not set up. */
  private async read(request: { mode: "list" } | { mode: "read"; title: string; maxElements: number }): Promise<unknown> {
    if (this.helper && !this.helperBroken) {
      try {
        return request.mode === "list"
          ? await this.helper.call("list_windows")
          : await this.helper.call("read_window", { title: request.title, maxElements: request.maxElements });
      } catch (error) {
        if (!(error instanceof HelperError) || !FALLBACK_CODES.has(error.code)) throw error;
        this.helperBroken = true;
        console.warn(`[screen] ${error.message} Reading with PowerShell instead.`);
      }
    }
    return this.runner(request);
  }

  private async listWindows(): Promise<ToolResult> {
    const output = (await this.read({ mode: "list" })) as { windows?: unknown };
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

    const output = (await this.read({ mode: "read", title, maxElements })) as Record<string, unknown>;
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

  private requireHelper(feature: string): HelperClient {
    if (!this.helper) throw new HelperError(`${feature} needs the Python helper (see README: "Python helper").`);
    return this.helper;
  }

  private async ocrWindow(parameters: Record<string, unknown>): Promise<ToolResult> {
    const output = await this.requireHelper("Reading text from the screen").call<{
      window?: unknown; lines?: Array<{ text?: unknown; confidence?: unknown }>; truncated?: boolean;
    }>("ocr_window", { title: parameters.title });
    const window = toWindows([output.window])[0];
    const lines = (output.lines ?? []).map((line) => ({ text: String(line.text ?? ""), confidence: Number(line.confidence) || 0 }));
    return {
      success: true,
      message: `Read ${lines.length} lines of text from "${window?.title ?? parameters.title}".`,
      data: { window, lines, truncated: output.truncated === true },
    };
  }

  private async act(method: HelperMethod, parameters: Record<string, unknown>): Promise<ToolResult> {
    const output = await this.requireHelper("Controlling the screen").call<{ message?: unknown }>(method, parameters);
    return { success: true, message: String(output?.message ?? "Done.") };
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
