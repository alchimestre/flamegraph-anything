# flamegraph-anything

An `omp` skill that draws a flame graph SVG of a running process, a harness session or one agent in it, or any hierarchy with a number per leaf. For a session it also writes a trace-event timeline of model and tool calls.

| Path | What it is |
|---|---|
| `skills/flame-graph/SKILL.md` | The skill: collectors, folded-stack rules, render and report |
| `src/session-flame.ts` | Session transcript to folded stacks (`ms`, `tokens`, `microusd`) or a timeline (`trace`) |
| `test/session-flame.ts` | Folded stacks and timeline built from a session transcript |
| `bench/flame-graph/` | Prompt bench: hidden SVG checks per case; see its `README.md` |

## Requirements

| Requirement | Needed for |
|---|---|
| `omp` harness | The skill and the bench |
| `flamegraph.pl` | Rendering (`brew install flamegraph`) |
| Bun | `src/session-flame.ts`, `bun run test` |
| Python 3 | Bench checks and self-test |

## Install

1. Install the renderer:

```sh
brew install flamegraph
```

2. Add the skill directory to `~/.omp/agent/config.yml`:

```yaml
skills:
  customDirectories:
    - /path/to/flamegraph-anything/skills
```

3. Restart the harness.

## Usage

Session transcript to folded stacks, then SVG:

```sh
bun src/session-flame.ts <transcript.jsonl> ms > session.folded
```

```sh
flamegraph.pl --title "session: ms" --countname ms session.folded > session.svg
```

Timeline for `ui.perfetto.dev` or `speedscope.app`:

```sh
bun src/session-flame.ts <transcript.jsonl> trace > session.trace.json
```

## Tests

```sh
bun run test
```

```sh
cd bench/flame-graph && python3 selftest.py
```
