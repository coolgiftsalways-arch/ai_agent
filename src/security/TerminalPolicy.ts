import nodePath from "node:path";

/**
 * NEXA — terminal command policy (allowlist).
 *
 * A command runs only if every part of it is explicitly allowed: the
 * characters, the program, the subcommand, the options and every path.
 * Anything not listed here is refused. This replaces a blocklist of
 * dangerous patterns, which could always be worked around
 * (node --eval=…, npm x, git -c alias…, C:/ with forward slashes).
 *
 * Passing this check does not run anything: terminal.run still needs the
 * user's approval for every command.
 */

export type TerminalPolicyContext = {
  /** Folders commands may work in and refer to. */
  allowedRoots: readonly string[];
  /** Absolute working directory, already checked to be inside allowedRoots. */
  cwd: string;
  /** Script names from cwd/package.json; `npm run X` needs X to be one of them. */
  packageScripts?: readonly string[];
  /** Path rules to apply. Defaults to the current OS. */
  platform?: NodeJS.Platform;
};

export type CommandCheck = { ok: true; program: string; args: string[] } | { ok: false; reason: string };

const MAX_COMMAND_LENGTH = 2000;

/**
 * Characters a command may contain. Everything a shell treats specially is
 * missing: & | ; < > ( ) ^ % ! $ ` ' * ? [ ] { } and newlines. "~" is allowed
 * (git HEAD~1) except at the start of a word, where a shell expands it to the
 * home folder. That makes the string safe to hand to cmd.exe or /bin/sh unchanged.
 */
const SAFE_CHARACTERS = /^[A-Za-z0-9 _\-.,:=@+#~/\\"]*$/;

const SCRIPT_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".jsx", ".tsx"]);

/** Tools `npx` may start. Each still goes through its own rule below. */
const NPX_TOOLS = new Set(["tsc", "tsx", "vite", "vitest", "eslint", "prettier", "jest", "next", "tailwindcss", "prisma"]);

const deny = (reason: string): CommandCheck => ({ ok: false, reason });

