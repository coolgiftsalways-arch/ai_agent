/**
 * Read-only access to what is on the Windows screen, through Windows UI
 * Automation (built into Windows; nothing to install).
 *
 * A fixed PowerShell script does the work. Requests reach it only through
 * environment variables, never by building script text, so a window title
 * cannot inject commands. The script only reads: it never clicks, types or
 * focuses anything.
 */
import { spawn } from "node:child_process";

export type WindowInfo = {
  title: string;
  /** Process name, e.g. "chrome" or "notepad". */
  app: string;
};

export type UiElement = {
  /** UI Automation control type without the prefix, e.g. "Button", "Edit". */
  type: string;
  name: string;
  /** How deep in the window's tree the element sits (1 = direct child). */
  depth: number;
  enabled: boolean;
  /** UI Automation ID, when the app sets one. */
  id?: string;
  /** Text of an edit box or combo box. Never read from password fields. */
  value?: string;
  /** Screen position and size: [x, y, width, height]. */
  rect?: [number, number, number, number];
};

export type WindowContents = {
  window: WindowInfo;
  elements: UiElement[];
  /** True when the window had more elements than were read. */
  truncated: boolean;
};

export type UiaRequest =
  | { mode: "list" }
  | { mode: "read"; title: string; maxElements: number };

/** Runs the script and returns its JSON output. Replaced in tests. */
export type UiaRunner = (request: UiaRequest) => Promise<unknown>;

export class ScreenReadError extends Error {}

const TIMEOUT_MS = 20_000;
const MAX_OUTPUT_BYTES = 2_000_000;

/**
 * The PowerShell script. It reads NEXA_UIA_MODE, NEXA_UIA_TITLE and
 * NEXA_UIA_MAX and prints one JSON object. Keep it ASCII: it is sent
 * base64-encoded as UTF-16 with -EncodedCommand.
 */
export const UIA_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

$root = [System.Windows.Automation.AutomationElement]::RootElement
$all = [System.Windows.Automation.Condition]::TrueCondition
$top = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $all)

function Get-AppName([int]$processId) {
  try { return (Get-Process -Id $processId -ErrorAction Stop).ProcessName } catch { return '' }
}

function Get-WindowInfo($element) {
  $c = $element.Current
  return [ordered]@{ title = [string]$c.Name; app = (Get-AppName $c.ProcessId) }
}

function Write-Result($value) {
  [Console]::Out.Write((ConvertTo-Json -InputObject $value -Depth 6 -Compress))
}

$windows = @()
foreach ($w in $top) {
  try {
    $name = [string]$w.Current.Name
    if (-not [string]::IsNullOrWhiteSpace($name) -and $name -ne 'Program Manager') { $windows += $w }
  } catch { }
}

if ($env:NEXA_UIA_MODE -eq 'list') {
  $list = @()
  foreach ($w in $windows) { $list += (Get-WindowInfo $w) }
  Write-Result ([ordered]@{ windows = @($list) })
  exit 0
}

$wanted = [string]$env:NEXA_UIA_TITLE
$max = [int]$env:NEXA_UIA_MAX
$exact = @($windows | Where-Object { [string]::Equals([string]$_.Current.Name, $wanted, [StringComparison]::OrdinalIgnoreCase) })
$partial = @($windows | Where-Object { ([string]$_.Current.Name).IndexOf($wanted, [StringComparison]::OrdinalIgnoreCase) -ge 0 })

if ($exact.Count -ge 1) { $target = $exact[0] }
elseif ($partial.Count -eq 1) { $target = $partial[0] }
else {
  $candidates = @()
  foreach ($w in $partial) { $candidates += (Get-WindowInfo $w) }
  $reason = 'none'
  if ($partial.Count -gt 1) { $reason = 'ambiguous' }
  Write-Result ([ordered]@{ error = $reason; candidates = @($candidates) })
  exit 0
}

$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$queue = New-Object System.Collections.Queue
$queue.Enqueue([object[]]@($target, 0))
$elements = New-Object System.Collections.ArrayList
$truncated = $false
$containers = @('Pane', 'Group', 'Custom')

while ($queue.Count -gt 0) {
  $pair = $queue.Dequeue()
  $el = $pair[0]
  $depth = [int]$pair[1]
  try { $c = $el.Current } catch { continue }

  if ($depth -gt 0) {
    $type = ([string]$c.ControlType.ProgrammaticName) -replace '^ControlType\.', ''
    $name = [string]$c.Name
    $value = $null
    if (($type -eq 'Edit' -or $type -eq 'ComboBox') -and -not $c.IsPassword) {
      try {
        $pattern = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        $value = [string]$pattern.Current.Value
      } catch { }
    }
    $unnamedContainer = [string]::IsNullOrWhiteSpace($name) -and -not $value -and ($containers -contains $type)
    if (-not $unnamedContainer) {
      if ($elements.Count -ge $max) { $truncated = $true; break }
      $item = [ordered]@{ type = $type; name = $name; depth = $depth; enabled = [bool]$c.IsEnabled }
      if ($c.AutomationId) { $item.id = [string]$c.AutomationId }
      if ($value) { $item.value = $value.Substring(0, [Math]::Min(300, $value.Length)) }
      $r = $c.BoundingRectangle
      if (-not $r.IsEmpty -and -not [double]::IsInfinity($r.X)) {
        $item.rect = @([int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height)
      }
      [void]$elements.Add($item)
    }
  }

  if ($depth -lt 15) {
    try { $child = $walker.GetFirstChild($el) } catch { $child = $null }
    while ($null -ne $child) {
      $queue.Enqueue([object[]]@($child, ($depth + 1)))
      try { $child = $walker.GetNextSibling($child) } catch { $child = $null }
    }
  }
}

Write-Result ([ordered]@{ window = (Get-WindowInfo $target); elements = @($elements); truncated = $truncated })
`;

/** Default runner: Windows PowerShell 5.1, which ships with Windows. */
export const powershellRunner: UiaRunner = (request) =>
  new Promise((resolve, reject) => {
    const encoded = Buffer.from(UIA_SCRIPT, "utf16le").toString("base64");
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      {
        windowsHide: true,
        env: {
          ...process.env,
          NEXA_UIA_MODE: request.mode,
          NEXA_UIA_TITLE: request.mode === "read" ? request.title : "",
          NEXA_UIA_MAX: request.mode === "read" ? String(request.maxElements) : "0",
        },
      },
    );

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => {
      child.kill();
      reject(new ScreenReadError("Reading the screen took too long."));
    }, TIMEOUT_MS);

    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) {
        child.kill();
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new ScreenReadError(`Could not start PowerShell: ${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const text = Buffer.concat(stdout).toString("utf8").trim();
      if (!text) {
        const detail = Buffer.concat(stderr).toString("utf8").trim().split("\n")[0] ?? "";
        reject(new ScreenReadError(`Reading the screen failed (exit ${code}). ${detail}`.trim()));
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new ScreenReadError("Reading the screen returned output that is not JSON."));
      }
    });
  });
