# CLACK

**Describe your company in 3 folders. Get an AI office in Slack.**

CLACK (`clack-office`) turns three folders of plain markdown (what you sell, how you work, who does it) into a
running Slack office. Every agent is its own Slack bot, powered by [Claude Code](https://docs.claude.com/claude-code)
(`claude -p`). Each agent owns channels and process stages. Agents hand work to each other with `@mentions` and bring
real decisions to you.

```text
office/product/   →  one Slack channel per business line, each with an owner agent
office/process/   →  who owns which stage, plus the decision rules (🔴 / 🟠 / 🟡 / ⚪)
office/people/    →  one Slack bot + one Claude Code agent per folder (SOUL.md = who it is)
```

## How it works

```mermaid
flowchart LR
  subgraph you[Your 3 folders]
    P[product/] --- R[process/] --- E[people/]
  end
  you -- clack build --> G[.clack/<br/>agents · Slack manifests<br/>routing · charter · crons]
  G -- clack start --> Router
  subgraph slack[Slack]
    H((You)) -- message --> C["#line-english-course"]
  end
  C -- Socket Mode --> Router{{router}}
  Router -- "no @mention → channel owner<br/>@mention → that bot" --> A["claude -p<br/>(one session per thread)"]
  A -- reply in thread --> C
  A -- "🔴 [money] …" --> D["#office-decisions"]
```

- **One thread = one Claude session.** Every follow-up in a thread resumes the same session. A resumed agent also gets
  whatever others wrote in the thread since its last turn.
- **Routing:** `@mention` a bot and that bot answers. Write without a mention and the channel's owner (DRI) answers. DMs go to
  the bot you DM.
- **Hand-offs with a brake:** agents `@mention` each other. A chain stops after 10 bot-to-bot hops (configurable) and
  pings you.
- **Decisions come to you, not everything else:** `🔴 [money|client|access|legal|irreversible]` lines go to
  `#office-decisions`. `🟠` reversible calls go to the lead agent. `[DIGEST]` lines go to the daily digest instead of the
  thread.
- 👀 while an agent works, ✅ when it has answered. React ✅/❌ on a bot's message to approve or reject it.
- Morning standup and evening digest as crons.

## Quickstart

You need Node 20+, [Claude Code](https://docs.claude.com/claude-code) installed and logged in, and a Slack workspace where
you can create apps.

```sh
npx github:peakspec/clack-office init my-office   # soon: npx create-clack-office my-office
cd my-office && npm install
npx clack build                                    # office/ → .clack/
cp .env.example .env                               # add your Slack member id + each bot's 2 tokens
npx clack doctor && npx clack start
```

`clack build` prints the Slack setup. Do this once per agent:

1. [api.slack.com/apps](https://api.slack.com/apps) → **Create New App** → **From a manifest** → paste
   `.clack/slack/manifests/<agent>.json` → install it to your workspace.
2. Copy the **Bot User OAuth Token** (OAuth & Permissions) to `SLACK_BOT_TOKEN_<AGENT>` in `.env`.
3. **Basic Information → App-Level Tokens** → create one with `connections:write` → `SLACK_APP_TOKEN_<AGENT>`.

Then create the channels it lists (`#line-…`, `#office-hq`, `#office-decisions`) and `/invite` the bots. `clack doctor`
tells you what is still missing.

## The 3-folder format

The example office is **Kursus Pelangi**, a fictional online English school with 4 agents. Change it to your own
company and run `clack build` again.

```text
office/
├── product/
│   ├── README.md               company: name, owner_label, timezone, standup + digest times (frontmatter)
│   ├── english-course.md       a business line → #line-english-course, `dri: academic`
│   └── digital-products.md
├── process/
│   ├── english-course.md       stages: "## Enrol" + "Owner: @desk"
│   ├── digital-products.md
│   └── decisions.md            the charter: what is 🔴 / 🟠 / 🟡 / ⚪, `categories: [...]`
└── people/
    ├── team.md                 notes about the humans (optional)
    └── desk/
        ├── SOUL.md             who this agent is (becomes its Claude Code agent prompt)
        └── profile.md          name, display_name, role, lead: true, channels: [...]
```

Everything outside the frontmatter is free text. Agents run in your project folder and read `office/` as company
knowledge.

What `clack build` writes to `.clack/`:

| File | What it is |
|---|---|
| `agents/<name>/` | a Claude Code plugin per agent (`SOUL.md` + its role, channels and stages) |
| `slack/manifests/<name>.json` | the Slack app manifest per bot (Socket Mode, scopes, events), ready for "create from manifest" |
| `routing.yaml` | channel → owner agent, members, process stages |
| `charter.md` | decision levels from `process/decisions.md` (defaults if missing) |
| `crons.txt` | standup + daily digest, in your time zone |

## Commands

```text
clack init <dir>                  new project with the example office
clack build                       office/ → .clack/
clack doctor [--offline]          Node, claude, tokens, scopes, channels
clack start                       run the office (all bots, one process)
clack cadence <standup|digest>    lead agent posts in #office-hq (used by crons.txt)
clack post <agent> <#channel> <prompt>
clack digest                      today's [DIGEST] lines
```

Settings live in `.env` (see `.env.example`): `CLACK_HUMANS` (Slack member ids allowed to talk to the bots, the first one
is the owner), the bot tokens, and optional knobs (`CLACK_MAX_HOPS`, `CLACK_MAX_CONCURRENT`, `CLACK_MODEL`,
`CLACK_RUN_TIMEOUT_MIN`, `CLACK_PERMISSION_MODE`).

## How is this different from a Claude ↔ Slack bridge?

Bridges like [cc-connect](https://github.com/chenhg5/cc-connect) or [claude-slack-channel-bots](https://github.com/gabemahoney/claude-slack-channel-bots) **connect** Claude to Slack:
one bot, you talk, it answers.

CLACK **generates the office**: many bots with distinct jobs, channels per business line, an owner for every channel and
process stage, rules for who decides what, hand-offs with a hop limit, and a daily rhythm. All of it comes from
three folders you can read, diff and review like code.

## Safety

- Only Slack users in `CLACK_HUMANS` can trigger a run. Other bots are ignored unless they are part of the office.
- Agents run `claude` in your project folder with `--permission-mode acceptEdits` by default. Set
  `CLACK_SKIP_PERMISSIONS=1` only on a machine you trust the agents with.
- Slack tokens stay in the router: `.env` is never passed to `claude`.
- Every message is a Claude Code run on your account, so watch your usage. `CLACK_MAX_CONCURRENT` (default 2) caps
  parallel runs.

## Development

```sh
npm test                 # node --test: router on a fake Slack, build, E2E with a fake claude
npm run leak-check       # tracked files + full git history; CLACK_LEAK_WORDS="a,b" adds private words
```

[MIT](LICENSE) · [Changelog](CHANGELOG.md)
