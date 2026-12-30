# model-tier

A Claude Code mod that routes each main-loop turn to **opus**, **sonnet** or **haiku**
by task complexity, and lets the model correct the choice itself. **fable** is reached
only by `/tier fable` unless `maxAutoTier` allows it, and **mythos** by `/tier mythos`.
`/tier deepseek` takes the session off Claude altogether.

## How it works

- **Classifier (on prompt submit).** `$.model.classify` labels the prompt
  `trivial` / `standard` / `complex` / `exceptionally-hard` on a cheap model
  (haiku by default), mapped to haiku / sonnet / opus / fable (`claude-fable-5-2`).
  - Fable is the top tier a label maps to, for novel research, deep design across many systems, or work where opus already failed.
  - Its label is named as a rare case on purpose, because fable is the scarcest and most rate-limited model.
  - `maxAutoTier` (default `opus`) caps what the classifier, subagent routing and `set_tier` pick.
    Fable has its own, tighter rate limit on Claude Teams, so by default an `exceptionally-hard`
    verdict runs on opus. Only `/tier fable` reaches it: a session started on fable with `/model`
    steps down at the first classifier verdict.
  - Mythos (`claude-mythos-5-2`, 0.14.0) ranks above fable and has no label, so the classifier never
    picks it. `/tier mythos` pins it; `set_tier` may pick it only with `maxAutoTier: mythos`. A session
    started on mythos with `/model` steps down at classifier verdicts, as one on fable does.
  - A refused fable request falls back to the session's model, as any tier does.
- **Newest models.** A request built here carries a full model id, and an alias is not resolved on this path,
  so a new release (say `claude-sonnet-5-6`) would not be sent by itself. The plugin learns it instead:
  when the model that answered a main-loop request is a higher version of the same family as the tier's
  id (`claude-sonnet-5-7` over `claude-sonnet-5-6`, a `[1m]` flag or date stamp aside), that id is sent
  for the tier from the next request, and kept in `$.store` for later sessions.
  - A model arrives this way through `/model`, a Claude Code update that moves its own default, or a
    router that answers newer. The plugin makes no request for it and needs no credentials.
  - A tier named in `tierModels` is never replaced. A learned id the API refuses goes back to the
    built-in one and is not adopted again before the next reload. `learnModels: false` turns it off.
  - `/tier models` shows each tier's id and where it came from. The `learn` and `unlearn` log lines
    record each change. The built-in ids in `register.ts` (`DEFAULT_TIER_MODELS`) still move on release,
    and a stored id at or below them is ignored.
  - Skipped when no verdict could change the tier: pinned, or already at `maxAutoTier`
    with the context past `maxTokensForDowngrade` (`canTierChange`). Measured 2026-11-03:
    the average main-loop context was ~400k tokens, so this saves one classifier call on
    most turns. The effort classification still runs.
- **Effort (on prompt submit, in parallel).** A second classification labels how
  hard the problem is to think through: `nothing-to-figure-out` / `routine-reasoning` /
  `tricky-problem` / `hard-open-problem`, mapped to effort low / medium / high / xhigh.
  The classifier never proposes `max`.
  - The `turn.step` hook sends each main-loop request with that effort.
  - A model that takes no effort is sent none.
  - Effort follows the same sticky rule as tiers: up at once, down after `downgradeAfterTurns` lower verdicts.
  - The labels are named for depth rather than answer length. A "three-line answer" design question first came out `low` under a label called `quick-answer`.
  - The low label was `recall-or-lookup` until 0.11.0. A mechanical edit, a chore or a "thanks" is neither a recall nor a lookup, so 6 of the eval's 9 `low` prompts came back `medium` in all 14 live runs of 2026-11-03.
    A side-by-side probe on haiku compared 8 label sets over 24 prompts with 2–3 repeats. `nothing-to-figure-out` scored best: 0.833, with no more answers below the expected effort than before.
    Only that label changed, so the change does not overfit the 24-prompt set.
