import nodePath from "node:path";
import { randomUUID } from "node:crypto";
import type { Tool, ToolResult } from "../../src/tools/Tool.js";

const win = nodePath.win32;
const key = (p: string) => win.normalize(p).toLowerCase();

/**
 * A Windows-style filesystem kept in memory, with the same action names and
 * result shapes as FileTool. Lets tests (and the smoke script) run the whole
 * agent on any OS without touching a real disk.
 */
export class InMemoryFileTool implements Tool {
  name = "file";
  readonly files = new Map<string, { path: string; content: string }>();
  readonly folders = new Map<string, string>();
  readonly calls: Array<{ action: string; parameters: Record<string, unknown> }> = [];

  constructor(seed: { folders?: string[]; files?: Record<string, string> } = {}) {
    for (const folder of seed.folders ?? []) this.addFolder(folder);
    for (const [path, content] of Object.entries(seed.files ?? {})) {
      this.addFolder(win.dirname(path));
      this.files.set(key(path), { path: win.normalize(path), content });
    }
  }

  private addFolder(path: string): void {
    let current = win.normalize(path);
    while (!this.folders.has(key(current))) {
      this.folders.set(key(current), current);
      const parent = win.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  private exists(path: string): boolean {
    return this.files.has(key(path)) || this.folders.has(key(path));
  }

  async execute(action: string, p: Record<string, unknown>): Promise<ToolResult> {
    this.calls.push({ action, parameters: p });
    const path = typeof p.path === "string" ? win.normalize(p.path) : "";
    const fail = (message: string): ToolResult => ({ success: false, message });
    switch (action) {
      case "fileExists":
        return { success: true, message: "checked", data: { path, exists: this.exists(path) } };
      case "createFolder":
        if (this.exists(path)) return fail(`Already exists: ${path}`);
        this.addFolder(path);
        return { success: true, message: `Folder created: ${path}`, data: { path } };
      case "createFile":
        if (this.exists(path)) return fail(`Already exists: ${path}`);
        if (!this.folders.has(key(win.dirname(path)))) return fail(`Parent folder does not exist: ${win.dirname(path)}`);
        this.files.set(key(path), { path, content: String(p.content ?? "") });
        return { success: true, message: `File created: ${path}`, data: { path } };
      case "readFile": {
        const file = this.files.get(key(path));
        return file ? { success: true, message: `File read: ${path}`, data: { path, content: file.content } } : fail(`Not found: ${path}`);
      }
      case "writeFile": {
        const file = this.files.get(key(path));
        if (!file) return fail(`Not found: ${path}`);
        file.content = String(p.content ?? "");
        return { success: true, message: `File updated: ${path}`, data: { path, recoveryId: randomUUID() } };
      }
      case "editFile": {
        const file = this.files.get(key(path));
        if (!file) return fail(`Not found: ${path}`);
        const search = String(p.search);
        file.content = p.replaceAll === true ? file.content.split(search).join(String(p.replacement)) : file.content.replace(search, String(p.replacement));
        return { success: true, message: `Updated ${path}`, data: { path, recoveryId: randomUUID() } };
      }
      case "listFiles": {
        if (!this.folders.has(key(path))) return fail(`Not found: ${path}`);
        const items = [
          ...[...this.folders.values()].filter((f) => key(win.dirname(f)) === key(path) && key(f) !== key(path)).map((f) => ({ name: win.basename(f), type: "folder" })),
          ...[...this.files.values()].filter((f) => key(win.dirname(f.path)) === key(path)).map((f) => ({ name: win.basename(f.path), type: "file" })),
        ];
        return { success: true, message: `Found ${items.length} items.`, data: { path, items } };
      }
      case "searchFiles": {
        const query = String(p.query).toLowerCase();
        const items = [...this.folders.values(), ...[...this.files.values()].map((f) => f.path)]
          .filter((candidate) => key(candidate).startsWith(key(path)) && win.basename(candidate).toLowerCase().includes(query))
          .map((candidate) => ({ path: candidate }));
        return { success: true, message: `Found ${items.length} matching items.`, data: { path, query, items, truncated: false } };
      }
      case "renameFile":
      case "moveFile": {
        const source = win.normalize(String(p.oldPath));
        const dest = win.normalize(String(p.newPath));
        const file = this.files.get(key(source));
        if (!file) return fail(`Not found: ${source}`);
        this.files.delete(key(source));
        this.files.set(key(dest), { path: dest, content: file.content });
        return { success: true, message: `Renamed/moved: ${source} → ${dest}`, data: { oldPath: source, newPath: dest, recoveryId: randomUUID() } };
      }
      case "deleteFile":
        if (!this.files.delete(key(path))) return fail(`Not found: ${path}`);
        return { success: true, message: `File moved to NEXA recovery: ${path}`, data: { path, recoveryId: randomUUID() } };
      default:
        return fail(`InMemoryFileTool does not support ${action}`);
    }
  }
}
