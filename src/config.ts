/**
 * NEXA — runtime configuration.
 *
 * Machine-specific values (drives, folders, model names, Ollama host) live in
 * nexa.config.json instead of source code. Copy nexa.config.example.json to
 * nexa.config.json and edit it; the real file is git-ignored.
 *
 * Lookup order for the file: NEXA_CONFIG env var, then ./nexa.config.json.
 * Environment variables (OLLAMA_HOST, OLLAMA_*_MODEL, NEXA_MAX_PLANNER_STEPS,
 * NEXA_PLANNER_RETRIES, NEXA_MAX_AGENT_ROUNDS) override the file so existing
 * scripts keep working.
 */
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

const modelName = z.string().trim().min(1);

/** Allowed range and default of each loop limit. */
const LIMITS = {
  /** Steps in one plan. Planner and PlanValidator share this limit. */
  maxPlanSteps: { min: 1, max: 30, fallback: 12, env: "NEXA_MAX_PLANNER_STEPS" },
  /** Extra planner attempts when the model answers without calling a tool. */
  plannerRetries: { min: 0, max: 3, fallback: 1, env: "NEXA_PLANNER_RETRIES" },
  /** Plan → run rounds for one request (each round may run several steps). */
  maxAgentRounds: { min: 1, max: 10, fallback: 4, env: "NEXA_MAX_AGENT_ROUNDS" },
} as const;

type LimitName = keyof typeof LIMITS;

const limit = (name: LimitName) =>
  z.number().int().min(LIMITS[name].min).max(LIMITS[name].max).default(LIMITS[name].fallback);

const configSchema = z
  .object({
    ollama: z
      .object({
        host: z.string().trim().min(1).default("http://127.0.0.1:11434"),
        timeoutMs: z.number().int().min(1_000).max(600_000).default(180_000),
        models: z
          .object({
            chat: modelName.optional(),
            agent: modelName.optional(),
            planner: modelName.optional(),
            summary: modelName.optional(),
            interpreter: modelName.optional(),
            confirmation: modelName.optional(),
          })
          .default({}),
      })
      .default({ host: "http://127.0.0.1:11434", timeoutMs: 180_000, models: {} }),
    files: z
      .object({
        /** Folders FileTool and TerminalTool may touch at all. */
        allowedRoots: z.array(z.string().trim().min(1)).default([]),
        /** Folders the planner may search when the user names a file without a path. */
        discoveryRoots: z.array(z.string().trim().min(1)).default([]),
        /** Changes inside this folder do not need approval. */
        sandboxDir: z.string().trim().min(1).default("nexa-sandbox"),
        /** Backups written before files are overwritten or deleted. */
        recoveryDir: z.string().trim().min(1).default(".nexa-recovery"),
      })
      .default({ allowedRoots: [], discoveryRoots: [], sandboxDir: "nexa-sandbox", recoveryDir: ".nexa-recovery" }),
    gmail: z
      .object({
        credentialsPath: z.string().trim().min(1).default("config/google-credentials.json"),
        tokenPath: z.string().trim().min(1).default("data/gmail-token.json"),
      })
      .default({ credentialsPath: "config/google-credentials.json", tokenPath: "data/gmail-token.json" }),
    memory: z
      .object({
        databasePath: z.string().trim().min(1).default("data/agent-memory.db"),
      })
      .default({ databasePath: "data/agent-memory.db" }),
    helper: z
      .object({
        /** Python that runs the helper. Default: helper/.venv, else "python" on PATH. */
        python: z.string().trim().min(1).optional(),
      })
      .strict()
      .default({}),
    screen: z
      .object({
        /** Apps the agent may click and type in, by process name ("notepad", "chrome"). Empty: no screen control. */
        allowedApps: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
        /** EasyOCR language codes, e.g. ["en"] or ["en", "mr"]. */
        ocrLanguages: z.array(z.string().trim().min(2).max(10)).min(1).max(5).default(["en"]),
      })
      .strict()
      .default({ allowedApps: [], ocrLanguages: ["en"] }),
    voice: z
      .object({
        /** faster-whisper model: tiny, base, small, medium (bigger = slower, more accurate). */
        model: z.enum(["tiny", "base", "small", "medium"]).default("base"),
        /** Language code such as "en" or "hi"; leave out to detect it. */
        language: z.string().trim().min(2).max(10).optional(),
        /** How long to record after you type /voice. */
        seconds: z.number().min(1).max(30).default(6),
      })
      .strict()
      .default({ model: "base", seconds: 6 }),
    limits: z
      .object({
        maxPlanSteps: limit("maxPlanSteps"),
        plannerRetries: limit("plannerRetries"),
        maxAgentRounds: limit("maxAgentRounds"),
      })
      .strict()
      .default({ maxPlanSteps: 12, plannerRetries: 1, maxAgentRounds: 4 }),
  })
  .strict();

type RawConfig = z.infer<typeof configSchema>;

export type ModelRole = "chat" | "agent" | "planner" | "summary" | "interpreter" | "confirmation";

export type NexaConfig = {
  /** Folder the config was resolved against; relative paths start here. */
  baseDir: string;
  ollama: {
    host: string;
    timeoutMs: number;
    models: Record<ModelRole, string>;
  };
  files: {
    allowedRoots: string[];
    discoveryRoots: string[];
    sandboxDir: string;
    recoveryDir: string;
  };
  gmail: { credentialsPath: string; tokenPath: string };
  memory: { databasePath: string };
  limits: Record<LimitName, number>;
  helper: { python: string; dir: string };
  screen: { allowedApps: string[]; ocrLanguages: string[] };
  voice: { model: string; language?: string; seconds: number };
};

const DEFAULT_MODEL = "qwen3:8b";

function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

