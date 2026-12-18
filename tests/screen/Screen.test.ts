import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const spawned: Array<{ command: string; args: string[]; env: NodeJS.ProcessEnv }> = [];
vi.mock("node:child_process", () => ({
  spawn: (command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    spawned.push({ command, args, env: options.env });
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: vi.fn(),
    });
    queueMicrotask(() => {
      child.stdout.emit("data", Buffer.from('{"windows":[{"title":"Notes","app":"notepad"}]}'));
      child.emit("close", 0);
    });
    return child;
  },
}));

const { ScreenHandler } = await import("../../src/agent/handlers/screen/ScreenHandler.js");
const { PermissionManager } = await import("../../src/security/PermissionManager.js");
const { ScreenTool } = await import("../../src/tools/ScreenTool.js");
const { powershellRunner, ScreenReadError, UIA_SCRIPT } = await import("../../src/screen/WindowsUIAutomation.js");
type UiaRequest = import("../../src/screen/WindowsUIAutomation.js").UiaRequest;

function fakeRunner(reply: (request: UiaRequest) => unknown) {
  const requests: UiaRequest[] = [];
  const runner = async (request: UiaRequest) => {
    requests.push(request);
    return reply(request);
  };
  return { runner, requests };
}

describe("ScreenTool", () => {
  it("works on Windows only", async () => {
    const tool = new ScreenTool(async () => ({}), "linux", null);
    expect(await tool.execute("listWindows", {})).toEqual({
      success: false,
      message: "Screen reading and control work on Windows only.",
    });
  });

  it("lists windows and drops malformed entries", async () => {
    const { runner } = fakeRunner(() => ({
      windows: [{ title: "Notes - Notepad", app: "notepad" }, { title: "" }, null, "x", { app: "ghost" }],
    }));
    const result = await new ScreenTool(runner, "win32", null).execute("listWindows", {});
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ windows: [{ title: "Notes - Notepad", app: "notepad" }] });
  });

  it("reads a window, clamps the element count and keeps only valid positions", async () => {
    const { runner, requests } = fakeRunner(() => ({
      window: { title: "Notes - Notepad", app: "notepad" },
      elements: [
        { type: "Button", name: "Save", depth: 2, enabled: true, rect: [10, 20, 30, 40] },
        { type: "Edit", name: "Text", depth: 2, enabled: true, value: "hello", rect: [1, 2, "x", 4] },
      ],
      truncated: true,
    }));
    const tool = new ScreenTool(runner, "win32", null);
    const result = await tool.execute("readWindow", { title: "  notepad ", maxElements: 9999 });
    expect(requests[0]).toEqual({ mode: "read", title: "notepad", maxElements: 400 });
    expect(result.success).toBe(true);
    expect(result.message).toContain("stopped at 400");
    const data = result.data as { elements: Array<Record<string, unknown>> };
    expect(data.elements[0]).toEqual({ type: "Button", name: "Save", depth: 2, enabled: true, rect: [10, 20, 30, 40] });
    expect(data.elements[1]).not.toHaveProperty("rect");
    expect(data.elements[1].value).toBe("hello");
  });

  it("asks which window when the title matches several, and says when none match", async () => {
    const ambiguous = fakeRunner(() => ({
      error: "ambiguous",
      candidates: [{ title: "New tab - Google Chrome", app: "chrome" }, { title: "Gmail - Google Chrome", app: "chrome" }],
    }));
    const several = await new ScreenTool(ambiguous.runner, "win32", null).execute("readWindow", { title: "Chrome" });
    expect(several.success).toBe(false);
    expect(several.message).toContain('"New tab - Google Chrome"');
    expect(several.message).toContain("Which one?");

    const none = fakeRunner(() => ({ error: "none", candidates: [] }));
    const missing = await new ScreenTool(none.runner, "win32", null).execute("readWindow", { title: "Photoshop" });
    expect(missing).toMatchObject({ success: false, message: 'No open window matches "Photoshop".' });
  });

  it("reports runner failures without leaking unexpected error details", async () => {
    const known = new ScreenTool(async () => { throw new ScreenReadError("Reading the screen took too long."); }, "win32", null);
    expect((await known.execute("listWindows", {})).message).toBe("Reading the screen took too long.");
    const unknown = new ScreenTool(async () => { throw new Error("C:\\secret\\path exploded"); }, "win32", null);
    expect((await unknown.execute("listWindows", {})).message).toBe("Reading the screen failed.");
  });

  it("without the Python helper, refuses every action and says how to set it up", async () => {
    const tool = new ScreenTool(async () => ({}), "win32", null);
    for (const action of ["click", "typeText", "pressKeys", "mouseClick", "scroll", "ocrWindow"]) {
      const result = await tool.execute(action, { title: "Notepad" });
      expect(result.success).toBe(false);
      expect(result.message).toContain("Python helper");
    }
    for (const action of ["type", "focus", "openApp", "constructor", "__proto__", "hasOwnProperty"]) {
      expect((await tool.execute(action, {})).success).toBe(false);
    }
  });
});

