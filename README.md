# Kit Rerun

Re-run a recurring project in one approved step. Kit Rerun clones a template Jira epic (with its child work items) together with its linked Confluence page tree, re-dates everything from a new anchor date, fills in variables, and rewrites every Jira reference inside the copied pages so they point at the new work items instead of the template.

Built on Atlassian Forge for Jira and Confluence.

> **Status:** in active development for Codegeist 2026. Installation instructions, a judge quick-start and a full feature description will be added here as the app is built.

## Repository layout

| Path | Contents |
|---|---|
| `spikes/cross-product-copy/` | Day-1 feasibility spike: a throwaway Forge app proving that a Jira-installed app can copy a Confluence page tree and rewrite Jira references that still render. See its `FINDINGS.md`. |
