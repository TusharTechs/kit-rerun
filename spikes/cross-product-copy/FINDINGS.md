# Cross-product feasibility spike: findings

**Question:** can one Forge app installed in Jira also copy and edit Confluence pages? Specifically: copy a page tree, rewrite the Jira issue references inside the copies, and have those references still render.

**Test setup:**
- Run on 2026-11-29/30 against a Forge-provisioned development site.
- The app (`manifest.yml`) declares **Jira as the required product and Confluence as optional**.
- Tests ran in two ways:
  - **As the app:** through a token-guarded web trigger (`src/index.js`, `triggerHandler`).
  - **As the signed-in user:** through a `jira:issueAction` dialog (`src/frontend/index.jsx`).
- Raw API captures were kept locally and are not committed, because they contain site and account identifiers.

## Results

| # | Check | Result |
|---|---|---|
| 1 | Call Confluence before the app is installed there | `403 "The app is not installed on this instance"`. The CLI itself prompts for a second `forge install --product confluence`. |
| 2 | After the second install, read Confluence from the Jira-side code | `200`, as app and as user |
| 3 | Create a 5-page Confluence tree (v2 `POST /wiki/api/v2/pages`) | `200` for every page |
| 4 | Create an epic, then 14 children with `parent`, then 2 subtasks | Children created in **one** `POST /rest/api/3/issue/bulk` call (`201`, 6.6 s) |
| 5 | Copy the page tree (`POST /wiki/rest/api/content/{id}/pagehierarchy/copy`, then poll the long task) | `202`, then `successful: true` in about 1.3 s. 5 of 5 pages copied, titles renamed by search/replace |
| 6 | Rewrite Jira keys in the copied page's storage format and `PUT` it (version + 1) | `200`. 0 template keys left; a reference to an issue outside the kit was left untouched |
| 7 | Rendered view after the rewrite | Single-issue macro, JQL table and smart link all resolve to the **new** issues; `{{STORE}}`/`{{CITY}}` placeholders filled |
| 8 | Edit and publish the page once in the Confluence editor, then re-read it | All rewritten keys survive, and still 0 template keys |
| 9 | Copy run as the signed-in user | Succeeds; the new pages are authored by the user, not the app |

## Implications for the build
- **One multi-product app works.** No second app, external service or egress is needed.
- **The rewriter must handle several reference forms:**
  - `jira` macro `key` parameters;
  - `jqlQuery` parameters, with entity-escaped quotes;
  - `/browse/KEY` links and inline/block smart links;
  - the `serverId` form of the `jira` macro, which the editor produces when it converts a pasted link;
  - plain text and **page titles**.
- **Copied titles must be unique within a space.** A second copy with the same title prefix is rejected with `400 "The copied content tree has conflicting titles"`, so runs must pre-check for collisions.
- **`GET /wiki/api/v2/pages/{id}/descendants` returned `401`** with this scope set. Walking the tree with `/children` works.
- **Install order:** the app is installed in Jira first, and Confluence is connected afterwards.

## Running the spike
1. Run `npm install`.
2. Run `forge register`, then `forge deploy` and `forge install` for Jira, then again for Confluence.
3. Set an encrypted `SPIKE_TOKEN` variable, create a web trigger URL, and call `./t.sh <step>`.
   - Steps: `reach`, `seed`, `copy`, `poll`, `capture`, `rewrite`, `view`, `find`, `bulkcap`.
