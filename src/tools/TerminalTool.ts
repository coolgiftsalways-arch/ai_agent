import { exec } from "child_process";
import { promisify } from "util";
import path from "path";
import fs from "fs/promises";

import { getConfig } from "../config.js";
import { checkTerminalCommand } from "../security/TerminalPolicy.js";
import type { Tool, ToolResult } from "./Tool.js";

const execAsync = promisify(exec);

/**
 * Runs developer commands (npm, node, git, …) inside the allowed folders.
 *
 * What may run is decided by an allowlist in security/TerminalPolicy.ts:
 * the program, subcommand, options and every path must be explicitly
 * allowed, and shell syntax is refused outright. PermissionManager still
 * asks the user before every command.
 */
export class TerminalTool implements Tool {
  name = "terminal";

  private readonly allowedRoots: string[];

  constructor(allowedRoots: string[] = getConfig().files.allowedRoots) {
    this.allowedRoots = allowedRoots.map((root) => path.resolve(root));
  }

  private normalizePath(value: string): string {
    const resolved = path.resolve(value);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  }

  /** realpath() follows junctions and symlinks, which path.resolve() does not. */
  private async getRealPath(value: string): Promise<string> {
    try {
      return this.normalizePath(await fs.realpath(value));
    } catch {
      return this.normalizePath(value);
    }
  }

  private async isAllowedDirectory(requestedPath: string): Promise<boolean> {
    const requested = await this.getRealPath(requestedPath);
    for (const root of this.allowedRoots) {
      const allowedRoot = await this.getRealPath(root);
      const relative = path.relative(allowedRoot, requested);
      if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
        return true;
      }
    }
    return false;
  }

  private async directoryExists(directory: string): Promise<boolean> {
    try {
      return (await fs.stat(directory)).isDirectory();
    } catch {
      return false;
    }
  }

  /** Script names from package.json in the working directory, if there is one. */
  private async packageScripts(directory: string): Promise<string[] | undefined> {
    try {
      const pkg = JSON.parse(await fs.readFile(path.join(directory, "package.json"), "utf8")) as {
        scripts?: Record<string, unknown>;
      };
      return Object.keys(pkg.scripts ?? {});
    } catch {
      return undefined;
    }
  }

  async run(command: string, cwd = process.cwd()): Promise<ToolResult> {
    const cleanedCommand = command.trim();
    const workingDirectory = path.resolve(process.cwd(), cwd);

    if (!(await this.directoryExists(workingDirectory))) {
      return { success: false, message: `Terminal working directory does not exist: ${workingDirectory}` };
    }
    if (!(await this.isAllowedDirectory(workingDirectory))) {
      return { success: false, message: `Terminal access denied outside allowed folders: ${workingDirectory}` };
    }

    const check = checkTerminalCommand(cleanedCommand, {
      allowedRoots: this.allowedRoots,
      cwd: workingDirectory,
      packageScripts: await this.packageScripts(workingDirectory),
    });
    if (!check.ok) {
      return { success: false, message: `Terminal command blocked: ${check.reason}` };
    }

    console.log(`\n💻 Running command: ${cleanedCommand}`);
    console.log(`📁 Directory: ${workingDirectory}`);
    try {
      // The policy only lets through characters no shell treats specially,
      // so the command string reaches the program unchanged.
      const { stdout, stderr } = await execAsync(cleanedCommand, {
        cwd: workingDirectory,
        windowsHide: true,
        timeout: 1000 * 60 * 5,
        maxBuffer: 1024 * 1024 * 10,
      });
      return {
        success: true,
        message: "Command completed successfully.",
        data: { command: cleanedCommand, cwd: workingDirectory, stdout: stdout.trim(), stderr: stderr.trim() },
      };
    } catch (error: any) {
      return {
        success: false,
        message: `Command failed: ${cleanedCommand}`,
        data: {
          command: cleanedCommand,
          cwd: workingDirectory,
          stdout: String(error?.stdout ?? "").trim(),
          stderr: String(error?.stderr ?? error?.message ?? error ?? "").trim(),
          exitCode: error?.code,
        },
      };
    }
  }

  async execute(action: string, parameters: Record<string, unknown>): Promise<ToolResult> {
    try {
      if (action === "run") {
        return await this.run(String(parameters.command ?? ""), parameters.cwd ? String(parameters.cwd) : process.cwd());
      }
      return { success: false, message: `Unknown TerminalTool action: ${action}` };
    } catch (error) {
      return { success: false, message: error instanceof Error ? error.message : String(error) };
    }
  }
}
