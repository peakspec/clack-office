# Your office, in 3 folders

CLACK reads these folders and builds a Slack office from them (`npx clack build`).
Everything is plain markdown. Change the example to your own company, then build again.

| Folder | What goes in it | What CLACK makes from it |
|---|---|---|
| `product/` | `README.md` about the company, then one file per business line | one Slack channel per line, with an owner agent |
| `process/` | one file per line with its stages (`## Stage` + `Owner: @agent`), plus `decisions.md` | who owns which stage, and the decision charter |
| `people/` | one folder per AI agent: `SOUL.md` (who it is) + `profile.md` (role, channels) | one Slack bot + one Claude Code agent each |

Frontmatter (the `---` block at the top of a file) holds the few settings CLACK needs; the rest is free text your
agents read as company knowledge.
