import type { Tool } from "ollama";

/** Tool schemas the model sees. Arguments are validated in src/security before use. */
export const gmailToolDefinitions: Tool[] = [
  {
    type: "function",
    function: {
      name: "gmail_recent",
      description: "Get the user's latest Gmail inbox messages.",
      parameters: {
        type: "object",
        properties: {
          limit: {
            type: "number",
            description: "Maximum number of recent emails to return."
          }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "gmail_search",
      description: "Search the user's Gmail using a Gmail search query.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Gmail search query such as from:person@gmail.com, subject:invoice, or newer_than:7d."
          },
          limit: {
            type: "number",
            description: "Maximum number of matching emails."
          }
        },
        required: [
          "query"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "gmail_read",
      description: "Read one Gmail message using its exact Gmail message ID.",
      parameters: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description: "Exact Gmail message ID returned by gmail_recent or gmail_search."
          }
        },
        required: [
          "id"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "gmail_send",
      description: "Send a real Gmail message to one or more recipients. Only use after the user explicitly asks to send an email. The action requires user approval before execution.",
      parameters: {
        type: "object",
        properties: {
          to: {
            type: "string",
            description: "One or more real recipient email addresses. For multiple recipients use a comma-separated string, for example: first@gmail.com, second@gmail.com. Maximum 20 recipients."
          },
          subject: {
            type: "string",
            description: "Exact email subject."
          },
          body: {
            type: "string",
            description: "Exact email message body."
          }
        },
        required: [
          "to",
          "subject",
          "body"
        ]
      }
    }
  }
];
