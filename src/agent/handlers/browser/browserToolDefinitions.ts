import type { Tool } from "ollama";

/** Tool schemas the model sees. Arguments are validated in src/security before use. */
export const browserToolDefinitions: Tool[] = [
  {
    type: "function",
    function: {
      name: "browser_open",
      description: "Open a website in the local browser using Playwright.",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "Website URL to open, for example https://google.com"
          }
        },
        required: [
          "url"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "browser_play_youtube",
      description:
        "Play a song, music or video on YouTube in one step: searches YouTube, opens the first video and starts it. " +
        "Use this whenever the user asks to play or listen to something.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "What to search for, e.g. \"Arijit Singh songs\" or \"lofi study music\"."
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
      name: "browser_read_page",
      description: "Read visible text from the currently open browser page.",
      parameters: {
        type: "object",
        properties: {}
      }
    }
  },
  {
    type: "function",
    function: {
      name: "browser_get_info",
      description: "Get the current browser page title and URL.",
      parameters: {
        type: "object",
        properties: {}
      }
    }
  },
  {
    type: "function",
    function: {
      name: "browser_click",
      description: "Click a visible browser element. Prefer visible text such as Search, Login, Documentation, Next, or a CSS selector when needed.",
      parameters: {
        type: "object",
        properties: {
          target: {
            type: "string",
            description: "Visible element text or CSS selector."
          }
        },
        required: [
          "target"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "browser_type",
      description: "Fill text into a browser input using its label, placeholder, or CSS selector.",
      parameters: {
        type: "object",
        properties: {
          target: {
            type: "string",
            description: "Input label, placeholder, or CSS selector."
          },
          text: {
            type: "string",
            description: "Exact text to enter."
          }
        },
        required: [
          "target",
          "text"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "browser_press",
      description: "Press a keyboard key in the browser, for example Enter, Escape, Tab, ArrowDown.",
      parameters: {
        type: "object",
        properties: {
          key: {
            type: "string"
          }
        },
        required: [
          "key"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "browser_back",
      description: "Navigate the browser back one page.",
      parameters: {
        type: "object",
        properties: {}
      }
    }
  },
  {
    type: "function",
    function: {
      name: "browser_forward",
      description: "Navigate the browser forward one page.",
      parameters: {
        type: "object",
        properties: {}
      }
    }
  },
  {
    type: "function",
    function: {
      name: "browser_reload",
      description: "Reload the current browser page.",
      parameters: {
        type: "object",
        properties: {}
      }
    }
  },
  {
    type: "function",
    function: {
      name: "browser_close",
      description: "Close the Playwright browser.",
      parameters: {
        type: "object",
        properties: {}
      }
    }
  }
];
