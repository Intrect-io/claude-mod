<div align="center">

# claude-mod

**Mods for Claude Code.**<br>
Your rules enforced at the tool call, a model and effort picked for every turn,<br>
and whole repositories built, shipped and deployed while nobody watches.

[![CI](https://github.com/Intrect-io/claude-mod/actions/workflows/ci.yml/badge.svg)](https://github.com/Intrect-io/claude-mod/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
![mods](https://img.shields.io/badge/mods-4-blue)
![tests](https://img.shields.io/badge/tests-deterministic%20%2B%20live%20evals-8A2BE2)

[The mods](#the-mods) · [How they fit](#how-they-fit) · [Install](#install) · [Develop](#develop)

</div>

---

A mod is a Claude Code plugin with a hooks module: TypeScript that sits between the model and the engine, and can refuse a tool call, rewrite a prompt, pick the model, draw a pane, or drive the session by itself. This repository is a marketplace of four of them, served from GitHub or from a local clone.

## The mods

| | mod | version | in one line |
| :-: | --- | --- | --- |
| 🛡️ | **[harness](harness/)** | ![harness](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FIntrect-io%2Fclaude-mod%2Fmain%2Fharness%2F.claude-plugin%2Fplugin.json&query=%24.version&label=&color=informational) | The user's Claude rules, enforced at the tool call instead of hoped for in a prompt |
| 🤖 | **[auto-claude](auto-claude/)** | ![auto-claude](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FIntrect-io%2Fclaude-mod%2Fmain%2Fauto-claude%2F.claude-plugin%2Fplugin.json&query=%24.version&label=&color=informational) | An unattended run of a repository, through to what it built being live |
| 🎚️ | **[model-tier](model-tier/)** | ![model-tier](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FIntrect-io%2Fclaude-mod%2Fmain%2Fmodel-tier%2F.claude-plugin%2Fplugin.json&query=%24.version&label=&color=informational) | Each turn routed to fable, opus, sonnet or haiku, and to a reasoning effort, by what the task needs |
| 🧱 | **[refactor](refactor/)** | ![refactor](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FIntrect-io%2Fclaude-mod%2Fmain%2Frefactor%2F.claude-plugin%2Fplugin.json&query=%24.version&label=&color=informational) | The architecture a repository declares, enforced where Claude edits |

The version badges read each mod's `plugin.json` on `main`, so this table never goes stale.

### 🛡️ harness

The rules in `~/.claude/CLAUDE.md`, enforced at the tool call. A check that is deterministic and unambiguous **refuses**; a heuristic one only adds a **note**, and is promoted once its false positives have been measured.

- **guards** refuse or rewrite a single tool call: git, worktree location, delete, venv, port, Linear, memory and order guards.
- **ship-gate** holds a release until the open PRs were listed and CodeQL ran, and a merge's Linear issues until they are moved to Done.
- **report-lint** reads the final message of a turn and nudges once when it breaks the reporting rules (no `[SELF-AUDIT]` after a code change, a trailing plain-text question, an English-only line).
- **`report_problem`** (0.8.0) is a tool the model calls when a long or unattended turn meets a problem it cannot fix itself, such as a missing file, a broken credential or a tool that exits 0 without doing its work. It records the problem in `~/.claude/harness-problems.jsonl` and shows a toast, and the work goes on; `/harness status` shows the last three.
- **Session tooling and workflow automation:** `/commit` preflight, `/repo-size`, `/repo-status`, `/slim`, and the heartbeat loop.

```
/harness status                                   # what is on, and the problems reported
/harness on|off guards|ship-gate|report-lint|repo-size
/harness heartbeat start [5m] | stop | status
```

### 🤖 auto-claude

Give it an aim in one line, or none at all. Claude plans the long-term end state, its milestones and how the repository deploys. Then the run goes by itself:

```
plan ──▶ build each milestone in its own worktree ──▶ judge it (its check, an evaluator, a diff judge)
  ▲                                                        │
  └── replan until the final check passes ◀── deploy and smoke-check ◀── ship (push, PR, CI, merge)
```

- A watchdog repairs or routes around stalls, and a line can wait on a training run or a cache build without ending the run.
- Protected paths, credentials, payments and irreversible steps wait for a person.
- `--always-on` stands by after the final check and wakes for new work from Linear, the live smoke check, the default branch's CI and labelled GitHub issues.

```
/auto-claude start [aim]      # plan, build, ship, deploy; --always-on to stand by afterwards
/auto-claude graph            # the run as a graph, in a pane beside the chat
/auto-claude status | stats | stop | resume | standby
/auto-claude approve [pr]     # land a PR held for protected files (the person's word)
/auto-claude check            # let the run ask you what is yours to decide (/auto-claude-check in the middle of a turn)
```

What each version added is in [auto-claude/README.md](auto-claude/README.md#history-at-a-glance).

### 🎚️ model-tier

A cheap classifier labels each prompt and routes the turn to **haiku**, **sonnet** or **opus**, with a reasoning effort to match. **fable** is reached by `/tier fable`, or by the classifier when `maxAutoTier` allows it; **mythos** by `/tier mythos`. While fable or mythos is out of quota, its requests go to the tier below. The model can correct the pick itself with the `set_tier` tool.

```
/tier                          # the current tier
/tier mythos|fable|opus|sonnet|haiku  # pin one; /tier auto releases it
/tier effort low|medium|high|xhigh|max   # pin the effort; /tier effort auto releases it
/tier stats [days]             # where the turns went
```

### 🧱 refactor

Opt-in per repository: `.claude/architecture.json` declares layers, their direction and forbidden imports, and an edit that breaks them is refused at Edit/Write. Code smells get a note naming the [refactoring.guru](https://refactoring.guru/refactoring) technique to apply.

```
/arch audit      # layer violations, import cycles, the worst files by smell
/arch init       # a draft architecture.json from the directory names, printed, not written
/arch fix [path] # hand the worst file (or path) to Claude to refactor, behaviour kept
```

## How they fit

```mermaid
flowchart LR
    P([prompt]) --> MT["🎚️ model-tier<br/>model + effort for the turn"]
    MT --> C((Claude))
    C -- "tool call" --> H["🛡️ harness<br/>guards · ship gate"]
    C -- "Edit / Write" --> R["🧱 refactor<br/>architecture rules"]
    H --> W[("repository<br/>git · shell")]
    R --> W
    C -- "final report" --> L["🛡️ harness<br/>report lint"]
    AC["🤖 auto-claude<br/>plan → build → judge → ship → deploy"] -. "drives the session" .-> P
    AC -. "agent sessions" .-> LA["linear-agent<br/>Cloudflare Worker"]
```

[linear-agent](linear-agent/) is not a mod. It is the Cloudflare Worker behind auto-claude's Linear agent app, under its own app identity:

- it verifies Linear's webhooks and queues agent session events in D1;
- it holds the app's OAuth token;
- it gives auto-claude's driver a small session API for activities, plans, links and issues.

It is shipped by hand, never by a run. To deploy it and install the app (an install link from `POST /v1/install`), follow [Ship (by hand)](linear-agent/README.md#ship-by-hand) in its README.

## Install

```sh
claude plugin marketplace add Intrect-io/claude-mod
claude plugin install harness@claude-mod
claude plugin install model-tier@claude-mod
claude plugin install auto-claude@claude-mod
claude plugin install refactor@claude-mod
```

<details>
<summary><b>Working from a local clone</b></summary>

<br>

Add the clone instead (`claude plugin marketplace add /path/to/claude-mod`). Installed plugins are then read from that folder directly, and after an edit `/reload-plugins` in a session picks it up. No reinstall or version bump is needed.

- `scripts/reload-sessions.sh --apply [--host <ssh host>]` sends the reload to every idle session in tmux, here or on another machine, but never to the session running the script. Without `--apply` it only lists.
  - A session's name may hold anything. Until 2027-01-02 it was split at its first space and the rest was taken for the session's state, so a session with a space in its name was never reached: two unattended runs drove auto-claude 1.76.1 through eleven later versions.
  - Left alone, and named with the reason: a session at work or asking the person something, one that runs in the background, a window someone reads back in or whose input box is not on screen, and a window with a message half written in it. Before, the script emptied the box first, and the message was gone. What Claude Code suggests in an empty box is not taken for a message.
  - The command is sent only once the box holds it and nothing else, so what a person types in the same moment stays and is not sent.
  - Measured with real Claude Code windows in a tmux server of their own: eight idle ones with seeded names (spaces, Korean, quotes, shell characters, none), and one for each state above. Of the 13 cases that existed then the old script got 5 right; now all 19 are right, with two seeds.
- `scripts/deploy.sh` does the whole deploy: it fast-forwards the checkout here and on vela, updates every installed mod, and reloads idle sessions. auto-claude runs it after each merge in this repository (`.claude/auto-deploy.json`).

</details>

## Develop

```sh
claude plugin validate <mod>
claude plugin test <mod>
bash scripts/ci.sh          # the whole gate, as CI runs it
```

`scripts/ci.sh` runs the gate that `.github/workflows/ci.yml` runs on every pull request and on main. It validates the marketplace and every mod, runs every mod's tests, and typechecks each mod that has a tsconfig.json. It also runs linear-agent's `bun test` and type check. `claude plugin test` exits 0 even when a test fails, so the script reads the pass and fail counts instead.

Files that several mods share live in `shared/`. A mod imports nothing outside its folder, so `bun scripts/sync-shared.ts` writes each mod's copy, and CI fails when a copy differs from `shared/`. Edit the file in `shared/`, never a copy. (goal-mode, whose loop auto-claude once drove through a file protocol, merged into auto-claude in 1.0.0; the loop and its driver now call each other directly.)

```
claude-mod/
├── harness/         rules at the tool call, session tooling
├── auto-claude/     the unattended run: plan, loop, ship, deploy
├── model-tier/      model and effort per turn
├── refactor/        architecture rules and smell notes
├── linear-agent/    the Cloudflare Worker behind the Linear agent app
├── shared/          files several mods share (edit here, then sync)
├── fixtures/        pinned contracts the evals are measured on
└── scripts/         ci.sh, deploy.sh, reload-sessions.sh, sync-shared.ts
```

## License

[MIT](LICENSE)
