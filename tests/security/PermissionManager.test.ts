import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PermissionManager } from "../../src/security/PermissionManager.js";

function manager(answer = true, sandboxDir = "S:\\nexa-sandbox") {
  const ask = vi.fn(async (_message: string) => answer);
  return { pm: new PermissionManager(ask, { sandboxDir }), ask };
}

describe("PermissionManager", () => {
  it("lets reads through without asking", async () => {
    const { pm, ask } = manager();
    expect(await pm.authorize("file", "readFile", { path: "C:\\Windows\\win.ini" })).toBe(true);
    expect(await pm.authorize("gmail", "search", { query: "x" })).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it("asks before changing files outside the sandbox", async () => {
    const { pm, ask } = manager(false);
    expect(await pm.authorize("file", "deleteFile", { path: "S:\\projects\\notes.txt" })).toBe(false);
    expect(ask).toHaveBeenCalledOnce();
    expect(ask.mock.calls[0][0]).toContain("S:\\projects\\notes.txt");
  });

  it("changes inside the sandbox run without asking", async () => {
    const { pm, ask } = manager(false);
    for (const action of ["writeFile", "editFile", "deleteFile", "deleteFolder", "createFile"]) {
      expect(await pm.authorize("file", action, { path: "S:\\nexa-sandbox\\work\\a.txt" })).toBe(true);
    }
    expect(await pm.authorize("file", "moveFile", { oldPath: "S:\\nexa-sandbox\\a", newPath: "s:\\NEXA-SANDBOX\\b" })).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it("asks when any path of a move or copy leaves the sandbox", async () => {
    const { pm, ask } = manager();
    await pm.authorize("file", "moveFile", { oldPath: "S:\\nexa-sandbox\\a.txt", newPath: "S:\\projects\\a.txt" });
    await pm.authorize("file", "copyFile", { oldPath: "S:\\projects\\secret.txt", newPath: "S:\\nexa-sandbox\\x.txt" });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("is not fooled by traversal, similar names or the sandbox folder itself", async () => {
    const { pm, ask } = manager(false);
    expect(await pm.authorize("file", "deleteFolder", { path: "S:\\nexa-sandbox\\..\\projects" })).toBe(false);
    expect(await pm.authorize("file", "deleteFile", { path: "S:\\nexa-sandbox-evil\\a.txt" })).toBe(false);
    expect(await pm.authorize("file", "deleteFolder", { path: "S:\\nexa-sandbox" })).toBe(false);
    expect(await pm.authorize("file", "deleteFile", { path: "" })).toBe(false);
    expect(await pm.authorize("file", "deleteFile", {})).toBe(false);
    expect(ask).toHaveBeenCalledTimes(5);
  });

  it("follows links: a junction or symlink in the sandbox to a folder outside still asks", async () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "nexa-perm-")));
    const sandbox = path.join(root, "sandbox");
    const outside = path.join(root, "outside");
    mkdirSync(sandbox);
    mkdirSync(outside);
    // A junction needs no admin rights or Developer Mode on Windows;
    // other platforms ignore the type and create a normal symlink.
    symlinkSync(outside, path.join(sandbox, "link"), "junction");
    const { pm, ask } = manager(false, sandbox);
    expect(await pm.authorize("file", "deleteFile", { path: path.join(sandbox, "real.txt") })).toBe(true);
    expect(await pm.authorize("file", "deleteFile", { path: path.join(sandbox, "link", "important.txt") })).toBe(false);
    expect(ask).toHaveBeenCalledOnce();
  });

  it("always asks before sending email, running commands or restoring, even in the sandbox", async () => {
    const { pm, ask } = manager(false);
    expect(await pm.authorize("gmail", "send", { to: "a@b.co", subject: "s", body: "b", path: "S:\\nexa-sandbox\\x" })).toBe(false);
    expect(await pm.authorize("terminal", "run", { command: "npm test", cwd: "S:\\nexa-sandbox" })).toBe(false);
    expect(await pm.authorize("file", "restoreFile", { recoveryId: "x", path: "S:\\nexa-sandbox\\x" })).toBe(false);
    expect(ask).toHaveBeenCalledTimes(3);
    expect(ask.mock.calls[0][0]).toContain("Gmail send approval required");
  });

  it("critical actions cannot be switched to safe", async () => {
    const { pm, ask } = manager(false);
    pm.setPermission("gmail", "send", "safe");
    pm.setPermission("terminal", "run", "safe");
    expect(await pm.authorize("gmail", "send", { to: "a@b.co", subject: "s", body: "b" })).toBe(false);
    expect(await pm.authorize("terminal", "run", { command: "npm test", cwd: "S:\\x" })).toBe(false);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("blocked beats the sandbox", async () => {
    const { pm, ask } = manager();
    pm.setPermission("file", "deleteFile", "blocked");
    expect(await pm.authorize("file", "deleteFile", { path: "S:\\nexa-sandbox\\a.txt" })).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });

  it("unknown actions ask, and a failing or missing approver means no", async () => {
    const { pm, ask } = manager(true);
    expect(await pm.authorize("file", "constructor", {})).toBe(true);
    expect(ask).toHaveBeenCalledOnce();
    const throwing = new PermissionManager(async () => {
      throw new Error("window closed");
    });
    expect(await throwing.authorize("file", "deleteFile", { path: "S:\\a.txt" })).toBe(false);
    expect(await new PermissionManager().authorize("gmail", "send", {})).toBe(false);
  });
});
