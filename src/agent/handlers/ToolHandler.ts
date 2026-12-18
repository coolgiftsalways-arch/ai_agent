import type { Tool as ToolDefinition } from "ollama";
import type { Tool } from "../../tools/Tool.js";
import type { AgentToolRequest } from "../Executor.js";
import type { ValidatedStep } from "../PlanValidator.js";
import type { StepExecutionResult } from "../TaskRunner.js";
import type { TaskContext } from "../TaskContext.js";

export type ToolValidationResult =
  | { success: true; args: Record<string, unknown> }
  | { success: false; message: string };

/**
 * What a handler decides after looking at a validated plan, before anything runs.
 * "confirm" pauses the plan and asks the user a question first; it is not
 * permission to act: PermissionManager still approves each change.
 */
export type ReviewOutcome =
  | { kind: "proceed" }
  | { kind: "confirm"; question: string }
  | { kind: "reject"; message: string };

export type HandlerContext = {
  /** The instruction for this turn, including any clarification answer. */
  instruction: string;
  /** Recent user messages; used to check that paths/addresses came from the user. */
  userText: string;
  /** Facts verified by earlier tool results (paths, recovery IDs). */
  taskContext: TaskContext;
};

/**
 * One area of the agent (files, Gmail, browser, terminal, memory).
 *
 * A handler owns everything about its tools: the schemas the model sees,
 * the executable Tool registered with Executor, argument validation,
 * grounding checks, the facts it records and how its results are shown.
 * The Agent loop never needs to know which handler a tool belongs to.
 */
export interface ToolHandler {
  readonly name: string;
  /** Short description for the planner, e.g. "read, search and send Gmail". */
  readonly capability: string;
  /** Tool schemas offered to the model (native tool calling). */
  readonly definitions: ToolDefinition[];
  /** Tools that only read or navigate; the loop may plan again after these. */
  readonly readOnlyTools: ReadonlySet<string>;
  /** Results from this handler are not written to long-term memory. */
  readonly privateResults?: boolean;

  /** Executable tools to register with the Executor. */
  createTools(): Tool[];
  validate(toolName: string, rawArgs: unknown): ToolValidationResult;
  toRequest(toolName: string, args: Record<string, unknown>): AgentToolRequest | null;

  /** Extra lines for the planner (trusted roots, rules for this area). */
  plannerNotes?(): string[];
  /** Check the steps that belong to this handler before the plan runs. */
  review?(steps: ValidatedStep[], context: HandlerContext): ReviewOutcome;
  /** Record verified facts from a finished step. */
  observe?(result: StepExecutionResult, step: ValidatedStep, context: HandlerContext): void;
  /** Render a result without a model call. Return null to use the generic renderer. */
  format?(result: StepExecutionResult, context: HandlerContext): string | null;
  /** Called at the start of every user request (e.g. to clear an emergency stop). */
  beginTurn?(): Promise<void>;
  /** Tools whose results should be answered by the interpreter model (summaries, questions about content). */
  readonly interpretTools?: ReadonlySet<string>;
}

/** Build toRequest() from a toolName → action table. */
export function actionTable(
  tool: string,
  actions: Record<string, string>,
): (toolName: string, args: Record<string, unknown>) => AgentToolRequest | null {
  return (toolName, args) => {
    const action = actions[toolName];
    return action ? { tool, action, parameters: args } : null;
  };
}
