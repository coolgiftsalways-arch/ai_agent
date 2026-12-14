import type { Tool } from "ollama";

/** Tool schemas the model sees. Arguments are validated in src/security before use. */
export const terminalToolDefinitions: Tool[] = [
  {
    type: "function",
    function: {
      name: "terminal_run",
      description: "Run a terminal command inside an allowed working directory. Use for npm, npx, node, git, builds and tests.",
      parameters: {
        type: "object",
        properties: {
          command: {
            type: "string",
            description: "Terminal command to execute."
          },
          cwd: {
            type: "string",
            description: "Working directory for the command."
          }
        },
        required: [
          "command",
          "cwd"
        ]
      }
    }
  }
];
