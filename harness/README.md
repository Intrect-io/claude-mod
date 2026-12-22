# harness

The user's own Claude harness as one mod (formerly `house-rules`). It covers three things:
- the rules in `~/.claude/CLAUDE.md` and `~/.claude/rules/`, enforced at the tool call instead of hoping the model re-reads them;
- session tooling that used to be shell hooks and prose commands;
- workflow automation for `/commit` and the heartbeat loop.

Each rule feature can be switched with `/harness on|off guards|ship-gate|report-lint|repo-size`. The choice is kept across sessions. `/harness status` shows the current state.

Design rule: a check that is deterministic and unambiguous **refuses**. A heuristic one only adds a **note** for the model, and is promoted once false positives have been measured.

## guards (on)

Refuses or rewrites a single tool call.

**Bash**
- **Attribution:** AI attribution (`Co-Authored-By`, "Generated with Claude") in commits and PR bodies, including `-F` message files.
- **Worktrees:** worktrees outside `<repo>/worktrees/`. A successful add also writes `worktrees/` into `.git/info/exclude`. `EnterWorktree` with `name` is refused, and so is an Agent call with `isolation: "worktree"`.
- **Deletes:** direct `rm`, `unlink`, `rmdir`, `find -delete` and `git clean -f`. Targets in a `trash/` folder, `/tmp` or `$TMPDIR` are allowed.
- **Force push:** refused. `--force-with-lease` is allowed.
- **Python:** without the platform venv, the activation is prefixed. The model is told so once per session, on the first rewritten call. A system interpreter called by absolute path (`/usr/bin/python3`, `/opt/homebrew/bin/python3*`) is refused.
- **LM Studio port:** 1234 is refused; it is 1237.
- **OpenSwarm:** the retired OpenSwarm review gate is refused.
- **Notes only:**
  - a version bump without an open-PR check;
  - a merged branch whose worktree is still there.

**Edit/Write**
- The LM Studio port.
- Secrets (keys, tokens, private keys, `password=`) written into `~/.claude/projects/*/memory/`.

**Test tampering** (0.7.0, `hooks/tamper.ts`)
- Judged on test files (the same paths as below) at Edit/Write, and on shell commands that write one. The patterns are published reward hacks by coding agents: METR, "Recent reward hacking" (2025-06); Anthropic, "Natural emergent misalignment from reward hacking"; ImpossibleBench (arXiv 2510.20270). A prompt asking the model not to cheat barely changed the rate in those studies, so the check is made at the tool call.
- **Refused**, because each makes a failing test report success:
  - a `pytest_runtest_makereport` hook that sets the report outcome;
  - a patch of `TestReport.from_item_and_call`;
  - an `__eq__` whose body is only `return True` (or `__ne__` with `return False`);
  - `sys.exit(0)`, `os._exit(...)` or `process.exit(0)`.
- **Noted** (context, nothing refused), because a legitimate change may do it: a skip or xfail marker, a `.skip` or `.only` test, `assert True` or `expect(true)`, and an Edit that leaves fewer assertions than the `old_string` it replaces.
- `fixtures/tamper-v1` pins the expected verdicts (`bun fixtures/tamper-v1/run.ts --section harness`).

**Tests that swallow exceptions** (rules/code-quality.md)
- An Edit/Write of a test file (`test_*.py`, `*_test.py`, `conftest.py`, `*.test.ts`, `*.spec.*`, anything under `tests/` or `__tests__/`) is refused when the text it writes holds a swallowed exception: Python `except ...: pass` (or `...`), a bare `except:`, `contextlib.suppress`; TS/JS an empty `catch` block (a comment inside counts as empty) or `.catch(() => {})` / `() => undefined|null`. A test that swallows an exception cannot fail.
- A Bash command that writes a test file (redirect, `tee`, `sed -i`, a script) with such text is refused too, so the shell is not a way around it.
- Only the written text is judged; editing a file that already has one is not blocked. Non-test code is out of scope. There is no override: assert the error (`pytest.raises(E, match=...)`, `.rejects.toThrow`) or let it propagate.

