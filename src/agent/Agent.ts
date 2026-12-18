import type { Message } from "ollama";
import { getConfig } from "../config.js";
import { MemoryManager } from "../memory/MemoryManager.js";
import { askForApproval } from "../security/ConsoleApproval.js";
import { PermissionManager } from "../security/PermissionManager.js";
import { Executor } from "./Executor.js";
import { createDefaultHandlers, ToolRegistry, type HandlerContext, type ToolHandler } from "./handlers/index.js";
import { PendingConfirmation, type PendingPlan } from "./PendingConfirmation.js";
import { Planner, type PlannerDecision } from "./Planner.js";
import { validatePlan, type ValidatedPlan, type ValidatedStep } from "./PlanValidator.js";
import { ResultInterpreter } from "./ResultInterpreter.js";
import { TaskContext } from "./TaskContext.js";
import { TaskRunner, type StepExecutionResult, type TaskRunResult } from "./TaskRunner.js";

/**
 * NEXA agent loop.
 *
 *   plan       Planner asks the model, which picks tools with native tool calling.
 *   validate   PlanValidator checks every step's arguments and paths.
 *   review     The owning handler checks where paths/addresses came from.
 *   execute    TaskRunner runs the steps through Executor → PermissionManager.
 *   interpret  Handlers format the results; the model only reads content.
 *
 * After a round of read-only steps (search, list, read, open a page) the
 * planner gets the results and may plan the next step. A round that changes
 * something ends the turn, so a mutation is never repeated automatically.
 */

type ApprovalFunction = (message: string) => Promise<boolean>;

type MemoryLike = Pick<MemoryManager, "remember" | "getContextForPrompt">;

export type AgentOptions = {
  planner?: Pick<Planner, "plan">;
  interpreter?: Pick<ResultInterpreter, "interpret">;
  /** Defaults to the files, Gmail, browser, terminal and memory handlers. */
  handlers?: ToolHandler[];
  memory?: MemoryLike;
  confirmation?: PendingConfirmation;
  /** Planning rounds per message (each round may run several steps). */
  maxRounds?: number;
  /** File changes inside this folder need no approval. Defaults to the config's sandboxDir. */
  sandboxDir?: string;
};

const CLARIFICATION_LIFETIME_MS = 15 * 60 * 1000;
const MAX_HISTORY = 24;
const MAX_COMPLETED_CONTEXT = 6000;

type Turn = { answer: string; usedTools: boolean; privateData: boolean };

export class Agent {
  private readonly executor: Executor;
  private readonly registry: ToolRegistry;
  private readonly planner: Pick<Planner, "plan">;
  private readonly interpreter: Pick<ResultInterpreter, "interpret">;
  private readonly memory: MemoryLike;
  private readonly confirmation: PendingConfirmation;
  private readonly taskContext = new TaskContext();
  private readonly maxRounds: number;

  /** Previous turns, user and assistant only. */
  private history: Message[] = [];
  private clarification: { instruction: string; question: string; askedAt: number } | null = null;

  constructor(approvalFunction: ApprovalFunction = askForApproval, options: AgentOptions = {}) {
    const memory = options.memory ?? new MemoryManager();
    this.memory = memory;
    const sandboxDir = options.sandboxDir ?? getConfig().files.sandboxDir;
    this.executor = new Executor(new PermissionManager(approvalFunction, { sandboxDir }));
    this.registry = new ToolRegistry(options.handlers ?? createDefaultHandlers(memory as MemoryManager));
    this.registry.registerTools(this.executor);
    this.planner = options.planner ?? new Planner();
    this.interpreter = options.interpreter ?? new ResultInterpreter();
    this.confirmation = options.confirmation ?? new PendingConfirmation();
    this.maxRounds = options.maxRounds ?? getConfig().limits.maxAgentRounds;
  }

