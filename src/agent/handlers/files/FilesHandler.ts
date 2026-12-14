import nodePath from "node:path";
import { getConfig } from "../../../config.js";
import { validateNativeToolCall } from "../../../security/NativeToolValidator.js";
import { FileTool } from "../../../tools/FileTool.js";
import type { Tool } from "../../../tools/Tool.js";
import type { ValidatedStep } from "../../PlanValidator.js";
import type { StepExecutionResult } from "../../TaskRunner.js";
import { actionTable, type HandlerContext, type ReviewOutcome, type ToolHandler } from "../ToolHandler.js";
import { reviewFileSteps } from "./FileGrounding.js";
import { formatFileResult } from "./FileResultFormatter.js";
import { fileToolDefinitions } from "./fileToolDefinitions.js";

const ACTIONS: Record<string, string> = {
  file_create_folder: "createFolder",
  file_create_file: "createFile",
  file_read_file: "readFile",
  file_write_file: "writeFile",
  file_list_files: "listFiles",
  file_exists: "fileExists",
  file_rename: "renameFile",
  file_move: "moveFile",
  file_delete_file: "deleteFile",
  file_delete_folder: "deleteFolder",
  file_edit_file: "editFile",
  file_search: "searchFiles",
  file_copy_file: "copyFile",
  file_copy_folder: "copyFolder",
  file_restore: "restoreFile",
};

const READ_ONLY = new Set(["file_read_file", "file_list_files", "file_exists", "file_search"]);
const DESTINATION_TOOLS = new Set(["file_rename", "file_move", "file_copy_file", "file_copy_folder"]);

const VERIFIED_PATH_PREFIX = "verifiedPath:";
const RECOVERY_ID_PREFIX = "recoveryId:";

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export type FilesHandlerOptions = {
  allowedRoots?: string[];
  discoveryRoots?: string[];
  sandboxDir?: string;
  recoveryDir?: string;
};

export class FilesHandler implements ToolHandler {
  readonly name = "files";
  readonly capability =
    "create, read, write, edit, list, search, copy, move, rename and delete files and folders, " +
    "and restore earlier versions from NEXA backups";
  readonly definitions = fileToolDefinitions;
  readonly readOnlyTools = READ_ONLY;
  readonly interpretTools = new Set(["file_read_file"]);
  readonly toRequest = actionTable("file", ACTIONS);

  private readonly allowedRoots: string[];
  private readonly discoveryRoots: string[];
  private readonly sandboxDir: string;
  private readonly recoveryDir: string;

  constructor(options: FilesHandlerOptions = {}) {
    const files = getConfig().files;
    this.allowedRoots = options.allowedRoots ?? files.allowedRoots;
    this.discoveryRoots = options.discoveryRoots ?? files.discoveryRoots;
    this.sandboxDir = options.sandboxDir ?? files.sandboxDir;
    this.recoveryDir = options.recoveryDir ?? files.recoveryDir;
  }

  createTools(): Tool[] {
    return [new FileTool(this.allowedRoots, this.recoveryDir)];
  }

  validate(toolName: string, rawArgs: unknown) {
    return validateNativeToolCall(toolName, rawArgs);
  }

  plannerNotes(): string[] {
    return [
      `File tools may only use these folders: ${this.allowedRoots.join(", ")}.`,
      `Scratch work belongs in the sandbox folder ${this.sandboxDir}; changes there need no approval.`,
      this.discoveryRoots.length
        ? `When the user names a file or folder without a path, use file_search inside: ${this.discoveryRoots.join(", ")}.`
        : "No search roots are configured; ask for the full path when the user gives only a name.",
      "Search results become trusted paths only after a tool returns them.",
    ];
  }

  review(steps: ValidatedStep[], context: HandlerContext): ReviewOutcome {
    const facts = context.taskContext.getSnapshot().facts.filter((fact) => fact.source === "tool");
    return reviewFileSteps(steps, {
      userText: context.userText,
      verifiedPaths: facts.filter((f) => f.key.startsWith(VERIFIED_PATH_PREFIX)).map((f) => f.value),
      verifiedRecoveryIds: facts.filter((f) => f.key.startsWith(RECOVERY_ID_PREFIX)).map((f) => f.value),
      discoveryRoots: this.discoveryRoots,
    });
  }

  /** Remember paths and recovery IDs that a tool actually returned. */
  observe(result: StepExecutionResult, step: ValidatedStep, context: HandlerContext): void {
    if (!result.success) return;
    const data = record(result.data);
    if (!data) return;
    const facts = context.taskContext;
    const remember = (path: unknown) => {
      if (typeof path === "string" && nodePath.win32.isAbsolute(path)) {
        facts.setFact(VERIFIED_PATH_PREFIX + nodePath.win32.normalize(path).toLowerCase(), path, "tool");
      }
    };

    if (typeof data.recoveryId === "string") {
      facts.setFact(RECOVERY_ID_PREFIX + data.recoveryId, data.recoveryId, "tool");
    }
    if (result.toolName === "file_delete_file" || result.toolName === "file_delete_folder") return;
    if (result.toolName === "file_exists" && data.exists !== true) return;

    if (result.toolName === "file_search" && Array.isArray(data.items)) {
      for (const item of data.items.slice(0, 10)) remember(record(item)?.path);
      return;
    }
    if (result.toolName === "file_list_files" && Array.isArray(data.items) && typeof data.path === "string") {
      remember(data.path);
      for (const item of data.items.slice(0, 50)) {
        const name = record(item)?.name;
        if (typeof name === "string") remember(nodePath.win32.join(data.path, name));
      }
      return;
    }

    const returned = DESTINATION_TOOLS.has(result.toolName) ? data.newPath : data.path;
    const planned = DESTINATION_TOOLS.has(result.toolName) ? step.arguments.newPath : step.arguments.path;
    // Only trust a returned path that matches what was planned (restore may move it).
    if (
      result.toolName === "file_restore" ||
      (typeof returned === "string" &&
        typeof planned === "string" &&
        nodePath.win32.normalize(returned).toLowerCase() === nodePath.win32.normalize(planned).toLowerCase())
    ) {
      remember(returned);
    }
  }

  format(result: StepExecutionResult): string | null {
    if (!result.success) return null;
    if (result.toolName === "file_search") {
      const data = record(result.data);
      if (data && Array.isArray(data.items)) {
        const paths = data.items.map((item) => record(item)?.path).filter((p): p is string => typeof p === "string");
        const suffix = data.truncated === true ? "\nResults may be incomplete; narrow the search if needed." : "";
        return paths.length
          ? `Found ${paths.length} matching items:\n${paths.join("\n")}${suffix}`
          : `No matching items were found.${suffix}`;
      }
    }
    if (READ_ONLY.has(result.toolName)) {
      return formatFileResult(result.toolName, result);
    }
    const recoveryId = record(result.data)?.recoveryId;
    return `✅ ${result.message}` + (typeof recoveryId === "string" ? `\nRecovery ID: ${recoveryId}` : "");
  }
}
