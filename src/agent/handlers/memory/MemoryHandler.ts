import type { MemoryManager } from "../../../memory/MemoryManager.js";
import { validateNativeToolCall } from "../../../security/NativeToolValidator.js";
import { MemoryTool } from "../../../tools/MemoryTool.js";
import type { Tool } from "../../../tools/Tool.js";
import { actionTable, type ToolHandler } from "../ToolHandler.js";
import { memoryToolDefinitions } from "./memoryToolDefinitions.js";

export class MemoryHandler implements ToolHandler {
  readonly name = "memory";
  readonly capability = "remember facts the user asks you to keep, search them, and forget them";
  readonly definitions = memoryToolDefinitions;
  readonly readOnlyTools = new Set(["memory_search", "memory_recent"]);
  readonly interpretTools = new Set(["memory_search", "memory_recent"]);
  readonly toRequest = actionTable("memory", {
    memory_remember: "remember",
    memory_search: "search",
    memory_recent: "recent",
    memory_forget: "forget",
  });

  constructor(private readonly memory: MemoryManager) {}

  createTools(): Tool[] {
    return [new MemoryTool(this.memory)];
  }

  validate(toolName: string, rawArgs: unknown) {
    return validateNativeToolCall(toolName, rawArgs);
  }
}