  async run(userInput: string): Promise<string> {
    const input = userInput.trim();
    let instruction = input;
    await Promise.all(this.registry.handlers.map((handler) => handler.beginTurn?.().catch(() => undefined)));

    // 1. A reply to "please confirm these paths" resumes the saved plan.
    if (this.confirmation.hasPending()) {
      const outcome = await this.confirmation.resolve(input);
      if (outcome.kind === "reply") return this.finish(input, { answer: outcome.message, usedTools: false, privateData: true });
      if (outcome.kind === "confirmed") {
        return this.finish(input, await this.runConfirmedPlan(outcome.plan, outcome.originalInstruction));
      }
      // "none": the user changed the request; treat the reply as a new instruction.
    }

    // 2. A reply to a planner question is combined with the original request.
    if (this.clarification) {
      const { instruction: original, question, askedAt } = this.clarification;
      this.clarification = null;
      if (Date.now() - askedAt <= CLARIFICATION_LIFETIME_MS) {
        instruction = `${original}\n\nYou asked: ${question}\nThe user answered: ${input}`;
      }
    }

    return this.finish(input, await this.solve(instruction));
  }

  /** plan → validate → review → execute, repeated after read-only rounds. */
  private async solve(instruction: string): Promise<Turn> {
    const completed: StepExecutionResult[] = [];
    const completedKeys = new Set<string>();
    let goal = instruction;

    for (let round = 1; round <= this.maxRounds; round++) {
      console.log(`\n🧠 Planning (round ${round}/${this.maxRounds})`);
      const decision = await this.planner.plan({
        instruction,
        history: this.history,
        tools: this.registry.definitions,
        taskContext: this.plannerContext(instruction, completed),
        followUp: completed.length > 0,
      });

      if (decision.kind === "response") {
        // After tools ran, answer from their verified results, not from free text.
        return completed.length
          ? this.present(instruction, goal, completed, true)
          : { answer: decision.message, usedTools: false, privateData: false };
      }
      if (decision.kind === "clarification") {
        this.clarification = { instruction, question: decision.question, askedAt: Date.now() };
        return this.withResults(instruction, goal, completed, decision.question);
      }
      if (decision.kind === "error") {
        return this.withResults(instruction, goal, completed, `${decision.message}`);
      }

      const validation = validatePlan(decision, this.registry.definitions, this.registry);
      if (!validation.valid) {
        return this.withResults(instruction, goal, completed, `Plan rejected: ${validation.message} Nothing was done.`);
      }
      const plan = validation.plan;
      goal = plan.goal;

      // The model repeated work it already did: the request is complete.
      const fresh = plan.steps.filter((step) => !completedKeys.has(stepKey(step)));
      if (fresh.length === 0) return this.present(instruction, goal, completed, true);

      const review = this.review(plan.steps, instruction);
      if (review.kind === "reject") {
        // A refusal usually asks for something (an address, a recovery ID):
        // treat the next message as the answer to it.
        this.clarification = { instruction, question: review.message, askedAt: Date.now() };
        return this.withResults(instruction, goal, completed, review.message);
      }
      if (review.kind === "confirm") {
        const question = this.confirmation.set(toDecision(plan), instruction, review.question);
        return this.withResults(instruction, goal, completed, question);
      }

      const outcome = await this.execute(plan, instruction);
      completed.push(...outcome.results);
      plan.steps.forEach((step) => completedKeys.add(stepKey(step)));

      if (!outcome.success) return this.present(instruction, goal, completed, false, outcome.message);
      if (!plan.steps.every((step) => this.registry.isReadOnly(step.toolName))) break;
    }

    return this.present(instruction, goal, completed, true);
  }

  private async runConfirmedPlan(saved: PendingPlan, instruction: string): Promise<Turn> {
    // Validate again: the saved plan is data, and config may have changed.
    const validation = validatePlan(saved, this.registry.definitions, this.registry);
    if (!validation.valid) {
      return { answer: `Plan rejected: ${validation.message} Nothing was done.`, usedTools: false, privateData: true };
    }
    const outcome = await this.execute(validation.plan, instruction);
    return this.present(instruction, validation.plan.goal, outcome.results, outcome.success, outcome.message);
  }

  /** Each handler checks the steps that use its tools. */
  private review(steps: ValidatedStep[], instruction: string) {
    const context = this.handlerContext(instruction);
    for (const handler of this.registry.handlers) {
      const own = steps.filter((step) => this.registry.handlerFor(step.toolName) === handler);
      if (!own.length || !handler.review) continue;
      const outcome = handler.review(own, context);
      if (outcome.kind !== "proceed") return outcome;
    }
    return { kind: "proceed" } as const;
  }

