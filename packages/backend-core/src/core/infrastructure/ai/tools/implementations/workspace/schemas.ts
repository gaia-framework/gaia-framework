import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";

export const workspaceToolSchemas = defineFunctionToolSchemas({
  workspace_run_start: {
    "name": "workspace_run_start",
    "description": "Start a workspace on the selected Computer for work that needs its files or desktop. Reuse an attached workspace when continuing a project. Durable Runs retain files when compute stops.",
    "parameters": {}
  },
  workspace_run_finish: {
    "name": "workspace_run_finish",
    "description": "Stop workspace compute. Durable workspace files remain available for later attachment; ephemeral files are removed.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": {
          "type": "string",
          "description": "The ID of the workspace run to finish."
        },
        "error": {
          "type": "string",
          "maxLength": 1000,
          "description": "Optional bounded failure summary. When provided, the workspace run finishes as failed."
        }
      },
      "required": ["runId"],
    }
  },
  workspace_artifacts_publish: {
    "name": "workspace_artifacts_publish",
    "description": "Publish the explicitly requested files under the workspace artifacts/ directory as durable downloadable attachments. Select only intentional user deliverables in the artifacts argument. Published paths are immutable: use a new filename for changed content or later versions. Publish before finishing the workspace. GAIA appends the resulting structured attachments automatically; do not emit Markdown, attachment://, or storage-URL download links.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string", "description": "The active Workspace Run ID." },
        "artifacts": {
          "type": "array",
          "minItems": 1,
          "maxItems": 20,
          "items": {
            "type": "object",
            "properties": {
              "path": { "type": "string", "description": "Relative path under artifacts/, for example artifacts/project.zip." },
              "displayName": { "type": "string", "description": "Optional user-facing download name." }
            },
            "required": ["path"]
          }
        }
      },
      "required": ["runId", "artifacts"]
    }
  },
  workspace_run_status: {
    "name": "workspace_run_status",
    "description": "Get the current status of a workspace run.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": {
          "type": "string",
          "description": "The ID of the workspace run to check status for."
        }
      },
      "required": ["runId"],
    }
  },
  workspace_exec: {
    "name": "workspace_exec",
    "description": "Execute a shell command in the workspace container.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": {
          "type": "string",
          "description": "The ID of the workspace run."
        },
        "command": {
          "type": "string",
          "description": "The shell command to execute."
        },
        "async": {
          "type": "boolean",
          "description": "For durable workspaces, start a long command and return a commandId for status, output, or cancellation. Defaults to false."
        },
        "cwd": {
          "type": "string",
          "description": "The working directory to execute the command in (optional)."
        }
      },
      "required": ["runId", "command"]
    }
  },
  workspace_command_status: {
    name: 'workspace_command_status',
    description: 'Check a durable command without starting it again.',
    parameters: {
      type: 'object',
      properties: { runId: { type: 'string' }, commandId: { type: 'string' } },
      required: ['runId', 'commandId'],
    },
  },
  workspace_command_output: {
    name: 'workspace_command_output',
    description: 'Read a durable command result. Output is available when the command finishes.',
    parameters: {
      type: 'object',
      properties: { runId: { type: 'string' }, commandId: { type: 'string' } },
      required: ['runId', 'commandId'],
    },
  },
  workspace_command_cancel: {
    name: 'workspace_command_cancel',
    description: 'Cancel a running durable command and its process tree.',
    parameters: {
      type: 'object',
      properties: { runId: { type: 'string' }, commandId: { type: 'string' } },
      required: ['runId', 'commandId'],
    },
  },
  workspace_write_file: {
    "name": "workspace_write_file",
    "description": "Write content to a file in the workspace.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": {
          "type": "string",
          "description": "The ID of the workspace run."
        },
        "path": {
          "type": "string",
          "description": "The file path to write to."
        },
        "content": {
          "type": "string",
          "description": "The content to write to the file."
        }
      },
      "required": ["runId", "path", "content"]
    }
  },
  workspace_read_file: {
    "name": "workspace_read_file",
    "description": "Read the contents of a file in the workspace.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": {
          "type": "string",
          "description": "The ID of the workspace run."
        },
        "path": {
          "type": "string",
          "description": "The file path to read."
        }
      },
      "required": ["runId", "path"]
    }
  },
  workspace_list_files: {
    "name": "workspace_list_files",
    "description": "List files in a directory in the workspace.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": {
          "type": "string",
          "description": "The ID of the workspace run."
        },
        "path": {
          "type": "string",
          "description": "The directory path to list files from."
        }
      },
      "required": ["runId", "path"]
    }
  },
  workspace_tree: {
    "name": "workspace_tree",
    "description": "Get a recursive directory tree of the workspace.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": {
          "type": "string",
          "description": "The ID of the workspace run."
        },
        "path": {
          "type": "string",
          "description": "The directory path to get the tree from."
        }
      },
      "required": ["runId", "path"]
    }
  },
  workspace_cd: {
    "name": "workspace_cd",
    "description": "Change the working directory in the workspace.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": {
          "type": "string",
          "description": "The ID of the workspace run."
        },
        "path": {
          "type": "string",
          "description": "The directory path to change to."
        }
      },
      "required": ["runId", "path"]
    }
  },
  workspace_delete_file: {
    "name": "workspace_delete_file",
    "description": "Delete a file in the workspace.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": {
          "type": "string",
          "description": "The ID of the workspace run."
        },
        "path": {
          "type": "string",
          "description": "The file path to delete."
        }
      },
      "required": ["runId", "path"]
    }
  },
  workspace_move_file: {
    "name": "workspace_move_file",
    "description": "Move or rename a file in the workspace.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": {
          "type": "string",
          "description": "The ID of the workspace run."
        },
        "sourcePath": {
          "type": "string",
          "description": "The source file path."
        },
        "destinationPath": {
          "type": "string",
          "description": "The destination file path."
        }
      },
      "required": ["runId", "sourcePath", "destinationPath"]
    }
  },
  workspace_git_clone: {
    "name": "workspace_git_clone",
    "description": "Clone a git repository into the workspace.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string" },
        "repoUrl": { "type": "string" },
        "branch": { "type": "string" },
        "directory": { "type": "string" },
        "cwd": { "type": "string", "description": "Clone destination when directory is omitted. A root cwd keeps the default repo subdirectory." }
      },
      "required": ["runId", "repoUrl"]
    }
  },
  workspace_git_fetch: {
    "name": "workspace_git_fetch",
    "description": "Fetch GitHub branch objects with the initiating user's read access and update one remote-tracking ref on executors that support managed fetch. Local branches, staged files and the working tree are preserved. Push still independently rechecks remote authority.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string" },
        "repoUrl": { "type": "string" },
        "branch": { "type": "string", "description": "One remote branch name to update locally; defaults to the authenticated remote default branch. No refspecs, tags, pruning or local branch updates." },
        "cwd": { "type": "string", "description": "Repository directory relative to the Workspace root (optional)" }
      },
      "required": ["runId", "repoUrl"]
    }
  },
  workspace_git_push: {
    "name": "workspace_git_push",
    "description": "Push policy-compliant GAIA-authored commits to a GitHub repository after rechecking the initiating user's write authority.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string" },
        "repoUrl": { "type": "string" },
        "branch": { "type": "string", "description": "One local branch name; defaults to the current symbolic branch. Refspecs, force, deletion, patterns and tags are unsupported." },
        "cwd": { "type": "string", "description": "Working directory to perform the push in (optional)" }
      },
      "required": ["runId", "repoUrl"]
    }
  },
  workspace_git_commit: {
    "name": "workspace_git_commit",
    "description": "Commit already staged changes using GAIA's authoritative GitHub App identity, initiating-human co-authorship, and Run provenance. Use this instead of running git commit manually.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string" },
        "repoUrl": { "type": "string" },
        "cwd": { "type": "string", "description": "Repository directory relative to the Workspace root (optional)" },
        "message": { "type": "string", "description": "Commit subject and optional body without identity or GAIA provenance trailers" }
      },
      "required": ["runId", "repoUrl", "message"]
    }
  },
  workspace_list_active_runs: {
    "name": "workspace_list_active_runs",
    "description": "List active workspace runs for the user.",
    "parameters": {}
  },
  workspace_get_operating_system: {
    "name": "workspace_get_operating_system",
    "description": "Get the operating system of the workspace environment.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string" }
      },
      "required": ["runId"]
    }
  },
  workspace_git_config: {
    "name": "workspace_git_config",
    "description": "Set an allowed non-identity Git configuration value. Commit identity, credentials, hooks, signing, aliases, and URL rewriting are controlled by GAIA and cannot be changed here.",
    "parameters": {
      "type": "object",
      "properties": {
        "runId": { "type": "string" },
        "cwd": { "type": "string", "description": "Directory to run git config in (optional)" },
        "key": {
          "type": "string",
          "enum": ["core.autocrlf", "core.eol", "pull.rebase", "merge.ff", "init.defaultBranch"]
        },
        "value": { "type": "string", "description": "Git config value" }
      },
      "required": ["runId", "key", "value"]
    }
  },
});
