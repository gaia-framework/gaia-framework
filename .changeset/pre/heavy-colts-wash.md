---
"@gaia-framework/backend-core": major
---

Configure each approved code-review workflow with its full commit-pinned `ref`. In custom `codeReview.oidc` configuration, replace the singular workflow settings with `approvedWorkflows: [{ ref }]` and remove each entry's separate `sha` property. In the stock config, set `CODE_REVIEW_APPROVED_WORKFLOW_REF` and optionally `CODE_REVIEW_ADDITIONAL_APPROVED_WORKFLOW_REF`. GAIA derives the approved commit from each ref and verifies it against GitHub's signed workflow claims.
