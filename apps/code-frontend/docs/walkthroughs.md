# GAIA Code walkthroughs

These silent recordings use the web workbench with GPT-6.3 Astra selected. The sample projects, agent replies and GitHub activity let you follow the workflow without giving the demo access to a real account.

## [Fix overnight events (1:58)](media/gaia-code-web.mp4)

| Time | What to look for |
| --- | --- |
| 0:00 | Open a project, inspect a pinned task and choose a starting branch in Managed Docker. |
| 0:17 | Describe the bug and answer the agent's question about local time. |
| 0:40 | Review the TypeScript diff and tests across six time zones. |
| 0:50 | Commit, push, open a draft and check the GitHub result before requesting review. |
| 1:12 | Switch to a paired Local Agent and open **Workspace settings** to review the worktree and name the branch. |
| 1:23 | Inspect the working folder and publish the leap-day test in a second draft. |
| 1:50 | Compare the two checkouts in **Linked tasks**. |

Use **Linked tasks** when two existing tasks need a side-by-side review. Each keeps its own files, history and checks. Rerun checks on either task or both. To pass instructions between them, review the handoff before sending it. To start one task across repositories instead, choose the other repositories in workspace settings.

## [Set up repositories and permissions (0:40)](media/gaia-code-setup.mp4)

| Time | What to look for |
| --- | --- |
| 0:00 | Find and import a private repository through the existing GitHub connection. |
| 0:14 | Choose which other repositories the task can use. |
| 0:25 | Switch from Managed Docker to an approved computer. |
| 0:29 | Check the starting revision in **Workspace settings** and limit a read-only task to the selected repository. |

[Start the web client](../README.md#run-locally) · [Approve a repository](../../../docs/docs/using-gaia/gaia-code/overview.md#1-approve-a-repository) · [Connect desktop Chrome](../../local-agent/docs/chrome.md)
