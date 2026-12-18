import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HelperError, PythonHelper, timeoutFor, type HelperOptions } from "../../src/helper/PythonHelper.js";
import { isVoiceCommand, listenOnce } from "../../src/helper/voiceInput.js";

/** A fake helper process: `reply` answers each request line. */
function fakeProcess(reply: (request: { id: number; method: string; params: Record<string, unknown> }) => unknown, ready = true) {
  const spawned: Array<{ command: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string }> = [];
  const spawnFn = ((command: string, args: string[], options: { env: NodeJS.ProcessEnv; cwd: string }) => {
    spawned.push({ command, args, env: options.env, cwd: options.cwd });
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
      stdin, stdout, stderr, exitCode: null as number | null,
      kill: vi.fn(() => {
        child.exitCode = 1;
        queueMicrotask(() => child.emit("exit", 1));
      }),
    });
    let buffer = "";
    stdin.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      let n: number;
      while ((n = buffer.indexOf("\n")) >= 0) {
        const request = JSON.parse(buffer.slice(0, n));
        buffer = buffer.slice(n + 1);
        const answer = reply(request);
        if (answer !== undefined) stdout.write(`${JSON.stringify({ id: request.id, ...(answer as object) })}\n`);
      }
    });
    if (ready) {
      queueMicrotask(() => {
        stdout.write("some library printed this\n");
        stdout.write(`${JSON.stringify({ ready: true, version: 1, features: { screen: true, input: true, stopKey: true, ocr: false, voice: false } })}\n`);
      });
    }
    return child;
  }) as unknown as HelperOptions["spawnFn"];
  return { spawnFn, spawned };
}

const base: Omit<HelperOptions, "spawnFn"> = {
  python: "py-test",
  dir: "/nexa/helper",
  allowedApps: ["notepad"],
  ocrLanguages: ["en", "hi"],
  voiceModel: "base",
};

const helpers: PythonHelper[] = [];
function make(options: Partial<HelperOptions>): PythonHelper {
  const helper = new PythonHelper({ ...base, ...options });
  helpers.push(helper);
  return helper;
}
afterEach(() => {
  for (const helper of helpers.splice(0)) helper.stop();
});

describe("PythonHelper", () => {
  it("starts Python once, passes settings by environment, and answers calls", async () => {
    const { spawnFn, spawned } = fakeProcess(({ method, params }) => ({ result: { method, params } }));
    const helper = make({ spawnFn });
    expect(helper.running).toBe(false);
    const [a, b] = await Promise.all([helper.call("ping"), helper.call("read_window", { title: "Notes" })]);
    expect(a).toEqual({ method: "ping", params: {} });
    expect(b).toEqual({ method: "read_window", params: { title: "Notes" } });
    expect(helper.running).toBe(true);
    expect(spawned).toHaveLength(1);
    expect(spawned[0].command).toBe("py-test");
    expect(spawned[0].args).toEqual(["-X", "utf8", "-u", "-m", "nexa_helper"]);
    expect(spawned[0].cwd).toBe("/nexa/helper");
    expect(JSON.parse(spawned[0].env.NEXA_ALLOWED_APPS ?? "")).toEqual(["notepad"]);
    expect(JSON.parse(spawned[0].env.NEXA_OCR_LANGUAGES ?? "")).toEqual(["en", "hi"]);
    expect(spawned[0].env.NEXA_VOICE_MODEL).toBe("base");
  });

  it("turns helper errors into HelperError with the code and data", async () => {
    const { spawnFn } = fakeProcess(() => ({ error: { message: "Screen control is off.", code: "not_allowed", data: { app: "chrome" } } }));
    const error = await make({ spawnFn }).call("click", {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HelperError);
    expect(error).toMatchObject({ message: "Screen control is off.", code: "not_allowed", data: { app: "chrome" } });
  });

  it("reports a missing Python as unavailable", async () => {
    const spawnFn = (() => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, kill: vi.fn(),
      });
      queueMicrotask(() => child.emit("error", Object.assign(new Error("spawn py-test ENOENT"), { code: "ENOENT" })));
      return child;
    }) as unknown as HelperOptions["spawnFn"];
    const error = await make({ spawnFn }).call("ping").catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "unavailable" });
    expect((error as Error).message).toContain("Install Python");
  });

  it("gives up if the helper never says it is ready", async () => {
    const { spawnFn } = fakeProcess(() => ({ result: {} }), false);
    const error = await make({ spawnFn, startTimeoutMs: 20 }).call("ping").catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "unavailable" });
  });

  it("fails waiting calls when the helper crashes, and starts again on the next call", async () => {
    let crash = true;
    const { spawnFn, spawned } = fakeProcess(() => (crash ? undefined : { result: "pong" }));
    const helper = make({ spawnFn });
    const waiting = helper.call("ping").catch((e: unknown) => e);
    await vi.waitFor(() => expect(helper.running).toBe(true));
    helper.stop();
    expect(await waiting).toMatchObject({ message: "The Python helper stopped." });
    crash = false;
    expect(await helper.call("ping")).toBe("pong");
    expect(spawned).toHaveLength(2);
  });
});

describe("timeouts", () => {
  it("gives long typing and listening enough time, everything else 30 s", () => {
    expect(timeoutFor("click")).toBe(30_000);
    expect(timeoutFor("type_text", { text: "x".repeat(2000) })).toBe(230_000);
    expect(timeoutFor("listen", { seconds: 6 })).toBe(120_000);
    expect(timeoutFor("listen", { seconds: 90 })).toBe(150_000);
    expect(timeoutFor("ocr_window")).toBe(180_000);
  });
});

describe("voice input", () => {
  it("recognises the /voice command", () => {
    for (const yes of ["/voice", "/V", " /v "]) expect(isVoiceCommand(yes)).toBe(true);
    for (const no of ["voice", "/voices", "/v now", "please /voice"]) expect(isVoiceCommand(no)).toBe(false);
  });

  it("returns what was said, and says so when nothing was heard", async () => {
    const calls: unknown[] = [];
    const say = (text: string) => ({
      async call<T>(method: string, params?: Record<string, unknown>) {
        calls.push({ method, params });
        return { text } as T;
      },
    });
    expect(await listenOnce(say("  open notepad "), 5)).toBe("open notepad");
    expect(calls).toEqual([{ method: "listen", params: { seconds: 5 } }]);
    await expect(listenOnce(say("   "), 5)).rejects.toMatchObject({ code: "no_speech" });
  });
});

const python = ["python3", "python"].find((cmd) => spawnSync(cmd, ["--version"]).status === 0);

describe.skipIf(!python)("the real Python helper", () => {
  it("starts, reports its features and answers over stdin/stdout", async () => {
    const helper = make({ python: python!, dir: resolve("helper"), spawnFn: undefined, allowedApps: [] });
    const status = await helper.call<{ features: Record<string, boolean> }>("status");
    expect(Object.keys(status.features).sort()).toEqual(["input", "ocr", "screen", "stopKey", "voice"]);
    expect(await helper.call("ping")).toEqual({ ok: true });
    const unknown = await helper.call("constructor" as never).catch((e: unknown) => e);
    expect(unknown).toMatchObject({ code: "unknown_method" });
    if (process.platform !== "win32") {
      await expect(helper.call("list_windows")).rejects.toMatchObject({ code: "unsupported" });
    }
  }, 20_000);
});
