import { describe, expect, it } from "vitest";
import { validateNativeToolCall } from "../../src/security/NativeToolValidator.js";

const ok = (tool: string, args: unknown) => {
  const result = validateNativeToolCall(tool, args);
  if (!result.success) throw new Error(`expected ${tool} to pass: ${result.message}`);
  return result.args;
};
const rejected = (tool: string, args: unknown) => {
  const result = validateNativeToolCall(tool, args);
  expect(result.success, `expected ${tool} ${JSON.stringify(args)} to be rejected`).toBe(false);
  return result.success ? "" : result.message;
};

describe("validateNativeToolCall", () => {
  describe("transport", () => {
    it("rejects tools that are not registered", () => {
      expect(rejected("file_format_drive", { path: "S:\\" })).toMatch(/Unknown native tool/);
      expect(rejected("__proto__", {})).toMatch(/Unknown native tool/);
      expect(rejected("constructor", {})).toMatch(/Unknown native tool/);
    });

    it("accepts arguments sent as a JSON string", () => {
      expect(ok("file_read_file", '{"path":"S:\\\\a.txt"}')).toEqual({ path: "S:\\a.txt" });
    });

    it("rejects malformed JSON, arrays and primitives", () => {
      expect(rejected("file_read_file", "{path: S:\\a.txt}")).toMatch(/not valid JSON/);
      rejected("file_read_file", ["S:\\a.txt"]);
      rejected("file_read_file", "S:\\a.txt");
      rejected("file_read_file", null);
      rejected("file_read_file", 42);
    });

    it("drops keys the schema does not define", () => {
      const args = ok("file_read_file", { path: "S:\\a.txt", sudo: true, __proto__: { admin: true } });
      expect(args).toEqual({ path: "S:\\a.txt" });
      expect((args as Record<string, unknown>).admin).toBeUndefined();
    });
  });

  describe("files", () => {
    it("trims paths and rejects empty or whitespace-only paths", () => {
      expect(ok("file_exists", { path: "  S:\\a.txt  " })).toEqual({ path: "S:\\a.txt" });
      rejected("file_exists", { path: "" });
      rejected("file_exists", { path: "   \t " });
      rejected("file_exists", {});
    });

    it("rejects non-string paths", () => {
      rejected("file_read_file", { path: 123 });
      rejected("file_read_file", { path: ["S:\\a.txt"] });
      rejected("file_read_file", { path: { toString: "S:\\a.txt" } });
    });

    it("caps path and content sizes", () => {
      rejected("file_read_file", { path: "S:\\" + "a".repeat(40_000) });
      rejected("file_write_file", { path: "S:\\a.txt", content: "x".repeat(2_000_001) });
      ok("file_write_file", { path: "S:\\a.txt", content: "" });
    });

    it("requires both paths for two-path tools", () => {
      rejected("file_move", { oldPath: "S:\\a.txt" });
      rejected("file_copy_folder", { newPath: "S:\\b" });
    });

    it("edit needs non-empty search text and a boolean replaceAll", () => {
      rejected("file_edit_file", { path: "S:\\a.txt", search: "", replacement: "x" });
      rejected("file_edit_file", { path: "S:\\a.txt", search: "a", replacement: "x", replaceAll: "true" });
      ok("file_edit_file", { path: "S:\\a.txt", search: "a", replacement: "", replaceAll: true });
    });

    it("search limits are integers between 1 and 100", () => {
      ok("file_search", { path: "S:\\", query: "budget", maxResults: 100 });
      rejected("file_search", { path: "S:\\", query: "budget", maxResults: 0 });
      rejected("file_search", { path: "S:\\", query: "budget", maxResults: 101 });
      rejected("file_search", { path: "S:\\", query: "budget", maxResults: 2.5 });
      rejected("file_search", { path: "S:\\", query: "budget", maxResults: "5" });
      rejected("file_search", { path: "S:\\", query: "   " });
    });

    it("restore needs a real UUID, not a path or a guess", () => {
      ok("file_restore", { recoveryId: "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f" });
      rejected("file_restore", { recoveryId: "latest" });
      rejected("file_restore", { recoveryId: "S:\\.nexa-recovery\\x.bak" });
      rejected("file_restore", { recoveryId: "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f; rm -rf /" });
    });
  });

  describe("gmail_send", () => {
    const valid = { to: "friend@example.com", subject: "Hello", body: "Hi there" };

    it("accepts a normal message and comma-separated recipients", () => {
      ok("gmail_send", valid);
      ok("gmail_send", { ...valid, to: "a@example.com, b@example.org" });
    });

    it("blocks header injection through recipients or subject", () => {
      rejected("gmail_send", { ...valid, to: "friend@example.com\nBcc: attacker@evil.com" });
      rejected("gmail_send", { ...valid, to: "friend@example.com\r\nBcc: attacker@evil.com" });
      rejected("gmail_send", { ...valid, subject: "Hello\r\nBcc: attacker@evil.com" });
      rejected("gmail_send", { ...valid, subject: "Hello\nX-Header: 1" });
    });

    it("rejects malformed or missing recipients", () => {
      rejected("gmail_send", { ...valid, to: "" });
      rejected("gmail_send", { ...valid, to: "not-an-email" });
      rejected("gmail_send", { ...valid, to: "a@example.com,,b@" });
      rejected("gmail_send", { ...valid, to: "Friend <friend@example.com>" });
      rejected("gmail_send", { ...valid, to: "a@example.com;b@example.com" });
    });

    it("caps the number of recipients at 20", () => {
      const twenty = Array.from({ length: 20 }, (_, i) => `u${i}@example.com`).join(",");
      ok("gmail_send", { ...valid, to: twenty });
      rejected("gmail_send", { ...valid, to: `${twenty},extra@example.com` });
    });

    it("rejects empty subject or body", () => {
      rejected("gmail_send", { ...valid, subject: "   " });
      rejected("gmail_send", { ...valid, body: " \n\t " });
      rejected("gmail_send", { to: valid.to, subject: valid.subject });
    });
  });

  describe("memory and terminal", () => {
    it("forget needs a positive integer id", () => {
      ok("memory_forget", { id: 3 });
      rejected("memory_forget", { id: 0 });
      rejected("memory_forget", { id: -1 });
      rejected("memory_forget", { id: 1.5 });
      rejected("memory_forget", { id: "3" });
    });

    it("terminal_run needs a command and a working directory", () => {
      ok("terminal_run", { command: "npm test", cwd: "S:\\project" });
      rejected("terminal_run", { command: "npm test" });
      rejected("terminal_run", { command: "   ", cwd: "S:\\project" });
      rejected("terminal_run", { command: "x".repeat(20_001), cwd: "S:\\project" });
    });
  });
});
