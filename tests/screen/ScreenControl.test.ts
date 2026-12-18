import { describe, expect, it, vi } from "vitest";
import { ScreenHandler } from "../../src/agent/handlers/screen/ScreenHandler.js";
import { HelperError, type HelperMethod } from "../../src/helper/PythonHelper.js";
import { PermissionManager } from "../../src/security/PermissionManager.js";
import { ScreenTool, type HelperClient } from "../../src/tools/ScreenTool.js";

type Call = { method: HelperMethod; params?: Record<string, unknown> };

function fakeHelper(reply: (call: Call) => unknown, running = true) {
  const calls: Call[] = [];
  const helper: HelperClient = {
    running,
    async call<T>(method: HelperMethod, params?: Record<string, unknown>) {
      calls.push({ method, params });
      const result = reply({ method, params });
      if (result instanceof Error) throw result;
      return result as T;
    },
  };
  return { helper, calls };
}

const noPowerShell = async () => {
  throw new Error("PowerShell should not be used");
};

describe("ScreenTool with the Python helper", () => {
  it("reads through the helper", async () => {
    const { helper, calls } = fakeHelper(() => ({ windows: [{ title: "Notes - Notepad", app: "notepad" }] }));
    const result = await new ScreenTool(noPowerShell, "win32", helper).execute("listWindows", {});
    expect(result.data).toEqual({ windows: [{ title: "Notes - Notepad", app: "notepad" }] });
    expect(calls).toEqual([{ method: "list_windows", params: undefined }]);
  });

  it("falls back to PowerShell for reading when Python is missing, and stays there", async () => {
    const { helper, calls } = fakeHelper(() => new HelperError("No python", "unavailable"));
    const runner = vi.fn(async () => ({ windows: [{ title: "Notes", app: "notepad" }] }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const tool = new ScreenTool(runner, "win32", helper);
    expect((await tool.execute("listWindows", {})).success).toBe(true);
    expect((await tool.execute("listWindows", {})).success).toBe(true);
    expect(calls).toHaveLength(1);
    expect(runner).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("falls back when the screen packages are not installed", async () => {
    const { helper } = fakeHelper(() => new HelperError("pywinauto missing", "not_installed"));
    const runner = vi.fn(async () => ({ windows: [] }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect((await new ScreenTool(runner, "win32", helper).execute("listWindows", {})).success).toBe(true);
    expect(runner).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it("does not fall back for other helper errors, and shows their message", async () => {
    const { helper } = fakeHelper(() => new HelperError('More than one "Chrome".', "ambiguous"));
    const result = await new ScreenTool(noPowerShell, "win32", helper).execute("readWindow", { title: "Chrome" });
    expect(result).toEqual({ success: false, message: 'More than one "Chrome".' });
  });

  it("sends each action to the matching helper method", async () => {
    const { helper, calls } = fakeHelper(({ method }) => ({ message: `did ${method}` }));
    const tool = new ScreenTool(noPowerShell, "win32", helper);
    const cases: Array<[string, HelperMethod]> = [
      ["click", "click"], ["typeText", "type_text"], ["pressKeys", "press_keys"],
      ["mouseClick", "mouse_click"], ["scroll", "scroll"],
    ];
    for (const [action, method] of cases) {
      const result = await tool.execute(action, { title: "Notepad", x: 1 });
      expect(result).toEqual({ success: true, message: `did ${method}` });
    }
    expect(calls.map((c) => c.method)).toEqual(cases.map(([, m]) => m));
    expect(calls[0].params).toEqual({ title: "Notepad", x: 1 });
  });

  it("reports a refused action (app not allowed, stopped) as a failure with the helper's words", async () => {
    const { helper } = fakeHelper(() => new HelperError("Stopped: you pressed Esc twice.", "stopped"));
    const result = await new ScreenTool(noPowerShell, "win32", helper).execute("click", { title: "Notepad", element: "Save" });
    expect(result).toEqual({ success: false, message: "Stopped: you pressed Esc twice." });
  });

  it("reads text by OCR", async () => {
    const { helper } = fakeHelper(() => ({
      window: { title: "Game", app: "game" },
      lines: [{ text: "Score 10", confidence: 0.9 }, { text: 5, confidence: "x" }],
      truncated: false,
    }));
    const result = await new ScreenTool(noPowerShell, "win32", helper).execute("ocrWindow", { title: "Game" });
    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      window: { title: "Game", app: "game" },
      lines: [{ text: "Score 10", confidence: 0.9 }, { text: "5", confidence: 0 }],
      truncated: false,
    });
  });
});

describe("ScreenHandler actions", () => {
  const on = new ScreenHandler(async () => ({}), ["notepad"], null);
  const off = new ScreenHandler(async () => ({}), [], null);

  it("validates action arguments strictly", () => {
    const ok: Array<[string, Record<string, unknown>]> = [
      ["screen_click", { title: "Notepad", element: "Save" }],
      ["screen_click", { title: "Notepad", element: "Save", controlType: "Button", index: 2 }],
      ["screen_type", { title: "Notepad", text: "hello\nworld" }],
      ["screen_type", { title: "Notepad", text: "hi", element: "Text editor" }],
      ["screen_press_keys", { title: "Notepad", keys: "ctrl+s" }],
      ["screen_mouse_click", { title: "Notepad", x: 10, y: 20, button: "right", double: true }],
      ["screen_scroll", { title: "Notepad", amount: -3 }],
      ["screen_ocr_window", { title: "Notepad" }],
    ];
    for (const [tool, args] of ok) expect(on.validate(tool, args)).toEqual({ success: true, args });

    const bad: Array<[string, Record<string, unknown>]> = [
      ["screen_click", { title: "Notepad" }],
      ["screen_click", { title: "Notepad", element: "Save", index: 0 }],
      ["screen_type", { title: "Notepad", text: "" }],
      ["screen_type", { title: "Notepad", text: "x".repeat(2001) }],
      ["screen_press_keys", { title: "Notepad" }],
      ["screen_mouse_click", { title: "Notepad", x: -1, y: 0 }],
      ["screen_mouse_click", { title: "Notepad", x: 1.5, y: 0 }],
      ["screen_mouse_click", { title: "Notepad", x: 1, y: 1, button: "middle" }],
      ["screen_scroll", { title: "Notepad", amount: 0 }],
      ["screen_scroll", { title: "Notepad", amount: 21 }],
      ["screen_ocr_window", { title: "Notepad", extra: true }],
    ];
    for (const [tool, args] of bad) expect(on.validate(tool, args).success, `${tool} ${JSON.stringify(args)}`).toBe(false);
  });

  it("maps every tool to a screen action", () => {
    const expected: Record<string, string> = {
      screen_ocr_window: "ocrWindow", screen_click: "click", screen_type: "typeText",
      screen_press_keys: "pressKeys", screen_mouse_click: "mouseClick", screen_scroll: "scroll",
    };
    for (const [tool, action] of Object.entries(expected)) {
      expect(on.toRequest(tool, { title: "a" })).toEqual({ tool: "screen", action, parameters: { title: "a" } });
    }
  });

  it("refuses screen actions up front while no app is allowed, but still reads", () => {
    const step = (toolName: string) => ({ toolName }) as never;
    const rejected = off.review([step("screen_read_window"), step("screen_click")]);
    expect(rejected.kind).toBe("reject");
    expect(rejected.kind === "reject" && rejected.message).toContain("screen.allowedApps");
    expect(off.review([step("screen_read_window"), step("screen_ocr_window")])).toEqual({ kind: "proceed" });
    expect(on.review([step("screen_click")])).toEqual({ kind: "proceed" });
  });

  it("tells the planner which apps it may control", () => {
    expect(on.plannerNotes().join("\n")).toContain("notepad");
    expect(off.plannerNotes().join("\n")).toContain("screen control is off");
  });

  it("clears the emergency stop at the start of each request, only if the helper is running", async () => {
    const running = fakeHelper(() => ({ ok: true }));
    await new ScreenHandler(async () => ({}), [], running.helper).beginTurn();
    expect(running.calls).toEqual([{ method: "reset_stop", params: undefined }]);

    const idle = fakeHelper(() => ({ ok: true }), false);
    await new ScreenHandler(async () => ({}), [], idle.helper).beginTurn();
    expect(idle.calls).toEqual([]);

    const broken = fakeHelper(() => new Error("gone"));
    await expect(new ScreenHandler(async () => ({}), [], broken.helper).beginTurn()).resolves.toBeUndefined();
  });
});

describe("screen action approvals", () => {
  it("asks before every click, keystroke and scroll, even if settings say safe", async () => {
    const ask = vi.fn(async () => true);
    const pm = new PermissionManager(ask, { sandboxDir: "S:\\nexa-sandbox" });
    for (const action of ["click", "typeText", "pressKeys", "mouseClick", "scroll"]) {
      expect(await pm.authorize("screen", action, { title: "Notepad" })).toBe(true);
    }
    expect(ask).toHaveBeenCalledTimes(5);
    expect(await pm.authorize("screen", "ocrWindow", { title: "Notepad" })).toBe(true);
    expect(ask).toHaveBeenCalledTimes(5);
  });

  it("shows the user exactly what will happen, and how to stop", async () => {
    const messages: string[] = [];
    const pm = new PermissionManager(async (message: string) => {
      messages.push(message);
      return false;
    });
    await pm.authorize("screen", "click", { title: "Notes - Notepad", element: "Save", controlType: "Button", index: 2 });
    await pm.authorize("screen", "typeText", { title: "Notepad", text: "hello" });
    await pm.authorize("screen", "pressKeys", { title: "Notepad", keys: "ctrl+s" });
    await pm.authorize("screen", "mouseClick", { title: "Notepad", x: 5, y: 6, double: true });
    await pm.authorize("screen", "scroll", { title: "Notepad", amount: -3 });

    expect(messages[0]).toContain("Window: Notes - Notepad");
    expect(messages[0]).toContain("Click: Save (Button), match #2");
    expect(messages[1]).toContain("Type into: wherever the cursor is");
    expect(messages[1]).toContain("Text: hello");
    expect(messages[2]).toContain("Press: ctrl+s");
    expect(messages[3]).toContain("Double-click (left button) at x=5, y=6");
    expect(messages[4]).toContain("Scroll down 3 notches");
    for (const message of messages) expect(message).toContain("Press Esc twice to stop.");
  });
});
