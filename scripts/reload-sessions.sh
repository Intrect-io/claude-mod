#!/usr/bin/env bash
# Created: 2026-10-29
# Purpose: Apply updated plugins to every running Claude Code session at once,
#   here or on another machine: each idle session in tmux gets /reload-plugins.
#   Busy sessions, sessions waiting on the person, windows whose input box holds
#   something a person wrote or is not on screen, and sessions outside tmux are
#   listed with the reason and left alone; run it again once they are idle.
# Dependencies: tmux, python3, ps; ssh for --host
# Test Status: run by hand on macOS and Linux (vela), 2026-10-29; against real
#   windows on Linux, 2027-01-02
#
# Usage: scripts/reload-sessions.sh [--apply] [--host <ssh host>]
#   Without --apply it only lists what it would do.
set -uo pipefail

apply=0
host=''
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) apply=1 ;;
    --host) host=${2:?--host needs a value}; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

if [ -n "$host" ]; then
  args=()
  [ "$apply" = 1 ] && args+=(--apply)
  exec ssh -o BatchMode=yes "$host" 'bash -s --' "${args[@]}" < "$0"
fi

command -v tmux >/dev/null || { echo "no tmux on $(hostname)" >&2; exit 1; }

# pane id for each pane's root process.
declare -A pane_of
while read -r id pid; do pane_of[$pid]=$id; done < <(tmux list-panes -a -F '#{pane_id} #{pane_pid}' 2>/dev/null)

# The pane a process runs in: the nearest ancestor that is a pane's root.
pane_for() {
  local pid=$1
  while [ -n "$pid" ] && [ "$pid" -gt 1 ]; do
    [ -n "${pane_of[$pid]:-}" ] && { echo "${pane_of[$pid]}"; return; }
    pid=$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ')
  done
}

# The session running this script (an auto-claude deploy, say) is never sent a
# reload: its turn is still running the script.
declare -A ancestor
p=$$
while [ -n "$p" ] && [ "$p" -gt 1 ]; do
  ancestor[$p]=1
  p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
done

# What the input box of a pane holds: `empty`, `none` (no box on screen: a
# dialog, a transcript view) or `text` and the text. What Claude Code suggests
# in an empty box is drawn dim, with its first letter under the cursor in
# reverse video, and is not text.
BOX='
import re, sys
def parts(line):
    dim = rev = False
    for m in re.finditer(r"\x1b\[([0-9;:]*)m|\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|([^\x1b]+)", line):
        if m.group(2) is not None:
            yield m.group(2), dim, rev
        elif m.group(1) is not None:
            codes = [c for c in m.group(1).split(";")]
            while codes:
                c = codes.pop(0)
                if c in ("38", "48", "58"):
                    codes = codes[2:] if codes[:1] == ["5"] else codes[4:]
                elif c == "2": dim = True
                elif c == "7": rev = True
                elif c == "22": dim = False
                elif c == "27": rev = False
                elif c in ("", "0"): dim = rev = False
rows = [list(parts(l)) for l in sys.stdin.read().split("\n")]
plain = ["".join(t for t, _, _ in r) for r in rows]
rule = [p.lstrip().startswith("\u2500\u2500\u2500") for p in plain]
tops = [i for i in range(1, len(rows)) if rule[i - 1] and plain[i].startswith("\u276f")]
ends = [j for j in range(tops[-1], len(rows)) if rule[j]] if tops else []
if not ends:
    print("none"); sys.exit()
box = [x for r in rows[tops[-1]:ends[0]] for x in r + [("\n", False, False)]]
blank = " \n\u00a0"
text = "".join(t for t, d, v in box if not d and not v).replace("\u276f", "", 1).strip(blank)
cursor = "".join(t for t, d, v in box if v).strip(blank)
if text or (cursor and not any(d for _, d, _ in box)):
    print("text", (text or cursor).replace("\n", " "))
else:
    print("empty")
'
box_of() { tmux capture-pane -e -p -t "$1" 2>/dev/null | python3 -c "$BOX"; }

# Types the command, and sends it only once the box holds it and nothing else:
# what a person began to write in the same moment stays, and is not sent.
COMMAND=/reload-plugins
send_to() {
  tmux send-keys -t "$1" -l "$COMMAND"
  for _ in $(seq 25); do
    sleep 0.2
    if [ "$(box_of "$1")" = "text $COMMAND" ]; then
      tmux send-keys -t "$1" Enter
      return 0
    fi
  done
  tmux send-keys -t "$1" -N "${#COMMAND}" BSpace
  return 1
}

skip() { echo "skip  $1"; skipped=$((skipped + 1)); }

reloaded=0
skipped=0
declare -A seen
for f in "$HOME"/.claude/sessions/[0-9]*.json; do
  [ -e "$f" ] || continue
  pid=$(basename "$f" .json)
  kill -0 "$pid" 2>/dev/null || continue
  if [ -n "${ancestor[$pid]:-}" ]; then
    skip "session $pid: runs this script"; continue
  fi
  # The name comes last: it is free text, with any character in it.
  IFS=$'\t' read -r status kind name < <(python3 -c '
import json, sys
d = json.load(open(sys.argv[1]))
print(d.get("status") or "?", d.get("kind") or "interactive", " ".join(str(d.get("name") or d.get("sessionId") or "?").split()), sep="\t")' "$f" 2>/dev/null) || { skip "session $pid: its file cannot be read"; continue; }
  pane=$(pane_for "$pid")
  if [ -z "$pane" ]; then skip "$name: not in tmux"; continue; fi
  # A background session started from a window has that window's pane, not its input box.
  if [ "$kind" != interactive ]; then skip "$name ($pane): runs in the background"; continue; fi
  if [ "$status" != idle ]; then skip "$name ($pane): $status"; continue; fi
  if [ -n "${seen[$pane]:-}" ]; then skip "$name ($pane): another session has this window"; continue; fi
  seen[$pane]=1
  if [ "$(tmux display-message -p -t "$pane" '#{pane_in_mode}' 2>/dev/null)" != 0 ]; then
    skip "$name ($pane): someone reads back in it"; continue
  fi
  case $(box_of "$pane") in
    empty) ;;
    text*) skip "$name ($pane): a message is half written in it"; continue ;;
    *) skip "$name ($pane): its input box is not on screen"; continue ;;
  esac
  if [ "$apply" = 1 ]; then
    if ! send_to "$pane"; then skip "$name ($pane): its input box did not take the command"; continue; fi
    echo "sent  $name ($pane)"
  else
    echo "would $name ($pane)"
  fi
  reloaded=$((reloaded + 1))
done

echo "$(hostname): $reloaded idle session(s)$([ "$apply" = 1 ] && echo ' reloaded' || echo ' to reload'), $skipped skipped"