- **Self-correction.** The mod registers a `set_tier` tool
  (`mcp__model-tier__set_tier`) that takes `tier`, `effort` or both. A turn
  note tells the model the pick (`runs on opus (auto) with high effort (auto)`) and
  asks it to review that pick against the work ahead. The model calls the tool when
  either the tier or the effort is clearly too weak or wasteful. The change applies
  from the next model request. The note comes only when it carries news:
  - on the first turn;
  - when the tier or effort changed;
  - when the pick may be wrong (a classifier timed out, or its verdict was held back by
    the downgrade rule or the haiku context guard).

  Measured with inkblot: 0 of 6 `set_tier` calls on turns where the pick stood.
  A tier above `maxAutoTier` is left out of the tool's schema, and a call that
  asks for one keeps the current tier.
- **Switching.** A `turn.step` hook rewrites the `model` of every main-loop request.
  Subagent steps are untouched.
- **Subagents.** A spawn with no explicit model whose type is in `routableAgents`
  (default `general-purpose,claude,Explore`) gets a model from the same classifier.
  Other types keep their definition's model, or the parent's. Subagents start with a
  fresh context, so routing one rewrites no cached prefix. Forks share the parent's
  prefix and are never routed.
  - Explore was added after a live probe on 2026-11-04 (Claude Code 2.1.317, a probe mod
    logging `agent.spawn` and `turn.step`). An Explore spawn arrived with `model: null`,
    and its steps ran on the parent's `claude-opus-5-5`. Over the 14 days before, Explore
    made 1,816 opus requests. It is read-only search, so a `trivial` label sends it to haiku.
  - To drop a type, set `routableAgents` without it, e.g. `general-purpose,claude` to keep
    Explore on the parent's model. An empty value routes no subagent.
- **Sticky tiers.** Upgrades apply at once. Downgrades need `downgradeAfterTurns`
  consecutive lower verdicts, because every switch re-bills the conversation
  prefix outside the prompt cache. Before the session has sent anything there
  is no cached prefix, so the first verdict applies at once.
