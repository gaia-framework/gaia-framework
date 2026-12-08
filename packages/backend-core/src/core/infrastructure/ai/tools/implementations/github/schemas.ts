import { pinnedReviewSchemas } from "./pinnedReviewSchemas.js";
import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";

export const githubToolSchemas = defineFunctionToolSchemas({
  generate_github_authorization_url: {
    "name": "generate_github_authorization_url",
    "description": "Generate a GitHub OAuth authorization URL for the user to authorize the application",
    "parameters": {
      "type": "object",
      "properties": {}
    }
  },
  generate_github_app_installation_url: {
    "name": "generate_github_app_installation_url",
    "description": "Generate a GitHub App installation URL for the user to install the application",
    "parameters": {
      "type": "object",
      "properties": {}
    }
  },
  remove_github_integration: {
    "name": "remove_github_integration",
    "description": "Remove the GitHub integration for the user. Optionally specify an account username to remove a specific integration. The user must be asked for confirmation before this action is performed.",
    "parameters": {
      "type": "object",
      "properties": {
        "accountUsername": {
          "type": "string",
          "description": "The GitHub account username to remove the integration for. If not provided, all GitHub integrations for the user will be removed."
        }
      },
      "required": [],
    }
  },
  list_github_integrations: {
    "name": "list_github_integrations",
    "description": "List all GitHub integrations for the user",
    "parameters": {
      "type": "object",
      "properties": {}
    }
  },
  get_repository_info: {
    "name": "get_repository_info",
    "description": "Get metadata for a GitHub repository, including owner, visibility, URL, and default branch.",
    "parameters": {
      "type": "object",
      "properties": {
        "owner": {
          "type": "string",
          "description": "The owner of the repository."
        },
        "repo": {
          "type": "string",
          "description": "The repository name."
        }
      },
      "required": ["owner", "repo"]
    }
  },
  get_user_repo_list: {
    "name": "get_user_repo_list",
    "description": "Get the list of repositories for the authenticated user via OAuth",
    "parameters": {
      "type": "object",
      "properties": {}
    }
  },
  get_app_installation_repo_list: {
    "name": "get_app_installation_repo_list",
    "description": "Get the list of repositories accessible to the GitHub App installation for the authenticated user.",
    "parameters": {
      "type": "object",
      "properties": {},
      "required": []
    }
  },
  get_public_repo_list: {
    "name": "get_public_repo_list",
    "description": "Get the list of public repositories for a specified GitHub username",
    "parameters": {
      "type": "object",
      "properties": {
        "username": {
          "type": "string",
          "description": "The GitHub username to get public repositories for"
        }
      },
      "required": ["username"]
    }
  },
  get_repo_contents: {
    "name": "get_repo_contents",
    "description": "Get the contents of a repository",
    "parameters": {
      "type": "object",
      "properties": {
        "owner": {
          "type": "string",
          "description": "The owner of the repository to get contents from, e.g."
        },
        "repo": {
          "type": "string",
          "description": "The repository to get contents from, e.g."
        },
        "path": {
          "type": "string",
          "description": "The path to get contents from in the repository, e.g, in a case with /blob/main/packages/bots/package.json the path would be packages/bots/package.json"
        }
      },
      "required": ["owner", "repo", "path"]
    }
  },
  upload_file_to_repo: {
    "name": "upload_file_to_repo",
    "description": "Upload a file and create a GAIA App-attributed, human-authorized repository commit",
    "parameters": {
      "type": "object",
      "properties": {
        "owner": {
          "type": "string",
          "description": "The owner of the repository to upload the file to, e.g."
        },
        "repo": {
          "type": "string",
          "description": "The repository to upload the file to, e.g."
        },
        "path": {
          "type": "string",
          "description": "The path to upload the file to in the repository"
        },
        "message": {
          "type": "string",
          "description": "The commit message subject and body; GAIA adds authoritative identity and Run provenance trailers",
          "minLength": 1,
          "maxLength": 4096
        },
        "content": {
          "type": "string",
          "description": "The content of the file to upload, which gets base64 encoded automatically"
        },
        "branch": {
          "type": "string",
          "description": "The branch to upload the file to. Defaults to default branch if not provided."
        }
      },
      "required": ["owner", "repo", "path", "message", "content"],
    }
  },
  open_pull_request: {
    "name": "open_pull_request",
    "description": "Open a pull request in a repository",
    "parameters": {
      "type": "object",
      "properties": {
        "owner": {
          "type": "string",
          "description": "The owner of the repository (username or organization)"
        },
        "repo": {
          "type": "string",
          "description": "The repository to open a pull request in, e.g."
        },
        "title": {
          "type": "string",
          "description": "The title of the pull request"
        },
        "body": {
          "type": "string",
          "description": "The body of the pull request"
        },
        "head": {
          "type": "string",
          "description": "The branch name with your changes (e.g., 'feature/my-feature'). For forks, use 'username:branch'."
        },
        "base": {
          "type": "string",
          "description": "The branch you want to merge into (e.g., 'main')"
        }
      },
      "required": ["owner", "repo", "title", "body", "head", "base"],
    }
  },
  create_branch: {
    "name": "create_branch",
    "description": "Create a new branch in a repository, copying from an existing branch.",
    "parameters": {
      "type": "object",
      "properties": {
        "owner": {
          "type": "string",
          "description": "The owner of the repository (username or organization)."
        },
        "repo": {
          "type": "string",
          "description": "The name of the repository to create the branch in."
        },
        "branchName": {
          "type": "string",
          "description": "The name of the new branch to create."
        },
        "sourceBranch": {
          "type": "string",
          "description": "The branch to copy from (usually 'main')."
        }
      },
      "required": ["owner", "repo", "branchName", "sourceBranch"]
    }
  },
  get_pull_request: {
    "name": "get_pull_request",
    "description": "Get a pull request in a repository",
    "parameters": {
      "type": "object",
      "properties": {
        "owner": {
          "type": "string",
          "description": "The owner of the repository to get a pull request from, e.g."
        },
        "repo": {
          "type": "string",
          "description": "The repository to get a pull request from, e.g."
        },
        "pull_request_number": {
          "type": "number",
          "description": "The number of the pull request to get"
        }
      },
      "required": ["owner", "repo", "pull_request_number"],
    }
  },
  get_repo_issues: {
    "name": "get_repo_issues",
    "description": "Get the issues of a repository",
    "parameters": {
      "type": "object",
      "properties": {
        "repo": {
          "type": "string",
          "description": "The repository to get issues from, e.g."
        }
      },
      "required": ["repo"],
    }
  },
  get_repo_pull_requests: {
    "name": "get_repo_pull_requests",
    "description": "Get the pull requests of a repository. Supply both installationId and repositoryId to include the observed immutable review target for each pull request.",
    "parameters": {
      "type": "object",
      "properties": {
        "installationId": { "type": "string", "pattern": "^[1-9][0-9]{0,19}$", "description": "Selected linked GitHub App installation. Supply with repositoryId." },
        "repositoryId": { "type": "string", "pattern": "^[1-9][0-9]{0,19}$", "description": "Stable GitHub repository database ID. Supply with installationId." },
        "owner": {
          "type": "string",
          "description": "The owner of the repository to get pull requests from, e.g."
        },
        "repo": {
          "type": "string",
          "description": "The repository to get pull requests from, e.g."
        },
        "state": {
          "type": "string",
          "description": "The state of the pull requests to get if requested specifically, e.g., open, closed"
        }
      },
      "required": ["owner", "repo"],
    }
  },
  check_branch_exists: {
    "name": "check_branch_exists",
    "description": "Check if a branch exists in a repository.",
    "parameters": {
      "type": "object",
      "properties": {
        "owner": {
          "type": "string",
          "description": "The owner of the repository (username or organization)."
        },
        "repo": {
          "type": "string",
          "description": "The name of the repository."
        },
        "branch": {
          "type": "string",
          "description": "The name of the branch to check."
        }
      },
      "required": ["owner", "repo", "branch"]
    }
  },
  create_user_repo: {
    "name": "create_user_repo",
    "description": "Create a new private repository for the authenticated user via OAuth.",
    "parameters": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string",
          "description": "The name of the repository to create"
        },
        "description": {
          "type": "string",
          "description": "The description of the repository to create"
        }
      },
      "required": ["name", "description"]
    }
  },
  create_org_repo: {
    "name": "create_org_repo",
    "description": "Create a new private repository in a specified organization using the GitHub App. The repository will always be private.",
    "parameters": {
      "type": "object",
      "properties": {
        "org": {
          "type": "string",
          "description": "The organization name to create the repository in."
        },
        "name": {
          "type": "string",
          "description": "The name of the new repository."
        },
        "description": {
          "type": "string",
          "description": "The description of the new repository."
        }
      },
      "required": ["org", "name", "description"]
    }
  },
  create_pull_request_review_comment: {
    "name": "create_pull_request_review_comment",
    "description": "Create a comment on a pull request about a single line or multi-line change",
    "parameters": {
      "type": "object",
      "properties": {
        "owner": {
          "type": "string",
          "description": "The owner of the repository to create a comment on a pull request, e.g."
        },
        "repo": {
          "type": "string",
          "description": "The repository to create a comment on a pull request, e.g."
        },
        "pull_request_number": {
          "type": "number",
          "description": "The number of the pull request to create a comment on"
        },
        "body": {
          "type": "string",
          "description": "The body of the comment to create"
        },
        "sha": {
          "type": "string",
          "description": "The SHA of the commit needing a comment"
        },
        "path": {
          "type": "string",
          "description": "The path to create a comment on"
        },
        "line": {
          "type": "number",
          "description": "The line in the PR file patch diff changes that the comment applies to. For a multi-line comment, the last line of the range that the comment applies to."
        },
        "startLine": {
          "type": "number",
          "description": "The start line to create a multi-line comment on"
        },
      },
      "required": ["owner", "repo", "pull_request_number", "body", "sha", "path", "line"],
    }
  },
  get_pull_request_files: {
    "name": "get_pull_request_files",
    "description": "Get the changed files of a pull request",
    "parameters": {
      "type": "object",
      "properties": {
        "owner": {
          "type": "string",
          "description": "The owner of the repository to get the changed files of a pull request, e.g."
        },
        "repo": {
          "type": "string",
          "description": "The repository to get the changed files of a pull request, e.g."
        },
        "pull_request_number": {
          "type": "number",
          "description": "The number of the pull request to get the changed files of"
        }
      },
      "required": ["owner", "repo", "pull_request_number"],
    }
  },
  ...pinnedReviewSchemas,
  get_pull_request_file_content: {
    "name": "get_pull_request_file_content",
    "description": "Get the content of a file in a pull request",
    "parameters": {
      "type": "object",
      "properties": {
        "url": {
          "type": "string",
          "description": "The url to the file in the pull request to get the content of, e.g."
        }
      },
      "required": ["url"],
    }
  },
});
