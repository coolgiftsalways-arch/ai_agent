import type { Tool } from "ollama";

/** Tool schemas the model sees. Arguments are validated in src/security before use. */
export const memoryToolDefinitions: Tool[] = [
  {
    type: "function",
    function: {
      name: "memory_remember",
      description: "Store information explicitly requested by the user in persistent memory.",
      parameters: {
        type: "object",
        properties: {
          content: {
            type: "string",
            description: "Information to store in long-term memory."
          }
        },
        required: [
          "content"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "memory_search",
      description: "Search persistent long-term memory.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Information to search for."
          },
          limit: {
            type: "number",
            description: "Maximum number of results."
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
      name: "memory_recent",
      description: "Get recently stored persistent memories.",
      parameters: {
        type: "object",
        properties: {
          limit: {
            type: "number"
          }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "memory_forget",
      description: "Delete one specific persistent memory using its memory ID.",
      parameters: {
        type: "object",
        properties: {
          id: {
            type: "number",
            description: "Persistent memory ID."
          }
        },
        required: [
          "id"
        ]
      }
    }
  }
];
