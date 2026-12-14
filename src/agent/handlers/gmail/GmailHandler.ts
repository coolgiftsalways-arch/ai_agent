import { validateNativeToolCall } from "../../../security/NativeToolValidator.js";
import { GmailTool } from "../../../tools/GmailTool.js";
import type { Tool } from "../../../tools/Tool.js";
import type { ValidatedStep } from "../../PlanValidator.js";
import type { StepExecutionResult } from "../../TaskRunner.js";
import { actionTable, type HandlerContext, type ReviewOutcome, type ToolHandler } from "../ToolHandler.js";
import { gmailToolDefinitions } from "./gmailToolDefinitions.js";

const ACTIONS: Record<string, string> = {
  gmail_recent: "recent",
  gmail_search: "search",
  gmail_read: "read",
  gmail_send: "send",
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Strip tracking links, HTML entities and invisible characters from email text. */
export function cleanEmailText(value: unknown, keepLineBreaks = false): string {
  let text = String(value ?? "")
    .replace(/<https?:\/\/[^>]+>/gi, "")
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/[​-‍﻿­]/g, "");
  if (keepLineBreaks) {
    text = text
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n");
    return text.trim();
  }
  return text.replace(/\s+/g, " ").trim();
}

export class GmailHandler implements ToolHandler {
  readonly name = "gmail";
  readonly capability = "list, search and read the user's Gmail, and send email after the user approves it";
  readonly definitions = gmailToolDefinitions;
  readonly readOnlyTools = new Set(["gmail_recent", "gmail_search", "gmail_read"]);
  // The model answers the request (summary, "anything from Priya?"); the list is the fallback.
  readonly interpretTools = new Set(["gmail_recent", "gmail_search", "gmail_read"]);
  readonly privateResults = true;
  readonly toRequest = actionTable("gmail", ACTIONS);

  createTools(): Tool[] {
    return [new GmailTool()];
  }

  validate(toolName: string, rawArgs: unknown) {
    return validateNativeToolCall(toolName, rawArgs);
  }

  plannerNotes(): string[] {
    return [
      "For the user's email use gmail_recent, gmail_search (Gmail query syntax) or gmail_read. Email is not stored in files.",
      "To summarize several emails, list them first, then read the ones you need with gmail_read.",
      "Only send email to addresses the user typed. If the address, subject or body is missing, ask for it.",
    ];
  }

  /** Never send to an address the model made up. */
  review(steps: ValidatedStep[], context: HandlerContext): ReviewOutcome {
    const typed = context.userText.toLowerCase();
    for (const step of steps) {
      if (step.toolName !== "gmail_send") continue;
      const recipients = String(step.arguments.to ?? "")
        .split(",")
        .map((address) => address.trim().toLowerCase())
        .filter(Boolean);
      const invented = recipients.filter((address) => !typed.includes(address));
      if (invented.length) {
        return {
          kind: "reject",
          message:
            `I won't send email to an address you didn't give me (${invented.join(", ")}). ` +
            "Please tell me the recipient's exact email address.",
        };
      }
    }
    return { kind: "proceed" };
  }

  format(result: StepExecutionResult): string | null {
    if (!result.success) return null;
    const data = record(result.data);
    if (!data) return null;

    if (result.toolName === "gmail_send") {
      const lines = ["✅ Email sent."];
      if (data.to) lines.push(`To: ${String(data.to)}`);
      if (data.subject) lines.push(`Subject: ${String(data.subject)}`);
      if (data.id) lines.push(`Gmail ID: ${String(data.id)}`);
      return lines.join("\n");
    }

    if (result.toolName === "gmail_read") {
      const lines = [cleanEmailText(data.subject ?? "(No subject)")];
      for (const [label, key] of [
        ["From", "from"],
        ["To", "to"],
        ["Date", "date"],
        ["Gmail ID", "id"],
      ] as const) {
        const value = cleanEmailText(data[key]);
        if (value) lines.push(`${label}: ${value}`);
      }
      const body = cleanEmailText(data.body ?? data.snippet ?? "", true);
      if (body) lines.push("", body);
      return lines.join("\n");
    }

    if (!Array.isArray(data.emails)) return null;
    if (data.emails.length === 0) {
      return result.toolName === "gmail_search" ? "No matching emails were found." : "No recent emails were found.";
    }
    const items = data.emails.map((email, index) => {
      const item = record(email) ?? {};
      const lines = [`${index + 1}. ${cleanEmailText(item.subject ?? "(No subject)")}`];
      for (const [label, key] of [
        ["From", "from"],
        ["Date", "date"],
        ["Gmail ID", "id"],
        ["Snippet", "snippet"],
      ] as const) {
        const value = cleanEmailText(item[key]);
        if (value) lines.push(`   ${label}: ${value}`);
      }
      return lines.join("\n");
    });
    const heading =
      result.toolName === "gmail_recent"
        ? `Your latest ${data.emails.length} emails:`
        : `Found ${data.emails.length} matching emails:`;
    return `${heading}\n\n${items.join("\n\n")}`;
  }
}
