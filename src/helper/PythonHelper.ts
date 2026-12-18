/**
 * Starts NEXA's Python helper (helper/nexa_helper) and talks to it over
 * stdin/stdout, one JSON object per line. No network ports are opened.
 *
 * The helper starts on first use and is restarted if it crashes. Settings it
 * needs (allowed apps, OCR languages, voice model) are passed as environment
 * variables when it starts.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { getConfig } from "../config.js";

export type HelperMethod =
  | "ping" | "status"
  | "list_windows" | "read_window" | "ocr_window"
  | "click" | "type_text" | "press_keys" | "mouse_click" | "scroll"
  | "reset_stop" | "listen";

export type HelperFeatures = {
  screen: boolean;
  input: boolean;
  stopKey: boolean;
  ocr: boolean;
  voice: boolean;
};

export class HelperError extends Error {
  constructor(message: string, readonly code: string = "failed", readonly data?: unknown) {
    super(message);
  }
}

export type HelperOptions = {
  python: string;
  dir: string;
  allowedApps: string[];
  ocrLanguages: string[];
  voiceModel: string;
  voiceLanguage?: string;
  /** For tests: replaces child_process.spawn. */
  spawnFn?: typeof spawn;
  startTimeoutMs?: number;
};

const TIMEOUTS: Partial<Record<HelperMethod, number>> = {
  ocr_window: 180_000, // first use loads the OCR model
  listen: 120_000, // first use downloads the speech model
};
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_LINE = 5_000_000;

/** How long to wait for a call. Typing takes about 40 ms a character (see input_driver.py). */
export function timeoutFor(method: HelperMethod, params: Record<string, unknown> = {}): number {
  if (method === "listen") return Math.max(TIMEOUTS.listen ?? DEFAULT_TIMEOUT_MS, Number(params.seconds ?? 0) * 1000 + 60_000);
  if (method === "type_text") {
    const length = typeof params.text === "string" ? params.text.length : 0;
    return DEFAULT_TIMEOUT_MS + length * 100;
  }
  return TIMEOUTS[method] ?? DEFAULT_TIMEOUT_MS;
}

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };

export class PythonHelper {
  private child: ChildProcessWithoutNullStreams | null = null;
  private starting: Promise<HelperFeatures> | null = null;
  private features: HelperFeatures | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private buffer = "";
  private stderrTail = "";
  private readyHandler: ((message: Record<string, unknown>) => void) | null = null;

  constructor(private readonly options: HelperOptions) {}

  /** True once the helper has started and reported what it can do. */
  get running(): boolean {
    return this.child !== null && this.features !== null;
  }

  async start(): Promise<HelperFeatures> {
    if (this.running && this.features) return this.features;
    this.starting ??= this.launch().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  async call<T = unknown>(method: HelperMethod, params: Record<string, unknown> = {}): Promise<T> {
    await this.start();
    const child = this.child;
    if (!child) throw new HelperError("The Python helper is not running.");
    const id = this.nextId++;
    const timeoutMs = timeoutFor(method, params);

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new HelperError(`The Python helper did not answer ${method} in time.`, "timeout"));
        // A stuck helper may hold the mouse or keyboard: restart it.
        this.stop();
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  stop(): void {
    const child = this.child;
    this.child = null;
    this.features = null;
    if (child && child.exitCode === null) child.kill();
    this.failAll(new HelperError("The Python helper stopped."));
  }

  private launch(): Promise<HelperFeatures> {
    const { python, dir, spawnFn = spawn } = this.options;
    return new Promise<HelperFeatures>((resolve, reject) => {
      let settled = false;
      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.stop();
        reject(new HelperError(message, "unavailable"));
      };

      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawnFn(python, ["-X", "utf8", "-u", "-m", "nexa_helper"], {
          cwd: dir,
          windowsHide: true,
          env: {
            ...process.env,
            PYTHONIOENCODING: "utf-8",
            PYTHONUTF8: "1",
            NEXA_ALLOWED_APPS: JSON.stringify(this.options.allowedApps),
            NEXA_OCR_LANGUAGES: JSON.stringify(this.options.ocrLanguages),
            NEXA_VOICE_MODEL: this.options.voiceModel,
            NEXA_VOICE_LANGUAGE: this.options.voiceLanguage ?? "",
          },
        }) as ChildProcessWithoutNullStreams;
      } catch (error) {
        reject(new HelperError(`Could not start Python (${python}): ${(error as Error).message}`, "unavailable"));
        return;
      }

      this.child = child;
      this.buffer = "";
      this.stderrTail = "";
      const timer = setTimeout(
        () => fail(`The Python helper did not start. ${this.lastError()}`.trim()),
        this.options.startTimeoutMs ?? 45_000,
      );

      this.readyHandler = (message) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const features = (message.features ?? {}) as HelperFeatures;
        this.features = features;
        resolve(features);
      };

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => this.onStdout(chunk));
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        this.stderrTail = (this.stderrTail + chunk).slice(-2000);
        for (const line of chunk.split(/\r?\n/)) if (line.trim()) console.error(`[helper] ${line}`);
      });
      child.on("error", (error: NodeJS.ErrnoException) => {
        const hint = error.code === "ENOENT"
          ? ` Install Python 3.10+ and set up the helper (see README: "Python helper").`
          : "";
        fail(`Could not start Python (${python}).${hint}`);
      });
      child.on("exit", (code) => {
        if (this.child === child) {
          this.child = null;
          this.features = null;
          this.failAll(new HelperError(`The Python helper exited (code ${code}). ${this.lastError()}`.trim()));
        }
        fail(`The Python helper exited (code ${code}). ${this.lastError()}`.trim());
      });
    });
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > MAX_LINE && !this.buffer.includes("\n")) {
      this.buffer = "";
      return;
    }
    let newline: number;
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.onMessage(line);
    }
  }

  private onMessage(line: string): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return; // not ours (e.g. a library printing to stdout)
    }
    if (message.ready === true) {
      this.readyHandler?.(message);
      return;
    }
    const id = message.id;
    if (typeof id !== "number") return;
    const waiting = this.pending.get(id);
    if (!waiting) return;
    this.pending.delete(id);
    clearTimeout(waiting.timer);
    const error = message.error as { message?: string; code?: string; data?: unknown } | undefined;
    if (error) {
      waiting.reject(new HelperError(String(error.message ?? "The helper failed."), String(error.code ?? "failed"), error.data));
    } else {
      waiting.resolve(message.result);
    }
  }

  private failAll(error: Error): void {
    for (const [id, waiting] of this.pending) {
      clearTimeout(waiting.timer);
      waiting.reject(error);
      this.pending.delete(id);
    }
  }

  private lastError(): string {
    const lines = this.stderrTail.trim().split(/\r?\n/).filter(Boolean);
    return lines.at(-1) ?? "";
  }
}

let shared: PythonHelper | null = null;

/** The helper the app uses, configured from nexa.config.json. */
export function getPythonHelper(): PythonHelper {
  if (!shared) {
    const config = getConfig();
    shared = new PythonHelper({
      python: config.helper.python,
      dir: config.helper.dir,
      allowedApps: config.screen.allowedApps,
      ocrLanguages: config.screen.ocrLanguages,
      voiceModel: config.voice.model,
      voiceLanguage: config.voice.language,
    });
    process.once("exit", () => shared?.stop());
  }
  return shared;
}