  private async execute(plan: ValidatedPlan, instruction: string): Promise<TaskRunResult> {
    const runner = new TaskRunner(this.executor, this.taskContext, this.registry.definitions, this.registry);
    const outcome = await runner.run(toDecision(plan));
    const context = this.handlerContext(instruction);
    for (const result of outcome.results) {
      const step = plan.steps.find((candidate) => candidate.id === result.stepId);
      if (step) this.registry.handlerFor(result.toolName)?.observe?.(result, step, context);
    }
    return outcome;
  }

  private async present(
    instruction: string,
    goal: string,
    results: StepExecutionResult[],
    success: boolean,
    message = "",
  ): Promise<Turn> {
    const usedTools = results.length > 0;
    const privateData = results.some((result) => this.registry.handlerFor(result.toolName)?.privateResults);
    if (!usedTools) return { answer: message || "Nothing needed to be done.", usedTools, privateData };

    const run: TaskRunResult = {
      success,
      goal,
      completedSteps: results.filter((result) => result.success).length,
      totalSteps: results.length,
      results,
      message: message || `Completed ${results.length} steps.`,
    };
    const context = this.handlerContext(instruction);
    const answer = await this.interpreter.interpret(
      { userRequest: instruction, run },
      {
        format: (result) => this.registry.handlerFor(result.toolName)?.format?.(result, context) ?? null,
        needsInterpretation: (toolName) =>
          this.registry.handlerFor(toolName)?.interpretTools?.has(toolName) ?? false,
      },
    );
    return { answer, usedTools, privateData };
  }

  /** Show what already ran before a question or refusal, so nothing is hidden. */
  private async withResults(instruction: string, goal: string, completed: StepExecutionResult[], text: string) {
    if (!completed.length) return { answer: text, usedTools: false, privateData: false };
    const done = await this.present(instruction, goal, completed, true);
    return { ...done, answer: `${done.answer}\n\n${text}` };
  }

  private plannerContext(instruction: string, completed: StepExecutionResult[]): string {
    const memory = this.memory.getContextForPrompt(instruction);
    const sections = [
      `What you can do:\n${this.registry.capabilities()}`,
      this.registry.plannerNotes().join("\n"),
      `Task state: ${this.taskContext.getContextForPlanner()}`,
    ];
    if (memory) {
      sections.push(
        `Relevant long-term memory (may be outdated; the newest user instruction wins):\n${memory}`,
      );
    }
    if (completed.length) {
      const summary = JSON.stringify(
        completed.map(({ toolName, success, message, data }) => ({ toolName, success, message, data })),
      );
      sections.push(
        "Steps already completed for this request (do not repeat them). " +
          "If they are enough to answer, reply with just the word DONE and no tool call. " +
          "The user is shown the results themselves, so do not repeat them:\n" +
          (summary.length > MAX_COMPLETED_CONTEXT ? `${summary.slice(0, MAX_COMPLETED_CONTEXT)}…` : summary),
      );
    }
    return sections.filter(Boolean).join("\n\n");
  }

  private handlerContext(instruction: string): HandlerContext {
    const userText = [
      ...this.history.filter((message) => message.role === "user").slice(-5).map((message) => message.content),
      instruction,
    ].join("\n");
    return { instruction, userText, taskContext: this.taskContext };
  }

  private finish(input: string, turn: Turn): string {
    this.history.push({ role: "user", content: input }, { role: "assistant", content: turn.answer });
    this.history = this.history.slice(-MAX_HISTORY);
    // Long-term memory: never store email data; store answers only for plain conversation.
    if (!turn.privateData) this.memory.remember("user", input);
    if (!turn.usedTools && !turn.privateData) this.memory.remember("assistant", turn.answer);
    return turn.answer;
  }
}

function stepKey(step: { toolName: string; arguments: Record<string, unknown> }): string {
  return `${step.toolName}:${JSON.stringify(step.arguments)}`;
}

function toDecision(plan: ValidatedPlan): Extract<PlannerDecision, { kind: "plan" }> {
  return {
    kind: "plan",
    goal: plan.goal,
    steps: plan.steps.map((step) => ({
      id: step.id,
      toolName: step.toolName,
      arguments: { ...step.arguments },
      dependsOn: [...step.dependsOn],
    })),
  };
}
