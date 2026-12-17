#!/bin/bash
# Round 2 planning probe runner: an interactive claude session in a tmux server of its own with
# the throwaway plugin; ends once the plugin logged its end (about 11 min) or after 14 min.
# Usage: run.sh [job|process] (the job probe by default; the process probe measures the
# process.run timeout cap and a short detached command).
set -u
P=/tmp/run3-plan/r2/probe
HERE=$(cd "$(dirname "$0")" && pwd)
MODE=${1:-job}
T="tmux -L r2probe -f /dev/null"
if [ ! -f "$HERE/register.$MODE.ts" ]; then echo "no register.$MODE.ts beside this script" >&2; exit 2; fi
mkdir -p $P/mod/.claude-plugin $P/mod/hooks $P/work
git -C $P/work init -q 2> /dev/null
echo '{ "name": "r2-process-probe", "version": "0.0.1", "description": "Throwaway probe: process.run limits" }' > $P/mod/.claude-plugin/plugin.json
echo '{ "modules": ["./register.ts"] }' > $P/mod/hooks/hooks.json
cp "$HERE/register.$MODE.ts" $P/mod/hooks/register.ts
mv $P/events.log $P/events.prev.log 2> /dev/null
mv $P/detached-done $P/detached-done.prev 2> /dev/null
mv $P/state.json $P/state.prev.json 2> /dev/null
mv $P/done.marker $P/done.prev.marker 2> /dev/null
$T kill-session -t r2probe 2> /dev/null
$T new-session -d -s r2probe -x 200 -y 50 -c $P/work
$T send-keys -t r2probe "claude --plugin-dir $P/mod --model haiku 'Reply with the word one.'" Enter
for i in $(seq 1 420); do
  $T capture-pane -p -t r2probe > $P/screen.txt 2> /dev/null
  if grep -q "No, exit" $P/screen.txt; then $T send-keys -t r2probe Down; $T send-keys -t r2probe Enter; fi
  grep -q '"ev":"end"' $P/events.log 2> /dev/null && break
  perl -e 'select(undef,undef,undef,2)'
done
$T capture-pane -p -S -200 -t r2probe > $P/screen.txt
$T kill-session -t r2probe
echo PROBE-DONE > $P/done.marker
