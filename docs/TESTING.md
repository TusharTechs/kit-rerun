# Testing

## Automated (`cd app && npm run test:tz`)
80 tests, run under both `Asia/Kolkata` and `UTC`.

| Suite | What it covers |
|---|---|
| `dates.test.js` | ISO ↔ day numbers. Working days with custom weekends. Re-dating in calendar and working-day modes. Property tests: inverse arithmetic, working-day output, order preservation, exact calendar differences |
| `jql.test.js` | Loss-less lexing of arbitrary strings. Rewriting bare and quoted keys and keys inside functions. Case-insensitive matching. External keys kept. Ranges and text searches flagged. Idempotence |
| `storage.test.js` | Golden tests on page bodies captured from a live site (a copied runbook, and the same page after a Confluence editor save). Every reference shape. Byte-for-byte preservation when nothing changes. Variable escaping. Property tests: rewrite → scan finds no leaks; keys outside the kit are never changed |
| `plan.test.js` | Preview contents: items, dates, titles, references, warnings and errors. Restricted pages. Undeclared variables. Plan id stability. ADF descriptions. The run state machine |
| `store.test.js` | Plans of unfinished runs are deleted after 12 hours and the run marked abandoned; finished runs are left alone; every chunk of a large plan is removed |
| `runner.test.js` | Whole runs against an in-memory Jira and Confluence (`test/helpers/fake-site.js`), including injected failures: a lost bulk-create response, a lost copy response, rejected fields, unreadable pages, a changed template, a concurrent run, and an existing instance |

## Live checks on a Forge demo site (2026-12-04)
Run in a real browser, against the development build, on a provisioned Forge demo site.

| Check | Result |
|---|---|
| Admin page shows the connection status | "Connected to Jira and Confluence" |
| Load sample kit into a software project and a space | Epic, 14 tasks, 2 sub-tasks, a link and a 5-page runbook created |
| Run kit on the sample (Store 212) | 17 work items created, 5 pages copied, references rewritten, **leak check 0** |
| Open the new runbook in Confluence | JQL table, macros and links show the new work items; variables filled ("Opening store 212 in Pune") |
| Same template, same instance name again | Blocked in the preview: page already exists |
| New instance (Store 305), close the dialog mid-run, reopen | Run resumed and finished; leak check 0; 1 reference outside the kit kept |
| Run kit on a seeded epic not made by the sample loader (14 items, linked 4-page requirements runbook) | 14 work items created, 4 pages copied, **leak check 0**; titles prefixed with the instance name |

## Feasibility spike (2026-11-29/30)
Before the build, a throwaway app proved the riskiest premise on a live site: a Jira-installed app copying a Confluence page tree and rewriting references that keep rendering after a browser edit. See [spikes/cross-product-copy/FINDINGS.md](../spikes/cross-product-copy/FINDINGS.md).

## Not yet covered
- An install through a sharing link on a second site.
- A page restricted for a second real user. This is covered only by the mocked runner test.
