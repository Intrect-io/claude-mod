# Final-check job probes

Created: 2026-12-17
Test Status: run by hand in an interactive Claude Code 2.1.351 session; `final-job-probe.json` is the record.

These are the planning probes for auto-claude 1.72.0, which runs the Final check as a job
outside the engine's ten-minute `process.run` cap.

- `register.process.ts` (`events.process.log`): a short detached `$.process.run` returns in
  30 ms; a `timeoutMs` of 660000 or 900000 is refused at once by the host, before the
  command runs. So the check cannot be given a longer wait.
- `register.job.ts` (`events.job.log`, `job-files.txt`): one short call starts the job in
  its own process group (11 ms). TERM then KILL to that group leaves 0 of 4 processes. A
  640 s job is started, `/reload-plugins` runs 1.7 s later, and its exit file (0) and output
  (`long-done`) appear 640 s after its start. The reloaded module logged nothing, so the
  files, not a later module callback, prove the job survived.
- `events.reads.log`: the manifest reads and the plugin store a reloaded module would need
  are answered. It does not prove the reloaded module read the job's files.

`run.sh [job|process]` starts the interactive session again. The probe directory is
`/tmp/run3-plan/r2/probe`; the run leaves its raw files there.