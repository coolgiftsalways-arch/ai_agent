import type { Tool as ToolDefinition } from "ollama";
import type { AgentToolRequest, Executor } from "../Executor.js";
import type { ToolHandler, ToolValidationResult } from "./ToolHandler.js";

/** What PlanValidator needs to check and map a tool call. */
export interface ToolRouter {
  validate(toolName: string, rawArgs: unknown): ToolValidationResult;
  toRequest(toolName: string, args: Record<string, unknown>): AgentToolRequest | null;
}

/**
 * Collects the handlers and routes each tool name to the handler that owns it.
 */
export class ToolRegistry implements ToolRouter {
  private readonly owners = new Map<string, ToolHandler>();

  constructor(readonly handlers: readonly ToolHandler[]) {
    for (const handler of handlers) {
      for (const definition of handler.definitions) {
        const name = definition.function?.name;
        if (!name) throw new Error(`Handler ${handler.name} has a tool without a name.`);
        const existing = this.owners.get(name);
        if (existing) {
          throw new Error(`Tool ${name} is registered by both ${existing.name} and ${handler.name}.`);
        }
        this.owners.set(name, handler);
      }
    }
  }

  get definitions(): ToolDefinition[] {
    return this.handlers.flatMap((handler) => handler.definitions);
  }

  handlerFor(toolName: string): ToolHandler | undefined {
    return this.owners.get(toolName);
  }

  isReadOnly(toolName: string): boolean {
    return this.owners.get(toolName)?.readOnlyTools.has(toolName) ?? false;
  }

  validate(toolName: string, rawArgs: unknown): ToolValidationResult {
    const handler = this.owners.get(toolName);
    if (!handler) return { success: false, message: `Unknown tool: ${toolName}` };
    return handler.validate(toolName, rawArgs);
  }

  toRequest(toolName: string, args: Record<string, unknown>): AgentToolRequest | null {
    return this.owners.get(toolName)?.toRequest(toolName, args) ?? null;
  }

  /** Each handler registers its own executable tools. */
  registerTools(executor: Executor): void {
    for (const handler of this.handlers) {
      for (const tool of handler.createTools()) executor.registerTool(tool);
    }
  }

  capabilities(): string {
    return this.handlers.map((handler) => `- ${handler.name}: ${handler.capability}`).join("\n");
  }

  plannerNotes(): string[] {
    return this.handlers.flatMap((handler) => handler.plannerNotes?.() ?? []);
  }
}
