# Code Review Evaluation

This non-published lab measures source-grounded review behavior against synthetic, human-labeled diffs. It covers correctness, authorization, compatibility, resource handling, runtime architecture boundaries, grouped and standalone test gaps, changed repository policy, clean changes, and prompt-injection text. The deterministic suite validates corpus and citation safety without an API key. The live suite invokes the production review agent with the same bundled Markdown prompts used in production and applies deterministic expectations.

~~~powershell
yarn workspace @gaia-framework/backend-core test:code-review-eval
yarn workspace @gaia-framework/backend-core eval:code-review --runs 1
yarn workspace @gaia-framework/backend-core eval:code-review --runs 3
yarn workspace @gaia-framework/backend-core eval:code-review --model azure/gpt-5.6-sol --runs 3
~~~

Live evaluation reads the ignored backend environment file, runs sequentially, never logs API keys or prompts, and is intentionally excluded from ordinary CI. It accepts an `openai/...` model through `OPENAI_API_KEY` or an `azure/...` model through the Foundry project endpoint and API key used by GAIA's Azure Responses adapter. Estimate cost before execution and stop before the project-wide $50 acceptance cap. Passing synthetic cases does not replace private-repository publication, recovery, fork, or large-PR acceptance.
