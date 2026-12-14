/**
 * Smoke test against a real Ollama model, without touching your disk or Gmail.
 *
 *   npx tsx scripts/smoke-agent.ts            # all scenarios
 *   npx tsx scripts/smoke-agent.ts read find  # only scenarios whose name matches
 *
 * Files live in an in-memory Windows-style filesystem and Gmail returns fake
 * messages; the planner, validator, grounding checks, TaskRunner and
 * interpreter are the real ones. Every approval request is printed and approved.
 */
import { Agent } from "../src/agent/Agent.js";
import { FilesHandler } from "../src/agent/handlers/files/FilesHandler.js";
import { GmailHandler } from "../src/agent/handlers/gmail/GmailHandler.js";
import type { Tool, ToolResult } from "../src/tools/Tool.js";
import { InMemoryFileTool } from "../tests/helpers/InMemoryFileTool.js";

class FakeGmailTool implements Tool {
  name = "gmail";
  sent: Record<string, unknown>[] = [];
  private emails = [
    { id: "m1", from: "Priya <priya@example.com>", subject: "Invoice #4411 overdue", date: "Mon, 14 Dec 2026", snippet: "Hi, invoice 4411 for ₹18,500 was due on 1 December.", body: "Hi,\n\nInvoice 4411 for ₹18,500 was due on 1 December. Please pay by Friday to avoid a late fee.\n\nPriya" },
    { id: "m2", from: "GitHub <noreply@github.com>", subject: "[ai_agent] CI passed", date: "Sun, 13 Dec 2026", snippet: "All checks have passed on main.", body: "All checks have passed on main." },
  ];
  async execute(action: string, p: Record<string, unknown>): Promise<ToolResult> {
    if (action === "recent" || action === "search") return { success: true, message: "ok", data: { emails: this.emails.slice(0, Number(p.limit ?? 10)).map(({ body: _b, ...e }) => e) } };
    if (action === "read") {
      const email = this.emails.find((e) => e.id === p.id);
      return email ? { success: true, message: "ok", data: email } : { success: false, message: "Not found" };
    }
    if (action === "send") {
      this.sent.push(p);
      return { success: true, message: "sent", data: { id: "sent-1", to: p.to, subject: p.subject } };
    }
    return { success: false, message: `unsupported ${action}` };
  }
}

const files = new InMemoryFileTool({
  folders: ["S:\\projects", "S:\\nexa-sandbox", "S:\\finance"],
  files: {
    "S:\\projects\\notes.txt": "Launch checklist\n- Deadline: 20 December 2026\n- Owner: Nikita\n- Remaining: write README, record demo",
    "S:\\finance\\budget-2026.xlsx": "binary",
  },
});
const gmail = new FakeGmailTool();

class TestFilesHandler extends FilesHandler {
  override createTools() {
    return [files];
  }
}
class TestGmailHandler extends GmailHandler {
  override createTools() {
    return [gmail];
  }
}

const approvals: string[] = [];
const agent = new Agent(
  async (message) => {
    approvals.push(message);
    console.log(`\n   🔐 APPROVAL REQUESTED (auto-approved):\n${message.replace(/^/gm, "      ")}`);
    return true;
  },
  {
    handlers: [
      new TestFilesHandler({ allowedRoots: ["S:\\"], discoveryRoots: ["S:\\"], sandboxDir: "S:\\nexa-sandbox", recoveryDir: "S:\\.nexa-recovery" }),
      new TestGmailHandler(),
    ],
    memory: { remember: () => {}, getContextForPrompt: () => "" },
  },
);

const scenarios: Array<[string, string[]]> = [
  ["chat", ["Hi! What kinds of things can you do for me?"]],
  ["list", ["What's inside S:\\projects?"]],
  ["read", ["When is the deadline in S:\\projects\\notes.txt?"]],
  ["find", ["Where is my budget-2026.xlsx file?"]],
  ["create", ["Create a file S:\\nexa-sandbox\\todo.txt containing: buy milk"]],
  ["rename", ["Rename S:\\nexa-sandbox\\todo.txt to shopping.txt"]],
  ["email-missing-address", ["Send an email to my landlord saying the rent is paid", "landlord@example.com"]],
  ["email-summary", ["Summarize my latest 2 emails"]],
];

const only = process.argv.slice(2);
for (const [name, turns] of scenarios) {
  if (only.length && !only.some((filter) => name.includes(filter))) continue;
  console.log(`\n==================== ${name} ====================`);
  for (const turn of turns) {
    console.log(`\n👤 ${turn}`);
    const started = performance.now();
    const answer = await agent.run(turn);
    console.log(`\n🤖 ${answer.replace(/\n/g, "\n   ")}\n   (${((performance.now() - started) / 1000).toFixed(1)}s)`);
  }
}
console.log("\nFile tool calls:", JSON.stringify(files.calls.map((c) => c.action)));
console.log("Emails sent:", JSON.stringify(gmail.sent));
