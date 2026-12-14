import nodePath from "node:path";
import type { ValidatedStep } from "../../PlanValidator.js";
import type { ReviewOutcome } from "../ToolHandler.js";

/**
 * Path grounding for file plans.
 *
 * A path the model proposes is "grounded" when it came from the user or from
 * an earlier verified tool result. Ungrounded paths are not rejected outright:
 * the user is shown the exact plan and asked to confirm it first.
 * This is a check on where a path came from, not permission to act;
 * PermissionManager still approves each change separately.
 */
export type GroundingInput = {
  /** Text the user actually typed (current message plus recent ones). */
  userText: string;
  /** Absolute paths that earlier tool results verified. */
  verifiedPaths: readonly string[];
  /** Recovery IDs that earlier tool results returned. */
  verifiedRecoveryIds: readonly string[];
  /** Roots the planner may search when the user gives only a name. */
  discoveryRoots: readonly string[];
};

const PATH_FIELDS = ["path", "oldPath", "newPath"] as const;

const canonical = (value: string) => nodePath.win32.normalize(value).toLowerCase();

export function reviewFileSteps(steps: readonly ValidatedStep[], input: GroundingInput): ReviewOutcome {
  const typed = input.userText.replace(/\//g, "\\").toLowerCase();
  const verified = new Set(input.verifiedPaths.filter((p) => nodePath.win32.isAbsolute(p)).map(canonical));
  const recoveryIds = new Set(input.verifiedRecoveryIds.map((id) => id.toLowerCase()));
  const roots = new Set(input.discoveryRoots.map(canonical));

  const isGrounded = (target: string, extraParents: ReadonlySet<string>): boolean => {
    if (!nodePath.win32.isAbsolute(target)) return false;
    const absolute = canonical(target);
    if (typed.includes(absolute) || verified.has(absolute)) return true;
    // A new name inside a folder the user named or a tool verified.
    const basename = nodePath.win32.basename(target).toLowerCase();
    const parent = canonical(nodePath.win32.dirname(target));
    return (
      !!basename &&
      typed.includes(basename) &&
      (typed.includes(parent) || verified.has(parent) || extraParents.has(parent))
    );
  };

  const plannedFolders = new Set<string>();
  let ungrounded = false;

  for (const step of steps) {
    if (step.toolName === "file_restore") {
      const id = step.arguments.recoveryId;
      if (typeof id !== "string" || (!typed.includes(id.toLowerCase()) && !recoveryIds.has(id.toLowerCase()))) {
        return {
          kind: "reject",
          message: "Please give the exact recovery ID from an earlier NEXA file operation. Nothing was restored.",
        };
      }
      continue;
    }

    const fields = PATH_FIELDS.filter((field) => typeof step.arguments[field] === "string");
    if (fields.length === 0) {
      return { kind: "reject", message: `File plan rejected: ${step.toolName} has no path.` };
    }

    const extraParents = new Set(plannedFolders);
    const source = step.arguments.oldPath;
    if (typeof source === "string" && isGrounded(source, extraParents)) {
      extraParents.add(canonical(nodePath.win32.dirname(source)));
    }

    for (const field of fields) {
      const target = step.arguments[field] as string;
      const query = step.arguments.query;
      const trustedSearch =
        step.toolName === "file_search" &&
        field === "path" &&
        roots.has(canonical(target)) &&
        typeof query === "string" &&
        query.trim().length > 0 &&
        typed.includes(query.trim().toLowerCase());
      if (!trustedSearch && !isGrounded(target, extraParents)) ungrounded = true;
    }

    if (step.toolName === "file_create_folder" && typeof step.arguments.path === "string") {
      plannedFolders.add(canonical(step.arguments.path));
    }
  }

  return ungrounded ? { kind: "confirm", question: confirmationQuestion(steps) } : { kind: "proceed" };
}

export function confirmationQuestion(steps: readonly ValidatedStep[]): string {
  const lines = steps.map((step, index) => {
    const paths = PATH_FIELDS.filter((field) => typeof step.arguments[field] === "string").map(
      (field) => `   ${field}: ${String(step.arguments[field])}`,
    );
    return [`${index + 1}. ${step.toolName}`, ...paths].join("\n");
  });
  return [
    "Please confirm the exact planned file actions and Windows paths:",
    "",
    ...lines,
    "",
    "Are all the actions and paths above correct?",
    "This confirms the paths only. File changes still need separate approval.",
  ].join("\n");
}
