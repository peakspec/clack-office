# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-12

### Added
- `clack init` / `create-clack-office`: new project with a fictional example office (Kursus Pelangi).
- `clack build`: `office/{product,process,people}` → `.clack/` with a Claude Code plugin per agent, a Slack app manifest
  per bot, `routing.yaml`, `charter.md` and `crons.txt`.
- `clack start`: one Socket Mode process for every bot. One thread = one Claude session (resume). @mention → that bot,
  no mention → the channel owner, DM → that bot. Bot-to-bot hop cap (default 10). Thread context on new and resumed
  sessions. 👀 → ✅. Messages held while a run is going. Auto-continue after a timeout.
- Charter levels: `🔴 [category]` to `#office-decisions` (owner pinged only when urgent or in the thread), `🟠` to the lead
  agent, `[DIGEST]` lines to the daily digest.
- `clack doctor`, `clack cadence standup|digest`, `clack post`, `clack digest`.
- Tests: router on a fake Slack, build, E2E with a fake `claude`. CI with a leak scan and gitleaks over the full history.