describe("the PowerShell script", () => {
  beforeEach(() => {
    spawned.length = 0;
  });

  it("only reads: it never clicks, types, focuses or runs other code", () => {
    for (const forbidden of [
      /InvokePattern/i, /SetFocus/i, /SendKeys/i, /SetValue/i, /TogglePattern/i, /SelectionItemPattern/i,
      /ExpandCollapsePattern/i, /Invoke-Expression|\biex\b/i, /Start-Process/i, /mouse_event|SendInput/i,
    ]) {
      expect(UIA_SCRIPT).not.toMatch(forbidden);
    }
  });

  it("never reads password boxes", () => {
    expect(UIA_SCRIPT).toMatch(/-not \$c\.IsPassword/);
  });

  it("is plain ASCII, so the encoded command decodes exactly", () => {
    expect(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(UIA_SCRIPT)).toBe(true);
  });

  it("receives the window title only as an environment variable, never as code", async () => {
    const title = `x'; Remove-Item -Recurse C:\\ ; '$(calc)`;
    await powershellRunner({ mode: "read", title, maxElements: 5 });
    const run = spawned[0];
    expect(run.command).toBe("powershell.exe");
    expect(run.args).toContain("-EncodedCommand");
    const encoded = run.args[run.args.indexOf("-EncodedCommand") + 1];
    expect(Buffer.from(encoded, "base64").toString("utf16le")).toBe(UIA_SCRIPT);
    expect(run.args.join(" ")).not.toContain("Remove-Item");
    expect(run.env.NEXA_UIA_TITLE).toBe(title);
    expect(run.env.NEXA_UIA_MODE).toBe("read");
    expect(run.env.NEXA_UIA_MAX).toBe("5");
  });

  it("parses the script's JSON output", async () => {
    expect(await powershellRunner({ mode: "list" })).toEqual({ windows: [{ title: "Notes", app: "notepad" }] });
  });
});

describe("ScreenHandler", () => {
  const handler = new ScreenHandler(async () => ({}), [], null);

  it("validates arguments strictly", () => {
    expect(handler.validate("screen_list_windows", {})).toEqual({ success: true, args: {} });
    expect(handler.validate("screen_read_window", { title: "Notepad", maxElements: 50 }).success).toBe(true);
    for (const bad of [{}, { title: "" }, { title: "   " }, { title: "a", maxElements: 401 }, { title: "a", maxElements: 1.5 }, { title: "a", extra: 1 }]) {
      expect(handler.validate("screen_read_window", bad).success).toBe(false);
    }
    expect(handler.validate("screen_list_windows", { anything: 1 }).success).toBe(false);
    expect(handler.validate("screen_click", {}).success).toBe(false);
    expect(handler.validate("constructor", {}).success).toBe(false);
  });

  it("marks only the reading tools as read-only, and keeps results out of memory", () => {
    expect(handler.definitions.map((d) => d.function.name)).toEqual([
      "screen_list_windows", "screen_read_window", "screen_ocr_window",
      "screen_click", "screen_type", "screen_press_keys", "screen_mouse_click", "screen_scroll",
    ]);
    expect([...handler.readOnlyTools]).toEqual(["screen_list_windows", "screen_read_window", "screen_ocr_window"]);
    expect(handler.privateResults).toBe(true);
    expect(handler.toRequest("screen_read_window", { title: "a" })).toEqual({
      tool: "screen", action: "readWindow", parameters: { title: "a" },
    });
  });

  it("formats the window list without a model call", () => {
    const text = handler.format({
      stepId: "step1", toolName: "screen_list_windows", success: true, message: "2 open windows.",
      data: { windows: [{ title: "Notes - Notepad", app: "notepad" }, { title: "WhatsApp", app: "" }] },
    } as never);
    expect(text).toBe("Open windows (2):\n• Notes - Notepad (notepad)\n• WhatsApp");
  });

  it("reading the screen never asks for approval", async () => {
    const ask = vi.fn(async () => false);
    const pm = new PermissionManager(ask, { sandboxDir: "S:\\nexa-sandbox" });
    expect(await pm.authorize("screen", "listWindows", {})).toBe(true);
    expect(await pm.authorize("screen", "readWindow", { title: "Notepad" })).toBe(true);
    expect(await pm.authorize("screen", "click", {})).toBe(false);
    expect(ask).toHaveBeenCalledOnce();
  });
});
