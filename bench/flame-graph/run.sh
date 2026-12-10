#!/usr/bin/env bash
# usage: run.sh <case> <model> <rep>   (cases: see cases.md)
# HARNESS=omp (default, model as provider/model:level) or claude (model as haiku, sonnet, or a full id).
# RUN_TAG=<absolute path prefix> overrides where the run's files go; AGENT_PROMPT (absolute file) is appended to the system prompt.
# PROMPT_ONLY=1 prints the assignment and exits without running.
# SUBAGENT_SCHEDULER=<path to subagent-scheduler.pl> runs each call through that slot cap.
set -u
[ -z "${SUBAGENT_SCHEDULER:-}" ] || [ -n "${SUBAGENT_SCHEDULER_SLOT:-}${PROMPT_ONLY:-}" ] || exec perl "$SUBAGENT_SCHEDULER" bash "$0" "$@"
case_name=$1 model=$2 rep=$3
here=$(cd "$(dirname "$0")" && pwd)
cd "$here"
mkdir -p runs
tag="runs/${case_name}__${model//\//_}__${rep}"
tag=${RUN_TAG:-$tag}
dir=$(mktemp -d); dir=$(cd "$dir" && pwd -P)
cp ../overlay.yml "$dir/"
mkdir "$dir/tmp"
python3 fixtures.py build "$case_name" "$dir" || exit 3
prompt=$(python3 fixtures.py prompt "$case_name" "$dir")
if [ -n "${PROMPT_ONLY:-}" ]; then printf '%s\n' "$prompt"; rm -r "$dir"; exit 0; fi
start=$(date +%s)
rm -f "$tag.result" "$tag.parts" "$tag.fails"
harness=${HARNESS:-omp}
if [ "$harness" = claude ]; then
  append=(); [ -n "${AGENT_PROMPT:-}" ] && append=(--append-system-prompt-file "$AGENT_PROMPT")
  (cd "$dir" && TMPDIR="$dir/tmp" timeout 400 claude -p --output-format json --no-session-persistence --setting-sources "" \
    --tools Read Grep Glob Bash --allowedTools Read Grep Glob Bash --model "$model" "${append[@]}" -- "$prompt") > "$tag.jsonl" 2> "$tag.err"
  status=$?
  answer_reader='import json, sys; print(json.load(open(sys.argv[1])).get("result", ""))'
else
  append=(); [ -n "${AGENT_PROMPT:-}" ] && append=(--append-system-prompt "$AGENT_PROMPT")
  (cd "$dir" && TMPDIR="$dir/tmp" timeout 400 omp -p --mode json --no-session --no-skills --no-extensions --no-lsp --no-context-files --no-rules \
    --config overlay.yml --tools read,grep,glob,bash --model "$model" "${append[@]}" "$prompt") > "$tag.jsonl" 2> "$tag.err"
  status=$?
  answer_reader='import sys; sys.path.insert(0, "."); import score; print(score.read_run(sys.argv[1])[4])'
fi
echo "$(( $(date +%s) - start ))" > "$tag.secs"
python3 -c "$answer_reader" "$tag.jsonl" > "$tag.answer" || { echo "answer parse failed: $tag" >&2; rm -r "$dir"; exit 4; }
python3 check.py "$case_name" "$dir" "$tag.answer" 2> "$tag.fails" | tail -1 > "$tag.parts"
parts=$(cat "$tag.parts"); [ -n "$parts" ] && [ "${parts%/*}" = "${parts#*/}" ] && echo pass > "$tag.result" || echo fail > "$tag.result"
rm -r "$dir"
exit "$status"
