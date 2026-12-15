#!/bin/bash
# Created: 2026-12-15
# Purpose: The 1.60.0 reload probe. Builds a throwaway plugin in /tmp/g129probe from
#   register.ts beside this script, runs it in an interactive claude session in a tmux pane of
#   its own server (the user's tmux.conf merges new sessions into session 0), answers the folder
#   trust prompt, and keeps the events log and the pane's screen. The plugin rewrites its own
#   module and calls $.command.run({ command: 'reload-plugins' }); events.log shows which module
#   version ran each hook, whether its atom kept its value and which timers fired.
# Dependencies: claude, tmux, perl.
# Test Status: run by hand for 1.60.0; eval/reload-probe.json is its record.
# Usage: bash eval/reload-probe/run-interactive.sh
set -u
here=$(cd "$(dirname "$0")" && pwd)
P=/tmp/g129probe
T="tmux -L g129 -f /dev/null"
mkdir -p $P/mod/.claude-plugin $P/mod/hooks $P/work
git -C $P/work init -q 2>/dev/null
echo '{ "name": "g129-reload-probe", "version": "0.0.1", "description": "Throwaway probe: can a plugin reload itself" }' > $P/mod/.claude-plugin/plugin.json
echo '{ "modules": ["./register.ts"] }' > $P/mod/hooks/hooks.json
cp "$here/register.ts" $P/mod/hooks/register.ts
rm -f $P/events.log
$T kill-session -t g129probe 2>/dev/null
$T new-session -d -s g129probe -x 200 -y 50 -c $P/work
$T send-keys -t g129probe "claude --plugin-dir $P/mod --model haiku 'Reply with the word one.'" Enter
for i in $(seq 1 75); do
  $T capture-pane -p -t g129probe > $P/screen.txt 2>/dev/null
  if grep -q "No, exit" $P/screen.txt; then $T send-keys -t g129probe Down; $T send-keys -t g129probe Enter; fi
  grep -q old-timer-15s-fired $P/events.log 2>/dev/null && break
  [ "$i" -gt 40 ] && grep -q '"version":"B"' $P/events.log 2>/dev/null && break
  perl -e 'select(undef,undef,undef,2)'
done
$T capture-pane -p -S -200 -t g129probe > $P/screen.txt
$T kill-session -t g129probe
cat $P/events.log