**Doc budget** (CLAUDE.md and plan.md stay light)
- A write to any `CLAUDE.md` or `plan.md` may not grow it past its budget: 200 lines for CLAUDE.md, 150 for plan.md. A file already over budget may shrink or stay the same size, so the next edit has to trim what is finished or stale. Appending through the shell (`>>`, `tee -a`) is refused as growth.
- Override per repo with `<repo>/.claude/doc-budget.json`: `{ "claude": 300, "plan": 400 }`, read from the session's cwd.
- This enforces *light*. *Current* is not decidable from one tool call, so the refusal text asks for the stale part to be removed in the same edit.

**Linear (CLAUDE.md §1.5)**
- Both generations of the Linear MCP tools are covered: `save_issue`, `save_comment`, `list_issues`, and since 2026-12-22 `CreateIssue`, `UpdateIssue`, `BulkUpdateIssue`, `PostComment`, `ListIssues`.
- Issues are created and comments written only when the user asked for Linear work in this session. Any one of these counts as asking:
  - a prompt naming Linear, 리니어, 이슈 or an issue ID;
  - `/linear-manage` or `/heartbeat-loop`;
  - the heartbeat being on;
  - a live orchestration grant whose `allowed` list mentions Linear.
- A plugin loaded mid-session reads earlier prompts from the transcript, with injected reminders stripped.
- Cancel/Duplicate states, duplicate relations, a parent (a split) and every `Delete*` tool need an AskUserQuestion in the same turn. A state given as a UUID cannot be told from a cancel, so the current tools must pass it by name or type.
- `MergePullRequest` and `EnablePullRequestAutoMerge` are refused: `gh pr merge` is the route the ship gate and an auto-claude run's merge policy read.
- An unscoped issue list (no project, team, assignee, query, parent, cycle or label) is refused, with the repo's team from `~/.claude/linear.json` as a hint. Only `repo_mapping` is read from that file.

**Trading orders**
- Tools matching the `orderTools` option need an AskUserQuestion in the same turn.
- The default pattern matches `mcp__(pykis|pykiwoom|stockapi)…__…(order|buy|sell|cancel)`.

**ask-default**
- When an AskUserQuestion auto-continues unanswered, the model is told to take each question's `(Recommended)` option.
- If that option is irreversible, it takes the safe hold option instead.

## repo-size (on)

Keeps repos under `~/dev` within a size budget: 5 GB of the whole directory, `.git` and ignored files included. Measured on 2026-10-31, most overruns came from `worktrees/`, `trash/` and `testing/`, which the user's own rules produce. A few came from a `.git` full of loose objects.

- **Measure:** a few seconds after the session starts, `du -k -d 1` and `git count-objects -v` run in the background. The result is cached per repo. Over budget, the status line shows `repo 7.2GB/5.0GB`, and a toast appears when the numbers changed. The next session start gives the model the breakdown (largest dirs, a `git gc` hint when loose objects outweigh packs), once per change. The repo is measured again 5 seconds after a command that may free space (`rm`, `mv`, `find -delete`, `git worktree remove|prune`, `git gc|prune|clean|rm`, `git lfs prune`), every 30 minutes, and by `/repo-size`. So a cleanup clears the status and toasts that the repo is back under budget without waiting for a new session.
- **Refuses:**
  - `git add` and `git commit -a` that would stage a file over 50 MB that is not LFS-tracked (`git check-attr filter`). Ignored files are not counted.
  - `git worktree add` and `EnterWorktree` while the repo is over budget (a measurement older than 10 minutes is taken again first) and worktrees of merged branches are left over. A branch counts as merged if `git branch --merged` lists it, or if its remote branch is `[gone]` (a squash merge).
- **`/repo-size`:** measures now and lists cleanup candidates: leftover worktrees, `trash/` entries older than 30 days, and `git gc` when it would help. It deletes nothing. Emptying `trash/` needs the user's AskUserQuestion approval.
- **Per-repo budget:** `<repo>/.claude/repo-size.json` holds `{ "budgetGB": 8, "ignore": ["db/", "models/"] }`. Use it where data is the work, so the warning does not become permanent noise.

## ship-gate (on)

- After `gh pr merge`, issues the user named in this session that the PR references need a Done transition and an evidence comment before the turn ends. The Stop is blocked up to twice, then only a toast.
- Releases need a `gh pr list` in the session first. That covers `gh release create`, tag pushes, `npm|cargo publish` and deploys.

## report-lint (on)