- **Classifier timeout.** If the classifier takes longer than
  `classifierTimeoutMs`, the prompt goes on with the current tier. The label
  is not dropped: when it arrives and no newer prompt came in, it decides the
  rest of the turn (the steps after the first tool call), unless the tier was
  pinned meanwhile. After a late answer the classifier counts as slow, and
  prompts stop waiting for it at all until an answer comes in under the
  bound. Measured on 2026-11-01, whole sessions ran at about 21 s per call,
  so waiting 3 s there only delayed every prompt.
  Each timeout and each late label is a line in the log (see [Log and `/tier stats`](#log-and-tier-stats)); those lines are the data for tuning the bound.
- **Short follow-ups.** In a session that has sent requests, a prompt of at most
  `followUpChars` characters (default 40) may raise the tier or effort but never lowers
  either, and it neither advances nor resets a pending downgrade. A late label for it
  obeys the same rule. The classifier sees only the prompt's own text, so "continue" or
  "다음 단계 진행해" comes back trivial, and two of them in a row used to step a session
  down to haiku·low in the middle of the work. Measured 2026-11-03 over 14 days of
  transcripts: 51% of 2,668 real prompts were 40 characters or fewer (31% were 20 or
  fewer), and most of them continued the work in progress. The first prompt of a session
  still applies at once. `/tier stats` counts these prompts (`followUp` in the `prompt` line).
- **Context guards.** Above `maxTokensForHaiku` prompt tokens the session never
  drops to haiku; above `maxTokensForDowngrade` it never steps down at all.
  Loaded into a running session, the mod reads the live context size first.
- **Fallback.** If the API refuses the chosen tier before anything streams, the
  request is retried on the session's own model and a toast says so.
- **Empty quota (0.15.0).** Fable and mythos have rate limits of their own. While one is out of quota,
  its requests go to the tier below (mythos → fable → opus), and return to it when the quota does.
  - The engine waits out a 429 itself, for as long as `Retry-After` says. Measured 2026-12-28: fable sessions
    sat at "retrying in 1h · attempt 1/300" and mythos ones retried every 60 s, while opus answered.
    `turn.step` sees no error during that wait, so an `http.fetch` hook reads the 429 on the engine's own request
    and sends that request again for the lower tier. Later requests are built for the lower tier from the start.
  - A 429 counts as an empty quota when the refusals in a row asked for more than 60 s in all, or at the fifth in a row.
    Shorter waits are left to the engine: a router moving a session to another seat answers 429 with 1 s.
  - The tier is tried again after the stated wait, held between 5 minutes and 1 hour. If it is still empty, that try costs
    one refused request.
  - It holds for a pinned tier, for any context size and for subagents on a refused tier: the alternative is not
    the better model but no answer. The pick itself is kept, and `/tier fable` tries fable again at once.
  - Opus and lower are never demoted. Where those are refused too, the plan itself is out and the engine waits.
  - Each session learns it from its own requests, since a router may hold sessions on different accounts.
  - `demoteOnQuota: false` turns it off.
- **Deepseek (0.16.0).** `/tier deepseek` sends every request of the session to `claude-og/deepseek/deepseek-v4.1-flash-ultrafast`,
  an OpenGateway model behind CC-Router. It needs a router that knows that id; `tierModels` (`deepseek=<id>`) names another.
  - It covers the main loop, all subagents and forks (also those spawned with a model of their own), and the requests the engine makes
    beside them, whose model is rewritten in `http.fetch`. The tier and effort classifiers are not called.
  - A refused request is not sent to a Claude model: the error stands.
  - The classifier, `set_tier` and `maxAutoTier` never pick it. `/tier auto` goes back to the tier of the session's `/model`.
  - **Background work reports by itself (0.22.0).** DeepSeek often held its turn with sleeps and loops in Bash until a workflow it had started was done.
    A request with tools for a `claude-og/deepseek/` model now ends its system prompt with a few constant lines: what runs in the background opens a new turn when it ends,
    so say what is running and end the turn. The text is the same on every request, so the prompt cache holds.
    Measured 2026-12-31 on workflows of ten agents: 3 of 8 sessions waited in Bash before, none of 16 with it. Background commands and single agents were never waited for either way (8 of 8).
  - **Room to think (0.17.0).** A Messages request for any `claude-og/deepseek/` model, pinned or not, goes out with `max_tokens` of at least 16000
    (`hooks/deepseek.ts`). DeepSeek counts its thinking in that budget and OpenGateway ignores every setting that would shorten it, so a small one
    came back as an empty reply. Measured 2026-12-30 on auto-claude's evaluator and diff judge over 78 labelled cases: 14 got no verdict without the floor
    and 1 with it. A request for one token (a check that the model answers) and any request for a Claude model are left as they are.
  - **Pictures and documents arrive (0.20.0).** OpenGateway drops, without an error, a picture inside a tool result and a document or search result anywhere,
    so DeepSeek saw nothing of an image, notebook or PDF it read. In a request for a `claude-og/deepseek/` model (`hooks/media.ts`):
    - a picture in a tool result moves behind the message's tool results, numbered in both places and named by the call it came from;
    - a text document and a search result become text;
    - a PDF becomes each page's text and picture (`hooks/pdf.ts`), with `pdftotext` and `pdftoppm` from poppler, which must be installed;
    - what cannot be converted (no poppler, a broken or locked PDF, a document given by URL) leaves a line that says so.

    The same history converts the same way on every request, so the prompt cache holds. The transcript is not changed.
  - **A failed tool reads as failed (0.19.0).** OpenGateway drops a tool result's `is_error`, and DeepSeek then took a failed call for a success
    unless the text said otherwise. In a request for a `claude-og/deepseek/` model such a result starts with `[This tool call failed.]`,
    except where it already starts with `<tool_use_error>` or `Error:`. The transcript itself is not changed.
  - **The pin lasts (0.18.0).** It stays through a compaction, a plugin reload and `/clear`, and comes back with `--resume`, `--continue` and a fork,
    until another `/tier`. It is kept in the session's own transcript, so another session is not pinned and nothing is left to clean up.
    A new process used to start unpinned and send the conversation to Claude without a word.
    It needs a Claude Code that keeps a mod's state with the transcript: 2.1.358 does; on 2.1.311 a resumed session starts unpinned, and a compaction asked Claude.
  - Only Messages requests are rewritten. A separate `claude` process, such as one started from Bash, is another session.

The status line shows the effective tier and effort, e.g. `tier: opus·high (auto)`,
and `fable→opus·high` while fable is out of quota. `/model` keeps
showing the session's configured model: this mod rewrites requests, not the setting.

## Commands

- `/tier`: show the current tier
- `/tier mythos|fable|opus|sonnet|haiku`: pin a tier. The classifier and `set_tier` leave it alone.
- `/tier deepseek`: send every request of the session to deepseek, and nothing to Claude, until another `/tier`
- `/tier auto`: return to automatic routing
- `/tier effort low|medium|high|xhigh|max`: pin the effort. `/tier effort auto` releases it.
- `/tier models`: the model id each tier is sent as, and whether it is built in, learned or set by option
- `/tier stats [days]`: summarize the log over the last `days` days (default 7); see [Log and `/tier stats`](#log-and-tier-stats)
- `/tier eval [path]`: run the classifier eval (see [Classifier eval](#classifier-eval))

## Options (`userConfig`)

| key | default | meaning |
| --- | --- | --- |
| `enabled` | `true` | turn routing on/off |
| `downgradeAfterTurns` | `2` | consecutive lower verdicts before stepping down |
| `maxTokensForHaiku` | `150000` | prompt-token ceiling for haiku |
| `maxTokensForDowngrade` | `200000` | above this, the tier only goes up |
| `classifierModel` | `haiku` | model used to label prompts |
| `tierModels` | empty | override the id sent for a tier (`sonnet=claude-sonnet-5-6,…`); a named tier is never replaced by a newer one |
| `learnModels` | `true` | adopt a newer version of a tier's model once it has answered |
| `classifierTimeoutMs` | `3000` | keep the current tier and effort when classifying takes longer |
| `routeEffort` | `true` | also classify and send a reasoning effort per turn |
| `demoteOnQuota` | `true` | send a fable or mythos request to the tier below while its quota is empty |
| `followUpChars` | `40` | a prompt this short or shorter may raise the pick, never lower it |
| `routableAgents` | `general-purpose,claude,Explore` | subagent types routed by the classifier when spawned without a model |
| `maxAutoTier` | `opus` | highest tier the classifier, subagent routing and `set_tier` may pick; `fable` lets the classifier reach fable, `mythos` also lets `set_tier` pick mythos |

## Development

```sh
claude plugin validate model-tier
claude plugin test model-tier
claude --plugin-dir ./model-tier
scripts/e2e-demote.sh   # a real `claude -p` against a fake API that refuses fable and mythos
```

`claude plugin test` cannot raise the engine's own `http.fetch`, so run `scripts/e2e-demote.sh` after a change to the empty-quota path.

## Log and `/tier stats`

`~/.claude/model-tier.log` holds one JSON line per event from every session on the machine, each with
`ts` (ISO time) and `event`:

| `event` | written when | other fields |
| --- | --- | --- |
| `prompt` | a main-loop prompt was classified (`prompt.submit`) | `tier`, `effort` (the pick after it), `from: {tier, effort}` (before), `verdict: {tier, effort}` (what came in time; `null` otherwise), `wantTier` (false: tier classification skipped), `followUp` (a short follow-up: it could only raise the pick), `waited`, `timedOut`, `ms` (classifier latency when in time, else `null`), `tokens` (the last request's prompt tokens) |
| `spawn` | a subagent spawn was routed (`agent.spawn`) | `agent` (its type), `tier` (`null`: it kept the parent's model), `timedOut`, `ms` |
| `switch` | a main-loop request was answered by another model than the one before, so its prefix was written again | `from`, `to` (model ids), `tokens` (that request's prompt tokens) |
| `demote` | a tier was refused for quota and its requests moved down (`http.fetch`) | `from`, `to` (tiers), `retryAfter` (seconds the last refusal asked for), `minutes` (until it is tried again) |
| `turn` | a main-loop turn finished (`turn.complete`) | `models: {<model id>: {requests, promptTokens, cacheWriteTokens, outputTokens}}` |
| `classifier-timeout` | a prompt waited for a label and the bound passed | `classifier` (`tier`, `effort` or `subagent`), `ranMs`, `kept: {tier, effort}` |
| `classifier-late` | a label arrived after its prompt went on | `ms` (real latency), `applied`, `waited`, `wantTier` |

`/tier eval` goes through the same `labelPrompt` but writes no line: only the prompt and spawn hooks log.

**Writing.** `$.fs` can only rewrite a whole file. When two sessions read and rewrite it at the same time, one of them loses its line. So each line is appended by the shell (`sh -c 'cat >> …'`), as one small write. Measured: 8 concurrent writers × 200 lines gave 1600 whole lines.
- Past 3 MiB the file moves to `model-tier.log.1`, replacing the older one. The two files together hold the last 3 to 6 MiB, which is at least 5000 lines. Each stays under the 4 MiB that `$.fs.read` accepts.
- Two sessions that cross the bound in the same instant can both rotate, and then the older file is lost.
- Where the shell cannot run, the mod falls back to rewriting the file with the last 5000 lines. Lines from concurrent sessions can be lost there.
- A session still running 0.7.0 or earlier rewrites the file with only its last 500 lines whenever it logs a timeout or a late label. This lasts until that session reloads.

**Reading.** `/tier stats [days]` reads both files and reports the last `days` days (default 7):
- prompts classified, and how many skipped the tier classification;
- picks by tier and by effort (`session`: the session's own effort);
- prompts whose tier changed, and model switches on the main loop with the prompt tokens they wrote again;
- classifier latency p50/p90 (prompts and spawns answered in time, plus late labels), with the count of late labels and of classifier calls past the bound (`classifier-timeout` lines);
- routed spawns by tier (`kept`: no label in time);
- main-loop requests and tokens per model.

## Classifier eval

Label names steer the classifier: renaming one effort label moved a hard design
prompt from `low` to `high`. The eval measures a label or classifier change
before it ships.

```sh
claude -p --plugin-dir model-tier "/tier eval model-tier/eval/prompts.jsonl"
```

- `eval/prompts.jsonl` holds one `{"prompt", "tier", "effort", "why"}` per line:
  the expected tier and effort, by the label meanings in `hooks/label.ts`, and why.
  Borderline prompts are kept on purpose, and their `why` names which way they lean.
- `/tier eval [path]` labels each prompt one at a time with `labelPrompt`, the same
  function the prompt hook and subagent routing call. It uses the configured
  `classifierModel` and a 30 s timeout, so a slow answer is still scored.
- The tier is scored uncapped (`maxAutoTier` is routing policy applied after the label),
  so `exceptionally-hard` reads as `fable`.
- The run is written to `last-run.json` beside the prompt set. It holds per-prompt results,
  tier and effort accuracy, timeouts, latency p50/p90/max, and how many prompts took longer
  than `classifierTimeoutMs` (those keep the old pick in a session).
- Each run records the label sets it measured (`labels: {tier, effort}`, from `LABELS` and
  `EFFORT_LABELS` in `hooks/label.ts`). A run on other labels says nothing about the shipped ones.
- `eval/baseline.json` holds every recorded run, each with its labels. On the current labels
  (0.11.0, 2026-11-04) there are four live runs:
  - Tier accuracy ranged 0.708 to 0.792 (mean 0.76).
  - Effort accuracy ranged 0.792 to 0.917 (mean 0.875).
  - There were no timeouts; latency p50 was 1.3 to 1.7 s.

  Per-prompt hits are in `perPrompt`.
- `previous` keeps the old labels for comparison:
  - their 4 committed runs;
  - a summary of 14 live runs from 2026-11-03: effort 0.542 to 0.667 (mean 0.613), tier 0.708 to 0.792 (mean 0.75).
- Earlier runs hit a ~21 s per-call latency floor. It was traced to CC-Router's throttle and fixed there on 2026-11-03. Look at `timeouts` before reading accuracy.

**Rule.** A change to a label, the label prompt or the classification call must not drop tier or effort accuracy below the gate in `baseline.json`.
- Today the gate is tier 0.708 and effort 0.792: the lowest run on the current labels without timeouts.
- The run-to-run spread is 0.084 for tier and 0.125 for effort. A single run a little below the gate is therefore weak evidence, so compare the mean of the runs as well.
- Run the eval at least three times on the change, and rerun any run that reports timeouts.
- Every remaining run must meet both numbers, and its recorded `labels` must match the code.
- When the prompt set changes, record a new baseline in the same PR.

## Behaviour to know

- `/model` changes after the first request are overridden by the stored tier.
  Use `/tier` instead.
- `--continue` / `--resume` start the tier state fresh, so hysteresis resets and a pin is gone, except `/tier deepseek`, which comes back.
- After a refused-tier fallback, the status line still shows the intended tier,
  not the model that answered.
- The classifier adds one small model call per prompt (observed 0.7 s to 21 s;
  bounded by `classifierTimeoutMs`).
- Verified on Claude Code 2.1.310: a haiku request over a history that holds a
  signed opus thinking block is accepted.
