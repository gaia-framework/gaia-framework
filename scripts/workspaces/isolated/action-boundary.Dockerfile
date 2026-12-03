ARG EXECUTOR_BASE
FROM ${EXECUTOR_BASE}
# Qualification adds only the new opt-in modules to an independently pinned base.
# Existing runtime files and the default executor image are never replaced.
COPY isolated /app/apps/workspace-executor/dist/isolated
COPY runtime/CommandJournal.js /app/apps/workspace-executor/dist/runtime/CommandJournal.js
COPY runtime/CommandJournal.test.js /app/apps/workspace-executor/dist/runtime/CommandJournal.test.js
USER node
# Preserve the base image's legacy entrypoint; each isolated role selects its command.
