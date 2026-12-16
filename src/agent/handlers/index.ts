import type { MemoryManager } from "../../memory/MemoryManager.js";
import { BrowserHandler } from "./browser/BrowserHandler.js";
import { FilesHandler } from "./files/FilesHandler.js";
import { GmailHandler } from "./gmail/GmailHandler.js";
import { MemoryHandler } from "./memory/MemoryHandler.js";
import { ScreenHandler } from "./screen/ScreenHandler.js";
import { TerminalHandler } from "./terminal/TerminalHandler.js";
import type { ToolHandler } from "./ToolHandler.js";

export { ToolRegistry, type ToolRouter } from "./ToolRegistry.js";
export type { HandlerContext, ReviewOutcome, ToolHandler } from "./ToolHandler.js";

/** The handlers the desktop app and CLI use. Add a new area by adding a handler here. */
export function createDefaultHandlers(memory: MemoryManager): ToolHandler[] {
  return [
    new FilesHandler(),
    new GmailHandler(),
    new BrowserHandler(),
    new TerminalHandler(),
    new MemoryHandler(memory),
    new ScreenHandler(),
  ];
}
