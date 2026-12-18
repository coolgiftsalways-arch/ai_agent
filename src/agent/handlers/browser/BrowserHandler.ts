import { validateBrowserToolCall } from "../../../security/BrowserToolValidator.js";
import { BrowserTool } from "../../../tools/BrowserTool.js";
import type { Tool } from "../../../tools/Tool.js";
import type { StepExecutionResult } from "../../TaskRunner.js";
import { actionTable, type ToolHandler } from "../ToolHandler.js";
import { browserToolDefinitions } from "./browserToolDefinitions.js";

const ACTIONS: Record<string, string> = {
  browser_open: "open",
  browser_play_youtube: "playYoutube",
  browser_read_page: "readPage",
  browser_get_info: "getInfo",
  browser_click: "click",
  browser_type: "type",
  browser_press: "press",
  browser_back: "back",
  browser_forward: "forward",
  browser_reload: "reload",
  browser_close: "close",
};

const MAX_PAGE_TEXT = 4000;

export class BrowserHandler implements ToolHandler {
  readonly name = "browser";
  readonly capability = "open web pages in a real browser, read them, click, type and navigate, and play songs or videos on YouTube";
  readonly definitions = browserToolDefinitions;
  /** Navigation and reading; clicking or typing can submit forms, so those end the turn. */
  readonly readOnlyTools = new Set([
    "browser_open",
    "browser_read_page",
    "browser_get_info",
    "browser_back",
    "browser_forward",
    "browser_reload",
  ]);
  readonly interpretTools = new Set(["browser_read_page"]);
  readonly toRequest = actionTable("browser", ACTIONS);

  createTools(): Tool[] {
    return [new BrowserTool()];
  }

  validate(toolName: string, rawArgs: unknown) {
    return validateBrowserToolCall(toolName, rawArgs);
  }

  plannerNotes(): string[] {
    return [
      "To summarize or answer questions about a web page, open it with browser_open and then read it with browser_read_page.",
      "To play a song, music or a video, call browser_play_youtube once with what to search for. Do not open YouTube with browser_open first.",
    ];
  }

  format(result: StepExecutionResult): string | null {
    if (!result.success) return null;
    const page = (result.data ?? {}) as { title?: string; url?: string; text?: string };
    if (result.toolName === "browser_read_page") {
      const text = page.text?.trim();
      if (!text) return "The browser returned no readable text. The page may still be loading.";
      const shown = text.length > MAX_PAGE_TEXT ? `${text.slice(0, MAX_PAGE_TEXT)}\n…(truncated)` : text;
      return `Page: ${page.title ?? ""}\nURL: ${page.url ?? ""}\n\n${shown}`;
    }
    if (result.toolName === "browser_play_youtube") {
      const video = result.data as { url?: string } | undefined;
      return `${result.message}${video?.url ? `\n${video.url}` : ""}`;
    }
    if (result.toolName === "browser_open" || result.toolName === "browser_get_info") {
      const label = result.toolName === "browser_open" ? "Opened" : "Current page";
      return `${label}: ${page.title || "(untitled)"}\nURL: ${page.url ?? "unknown"}`;
    }
    return result.message;
  }
}