/**
 * A limit from its environment variable, else the config file. An
 * environment value that is not a whole number in range is ignored, with a
 * warning, rather than stopping the app.
 */
function resolveLimit(name: LimitName, fromFile: number): number {
  const { env: variable, min, max } = LIMITS[name];
  const raw = env(variable);
  if (raw === undefined) return fromFile;
  const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (Number.isSafeInteger(value) && value >= min && value <= max) return value;
  console.warn(`[config] Ignoring ${variable}=${raw}: use a whole number from ${min} to ${max}.`);
  return fromFile;
}

/** The helper lives in ./helper; prefer its own virtual environment. */
/** The project's helper/ folder: found from this file's location, so it works wherever the config is. */
function findHelperDir(baseDir: string): string {
  let current = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(path.join(current, "helper", "nexa_helper"))) return path.join(current, "helper");
    const parent = path.dirname(current);
    if (parent === current) return path.resolve(baseDir, "helper");
    current = parent;
  }
}

function resolveHelper(python: string | undefined, baseDir: string): { python: string; dir: string } {
  const dir = findHelperDir(baseDir);
  if (python) {
    const looksLikePath = /[\\/]/.test(python);
    return { python: looksLikePath ? path.resolve(baseDir, python) : python, dir };
  }
  for (const candidate of [
    path.join(dir, ".venv", "Scripts", "python.exe"),
    path.join(dir, ".venv", "bin", "python"),
  ]) {
    if (existsSync(candidate)) return { python: candidate, dir };
  }
  return { python: process.platform === "win32" ? "python" : "python3", dir };
}

function resolveModels(raw: RawConfig["ollama"]["models"]): Record<ModelRole, string> {
  const agent = env("OLLAMA_AGENT_MODEL") ?? raw.agent ?? DEFAULT_MODEL;
  const planner = env("OLLAMA_PLANNER_MODEL") ?? raw.planner ?? agent;
  return {
    agent,
    planner,
    chat: env("OLLAMA_CHAT_MODEL") ?? raw.chat ?? agent,
    summary: env("OLLAMA_SUMMARY_MODEL") ?? raw.summary ?? planner,
    interpreter: env("OLLAMA_INTERPRETER_MODEL") ?? raw.interpreter ?? env("OLLAMA_CHAT_MODEL") ?? raw.chat ?? agent,
    confirmation: env("OLLAMA_CONFIRMATION_MODEL") ?? raw.confirmation ?? planner,
  };
}

/** Build a config object from parsed JSON. Exported for tests. */
export function buildConfig(input: unknown, baseDir: string): NexaConfig {
  const parsed = configSchema.safeParse(input ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
    throw new Error(`Invalid NEXA config:\n${issues.join("\n")}`);
  }
  const raw = parsed.data;
  const abs = (value: string) => path.resolve(baseDir, value);
  const sandboxDir = abs(raw.files.sandboxDir);
  const allowedRoots = raw.files.allowedRoots.length ? raw.files.allowedRoots.map(abs) : [baseDir];
  // The sandbox must always be reachable by the file tools.
  if (!allowedRoots.some((root) => isInside(sandboxDir, root))) {
    allowedRoots.push(sandboxDir);
  }

  return {
    baseDir,
    ollama: {
      host: env("OLLAMA_HOST") ?? raw.ollama.host,
      timeoutMs: raw.ollama.timeoutMs,
      models: resolveModels(raw.ollama.models),
    },
    files: {
      allowedRoots,
      discoveryRoots: raw.files.discoveryRoots.map(abs),
      sandboxDir,
      recoveryDir: abs(raw.files.recoveryDir),
    },
    gmail: {
      credentialsPath: abs(raw.gmail.credentialsPath),
      tokenPath: abs(raw.gmail.tokenPath),
    },
    memory: {
      databasePath: abs(raw.memory.databasePath),
    },
    helper: resolveHelper(raw.helper.python, baseDir),
    screen: {
      allowedApps: raw.screen.allowedApps,
      ocrLanguages: raw.screen.ocrLanguages,
    },
    voice: { model: raw.voice.model, language: raw.voice.language, seconds: raw.voice.seconds },
    limits: {
      maxPlanSteps: resolveLimit("maxPlanSteps", raw.limits.maxPlanSteps),
      plannerRetries: resolveLimit("plannerRetries", raw.limits.plannerRetries),
      maxAgentRounds: resolveLimit("maxAgentRounds", raw.limits.maxAgentRounds),
    },
  };
}

/** True when `candidate` is `root` or a path below it (case-insensitive on Windows). */
export function isInside(candidate: string, root: string): boolean {
  const p = process.platform === "win32" ? path.win32 : path;
  const fold = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);
  const relative = p.relative(fold(p.resolve(root)), fold(p.resolve(candidate)));
  return relative === "" || (!relative.startsWith("..") && !p.isAbsolute(relative));
}

function loadFromDisk(): NexaConfig {
  const explicit = env("NEXA_CONFIG");
  const file = path.resolve(explicit ?? "nexa.config.json");
  if (!existsSync(file)) {
    if (explicit) throw new Error(`NEXA_CONFIG points to a missing file: ${file}`);
    return buildConfig({}, process.cwd());
  }
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`Could not parse ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return buildConfig(stripComments(json), path.dirname(file));
}

/** "//" and "$schema" keys are allowed anywhere for comments and editor hints. */
function stripComments(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripComments);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== "//" && key !== "$schema")
        .map(([key, item]) => [key, stripComments(item)]),
    );
  }
  return value;
}

let cached: NexaConfig | null = null;

export function getConfig(): NexaConfig {
  cached ??= loadFromDisk();
  return cached;
}

/** Replace the active config (tests, Electron settings). */
export function setConfig(config: NexaConfig | null): void {
  cached = config;
}
