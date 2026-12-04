# Kit Rerun

**Re-run a recurring project in one approved step, from Jira.**

Many teams run the same project shape again and again: a store opening, a client onboarding, a product launch, a quarterly audit. The plan lives in a template Jira epic, and the runbook lives in a Confluence page tree whose pages point at the template's work items through Jira macros, issue tables, links and smart cards.

Doing a run by hand takes three separate jobs, and each one leaves room for mistakes:
1. Clone the epic and its children. Every due date has to be shifted by hand.
2. Copy the page tree.
3. Fix every Jira reference inside the copied pages. Anything missed still points at the template's tasks, so the team ends up working from the wrong list.

Kit Rerun does all three as one previewed, approved run. It finishes with a **leak check**: it reads every new page back and counts any reference that still points at the template.

Built on Atlassian Forge. Jira is required; Confluence is optional but needed for runbooks. No data leaves Atlassian, so the app is eligible for Runs on Atlassian.

---

## What a run does

Open any epic and choose **••• → Run kit**.

1. **Form.** Fill in four things:
   - an **instance name**, for example "Store 212";
   - values for the `{{VARIABLES}}` the kit uses (detected automatically);
   - a **new anchor date** for the epic;
   - whether gaps between dates are kept in **working days** (weekends skipped) or **calendar days**.
2. **Preview.** Nothing is written yet. The preview shows:
   - **Items:** every work item with its new summary and its date moved old → new. Template dates that fall on a weekend, or new dates that land in the past, are flagged.
   - **Pages:** every runbook page and the title it will get.
   - **References:** every Jira reference found in the runbook, and what will happen to it:
     - *rewrite*: it points at an item in the kit;
     - *kept*: it points at an issue outside the kit;
     - *not rewritten*: it sits inside a code block;
     - *flagged*: it's in JQL that is unsafe to change, such as a range comparison or a free-text search.
   - Approval is blocked when something would fail: missing create permission in the target project, an instance name whose pages already exist, or an empty anchor date.
3. **Approve and run.** The run works in short, resumable steps with live progress:
   - creates the work items level by level (epic, then children, then sub-tasks);
   - recreates links between items in the kit;
   - rewrites descriptions that mention kit items;
   - copies the Confluence page tree;
   - rewrites every page;
   - runs the leak check.

   You can close the dialog at any time. Opening Run kit on the template again resumes the run.
4. **Result.**
   - Links to the new epic and the new runbook.
   - The leak check: references to template items that remain, references outside the kit that were kept, and mentions left as written inside code blocks.
   - Notes on anything that needed a fallback.

Every run is recorded:
- the new work items carry the label `kitrerun-<run id>`;
- each rewritten page version says how many references Kit Rerun updated;
- the new epic gets a summary comment;
- the admin page lists the run history.

### What gets rewritten in the runbook

| Reference in a page | Example | Handled |
|---|---|---|
| Jira issue macro | single-issue macro for `KIT-2` | key rewritten, including the form the editor creates when you paste a link |
| Jira issues table (JQL) | `parent = KIT-1 ORDER BY duedate` | whole issue-key tokens rewritten, including inside functions such as `linkedIssues("KIT-3")` |
| Links | `https://<site>/browse/KIT-6`, `/issues/?jql=…` | rewritten when the link points at this site |
| Smart links | inline, block and embed cards | rewritten |
| Plain text | "see KIT-8" | rewritten |
| Variables | `{{STORE}}`, `{{CITY}}` in text and titles | filled; any variable without a value is listed |
| Issues outside the kit | `OPS-12` | kept |
| Code blocks | anything inside a code macro | never changed; listed |
| JQL ranges and text searches | `issuekey > KIT-1`, `summary ~ "KIT-3"` | never changed; flagged |

### What gets copied to the new work items
- Summary, with variables filled in.
- Work type, matched by name in the target project.
- Parent, due date, and the start date if the site has a Start date field.
- Priority and labels.
- Components, matched by name.
- Assignee, which can be switched off.
- Description, with variables and kit references rewritten.

If Jira rejects an optional field, for example an assignee who can't be assigned in the target project, the item is still created without it and the result says so.

Comments, attachments on work items, sprints and other custom fields are not copied. Confluence copies page attachments and labels but not page restrictions: the new pages inherit permissions from the page they are copied under.

---

## Try it

See **[docs/JUDGE_QUICKSTART.md](docs/JUDGE_QUICKSTART.md)** for a 5-minute walkthrough on a fresh site. It installs the app, loads a ready-made sample kit and runs it.

