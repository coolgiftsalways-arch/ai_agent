import { describe, expect, it } from "vitest";
import { TerminalTool } from "../../src/tools/TerminalTool.js";

// Only the security check is called; nothing here is executed.
const tool = new TerminalTool(["S:\\"]);
const reason = (command: string): string | null =>
  (tool as unknown as { getDangerReason(command: string): string | null }).getDangerReason(command);

const blocked = (command: string) => expect(reason(command), `expected "${command}" to be blocked`).not.toBeNull();
const allowed = (command: string) => expect(reason(command), `expected "${command}" to be allowed`).toBeNull();

describe("TerminalTool command checks", () => {
  it("allows ordinary development commands", () => {
    allowed("npm test");
    allowed("npm run build");
    allowed("git status");
    allowed("git log --oneline -5");
    allowed("node scripts/build.js");
    allowed("npx tsc --noEmit");
  });

  it("blocks chaining, pipes and redirection", () => {
    blocked("npm test && del /q *");
    blocked("npm test || calc");
    blocked("npm test | more");
    blocked("npm test > out.txt");
    blocked("npm test < input.txt");
    blocked("npm test; calc");
  });

  it("blocks newlines and other control characters", () => {
    blocked("npm test\ncalc");
    blocked("npm test\rcalc");
    blocked("npm\u0000test");
  });

  it("blocks environment-variable expansion", () => {
    blocked("node %SystemRoot%\\evil.js");
    blocked("node $env:TEMP\\evil.js");
  });

  it("blocks other drives and network paths", () => {
    blocked("node C:\\Windows\\evil.js");
    blocked("git -C D:\\secrets status");
    blocked("node \\\\server\\share\\evil.js");
  });

  it("blocks programs that are not on the allowlist", () => {
    for (const command of ["powershell -c whoami", "cmd /c dir", "bash -c ls", "wsl ls", "curl http://x", "python -c 1"]) {
      blocked(command);
    }
    blocked('"powershell.exe" -c whoami');
  });

  it("blocks inline code and arbitrary package runners", () => {
    blocked("node -e console.log(1)");
    blocked("node --eval console.log(1)");
    blocked("node -p 1");
    blocked("npx some-random-package");
    blocked("npx -y evil");
    blocked("npm exec evil");
    blocked("pnpm dlx evil");
    blocked("yarn exec evil");
  });

  it("blocks destructive git commands", () => {
    blocked("git clean -fdx");
    blocked("git reset --hard HEAD~3");
    blocked("git push --force");
    blocked("git push origin main -f");
    blocked("git branch -D feature");
  });

  // Known gaps in the blocklist approach. These are fixed by the allowlist
  // policy in the next commit, which turns them into ordinary tests.
  describe("known bypasses", () => {
    it.fails("node --eval=CODE runs inline code", () => blocked("node --eval=require('fs').rmSync('x')"));
    it.fails("node -pe CODE runs inline code", () => blocked("node -pe process.exit()"));
    it.fails("node --import data: URL runs inline code", () => blocked("node --import data:text/javascript,1 app.js"));
    it.fails("tsx -e runs inline code", () => blocked("tsx -e console.log(1)"));
    it.fails("npm x is an alias of npm exec", () => blocked("npm x evil-package"));
    it.fails("npm create runs any create-* package", () => blocked("npm create evil"));
    it.fails("yarn create runs any create-* package", () => blocked("yarn create evil"));
    it.fails("yarn node runs node with any flags", () => blocked("yarn node -e 1"));
    it.fails("git -c alias.x=!cmd runs a shell command", () => blocked("git -c alias.x=!calc x"));
    it.fails("git push +branch force-pushes", () => blocked("git push origin +main"));
    it.fails("forward slashes reach another drive", () => blocked("node C:/Users/someone/evil.js"));
    it.fails("$(...) command substitution on macOS/Linux shells", () => blocked("node $(echo app.js)"));
  });
});