/** Split on spaces, keeping "double quoted" parts together. */
export function tokenize(command: string): string[] | null {
  const tokens: string[] = [];
  let current = "";
  let quoted = false;
  let started = false;
  for (const char of command) {
    if (char === '"') {
      quoted = !quoted;
      started = true;
    } else if (char === " " && !quoted) {
      if (started) tokens.push(current);
      current = "";
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (quoted) return null;
  if (started) tokens.push(current);
  return tokens;
}

function programName(token: string): string {
  return token.toLowerCase().replace(/\.(exe|cmd)$/, "");
}

function looksLikeUrl(token: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(token) || /^git@[\w.-]+:/i.test(token);
}

function looksLikePath(token: string): boolean {
  return /[\\/]/.test(token) || /^[a-zA-Z]:/.test(token) || token === "..";
}

/** Every path a command mentions must stay inside the allowed folders. */
function checkPaths(args: readonly string[], context: TerminalPolicyContext, allowUrls: boolean): string | null {
  const windows = (context.platform ?? process.platform) === "win32";
  const p = windows ? nodePath.win32 : nodePath.posix;
  const fold = (value: string) => (windows ? value.toLowerCase() : value);
  const roots = context.allowedRoots.map((root) => fold(p.resolve(root)));

  for (const [index, arg] of args.entries()) {
    // A commit message is text, not a path or URL.
    if (index > 0 && (args[index - 1] === "-m" || args[index - 1] === "--message")) continue;
    if (arg.startsWith("--message=")) continue;
    // Check the value of --flag=value as well as plain arguments.
    const value = arg.startsWith("-") && arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : arg;
    if (!value) continue;
    if (value.includes("::")) return `Transport or stream syntax is not allowed: ${arg}`;
    if (looksLikeUrl(value)) {
      if (!allowUrls) return `URLs are not allowed in this command: ${arg}`;
      if (!/^(https:\/\/|git@)/i.test(value)) return `Only https:// and git@ URLs are allowed: ${arg}`;
      continue;
    }
    if (/^[a-z][a-z0-9+.-]*:(?![\\/])/i.test(value) && !/^[a-zA-Z]:[\\/]/.test(value)) {
      // github:user/repo, file:..., C:relative
      return `Protocol or drive-relative argument is not allowed: ${arg}`;
    }
    if (!looksLikePath(value)) continue;
    if (/^[\\/]{2}/.test(value)) return `Network and device paths are not allowed: ${arg}`;
    if (!windows && /^[a-zA-Z]:/.test(value)) return `Windows drive paths are not allowed here: ${arg}`;
    const resolved = fold(p.resolve(context.cwd, value));
    const inside = roots.some((root) => {
      const relative = p.relative(root, resolved);
      return relative === "" || (!relative.startsWith("..") && !p.isAbsolute(relative));
    });
    if (!inside) return `Path is outside the allowed folders: ${arg}`;
  }
  return null;
}

/** `node app.js args…`: a script file inside the allowed folders, no runtime flags. */
function checkScriptRunner(name: string, args: readonly string[]): string | null {
  if (args.length === 1 && (args[0] === "--version" || args[0] === "-v")) return null;
  const script = args[0];
  if (!script) return `${name} needs a script file to run.`;
  if (script.startsWith("-")) return `${name} options are not allowed (only "${name} <script> [args]").`;
  const extension = nodePath.extname(script).toLowerCase();
  if (!SCRIPT_EXTENSIONS.has(extension)) return `${name} can only run a .js/.ts script file, not "${script}".`;
  return null;
}

function checkPackageScript(name: string | undefined, context: TerminalPolicyContext): string | null {
  if (!name) return "Name the package.json script to run.";
  if (!context.packageScripts) return "There is no package.json in this folder.";
  if (!context.packageScripts.includes(name)) {
    return `"${name}" is not a script in package.json (available: ${context.packageScripts.join(", ") || "none"}).`;
  }
  return null;
}

/** Packages must come from the npm registry: no git, file, URL or path specs. */
function checkPackageSpecs(args: readonly string[]): string | null {
  for (const arg of args) {
    if (arg.startsWith("-")) {
      if (/^(-g|--global|--location|--prefix|--registry)/.test(arg)) return `Option is not allowed: ${arg}`;
      continue;
    }
    if (!/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(@[\w.^~<>=-]+)?$/i.test(arg)) {
      return `Only registry package names are allowed, not "${arg}".`;
    }
  }
  return null;
}

function checkNpm(args: string[], context: TerminalPolicyContext): string | null {
  const [sub, ...rest] = args;
  switch (sub) {
    case "-v":
    case "--version":
      return rest.length ? "Unexpected arguments." : null;
    case "test":
    case "t":
    case "start":
      return null;
    case "run":
    case "run-script":
      return checkPackageScript(rest[0], context);
    case "install":
    case "i":
    case "ci":
    case "uninstall":
      return checkPackageSpecs(rest);
    case "ls":
    case "list":
    case "outdated":
      return null;
    case "audit":
      return rest.every((arg) => arg === "--json" || arg === "--omit=dev") ? null : "Only a read-only npm audit is allowed.";
    default:
      return `npm ${sub ?? ""} is not allowed. Allowed: install, ci, uninstall, test, start, run <script>, ls, outdated, audit.`;
  }
}

function checkPnpmOrYarn(name: string, args: string[], context: TerminalPolicyContext): string | null {
  const [sub, ...rest] = args;
  if (sub === undefined) return null; // bare `yarn` / `pnpm` installs dependencies
  if (sub === "-v" || sub === "--version") return null;
  if (sub === "install" || sub === "add" || sub === "remove") return checkPackageSpecs(rest);
  if (sub === "test") return null;
  if (sub === "run") return checkPackageScript(rest[0], context);
  // `pnpm build` runs the "build" script.
  if (context.packageScripts?.includes(sub)) return null;
  return `${name} ${sub} is not allowed. Allowed: install, add, remove, test, run <script>, or a package.json script name.`;
}

function checkNpx(args: string[], context: TerminalPolicyContext): string | null {
  const [tool, ...rest] = args;
  if (!tool) return "npx needs a tool name.";
  if (tool.startsWith("-")) return "npx options are not allowed.";
  if (!NPX_TOOLS.has(tool)) return `npx ${tool} is not allowed. Allowed tools: ${[...NPX_TOOLS].join(", ")}.`;
  return checkProgram(tool, rest, context);
}

const GIT_READ_ONLY = new Set(["status", "log", "diff", "show", "rev-parse", "blame", "shortlog", "describe"]);
const GIT_GLOBAL_DENY = /^(--config|--config-env|--exec|--exec-path|--upload-pack|--receive-pack|--git-dir|--work-tree|--namespace|--template|--separate-git-dir)(=|$)/;

function checkGit(args: string[]): string | null {
  const [sub, ...rest] = args;
  if (!sub) return "git needs a subcommand.";
  if (sub === "--version") return null;
  // Options before the subcommand (-c, -C, --git-dir, …) change what git runs.
  if (sub.startsWith("-")) return `git options before the subcommand are not allowed: ${sub}`;
  const denied = rest.find((arg) => GIT_GLOBAL_DENY.test(arg));
  if (denied) return `git option is not allowed: ${denied}`;
  const has = (...flags: string[]) => rest.some((arg) => flags.some((flag) => arg === flag || arg.startsWith(`${flag}=`)));

  if (GIT_READ_ONLY.has(sub)) return null;
  switch (sub) {
    case "add":
    case "commit":
    case "init":
      return null;
    case "fetch":
    case "clone":
    case "pull":
      // For these, -u names the program to run on the remote side,
      // and clone -c sets config such as core.sshCommand.
      if (has("-u")) return `git ${sub} -u is not allowed.`;
      if (sub === "clone" && has("-c")) return "git clone -c is not allowed.";
      return sub === "pull" && has("--force", "-f") ? "git pull --force is not allowed." : null;
    case "merge":
      return null;
    case "switch":
      return has("--discard-changes", "--force", "-f", "-C") ? "Forced git switch is not allowed." : null;
    case "branch":
      return has("-d", "-D", "--delete", "-m", "-M", "--move", "-c", "-C", "--copy", "-f", "--force")
        ? "Only listing and creating branches is allowed."
        : null;
    case "stash":
      return ["drop", "clear"].includes(rest[0] ?? "") ? `git stash ${rest[0]} is not allowed.` : null;
    case "tag":
      return rest.length === 0 || has("-l", "--list") ? null : "Only listing tags is allowed.";
    case "remote":
      return rest.length === 0 || (rest.length === 1 && rest[0] === "-v") ? null : "Only listing remotes is allowed.";
    case "push":
      if (has("--force", "-f", "--force-with-lease", "--mirror", "--delete", "-d", "--prune", "--all")) {
        return "Force, mirror and delete pushes are not allowed.";
      }
      // +branch force-pushes; :branch deletes.
      if (rest.some((arg) => !arg.startsWith("-") && /^[+:]|:[+]/.test(arg))) return "Force and delete refspecs are not allowed.";
      return null;
    default:
      return `git ${sub} is not allowed (it can discard work or run other programs).`;
  }
}

function checkProgram(program: string, args: string[], context: TerminalPolicyContext): string | null {
  switch (program) {
    case "node":
    case "tsx":
      return checkScriptRunner(program, args);
    case "npm":
      return checkNpm(args, context);
    case "npx":
      return checkNpx(args, context);
    case "pnpm":
    case "yarn":
      return checkPnpmOrYarn(program, args, context);
    case "git":
      return checkGit(args);
    case "tsc":
    case "vite":
    case "vitest":
    case "eslint":
    case "prettier":
    case "jest":
    case "next":
    case "tailwindcss":
    case "prisma":
      return null;
    default:
      return `"${program}" is not an allowed program. Allowed: node, tsx, npm, npx, pnpm, yarn, git, tsc.`;
  }
}

const TOP_LEVEL = new Set(["node", "tsx", "npm", "npx", "pnpm", "yarn", "git", "tsc"]);

export function checkTerminalCommand(command: string, context: TerminalPolicyContext): CommandCheck {
  const value = command.trim();
  if (!value) return deny("Command cannot be empty.");
  if (value.length > MAX_COMMAND_LENGTH) return deny("Command is too long.");
  if (!SAFE_CHARACTERS.test(value)) {
    const bad = [...value].find((char) => !SAFE_CHARACTERS.test(char)) ?? "";
    const shown = /[\x00-\x1f\x7f]/.test(bad) ? `control character 0x${bad.charCodeAt(0).toString(16)}` : `"${bad}"`;
    return deny(`Character ${shown} is not allowed (no chaining, pipes, redirection, variables or wildcards).`);
  }

  const tokens = tokenize(value);
  if (!tokens) return deny("Unbalanced double quotes.");
  if (!tokens.length) return deny("Command cannot be empty.");
  if (/(^|[ "=])~/.test(value)) return deny('"~" at the start of an argument (home folder) is not allowed.');

  const [first, ...args] = tokens;
  if (/[\\/]/.test(first)) return deny("Run programs by name, not by path.");
  const program = programName(first);
  if (!TOP_LEVEL.has(program)) {
    return deny(`"${program}" is not an allowed program. Allowed: ${[...TOP_LEVEL].join(", ")}.`);
  }

  const programError = checkProgram(program, args, context);
  if (programError) return deny(programError);

  const allowUrls = program === "git" && ["clone", "fetch", "pull", "push"].includes(args[0] ?? "");
  const pathError = checkPaths(args, context, allowUrls);
  if (pathError) return deny(pathError);

  return { ok: true, program, args };
}
