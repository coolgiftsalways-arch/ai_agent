# NEXA — a local AI agent for your Windows PC

NEXA is a desktop assistant that runs entirely on your own computer. You type what you want in plain English; a local model ([Qwen3](https://ollama.com/library/qwen3) through [Ollama](https://ollama.com)) decides which tools to use, and NEXA carries out the steps:

- **Files**: create, read, write, edit, search, copy, move, rename and delete files and folders, with backups you can restore.
- **Gmail**: list, search and read your email, summarize it, and send mail after you approve it.
- **Browser**: open pages in a real Chromium window, read them and click, type and navigate. Ask it to *play* a song or video and it searches YouTube, plays the first result in one step, and presses *Skip* on ads as soon as YouTube allows.
- **Terminal**: run development commands such as `npm test` or `git status` in your project folders.
- **Memory**: remember things you ask it to keep.
- **Screen** (Windows): list the open windows and read the buttons, menus and text inside one (Windows UI Automation, or OCR for text in pictures). With the [Python helper](#python-helper-screen-control-ocr-and-voice), it can also click, type, press keys and scroll, but only in apps you allow, and only after you approve each action.
- **Voice**: type `/voice` and say your task; speech is turned into text on your own computer.

Nothing leaves your machine except the Gmail and web requests you ask for. Every change outside the sandbox folder, every email, every terminal command and every click or keystroke on your screen waits for your approval.

![NEXA answering questions about a file, creating a file in the sandbox and renaming a file after approval](docs/screenshot.png)

<sub>Real answers from `qwen3:8b`. The rename asked for approval first:</sub>

<img src="docs/approval.png" alt="Approval prompt for renaming a file" width="560">

## How it works

```
 you ──▶ Planner ──▶ PlanValidator ──▶ handler review ──▶ TaskRunner ──▶ ResultInterpreter ──▶ answer
          │               │                  │                 │                 │
   model picks tools   arguments,      did the path or     Executor →       handlers format
   (native tool        paths, step     address come from   PermissionManager  results; the model
   calling)            order           you or a tool?      → tool             only reads content
```

1. **Plan.** The model sees every tool's schema and picks tools itself with native tool calling. There are no keyword rules deciding what you meant.
2. **Validate.** Every argument is checked (`src/security`): Windows path rules, no `..`, UNC or device paths, valid email headers, size limits.
3. **Review.** The handler that owns the tool checks where values came from. A path you never typed and no tool returned needs your confirmation. An email address you never typed is refused.
4. **Execute.** Steps run in order. `PermissionManager` asks before changes, file actions are checked before and after they run, and overwritten or deleted files are backed up to `.nexa-recovery`.
5. **Interpret.** Results are formatted directly, or the model answers your question from them. It must quote text that really is in the result, or you get the raw result instead.

After read-only steps (search, list, read, open a page) the model sees the results and can take the next step, so "find budget.xlsx and tell me what's in it" works. A step that changes something ends the turn, so nothing is ever repeated by accident.

Each area is a **handler** in `src/agent/handlers/<area>/` that owns its tool schemas, its executable tool, its checks and its result formatting. `src/agent/Agent.ts` is just the loop.

## Requirements

- Windows 10 or 11. File paths are Windows paths; the terminal policy also works on macOS and Linux.
- [Node.js](https://nodejs.org) 22.13 or newer (the memory database uses `node:sqlite`).
- [Ollama](https://ollama.com/download) and about 6 GB of free VRAM for `qwen3:8b`. Without a GPU it works, but slowly (30–60 s per step).
- Optional: a Google Cloud OAuth client for Gmail.

## Setup

1. **Install dependencies and the browser.**

   ```bash
   npm install
   ```

   ```bash
   npx playwright install chromium
   ```

2. **Download the model.** `qwen3:14b` plans better if you have about 12 GB of VRAM.

   ```bash
   ollama pull qwen3:8b
   ```

3. **Create your config.** Copy the example, then edit the folders NEXA may use:

   ```bash
   copy nexa.config.example.json nexa.config.json
   ```

   | Setting | Meaning |
   | --- | --- |
   | `files.allowedRoots` | Folders the file and terminal tools may touch at all. |
   | `files.discoveryRoots` | Where to search when you name a file without a path. |
   | `files.sandboxDir` | Scratch folder: changes here run without asking. |
   | `files.recoveryDir` | Where backups go before files are overwritten or deleted. |
   | `ollama.host`, `ollama.models` | Ollama address and the model for each role (`agent` sets them all). |
   | `gmail.credentialsPath`, `gmail.tokenPath` | OAuth client file and where the login token is saved. |
   | `limits.maxPlanSteps` | Most steps in one plan, 1–30 (default 12). |
   | `limits.plannerRetries` | Extra tries when the model answers without calling a tool, 0–3 (default 1). |
   | `limits.maxAgentRounds` | Plan-and-run rounds per request, 1–10 (default 4). |

   Environment variables override the file: `OLLAMA_HOST`, `OLLAMA_*_MODEL`, `NEXA_MAX_PLANNER_STEPS`, `NEXA_PLANNER_RETRIES` and `NEXA_MAX_AGENT_ROUNDS`. `NEXA_CONFIG` points to a different config file.

4. **(Optional) Connect Gmail.** In Google Cloud Console, enable the Gmail API, create an OAuth client of type *Desktop app*, download its JSON to `config/google-credentials.json`, then sign in once:

   ```bash
   npm run check:gmail
   ```

   NEXA asks for read and send access. The token is saved to `data/gmail-token.json`; both files are git-ignored.

5. **(Optional) Set up the Python helper** for screen control, OCR and voice: see [below](#python-helper-screen-control-ocr-and-voice).

6. **Run it.** The desktop app:

   ```bash
   npm run desktop
   ```

   or the terminal version:

   ```bash
   npm run dev
   ```

## Python helper: screen control, OCR and voice

A small Python program (`helper/`) that NEXA starts in the background when it first needs it. It talks to NEXA over stdin/stdout only: no network port is opened.

| Part | Library | Install |
| --- | --- | --- |
| Read and control windows | pywinauto (Windows UI Automation) | `requirements.txt` |
| Mouse and keyboard, emergency stop | pyautogui, pynput | `requirements.txt` |
| Read text from the screen (OCR) | easyocr | `requirements-ocr.txt` (large: installs PyTorch, about 2 GB) |
| Voice to text | faster-whisper, sounddevice | `requirements-voice.txt` (the model downloads on first use) |

**Setup** (in the project folder, in PowerShell):

1. Install Python 3.10 or newer, for example:

   ```bash
   winget install Python.Python.3.12
   ```

2. Create the helper's own Python environment:

   ```bash
   py -m venv helper\.venv
   ```

3. Install the parts you want. Screen control:

   ```bash
   helper\.venv\Scripts\pip install -r helper\requirements.txt
   ```

   OCR (optional):

   ```bash
   helper\.venv\Scripts\pip install -r helper\requirements-ocr.txt
   ```

   Voice (optional):

   ```bash
   helper\.venv\Scripts\pip install -r helper\requirements-voice.txt
   ```

4. Choose the apps NEXA may control in `nexa.config.json`, by program name:

   ```json
   "screen": { "allowedApps": ["notepad"] }
   ```

   The list is empty by default, which means NEXA can read windows but not click or type anywhere.

5. Check it:

   ```bash
   npm run check:helper
   ```

NEXA finds `helper\.venv` by itself. To use another Python, set `"helper": { "python": "C:\\path\\to\\python.exe" }`. Without the helper, reading windows still works through PowerShell.

**Safety rules** (enforced in the Python helper, not only in the prompt):

- Every click, keystroke and scroll asks for your approval and shows the window, the element and the exact text or keys.
- Only apps in `screen.allowedApps` can be controlled; NEXA brings the window to the front and checks that it really is in front before acting.
- **Press Esc twice** quickly to stop at once. Moving the mouse into a screen corner also stops it. The stop lasts until your next request.
- It never types into or reads password boxes, never presses the Windows key, Ctrl+Alt+Delete or Ctrl+Shift+Esc, and types at most 2000 characters at a time.
- Screen contents are never saved to NEXA's memory.

**Voice:** in the terminal version, type `/voice` (or `/v`), wait for "Listening", and speak. Set `voice.model` (`tiny`, `base`, `small`, `medium`) and `voice.seconds` in `nexa.config.json`. The model runs on the CPU, so your graphics card stays free for Ollama.

## What asks for approval

| Action | Asks? |
| --- | --- |
| Reading, listing and searching files; reading email; reading the screen; playing a YouTube video | No |
| Opening a web page | Yes, with the address |
| Clicking, typing, pressing keys or scrolling in another app | Yes, every time |
| Creating files and folders | No |
| Changing, moving, copying or deleting files **inside `sandboxDir`** | No |
| Changing, moving, copying or deleting files anywhere else | Yes, with the exact paths |
| Restoring a backup | Yes |
| Sending email | Yes, with the full message |
| Any terminal command | Yes |

The sandbox check follows symlinks and junctions, so a link inside the sandbox that points elsewhere still asks.

**Terminal commands** must also pass an allowlist (`src/security/TerminalPolicy.ts`). Only `node`/`tsx` running a script, `npm`/`pnpm`/`yarn` install, test and `package.json` scripts, a fixed set of `npx` tools, `tsc`, and non-destructive `git` subcommands are allowed. Shell syntax such as `&&`, pipes, redirection, variables and wildcards is refused, and every path must stay inside `allowedRoots`.

## Development

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm run test:helper
```

`test:helper` runs the Python helper's tests (needs `pip install -r helper\requirements-dev.txt`); they use fake windows and never move your mouse.

The tests (vitest) never touch Ollama, Gmail or your disk: they use a scripted planner and an in-memory filesystem. To try the real agent against your local model, still without touching your disk or Gmail:

```bash
npm run smoke
```

### Project layout

```
src/
  agent/
    Agent.ts              the loop: plan → validate → review → execute → interpret
    Planner.ts            asks the model; native tool calling
    PlanValidator.ts      checks every step before anything runs
    TaskRunner.ts         runs steps through Executor, verifies file results
    ResultInterpreter.ts  turns results into an answer, grounded in the data
    handlers/             files/, gmail/, browser/, terminal/, memory/, screen/
  security/               argument validators, PermissionManager, TerminalPolicy
  tools/                  FileTool, GmailTool, BrowserTool, TerminalTool, MemoryTool, ScreenTool
  screen/                 Windows UI Automation script (read-only fallback)
  helper/                 starts and talks to the Python helper; /voice input
  electron/, ui/          desktop app (Electron + React)
  config.ts               loads nexa.config.json
tests/                    vitest suites
scripts/                  smoke test, Gmail sign-in, screen and helper checks
helper/
  nexa_helper/            Python helper: screen, actions, safety, OCR, voice
  tests/                  pytest suites
```

### Adding a new area

Create a handler that implements `ToolHandler` (`src/agent/handlers/ToolHandler.ts`): its tool schemas, a `createTools()` that returns the executable tool, a `validate()` for arguments, and optionally `review()`, `observe()` and `format()`. Add it to `createDefaultHandlers()` in `src/agent/handlers/index.ts`. Nothing in `Agent.ts` needs to change.
