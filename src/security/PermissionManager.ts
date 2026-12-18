/**
 * NEXA — permission gate for executable tools.
 *
 * Authorization happens inside Executor, after the tool request has been
 * validated and mapped. This module does not interpret natural language.
 */

import { realpathSync } from "node:fs";
import nodePath from "node:path";

export type PermissionLevel = "safe" | "confirm" | "blocked";

type ApprovalFunction = (message: string) => Promise<boolean>;

/**
 * These operations must not silently become "safe" through a settings
 * mistake. Explicit blocking is still supported.
 */
const REQUIRE_CONFIRM = new Set<string>([
  "file.writeFile",
  "file.editFile",
  "file.renameFile",
  "file.moveFile",
  "file.copyFile",
  "file.copyFolder",
  "file.deleteFile",
  "file.deleteFolder",
  "file.restoreFile",
  "terminal.run",
  "memory.forget",
  "memory.clearAll",
  "gmail.send",
  "whatsapp.send",
  "screen.click",
  "screen.typeText",
  "screen.pressKeys",
  "screen.mouseClick",
  "screen.scroll",
]);

/**
 * File changes that may run without a prompt when every path involved is
 * inside the sandbox folder. Restores (recovery IDs, not paths), email,
 * terminal commands and memory changes always ask.
 */
const SANDBOX_FREE = new Set<string>([
  "file.createFile",
  "file.createFolder",
  "file.writeFile",
  "file.editFile",
  "file.renameFile",
  "file.moveFile",
  "file.copyFile",
  "file.copyFolder",
  "file.deleteFile",
  "file.deleteFolder",
]);

const PATH_PARAMETERS = ["path", "oldPath", "newPath"] as const;

export type PermissionOptions = {
  /** Folder whose contents may be changed without asking. */
  sandboxDir?: string;
};

function printable(value: unknown): string {
  return typeof value === "string" ? value : String(value ?? "");
}

function excerpt(value: unknown, limit = 240): string {
  const result = printable(value);
  return result.length <= limit
    ? result
    : `${result.slice(0, limit)}… (${result.length} characters total)`;
}

export class PermissionManager {
  private readonly approvalFunction?: ApprovalFunction;
  private readonly sandboxDir?: string;

  private permissions: Record<string, PermissionLevel> = {
    // File: non-destructive reads and creations.
    "file.readFile": "safe",
    "file.listFiles": "safe",
    "file.fileExists": "safe",
    "file.searchFiles": "safe",
    "file.createFile": "safe",
    "file.createFolder": "safe",

    // File: mutation, copy, and recovery actions.
    "file.writeFile": "confirm",
    "file.editFile": "confirm",
    "file.renameFile": "confirm",
    "file.moveFile": "confirm",
    "file.copyFile": "confirm",
    "file.copyFolder": "confirm",
    "file.deleteFile": "confirm",
    "file.deleteFolder": "confirm",
    "file.restoreFile": "confirm",

    // Existing tools: preserved.
    "terminal.run": "confirm",
    "memory.remember": "safe",
    "memory.search": "safe",
    "memory.recent": "safe",
    "memory.forget": "confirm",
    "memory.clearAll": "confirm",
    "gmail.recent": "safe",
    "gmail.search": "safe",
    "gmail.read": "safe",
    "gmail.send": "confirm",
    // Screen: reading is safe; every click, keystroke and scroll asks first.
    "screen.listWindows": "safe",
    "screen.readWindow": "safe",
    "screen.ocrWindow": "safe",
    "screen.click": "confirm",
    "screen.typeText": "confirm",
    "screen.pressKeys": "confirm",
    "screen.mouseClick": "confirm",
    "screen.scroll": "confirm",
    // Playing a YouTube search result only opens youtube.com, never another site.
    "browser.playYoutube": "safe",
    "whatsapp.read": "safe",
    "whatsapp.send": "confirm",
  };

  constructor(approvalFunction?: ApprovalFunction, options: PermissionOptions = {}) {
    this.approvalFunction = approvalFunction;
    this.sandboxDir = options.sandboxDir;
  }

  /**
   * True when every path is strictly inside the sandbox, after following
   * symlinks/junctions: a link inside the sandbox that points elsewhere
   * does not count as inside.
   */
  private insideSandbox(parameters?: Record<string, unknown>): boolean {
    if (!this.sandboxDir || !parameters) return false;
    const windows = process.platform === "win32" || /^[a-zA-Z]:[\\/]/.test(this.sandboxDir);
    const p = windows ? nodePath.win32 : nodePath.posix;
    const fold = (value: string) => (windows ? value.toLowerCase() : value);

    // Resolve the deepest part of the path that exists, then re-append the rest.
    const real = (target: string): string => {
      const rest: string[] = [];
      let current = p.resolve(target);
      for (;;) {
        try {
          return p.join(realpathSync.native(current), ...rest.reverse());
        } catch {
          const parent = p.dirname(current);
          if (parent === current) return p.resolve(target);
          rest.push(p.basename(current));
          current = parent;
        }
      }
    };

    const sandbox = fold(real(this.sandboxDir));
    const paths = PATH_PARAMETERS.map((key) => parameters[key]).filter((value) => value !== undefined);
    if (paths.length === 0) return false;
    return paths.every((value) => {
      if (typeof value !== "string" || !value.trim()) return false;
      const relative = p.relative(sandbox, fold(real(value)));
      // The sandbox folder itself is not "inside" it.
      return relative !== "" && !relative.startsWith("..") && !p.isAbsolute(relative);
    });
  }

