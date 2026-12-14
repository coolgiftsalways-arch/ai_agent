import type { Tool } from "ollama";

/** Tool schemas the model sees. Arguments are validated in src/security before use. */
export const fileToolDefinitions: Tool[] = [
  {
    type: "function",
    function: {
      name: "file_create_folder",
      description: "Create a directory inside an allowed location. Never use this to create a normal file.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Full Windows folder path."
          }
        },
        required: [
          "path"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "file_create_file",
      description: "Create a file. Can optionally include initial content.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Full Windows file path."
          },
          content: {
            type: "string",
            description: "Optional initial file content."
          }
        },
        required: [
          "path"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "file_read_file",
      description: "Read the current contents of an existing file.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string"
          }
        },
        required: [
          "path"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "file_write_file",
      description: "Replace or modify the contents of an existing file.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string"
          },
          content: {
            type: "string"
          }
        },
        required: [
          "path",
          "content"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "file_list_files",
      description: "List files and folders inside a directory.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string"
          }
        },
        required: [
          "path"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "file_exists",
      description: "Check whether a file or folder currently exists.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string"
          }
        },
        required: [
          "path"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "file_rename",
      description: "Rename a file or folder.",
      parameters: {
        type: "object",
        properties: {
          oldPath: {
            type: "string"
          },
          newPath: {
            type: "string"
          }
        },
        required: [
          "oldPath",
          "newPath"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "file_move",
      description: "Move a file or folder to another path.",
      parameters: {
        type: "object",
        properties: {
          oldPath: {
            type: "string"
          },
          newPath: {
            type: "string"
          }
        },
        required: [
          "oldPath",
          "newPath"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "file_delete_file",
      description: "Delete a file. Only use when the user explicitly requests deletion.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string"
          }
        },
        required: [
          "path"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "file_delete_folder",
      description: "Delete a folder. Only use when the user explicitly requests deletion.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string"
          }
        },
        required: [
          "path"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "file_edit_file",
      description: "Precisely edit an existing text file by replacing an exact text passage. Use instead of file_write_file when only part of a file should change. The passage must exist exactly. Creates a recoverable backup. Requires approval.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Full absolute Windows path of the existing file to edit."
          },
          search: {
            type: "string",
            description: "Exact existing text to replace, copied from verified file content. Must not be empty."
          },
          replacement: {
            type: "string",
            description: "Exact replacement text. An empty string removes the matched passage."
          },
          replaceAll: {
            type: "boolean",
            description: "Whether to replace every match. Default false; multiple matches are rejected otherwise."
          }
        },
        required: [
          "path",
          "search",
          "replacement"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "file_search",
      description: "Search recursively for files or folders whose names contain a query. Returns actual matching paths; does not search file contents or follow symbolic links.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Absolute Windows directory path to search inside."
          },
          query: {
            type: "string",
            description: "Non-empty filename or folder-name text to look for."
          },
          maxResults: {
            type: "number",
            description: "Optional maximum results from 1 through 100; default 100."
          }
        },
        required: [
          "path",
          "query"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "file_copy_file",
      description: "Copy a regular file to a new destination, leaving the original unchanged. The destination must not already exist.",
      parameters: {
        type: "object",
        properties: {
          oldPath: {
            type: "string",
            description: "Absolute Windows path of the existing source file."
          },
          newPath: {
            type: "string",
            description: "Absolute Windows path of the new destination file."
          }
        },
        required: [
          "oldPath",
          "newPath"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "file_copy_folder",
      description: "Copy a folder and its supported contents to a new destination. The destination must not already exist. Does not follow symbolic links.",
      parameters: {
        type: "object",
        properties: {
          oldPath: {
            type: "string",
            description: "Absolute Windows path of the existing source folder."
          },
          newPath: {
            type: "string",
            description: "Absolute Windows path of the new destination folder."
          }
        },
        required: [
          "oldPath",
          "newPath"
        ]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "file_restore",
      description: "Restore a deleted item, previous file version, or undo a move using a recovery ID returned by a successful NEXA file operation. Never invent recovery IDs. Requires approval.",
      parameters: {
        type: "object",
        properties: {
          recoveryId: {
            type: "string",
            description: "Exact recovery ID from a verified prior file tool result."
          }
        },
        required: [
          "recoveryId"
        ]
      }
    }
  }
];