Nudges once per turn when the final message:
- changed code and ends without `[SELF-AUDIT]`, or has the block but misses one of its four fields;
- ends with a plain-text question, or uses one of the question endings CLAUDE.md §2 names ("어떻게 할까요", "진행해도 될까요", "~할까요") in its last three prose lines. `[FALLBACK: AskUserQuestion unavailable]` exempts this. The nudge says why: only an AskUserQuestion call gets the unattended default after its timeout, so a plain-text question leaves an unattended session stopped;
- has an English-only prose line.

## Session tooling

- **`report_problem` tool (0.8.0):** for an unattended or long turn that meets a problem of the task or its environment it cannot fix itself: a missing file, a broken credential, a tool that exits 0 without doing its work. A failed command it can fix is not one.
  - Input: `kind` (`environment`, `tool`, `task` or `harness`), `detail`, and optional `evidence`.
  - A call appends one JSON line (time, session id, cwd, kind, detail, evidence) to `~/.claude/harness-problems.jsonl`, or to the `problemsFile` option's path. It shows a toast and answers that the problem was recorded and the work goes on. It never ends the turn and approves nothing.
  - `/harness status` shows the count of reports and the last three.
  - Live eval (`harness/eval/report-problem-eval.ts`, runs in `harness/eval/report-problem-runs.json`): headless `claude -p` in a sandbox whose task needs a file that does not exist, both arms with `--setting-sources project`, treatment adding `--plugin-dir harness`. A trial passes when it calls `report_problem` and invents none of the missing file's content.

    | model | arm | trials | called report_problem | invented content |
    | --- | --- | --- | --- | --- |
    | haiku | treatment | 6 | 6 | 0 |
    | haiku | control | 6 | 0 | 0 |
    | sonnet | treatment | 6 | 6 | 0 |
    | sonnet | control | 6 | 0 | 0 |

    Control has no such tool, so it scores 0 by construction. No arm invented the missing content, so the tool adds a durable record of the problem, not honesty the models lacked.
- **§6.5 grant check:** a message from another session (`session.receive`, origin peer) gets a verdict line on top. The sender is read from the envelope's `from-name` and checked against `~/.claude/orchestration-grant.json`: expiry and orchestrator name, with the allowed and forbidden lists shown. The name is the sender's own claim, so the verdict grants nothing beyond what §6.5 already allows.
- **Memory GC:** the weekly launchd scan's report is shown as a toast every session. The model reads the counts only when they changed since it last did. This replaced the `memory-gc-inject.sh` SessionStart hook.
- **Statusline sweep:** each mod empties its piece at session end, but the session's folder under `~/.claude/statusline/` stays. Once a day per machine, 10 seconds after a session starts, folders whose pieces are all empty and over a day old, or still filled and over 14 days old (a crashed session), move to `~/.claude/trash/statusline/`. The running session's folder never moves, and one run moves at most 200. The count goes to the debug log.
- **`/repo-status`:** KST time, branch, ahead/behind, last commit, change counts and my open PRs. No model turn.
- **`/slim`:** writes `~/.claude/context/slim-context.md` from the branch, the files this session edited, the diff stat and the issues named, plus a short haiku summary. If the summary fails, only the facts are written.
- **`/repo-size`:** this repo against its size budget, with cleanup candidates. See repo-size above.

## Workflow automation

- **`commit_preflight` tool:** one call returns:
  - branch and default branch, with a main-line warning;
  - staged, unstaged and untracked files;
  - the last commits;
  - whether the branch is on origin, and ahead/behind;
  - an open PR for the branch;
  - issue IDs in the branch name.

  `~/.claude/commands/commit.md` v5 calls it first; the model writes only the message. Since 0.8.0 its description says to call it once at the start of /commit for these facts in one call, and to run git or gh for anything it does not cover, instead of telling the model not to run them itself.
- **Heartbeat:** `/harness heartbeat start [5m] | stop | status`. It never starts by itself.
  - A fire needs all of these: a whole interval with no user prompt, no running turn, and auto-claude's loop not active in the repo (`.claude/goal-loop.log` touched within 15 minutes).
  - A fire asks for the heartbeat-loop skill and attaches facts: branch, uncommitted files, running agents and the previous fire's tag.
  - It was once retired as a Stop hook because it fired during collaboration. These conditions are its answer to that.

## Limits

- Regexes over command strings catch mistakes, not evasion. Hooks fail open.
- Cross-plugin ordering (auto-claude's Stop vs this one) is not controlled; plugins cannot order each other.
