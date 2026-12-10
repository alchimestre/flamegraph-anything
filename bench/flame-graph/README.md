# flame-graph bench

Measures whether the flame-graph skill prompt draws a correct SVG: frames for every node, widths proportional to the totals, root equal to the grand total, files at the requested path, and the promised report. Checks parse the SVG with Python's XML library; no browser.

Run: `AGENT_PROMPT=<absolute prompt file> ./run.sh <case> <provider/model:level> <rep>`; needs `flamegraph.pl`, `bun`, and the harness CLI on PATH. `HARNESS=claude` runs Claude Code instead of omp (`haiku`, `sonnet`, or a full model id). Set `SUBAGENT_SCHEDULER` to a `subagent-scheduler.pl` path to cap parallel runs.
Self-test of the checks (a correct hand-made run passes, a double-counted one fails): `python3 selftest.py`.
Cases and the held-out split: `cases.md`.
