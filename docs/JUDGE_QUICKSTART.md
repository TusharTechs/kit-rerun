# Kit Rerun: 5-minute quick-start

You need an Atlassian Cloud site with **Jira and Confluence**, and to be a **site admin**. The Forge demo sites used for judging qualify.

## 1. Install (about 1 min)
1. Open the installation link: **`<installation link — added at submission>`** and click **Get app**.
2. In the install dialog:
   - **Select a site** to install on.
   - Under *Select any additional Atlassian apps that you would like to connect this app to*, **tick Confluence**. Kit Rerun is one app: Jira is the main product and Confluence is connected in the same step.
3. Click **Install**. Jira and then Confluence each show "Installation successful" (about 40 seconds).

If Confluence was left unticked, the admin page in step 2 says "Not connected to Confluence yet". Open the installation link again, choose the same site, tick Confluence and install.

## 2. Load the sample kit (about 1 min)
1. Go to **Jira → Settings (⚙) → Apps** and choose **Kit Rerun** in the left menu.
   - The page should say **"Connected to Jira and Confluence"**.
2. Under **Load the sample kit**:
   - Pick any **software or business project** that has Epic and Task work types.
   - Pick any **Confluence space**.
3. Click **Create sample kit**. It creates:
   - **KIT: Store opening**, an epic with 14 dated tasks (one deliberately due on a Saturday), 2 sub-tasks and a dependency link;
   - **KIT: Store {{STORE}} opening runbook**, a 5-page Confluence runbook that references those tasks in every supported way: Jira macros, a JQL table, JQL with a function, links, inline and block smart cards, plain text, a code block, and one issue that is *not* part of the kit.

   Everything it creates is labelled `kitrerun-sample`.

## 3. Run the kit (about 2 min)
1. Open the template epic: the success message names it. Choose **••• → Run kit**.
2. Fill in the form:
   - **Instance name:** `Store 212`
   - **{{STORE}}:** `212`, **{{CITY}}:** `Pune`
   - **New due date:** any date, for example a month after the one shown
3. Click **Preview changes** and look through the three tabs:
   - **Items:** old → new dates. The Saturday task is flagged as moved to a working day.
   - **Pages:** the new titles.
   - **References:** what will be rewritten, what is kept (the issue outside the kit), and what is left alone (the code block).

   Nothing has been written yet.
4. Click **Approve and run**. Progress is shown per phase. Closing the dialog is safe: reopening Run kit resumes the run.

## 4. Check the result (about 1 min)
- The result reads **"Store 212 is ready"**, with a **leak check of 0 references to template items**.
- **Open new runbook.** Every Jira macro, table, link and smart card now shows the **new** work items, and the text reads "Opening store 212 in Pune".
- **Open new epic.** The dates have moved with the anchor, and a comment summarises the run.

## 5. Try it on your own data
Run kit works on **any epic**, not only the sample.
- **An epic with a linked Confluence page** ("Link Confluence page") gets its runbook copied and rewritten too.
- **An epic without a linked page** gets its work items re-run with new dates ("items only").
- **Titles without "KIT"** get the instance name added in front, for example "Release 2.1: Mobile App Authentication".

## Things to try
| Try | Expected |
|---|---|
| Run the same template again with the **same** instance name | Blocked in the preview: the pages already exist |
| Close the dialog during a run and reopen Run kit | The run resumes where it was |
| Edit a date in the template between preview and approve | Approval is refused: "The kit changed since you previewed it" |
| Admin page → Run history | Every run with its status and leak check |