  private buildApprovalMessage(
    permissionKey: string,
    parameters?: Record<string, unknown>
  ): string {
    const args = parameters ?? {};

    if (permissionKey === "gmail.send") {
      // Preserve complete Gmail preview so the user can inspect the message.
      return [
        "Gmail send approval required",
        `To: ${printable(args.to)}`,
        `Subject: ${printable(args.subject)}`,
        "",
        "Message:",
        printable(args.body),
        "",
        "Send this email?",
      ].join("\n");
    }

    if (permissionKey.startsWith("file.")) {
      const parts = [
        "NEXA FILE ACTION — approval required",
        `Action: ${permissionKey}`,
      ];

      if (typeof args.path === "string") {
        parts.push(`Path: ${args.path}`);
      }
      if (typeof args.oldPath === "string") {
        parts.push(`Source: ${args.oldPath}`);
      }
      if (typeof args.newPath === "string") {
        parts.push(`Destination: ${args.newPath}`);
      }
      if (typeof args.recoveryId === "string") {
        parts.push(`Recovery ID: ${args.recoveryId}`);
      }

      if (permissionKey === "file.writeFile") {
        parts.push(
          "WARNING: Replaces the file's entire contents.",
          `New content: ${excerpt(args.content)}`
        );
      }
      if (permissionKey === "file.editFile") {
        parts.push(
          `Find exact text: ${excerpt(args.search)}`,
          `Replace with: ${excerpt(args.replacement)}`,
          `Replace every occurrence: ${args.replaceAll === true ? "Yes" : "No"}`
        );
      }
      if (permissionKey === "file.deleteFile" ||
          permissionKey === "file.deleteFolder") {
        parts.push("WARNING: This removes the item from its current location.");
        if (permissionKey === "file.deleteFolder") {
          parts.push("The folder and its contents may be affected.");
        }
      }
      if (permissionKey === "file.restoreFile") {
        parts.push("WARNING: Restoring may change the current filesystem state.");
      }

      parts.push("", "Approve this specific file action?");
      return parts.join("\n");
    }

    if (permissionKey.startsWith("screen.")) {
      const parts = ["NEXA SCREEN ACTION — approval required", `Window: ${printable(args.title)}`];
      const target = () =>
        typeof args.element === "string"
          ? `${printable(args.element)}${typeof args.controlType === "string" ? ` (${printable(args.controlType)})` : ""}` +
            (typeof args.index === "number" && args.index > 1 ? `, match #${args.index}` : "")
          : null;
      if (permissionKey === "screen.click") parts.push(`Click: ${target()}`);
      if (permissionKey === "screen.typeText") {
        parts.push(`Type into: ${target() ?? "wherever the cursor is"}`, `Text: ${excerpt(args.text)}`);
      }
      if (permissionKey === "screen.pressKeys") parts.push(`Press: ${printable(args.keys)}`);
      if (permissionKey === "screen.mouseClick") {
        parts.push(
          `${args.double === true ? "Double-click" : "Click"} (${args.button === "right" ? "right" : "left"} button) ` +
            `at x=${printable(args.x)}, y=${printable(args.y)} from the window's top-left corner`,
        );
      }
      if (permissionKey === "screen.scroll") {
        const amount = Number(args.amount);
        parts.push(`Scroll ${amount > 0 ? "up" : "down"} ${Math.abs(amount)} notches`);
      }
      parts.push("", "NEXA will bring this window to the front. Press Esc twice to stop.", "Approve this screen action?");
      return parts.join("\n");
    }

    if (permissionKey === "browser.open") {
      return ["Open this page in the browser?", "", printable(args.url)].join("\n");
    }

    // For terminal and other actions, show the complete request for review.
    const details = parameters ? JSON.stringify(parameters, null, 2) : "";
    return [
      "Allow action?",
      permissionKey,
      details,
    ].filter(Boolean).join("\n\n");
  }

  async authorize(
    tool: string,
    action: string,
    parameters?: Record<string, unknown>
  ): Promise<boolean> {
    const permissionKey = `${tool}.${action}`;
    const configuredLevel = Object.hasOwn(this.permissions, permissionKey)
      ? this.permissions[permissionKey]
      : "confirm";
    const level: PermissionLevel =
      configuredLevel === "safe" && REQUIRE_CONFIRM.has(permissionKey)
        ? "confirm"
        : configuredLevel;

    if (level === "safe") return true;

    if (level === "confirm" && SANDBOX_FREE.has(permissionKey) && this.insideSandbox(parameters)) {
      console.log(`Sandbox: ${permissionKey} runs without approval.`);
      return true;
    }

    if (level === "blocked") {
      console.log(`Blocked: ${permissionKey}`);
      return false;
    }

    if (!this.approvalFunction) {
      console.log(`Approval required: ${permissionKey}`);
      return false;
    }

    const message = this.buildApprovalMessage(permissionKey, parameters);
    try {
      return (await this.approvalFunction(message)) === true;
    } catch (error) {
      console.error(`Approval failed for ${permissionKey}:`, error);
      return false;
    }
  }

  /** Existing settings API; critical actions always require confirmation. */
  setPermission(tool: string, action: string, level: PermissionLevel): void {
    this.permissions[`${tool}.${action}`] = level;
  }
}
