# Kit Rerun privacy policy

_Last updated: 4 December 2026_

Kit Rerun is a Forge app for Jira and Confluence. It copies a template epic, its work items and its linked Confluence runbook into a new instance. This policy covers what the app reads, what it keeps, and for how long.

## Where data goes
Kit Rerun runs entirely on Atlassian's Forge platform. It makes **no calls outside Atlassian**: the manifest declares no external hosts, and the app is eligible for Atlassian's "Runs on Atlassian" programme. The developer has no server and receives none of your data.

## What the app reads
When you use **Run kit**, the app reads data **as you**, with your own Jira and Confluence permissions:
- the template epic and its child work items (summaries, descriptions, dates, links, labels, components and assignees);
- the Confluence page tree linked to the epic.

It writes new work items and pages to your site only after you approve the preview.

## What the app stores, and for how long
Stored data stays in Forge storage on your Atlassian site. It is not shared with the developer.

| Data | Contains | Kept |
|---|---|---|
| Run plan | Template contents, including assignee account ids | Deleted when the run finishes. Runs left unfinished are deleted after 12 hours. |
| Run record | Run id, template and new work-item keys, instance name, dates, progress and counts | Until the app is uninstalled |
| Run history | The last 50 runs: id, keys, instance name, status, leak-check count | Until the app is uninstalled |
| Run lock | Run id and an expiry time | 30 minutes |

Kit Rerun does **not** keep Atlassian account ids, names or email addresses after a run. The app's error logs record request status codes and error messages. Like all Forge logs, Atlassian keeps them under its own retention rules.

## Removing data
When Kit Rerun is uninstalled, Atlassian deletes its Forge storage under the Forge platform's data retention rules. Work items and pages it created belong to your site. They carry the label `kitrerun-<run id>`, so they are easy to find and remove.

## Contact
Questions or requests: open an issue at <https://github.com/TusharTechs/kit-rerun/issues>.
