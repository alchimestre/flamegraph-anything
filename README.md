<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="flamegraph-anything: flame graphs of a running process, a coding-agent session, or any hierarchy with a number per leaf">
</p>

An Agent Skill that draws a flame graph SVG of a running process, a coding-agent session, or any hierarchy with a number per leaf. It works in Claude Code, Codex, pi, omp, Hermes and Antigravity, and for a session it also writes a timeline of every model and tool call.

<p align="center">
  <img src="./assets/readme/session-ms.svg" width="100%" alt="Flame graph of a session: a main agent and two nested subagents, split into model time and tool calls">
</p>

<p align="center"><sub>One session with two nested subagents, by wall time. Rendered by <code>flamegraph.pl</code> from the bench fixture.</sub></p>

## What it graphs

| Subject | Collector | Width of a frame |
|---|---|---|
| Native process | `sample` + `stackcollapse-sample.awk` | samples |
| Python process | `py-spy record --format raw` | samples |
| Agent session | `scripts/session-flame.ts` | `ms`, `tokens`, or `microusd` |
| Anything else | the agent builds `root;child;leaf <count>` lines | bytes, ms, commits, … |

## Sessions

| Harness | Pass this file | Subagents | Recorded |
|---|---|---|---|
| Claude Code | `~/.claude/projects/<project>/<session id>.jsonl` | ✓ | tokens |
| Codex | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` | ✓ | tokens, shell run time |
| pi | `~/.pi/agent/sessions/<project>/<start>_<id>.jsonl` | — | model time, tool time, tokens, cost |
| omp | `~/.omp/agent/sessions/<project>/<start>_<id>.jsonl` | ✓ | model time, first token, `bash` time, tokens, cost |
| Hermes | `~/.hermes/state.db` + session id | ✓ | — |
| Antigravity | JSON from `agy-reader export-offline --format=json` | — | — |

The format is detected from the file. Intervals a harness does not record are estimated from record timestamps, and the timeline marks each one `measured` or `dispatch to result`.

```mermaid
flowchart LR
  T[transcript] --> S[session-flame.ts]
  S -- ms / tokens / microusd --> F[.folded] --> P[flamegraph.pl] --> G[.svg]
  S -- trace --> J[.trace.json] --> V[Perfetto / speedscope]
```

## Install

1. Install the renderer and Bun:

```sh
brew install flamegraph bun
```

2. Clone the repo:

```sh
git clone https://github.com/alchimestre/flamegraph-anything.git
```

3. Link the skill into your harness's skill directory, `~/.agents/skills` here:

```sh
mkdir -p ~/.agents/skills && ln -s "$PWD/flamegraph-anything/skills/flame-graph" ~/.agents/skills/flame-graph
```

| Harness | User skill directory |
|---|---|
| Claude Code | `~/.claude/skills` |
| Codex, pi | `~/.agents/skills` |
| omp | `~/.omp/agent/skills` |
| Hermes | `~/.hermes/skills` |
| Antigravity | `~/.gemini/config/skills` |

4. Restart the harness, then ask: *"flame graph of my last session by tokens"*.

## Run the script directly

```sh
bun skills/flame-graph/scripts/session-flame.ts <transcript> ms > session.folded
```

```sh
flamegraph.pl --title "session: ms" --countname ms session.folded > session.svg
```

```sh
bun skills/flame-graph/scripts/session-flame.ts <transcript> trace > session.trace.json
```

Hermes keeps every session in one database: add the session id as a third argument, or leave it out to list recent ones.

## Limits

- Per-call cost is recorded only by pi and omp; elsewhere `microusd` exits with `records no microusd`.
- Hermes and Antigravity record no per-call tokens; graph them by `ms`.
- Antigravity needs [`agy-reader`](https://github.com/mjacobs/agy-reader) to export its SQLite conversation first.
- Claude Code and omp parsing is checked against real sessions; Codex, pi, Hermes and Antigravity parsing follows their source and docs, checked only against built fixtures. Open an issue with a failing transcript.
- `ms` sums parallel calls and subagents in full, so a session's total can exceed its wall clock.

## Tests

```sh
bun run test
```

```sh
cd bench/flame-graph && python3 selftest.py
```

`bench/flame-graph/` scores the skill prompt on omp or Claude Code; see its [README](bench/flame-graph/README.md).