**Requirements:**
- An Atlassian Cloud site with Jira and Confluence.
- A site admin to install the app.
- A project with Epic and Task work types.

---

## How it works

```mermaid
flowchart LR
  subgraph Jira
    A[Run kit dialog<br/>UI Kit] -->|preview / approve / step| R[Resolver]
    ADM[Admin page] --> R
  end
  R --> S[Snapshot<br/>read template as the user]
  S --> P[Planner<br/>pure, unit-tested]
  R --> X[Runner<br/>one bounded step per call]
  X -->|requestJira as user| J[(Jira)]
  X -->|requestConfluence as user| C[(Confluence)]
  X <--> K[(Forge storage<br/>runs, plans, locks)]
```

### Execution model
- **The run is driven by the dialog.** Each call to `step` does one bounded unit of work and returns progress:
  - one bulk create of up to 50 items;
  - a batch of links;
  - one poll of the Confluence copy task;
  - two page rewrites, or five pages of leak check.

  This stays well inside Forge's function time limits.
- **Everything runs as the person who approved the run.** Jira and Confluence permissions apply exactly as they do in the product UI.
- **Approval re-reads the template.** If anything changed since the preview, the run is refused and the user is asked to review again.
- **One active run per template.**

### Recovering from failures
- **Bulk create:** each bulk create is recorded before it is sent. If the response is lost, the next step finds what was already created through the run label and only creates what is missing.
- **Page copy:** a started page tree copy is adopted, never repeated.
- **Edit conflicts:** a page edited by someone else during the rewrite is fetched and rewritten again once.
- **Errors:** they are kept in the run record. Rate-limit and server errors are retried on the next step.

### The rewriting engine (`app/src/core/`)
- **`storage.js`**: a token-based rewriter for Confluence storage format. It never runs a whole-document regex, so every byte outside a rewritten span is preserved. The leak check runs the same code in scan mode, so what is reported and what is rewritten can never disagree.
- **`jql.js`**: a loss-less JQL lexer. It replaces only whole issue-key tokens and flags anything ambiguous.
- **`adf.js`**: the same rules for Jira descriptions in Atlassian Document Format.
- **`dates.js`**: re-dating on integer day numbers, so results never depend on the server's timezone. Working-day mode keeps the number of working days between each date and the anchor.
- **`plan.js`**: builds the full preview from a snapshot of the template, plus a stable plan id used at approval.
- **`run-state.js`**: an explicit phase machine. Illegal transitions throw.

### Tests
```bash
cd app
npm install
npm test           # unit, property and runner tests
npm run test:tz    # the same suite under Asia/Kolkata and UTC
```
- **Golden tests:** run against page bodies captured from a live Confluence site, with the host anonymised.
- **Property tests** (fast-check):
  - any rewritten page scans clean;
  - keys outside the kit are never changed;
  - the JQL lexer round-trips any input;
  - working-day arithmetic is invertible and order-preserving.
- **Runner tests:** whole runs against an in-memory Jira and Confluence, with injected failures (lost responses, rejected fields, unreadable pages, changed templates).

---

## Repository layout

| Path | Contents |
|---|---|
| `app/manifest.yml` | Forge manifest: `jira:issueAction` (Run kit), `jira:adminPage`, an hourly cleanup trigger, Jira required and Confluence optional |
| `app/src/core/` | Pure engine: dates, JQL, storage-format and ADF rewriting, planner, run state |
| `app/src/services/` | Jira and Confluence clients (as the user) and Forge storage |
| `app/src/runner/` | Template snapshot, resumable runner, sample kit loader |
| `app/src/frontend/` | UI Kit screens: Run kit dialog and admin page |
| `app/test/` | Unit, property, golden and runner tests |
| `spikes/cross-product-copy/` | Day-1 feasibility spike that proved the cross-product copy-and-rewrite on a live site ([findings](spikes/cross-product-copy/FINDINGS.md)) |

## Developing

```bash
cd app
npm install
npx forge register                       # once, creates your own app id
npx forge deploy -e development
npx forge install --site <your-site>.atlassian.net --product jira -e development
npx forge install --site <your-site>.atlassian.net --product confluence -e development
```

## Privacy
Kit Rerun makes no calls outside Atlassian and keeps no account ids after a run. A run's plan includes the template's assignees, so it is deleted when the run finishes. Plans of runs left unfinished are removed by an hourly trigger after 12 hours. See [PRIVACY.md](PRIVACY.md).

## Limits
- Up to 500 work items and 50 runbook pages per run.
- Up to 3 levels below the epic.
- Copied page titles must be unique in the destination space. The preview checks this before anything is written.
